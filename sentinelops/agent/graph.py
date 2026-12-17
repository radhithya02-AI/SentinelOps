"""The triage workflow.

ingest -> retrieve -> check -> hypothesize -> approval gate (pause)
             ^___________| (once, with a wider search)
decide() records the human decision; resume() executes it.
"""

import sqlite3
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from threading import Lock
from uuid import uuid4

from ..ml import Ensemble, RunbookRetriever
from ..schemas import (
    ActionName,
    Approval,
    ApprovalDecision,
    ApprovalStatus,
    AuditTrace,
    Finding,
    LogLevel,
    PlannedAction,
    RemediationPlan,
    RunStatus,
    Runbook,
    TriageState,
    TriageTarget,
)
from ..storage import Store
from .reasoners import Evidence, Reasoner, RuleReasoner, validate
from .tools import (
    MAX_TOOL_CALLS,
    PermissionDenied,
    ToolBox,
    ToolError,
    audit,
    decision_id,
    execution_id,
    plan_hash,
)

MAX_STEPS = 8
MIN_MATCH_SCORE = 0.1
# A one-sample blip on healthy data must never become a restart. Four 15 s steps in a row.
MIN_SUSTAINED = timedelta(seconds=45)
AUTOMATED_NAMES = ("agent", "api", "system")
OPEN_RUNS = (RunStatus.RUNNING, RunStatus.PENDING_APPROVAL, RunStatus.APPROVED)


class NotFound(Exception):
    pass


class Conflict(Exception):
    pass


class TriageRunner:
    # Shared by every runner, since several share one store. A run is only saved when it
    # stops, so the lock covers the whole run, not just the check.
    # shortcut: one process only; across processes the execution claim still allows one remediation.
    _lock = Lock()

    def __init__(
        self,
        store: Store,
        detector: Ensemble,
        runbooks: Sequence[Runbook],
        mitigate: Callable[[str], None],
        reasoner: Reasoner | None = None,
        max_steps: int = MAX_STEPS,
        max_tool_calls: int = MAX_TOOL_CALLS,
    ):
        self.store = store
        self.detector = detector
        self.runbooks = {r.id: r for r in runbooks}
        self.retriever = RunbookRetriever(list(runbooks))
        self.mitigate = mitigate
        self.reasoner = reasoner or RuleReasoner()
        self.max_steps = max_steps
        self.max_tool_calls = max_tool_calls

    def get(self, run_id: str) -> TriageState:
        state = self.store.get(TriageState, run_id)
        if state is None:
            raise NotFound("triage run not found")
        return state

    def _save(self, state: TriageState, status: RunStatus, reason: str = "") -> TriageState:
        state.status, state.reason, state.updated_at = status, reason, datetime.now(UTC)
        self.store.put([state])
        audit(self.store, state, "agent", f"status:{status.value}", state.incident_id, reason=reason)
        return state

    def _tools(self, state: TriageState, allow_write: bool) -> ToolBox:
        return ToolBox(
            self.store, state, allow_write=allow_write, detector=self.detector,
            retriever=self.retriever, mitigate=self.mitigate, max_calls=self.max_tool_calls,
        )

    # --- phase 1: investigate, read-only, until the approval gate ---

    def _refuse_repeat(self, target: TriageTarget) -> None:
        # The store hands over the status word only: the record itself carries the labels.
        # Evaluation and healthy runs have no record, so a missing one is not an error.
        status = self.store.status_of(target.incident_id)
        if status not in (None, "open"):
            raise Conflict(f"incident is already {status}")
        if self.store.get(AuditTrace, execution_id(target.incident_id)):
            raise Conflict("remediation was already attempted: check it by hand")
        runs = self.store.list(TriageState, target.correlation_id, 10_000)
        if any(r.incident_id == target.incident_id and r.status in OPEN_RUNS for r in runs):
            raise Conflict("a triage run for this incident is still open: decide on it first")

    def run(self, target: TriageTarget, trace_id: str | None = None) -> TriageState:
        """Investigate up to the approval gate. Raises `Conflict`, writing nothing, on a repeat."""
        with self._lock:
            self._refuse_repeat(target)
            return self._investigate(target, trace_id)

    def _investigate(self, target: TriageTarget, trace_id: str | None) -> TriageState:
        now = datetime.now(UTC)
        state = TriageState(
            id=f"tri-{uuid4().hex[:16]}", **target.model_dump(),
            trace_id=trace_id or uuid4().hex, created_at=now, updated_at=now,
        )
        audit(self.store, state, "agent", "triage_started", state.incident_id)
        tools = self._tools(state, allow_write=False)
        memory: dict = {"widened": False}
        node = "ingest"
        try:
            while node:
                if state.steps_taken >= self.max_steps:
                    raise ToolError(f"step limit of {self.max_steps} reached")
                state.steps_taken += 1
                audit(self.store, state, "agent", f"node:{node}", state.incident_id)
                node = getattr(self, f"_node_{node}")(state, tools, memory)
        except (ToolError, ValueError) as e:
            return self._save(state, RunStatus.FAILED, str(e))
        return state

    def _node_ingest(self, state, tools, memory) -> str | None:
        state.windows, state.signals = tools.detect_anomalies()
        if not state.windows:
            self._save(state, RunStatus.NO_ANOMALY, "no anomaly in the telemetry")
            return None
        if max(w.end - w.start for w in state.windows) < MIN_SUSTAINED:
            self._save(state, RunStatus.ESCALATED, "anomaly too brief to act on")
            return None
        return "retrieve"

    def _node_retrieve(self, state, tools, memory) -> str:
        wide = memory["widened"]
        state.candidates = tools.search_runbooks(
            state.windows, top_k=3, candidates=len(self.runbooks) if wide else 6
        )
        return "check"

    def _node_check(self, state, tools, memory) -> str | None:
        best = state.candidates[0] if state.candidates else None
        if best and best.score >= MIN_MATCH_SCORE and best.matched_signals:
            return "hypothesize"
        if not memory["widened"]:
            memory["widened"] = True
            return "retrieve"
        self._save(state, RunStatus.ESCALATED, "no runbook is supported by the evidence")
        return None

    def _node_hypothesize(self, state, tools, memory) -> str | None:
        lines = [log.message[:300] for log in tools.logs if log.level != LogLevel.INFO]
        evidence = Evidence(
            service=state.service,
            signals=state.signals,
            log_lines=list(dict.fromkeys(lines))[:20],
            matches=state.candidates,
            runbooks=[self.runbooks[m.runbook_id] for m in state.candidates],
        )
        reasoner = self.reasoner
        try:
            proposal = reasoner.propose(evidence)
            book = validate(proposal, evidence)
        except Exception as e:  # any provider failure degrades to the deterministic rules
            audit(self.store, state, "agent", "reasoner_fallback", state.incident_id,
                  failed=reasoner.name, error=type(e).__name__)
            reasoner = RuleReasoner()
            proposal = reasoner.propose(evidence)
            book = validate(proposal, evidence)
        state.finding = Finding(
            root_cause=proposal.root_cause,
            confidence=proposal.confidence,
            runbook_id=book.id,
            evidence=[w.id for w in state.windows] + evidence.log_lines[:5],
            reasoner=reasoner.name,
        )
        remediations = list(dict.fromkeys(proposal.actions))
        if not remediations:
            self._save(state, RunStatus.ESCALATED, "the runbook has no step that can be automated")
            return None
        state.plan = RemediationPlan(
            actions=[
                PlannedAction(
                    tool=tool, service=state.service,
                    replicas=2 if tool == ActionName.SCALE_SERVICE else None,
                )
                for tool in [*remediations, ActionName.MARK_MITIGATED]
            ],
            runbook_steps=book.steps,
        )
        state.approval = Approval(
            status=ApprovalStatus.PENDING_APPROVAL, plan_hash=plan_hash(state)
        )
        self._save(state, RunStatus.PENDING_APPROVAL, "waiting for a human decision")
        return None

    # --- phase 2: a human decides ---

    def decide(self, run_id: str, decision: ApprovalDecision) -> TriageState:
        state = self.get(run_id)
        if decision.approver.lower() in AUTOMATED_NAMES:
            raise PermissionDenied("approver must be a person")
        if state.status != RunStatus.PENDING_APPROVAL:
            raise Conflict(f"run is {state.status.value}, not pending approval")
        if not decision.plan_hash == state.approval.plan_hash == plan_hash(state):
            raise Conflict("plan_hash does not match the pending plan")
        try:
            audit(self.store, state, f"human:{decision.approver}", "decision", state.incident_id,
                  record_id=decision_id(run_id), decision=decision.decision,
                  plan_hash=decision.plan_hash, comment=decision.comment)
        except sqlite3.IntegrityError:
            raise Conflict("a decision is already recorded") from None
        status = ApprovalStatus(decision.decision)
        state.approval = Approval(
            status=status, plan_hash=decision.plan_hash, approver=decision.approver,
            comment=decision.comment, decided_at=datetime.now(UTC),
        )
        return self._save(state, RunStatus(status.value))

    # --- phase 3: execute what was approved ---

    def resume(self, run_id: str) -> TriageState:
        state = self.get(run_id)
        # The audit log decides, so an edited run record cannot grant itself approval.
        decision = self.store.get(AuditTrace, decision_id(run_id))
        if decision is None:
            raise Conflict("awaiting approval")
        if decision.details["decision"] != "approved":
            raise Conflict("the plan was rejected")
        if state.plan is None or decision.details["plan_hash"] != plan_hash(state):
            raise Conflict("the plan changed after it was approved")
        try:
            audit(self.store, state, "agent", "execution_claimed", state.incident_id,
                  record_id=execution_id(state.incident_id))
        except sqlite3.IntegrityError:
            # shortcut: a crash mid-execution also lands here; a person must reconcile by hand.
            raise Conflict("remediation already executed for this incident") from None
        tools = self._tools(state, allow_write=True)
        try:
            for index in range(len(state.plan.actions)):
                tools.write(index)
        except Exception as e:  # never leave a half-run plan looking resumable
            return self._save(state, RunStatus.FAILED, f"execution stopped: {e}")
        state.approval = state.approval.model_copy(update={"status": ApprovalStatus.EXECUTED})
        return self._save(state, RunStatus.EXECUTED)
