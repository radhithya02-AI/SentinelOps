"""Tools and their permissions. Every state change in triage goes through `ToolBox.write`."""

import hashlib
import json
import sqlite3
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from statistics import median
from uuid import uuid4

from ..ml import Ensemble, RunbookRetriever
from ..ml.features import SIGNALS, featurize
from ..schemas import (
    ActionName,
    AuditTrace,
    LogRecord,
    MetricSample,
    PlannedAction,
    RunbookMatch,
    SignalSummary,
    ToolCallRecord,
    TriageState,
)
from ..storage import Store

ROW_LIMIT = 10_000
MAX_TOOL_CALLS = 12


class ToolError(Exception):
    pass


class PermissionDenied(ToolError):
    pass


class BudgetExceeded(ToolError):
    pass


def _short_hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:32]


def plan_hash(run: TriageState) -> str:
    """Binds an approval to one run, one target and the exact actions."""
    payload = {
        "run_id": run.id,
        "incident_id": run.incident_id,
        "plan": run.plan.model_dump(mode="json"),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


# Fixed audit ids: the primary key makes each of these happen at most once, even under races.
def decision_id(run_id: str) -> str:
    return f"dec-{run_id}"


def execution_id(incident_id: str) -> str:
    return f"exe-{_short_hash(incident_id)}"


def action_id(run_id: str, index: int) -> str:
    return f"act-{run_id}-{index}"


def audit(store: Store, run: TriageState, actor: str, action: str, target: str,
          record_id: str | None = None, **details: str | int | float) -> None:
    store.append_audit(
        AuditTrace(
            id=record_id or f"aud-{uuid4().hex}",
            ts=datetime.now(UTC),
            correlation_id=run.correlation_id,
            trace_id=run.trace_id,
            actor=actor,
            action=action,
            target=target,
            details={"run_id": run.id, **details},
        )
    )


class ToolBox:
    """Tools bound to one run. A read-only box cannot change anything."""

    def __init__(
        self,
        store: Store,
        run: TriageState,
        *,
        allow_write: bool,
        detector: Ensemble | None = None,
        retriever: RunbookRetriever | None = None,
        mitigate: Callable[[str], None] | None = None,
        max_calls: int = MAX_TOOL_CALLS,
    ):
        self.store, self.run = store, run
        self.allow_write = allow_write
        self.detector, self.retriever, self.mitigate = detector, retriever, mitigate
        self.max_calls = max_calls
        self.logs: list[LogRecord] = []

    def _call(self, tool: str, permission: str, arguments: dict, fn: Callable[[], object]):
        """Budget, repeat guard, record and audit around every tool call."""
        outcome, detail = "ok", ""
        try:
            if len(self.run.tool_calls) >= self.max_calls:
                raise BudgetExceeded(f"tool-call budget of {self.max_calls} used up")
            if any(c.tool == tool and c.arguments == arguments for c in self.run.tool_calls):
                raise BudgetExceeded(f"repeated identical call to {tool}")
            return fn()
        except PermissionDenied as e:
            outcome, detail = "denied", str(e)
            raise
        except Exception as e:
            outcome, detail = "error", f"{type(e).__name__}: {e}"
            raise
        finally:
            self.run.tool_calls.append(
                ToolCallRecord(
                    ts=datetime.now(UTC), tool=tool, permission=permission,
                    arguments=arguments, outcome=outcome, detail=detail,
                )
            )
            audit(self.store, self.run, "agent", f"tool:{tool}", self.run.incident_id,
                  permission=permission, outcome=outcome, detail=detail)

    # --- read-only ---

    def _load(self, model: type[MetricSample] | type[LogRecord]) -> list:
        rows = self.store.list(model, self.run.correlation_id, ROW_LIMIT)
        if len(rows) >= ROW_LIMIT:
            # Truncation would silently drop the newest data, where a fault usually is.
            raise ToolError(f"more than {ROW_LIMIT - 1} {model.__name__} rows")
        return rows

    def detect_anomalies(self):
        def run():
            metrics, self.logs = self._load(MetricSample), self._load(LogRecord)
            if not metrics:
                raise ToolError("no telemetry for this run")
            windows = self.detector.detect(metrics, self.logs)
            return windows, _summarise(metrics, self.logs, windows)

        return self._call("detect_anomalies", "read", {}, run)

    def search_runbooks(self, windows, top_k: int, candidates: int) -> list[RunbookMatch]:
        return self._call(
            "search_runbooks", "read", {"top_k": top_k, "candidates": candidates},
            lambda: self.retriever.rank(windows, self.logs, top_k, candidates),
        )

    # --- state-changing ---

    def write(self, index: int) -> str:
        """Run action `index` of the plan, only if the audit log shows a matching approval."""
        action: PlannedAction = self.run.plan.actions[index]
        arguments = {"index": index, "service": action.service}
        if action.replicas is not None:
            arguments["replicas"] = action.replicas
        return self._call(action.tool.value, "write", arguments, lambda: self._write(index, action))

    def _write(self, index: int, action: PlannedAction) -> str:
        if not self.allow_write:
            raise PermissionDenied("this toolbox is read-only")
        decision = self.store.get(AuditTrace, decision_id(self.run.id))
        if decision is None or decision.details.get("decision") != "approved":
            raise PermissionDenied("no recorded approval for this run")
        if decision.details.get("plan_hash") != plan_hash(self.run):
            raise PermissionDenied("the plan changed after it was approved")
        claim = self.store.get(AuditTrace, execution_id(self.run.incident_id))
        if claim is None or claim.details.get("run_id") != self.run.id:
            raise PermissionDenied("this run does not hold the execution claim")
        if action.service != self.run.service:
            raise PermissionDenied("action targets another service")
        try:
            audit(self.store, self.run, "agent", "action_started", action.service,
                  record_id=action_id(self.run.id, index), tool=action.tool.value)
        except sqlite3.IntegrityError:
            raise PermissionDenied("this action has already run") from None
        if action.tool == ActionName.MARK_MITIGATED:
            self.mitigate(self.run.incident_id)
            return "status set to mitigated"
        # Phase 3 has no real infrastructure: the effect is the audit record.
        return f"simulated {action.tool.value} on {action.service}"


def _summarise(
    metrics: Sequence[MetricSample], logs: Sequence[LogRecord], windows
) -> list[SignalSummary]:
    if not windows:
        return []
    features = featurize(metrics, logs)
    inside = [any(w.start <= t <= w.end for w in windows) for t in features.times]
    out = []
    for name in dict.fromkeys(s for w in windows for s in w.signals):
        column = features.x[:, SIGNALS.index(name)].tolist()
        quiet = [v for v, hit in zip(column, inside) if not hit]
        out.append(
            SignalSummary(
                signal=name,
                typical=round(median(quiet or column), 4),
                peak=round(max(v for v, hit in zip(column, inside) if hit), 4),
            )
        )
    return out
