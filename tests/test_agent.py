import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from sentinelops.agent import (
    ClaudeReasoner,
    Conflict,
    PermissionDenied,
    RuleReasoner,
    ToolBox,
    TriageRunner,
)
from sentinelops.agent.reasoners import Proposal
from sentinelops.agent.tools import execution_id
from sentinelops.api import create_app
from sentinelops.config import Settings
from sentinelops.ml import Ensemble
from sentinelops.schemas import (
    ActionName,
    ApprovalDecision,
    ApprovalStatus,
    AuditTrace,
    Incident,
    IncidentStatus,
    PlannedAction,
    RunStatus,
    Runbook,
    Scenario,
    TriageState,
    TriageTarget,
)
from sentinelops.simulator import DEFAULT_START, generate, generate_healthy
from sentinelops.simulator.decoys import runbook_library
from sentinelops.simulator.scenarios import SCENARIOS
from sentinelops.storage import SQLiteStore


@pytest.fixture(scope="module")
def detector():
    return Ensemble().fit(
        [generate_healthy(s.service, seed) for s in SCENARIOS.values() for seed in (1000, 1001)]
    )


@pytest.fixture
def make(tmp_path, detector):
    """A runner on a database file, plus the incidents it has mitigated."""

    def _make(name="t.db", runbooks=None, **kwargs):
        store, mitigated = SQLiteStore(tmp_path / name), []
        runner = TriageRunner(
            store, detector, runbooks or runbook_library(), mitigated.append, **kwargs
        )
        return runner, store, mitigated

    return _make


def simulate(store, scenario=Scenario.UPSTREAM_CASCADE, seed=5):
    bundle = generate(scenario, seed)
    store.put(bundle.records())
    i = bundle.incident
    return TriageTarget(incident_id=i.id, correlation_id=i.correlation_id, service=i.service)


def choose(state, decision="approved", **kwargs):
    return ApprovalDecision(
        **{"decision": decision, "approver": "priya", "plan_hash": state.approval.plan_hash} | kwargs
    )


def actions_run(store, state):
    traces = store.list(AuditTrace, state.correlation_id, 10_000)
    return [t for t in traces if t.action == "action_started"]


# --- determinism ---


@pytest.mark.parametrize(
    "scenario, tool",
    [
        (Scenario.LATENCY_SATURATION, ActionName.SCALE_SERVICE),
        (Scenario.UPSTREAM_CASCADE, ActionName.OPEN_CIRCUIT_BREAKER),
        (Scenario.MEMORY_LEAK, ActionName.RESTART_SERVICE),
    ],
)
def test_triage_is_deterministic_and_stops_at_the_gate(make, scenario, tool):
    states = []
    for name in ("a.db", "b.db"):
        runner, store, mitigated = make(name)
        states.append(runner.run(simulate(store, scenario)))
        assert not mitigated and not actions_run(store, states[-1])
    a, b = states
    assert a.status == RunStatus.PENDING_APPROVAL
    assert a.approval.status == ApprovalStatus.PENDING_APPROVAL
    assert [x.tool for x in a.plan.actions] == [tool, ActionName.MARK_MITIGATED]
    assert (a.finding, a.plan, a.windows, a.candidates) == (b.finding, b.plan, b.windows, b.candidates)
    assert a.finding.reasoner == "rules"
    assert {c.permission for c in a.tool_calls} == {"read"}


def test_agent_input_cannot_carry_labels():
    with pytest.raises(ValidationError):
        TriageTarget(incident_id="inc-1", correlation_id="run-1", service="s", title="leak")


# --- approve / reject / resume ---


def test_approve_then_resume_executes_exactly_once(make):
    runner, store, mitigated = make()
    target = simulate(store)
    state = runner.run(target)
    with pytest.raises(Conflict):
        runner.resume(state.id)  # no decision yet
    assert runner.decide(state.id, choose(state)).status == RunStatus.APPROVED
    assert not mitigated  # approving alone changes nothing

    # A new process on the same file picks up the paused run.
    later, store2, mitigated2 = make()
    done = later.resume(state.id)
    assert done.status == RunStatus.EXECUTED and done.approval.status == ApprovalStatus.EXECUTED
    assert mitigated2 == [target.incident_id]
    assert len(actions_run(store2, done)) == 2
    with pytest.raises(Conflict):
        later.resume(state.id)

    # Nothing can be started on a target that was already remediated.
    with pytest.raises(Conflict, match="already attempted"):
        later.run(target)
    assert mitigated2 == [target.incident_id]


def test_execution_claim_holds_even_if_two_runs_were_approved(make):
    runner, store, mitigated = make()
    target = simulate(store)
    first = runner.run(target)
    # Get past the run guard the way a second process racing this one could.
    store.put([first.model_copy(update={"status": RunStatus.REJECTED})])
    second = runner.run(target)
    store.put([first])
    for state in (first, second):
        runner.decide(state.id, choose(state))
    runner.resume(first.id)
    with pytest.raises(Conflict, match="already executed"):
        runner.resume(second.id)
    assert mitigated == [target.incident_id]


def test_reject_blocks_execution(make):
    runner, store, mitigated = make()
    state = runner.run(simulate(store))
    rejected = runner.decide(state.id, choose(state, "rejected", comment="not now"))
    assert rejected.status == RunStatus.REJECTED
    with pytest.raises(Conflict):
        runner.resume(state.id)
    with pytest.raises(Conflict):
        runner.decide(state.id, choose(state))  # cannot flip the decision
    assert not mitigated and not actions_run(store, state)


def test_decision_must_name_a_person_and_the_shown_plan(make):
    runner, store, _ = make()
    state = runner.run(simulate(store))
    for name in ("agent", "API", " system "):
        with pytest.raises(PermissionDenied):
            runner.decide(state.id, choose(state, approver=name))
    with pytest.raises(Conflict):
        runner.decide(state.id, choose(state, plan_hash="0" * 64))


def test_editing_the_run_record_grants_nothing(make):
    runner, store, mitigated = make()
    state = runner.run(simulate(store))
    state.status = RunStatus.APPROVED
    state.approval = state.approval.model_copy(update={"status": ApprovalStatus.APPROVED})
    store.put([state])
    with pytest.raises(Conflict):
        runner.resume(state.id)
    assert not mitigated


def test_plan_changed_after_approval_is_refused(make):
    runner, store, mitigated = make()
    state = runner.run(simulate(store))
    state = runner.decide(state.id, choose(state))
    extra = PlannedAction(tool=ActionName.RESTART_SERVICE, service=state.service)
    state.plan = state.plan.model_copy(update={"actions": [extra, *state.plan.actions]})
    store.put([state])
    with pytest.raises(Conflict):
        runner.resume(state.id)
    assert not mitigated


def test_toolbox_refuses_writes_without_every_precondition(make):
    runner, store, mitigated = make()
    state = runner.run(simulate(store))
    read_only = ToolBox(store, state, allow_write=False, mitigate=mitigated.append)
    with pytest.raises(PermissionDenied, match="read-only"):
        read_only.write(0)
    writer = ToolBox(store, state, allow_write=True, mitigate=mitigated.append)
    with pytest.raises(PermissionDenied, match="no recorded approval"):
        writer.write(1)
    state = runner.decide(state.id, choose(state))
    with pytest.raises(PermissionDenied, match="execution claim"):
        ToolBox(store, state, allow_write=True, mitigate=mitigated.append).write(1)
    assert not mitigated and state.tool_calls[-1].outcome == "denied"
    assert store.get(AuditTrace, execution_id(state.incident_id)) is None


# --- guards ---


# Seeds 1, 3 and 19 raise a brief false anomaly; seed 2 is quiet.
@pytest.mark.parametrize(
    "service, seed", [("checkout-api", 1), ("order-service", 3), ("order-service", 19), ("order-service", 2)]
)
def test_healthy_telemetry_never_yields_a_plan(make, service, seed):
    runner, store, _ = make()
    metrics, logs = generate_healthy(service, seed)
    store.put([*metrics, *logs])
    state = runner.run(
        TriageTarget(
            incident_id="inc-healthy", correlation_id=metrics[0].correlation_id, service=service
        )
    )
    assert state.status in (RunStatus.NO_ANOMALY, RunStatus.ESCALATED) and state.plan is None


def test_weak_evidence_widens_once_then_escalates(make):
    unrelated = Runbook(
        id="rb-unrelated", updated_at=DEFAULT_START, service="x", title="Office printer",
        symptoms=["paper jam"], steps=["Restart the printer."],
    )
    runner, store, _ = make(runbooks=[unrelated])
    state = runner.run(simulate(store))
    assert state.status == RunStatus.ESCALATED and state.plan is None
    assert [c.tool for c in state.tool_calls].count("search_runbooks") == 2


@pytest.mark.parametrize(
    "next_node, expected", [("check", "step limit"), ("retrieve", "repeated identical call")]
)
def test_a_looping_graph_is_stopped(make, next_node, expected):
    runner, store, mitigated = make()
    runner._node_check = lambda state, tools, memory: next_node
    state = runner.run(simulate(store))
    assert state.status == RunStatus.FAILED and expected in state.reason
    assert state.steps_taken <= runner.max_steps and not mitigated


def test_tool_budget(make):
    runner, store, _ = make(max_tool_calls=1)
    state = runner.run(simulate(store))
    assert state.status == RunStatus.FAILED and "budget" in state.reason

    runner, store, mitigated = make("u.db", max_tool_calls=3)  # runs out during execution
    state = runner.run(simulate(store))
    runner.decide(state.id, choose(state))
    failed = runner.resume(state.id)
    assert failed.status == RunStatus.FAILED and not mitigated
    with pytest.raises(Conflict):
        runner.resume(state.id)


# --- repeat-triage guard, without the API ---


def rows(store):
    return len(store.list(TriageState, limit=10_000)), len(store.list(AuditTrace, limit=10_000))


def refused(runner, store, target, reason):
    before = rows(store)
    with pytest.raises(Conflict, match=reason):
        runner.run(target)
    assert rows(store) == before  # a refusal writes nothing


def test_runner_refuses_a_second_run_while_one_is_open_or_done(make):
    runner, store, _ = make()
    target = simulate(store)
    state = runner.run(target)
    refused(runner, store, target, "still open")
    refused(make()[0], store, target, "still open")  # another runner on the same store
    runner.decide(state.id, choose(state))
    refused(runner, store, target, "still open")  # approved, not yet executed
    runner.resume(state.id)
    refused(runner, store, target, "already attempted")


def test_runner_refuses_an_incident_that_is_not_open(make):
    runner, store, _ = make()
    target = simulate(store)
    incident = store.get(Incident, target.incident_id)
    store.put([incident.model_copy(update={"status": IncidentStatus.MITIGATED})])
    refused(runner, store, target, "mitigated")


def test_runner_allows_a_retry_when_nothing_was_attempted(make):
    runner, store, _ = make()
    target = simulate(store)
    state = runner.run(target)
    runner.decide(state.id, choose(state, "rejected"))
    assert runner.run(target).status == RunStatus.PENDING_APPROVAL

    runner, store, _ = make("u.db", max_tool_calls=1)  # fails while investigating
    target = simulate(store)
    assert runner.run(target).status == RunStatus.FAILED
    assert runner.run(target).status == RunStatus.FAILED


def test_runner_refuses_after_an_execution_that_failed_part_way(make):
    runner, store, _ = make(max_tool_calls=3)
    target = simulate(store)
    state = runner.run(target)
    runner.decide(state.id, choose(state))
    assert runner.resume(state.id).status == RunStatus.FAILED
    refused(runner, store, target, "already attempted")


def test_concurrent_runs_on_one_incident_start_only_one(make):
    runner, store, _ = make()
    target = simulate(store)

    def attempt(_):
        try:
            return runner.run(target).status
        except Conflict:
            return "refused"

    with ThreadPoolExecutor(4) as pool:
        outcomes = list(pool.map(attempt, range(4)))
    assert outcomes.count("refused") == 3 and outcomes.count(RunStatus.PENDING_APPROVAL) == 1


# --- agent trace ---


def assert_trace_pairs(runner, store, run_id):
    """The console matches tool calls to `tool:*` audit rows by order. Both must agree."""
    state = runner.get(run_id)  # as saved, which is what the console reads
    traces = store.list(AuditTrace, state.correlation_id, 10_000)
    logged = [
        (t.action.removeprefix("tool:"), t.details["permission"], t.details["outcome"],
         t.details["detail"])
        for t in traces
        if t.action.startswith("tool:") and t.details["run_id"] == run_id
    ]
    assert logged == [(c.tool, c.permission, c.outcome, c.detail) for c in state.tool_calls]
    return [c.tool for c in state.tool_calls]


def test_trace_pairs_through_execution(make):
    runner, store, _ = make()
    state = runner.run(simulate(store))
    assert assert_trace_pairs(runner, store, state.id) == ["detect_anomalies", "search_runbooks"]
    runner.decide(state.id, choose(state))
    runner.resume(state.id)
    assert assert_trace_pairs(runner, store, state.id)[2:] == ["open_circuit_breaker", "mark_incident_mitigated"]


def test_trace_pairs_with_repeated_tools_and_failures(make):
    unrelated = Runbook(
        id="rb-unrelated", updated_at=DEFAULT_START, service="x", title="Office printer",
        symptoms=["paper jam"], steps=["Restart the printer."],
    )
    runner, store, _ = make(runbooks=[unrelated])
    state = runner.run(simulate(store))
    assert assert_trace_pairs(runner, store, state.id).count("search_runbooks") == 2

    runner, store, _ = make("u.db", max_tool_calls=1)
    state = runner.run(simulate(store))
    assert assert_trace_pairs(runner, store, state.id)[-1] == "search_runbooks"  # the refused call
    assert runner.get(state.id).tool_calls[-1].outcome == "error"


def test_trace_order_survives_a_clock_that_does_not_move(make, monkeypatch):
    """Older Windows Pythons tick every ~15 ms, so several audit rows can share a timestamp."""

    class Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return DEFAULT_START

    monkeypatch.setattr("sentinelops.agent.tools.datetime", Frozen)
    runner, store, _ = make()
    state = runner.run(simulate(store))
    logged = [t.action for t in store.list(AuditTrace, state.correlation_id, 10_000)]
    assert logged == [
        "triage_started", "node:ingest", "tool:detect_anomalies", "node:retrieve",
        "tool:search_runbooks", "node:check", "node:hypothesize", "status:pending_approval",
    ]
    runner.decide(state.id, choose(state))
    runner.resume(state.id)
    assert len(assert_trace_pairs(runner, store, state.id)) == 4


def test_trace_pairs_are_kept_apart_between_runs(make):
    runner, store, _ = make()
    target = simulate(store)
    first = runner.run(target)
    runner.decide(first.id, choose(first, "rejected"))
    second = runner.run(target)
    for state in (first, second):
        assert len(assert_trace_pairs(runner, store, state.id)) == 2


# --- reasoners ---


class Fixed:
    name = "claude"

    def __init__(self, **changes):
        self.changes = changes

    def propose(self, evidence):
        if "raise_" in self.changes:
            raise self.changes["raise_"]
        return RuleReasoner().propose(evidence).model_copy(update=self.changes)


@pytest.mark.parametrize(
    "changes",
    [
        {"raise_": TimeoutError()},
        {"runbook_id": "rb-made-up"},
        {"actions": [ActionName.RESTART_SERVICE]},  # not in the cascade runbook
        {"actions": [ActionName.MARK_MITIGATED]},
        {"confidence": 7.0},
        {"root_cause": "  "},
    ],
)
def test_bad_provider_output_falls_back_to_rules(make, changes):
    runner, store, _ = make(reasoner=Fixed(**changes))
    state = runner.run(simulate(store))
    assert state.status == RunStatus.PENDING_APPROVAL and state.finding.reasoner == "rules"
    assert "reasoner_fallback" in [t.action for t in store.list(AuditTrace, state.correlation_id)]


def test_good_provider_output_is_used(make):
    runner, store, _ = make(reasoner=Fixed(root_cause="upstream is down"))
    state = runner.run(simulate(store))
    assert (state.finding.reasoner, state.finding.root_cause) == ("claude", "upstream is down")


@pytest.mark.parametrize("stop_reason", ["end_turn", "refusal"])
def test_claude_reasoner_through_the_real_sdk_offline(make, stop_reason):
    anthropic = pytest.importorskip("anthropic")
    httpx2 = pytest.importorskip("httpx2")
    sent = {}

    def handler(request):
        sent["body"] = json.loads(request.content)
        answer = Proposal(
            root_cause="gateway timeouts", confidence=0.8,
            runbook_id="rb-upstream-cascade", actions=[ActionName.OPEN_CIRCUIT_BREAKER],
        )
        return httpx2.Response(200, json={
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
            "content": [{"type": "text", "text": answer.model_dump_json()}],
            "stop_reason": stop_reason, "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        })

    client = anthropic.Anthropic(
        api_key="test", max_retries=0,
        http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    runner, store, _ = make(reasoner=ClaudeReasoner(client_factory=lambda: client))
    state = runner.run(simulate(store))
    assert state.finding.reasoner == ("claude" if stop_reason == "end_turn" else "rules")
    body = sent["body"]
    assert body["fallbacks"] == "default" and body["output_config"]["effort"] == "medium"
    assert "format" in body["output_config"] and "tools" not in body
    prompt = body["messages"][0]["content"]
    assert "Upstream timeout" in prompt and '"scenario"' not in prompt


def test_default_path_never_imports_the_sdk():
    code = "import sys, sentinelops.api; assert 'anthropic' not in sys.modules"
    subprocess.check_call([sys.executable, "-c", code])


# --- HTTP ---


def test_api_human_in_the_loop_flow(tmp_path):
    app = create_app(Settings(_env_file=None, db_path=str(tmp_path / "api.db"), reasoner="rules"))
    with TestClient(app) as client:
        incident = client.post("/simulate/memory_leak?seed=5").json()
        created = client.post(f"/incidents/{incident['id']}/triage")
        assert created.status_code == 201
        run = created.json()
        assert run["status"] == "pending_approval"
        base = f"/triage/{run['id']}"
        body = {"decision": "approved", "approver": "priya", "plan_hash": "0" * 64}
        assert client.post(f"{base}/resume").status_code == 409
        assert client.post(f"{base}/decision", json=body).status_code == 409
        body["plan_hash"] = run["approval"]["plan_hash"]
        assert client.post(f"{base}/decision", json=body | {"approver": "agent"}).status_code == 403
        assert client.post(f"{base}/decision", json=body | {"decision": "maybe"}).status_code == 422
        assert client.post(f"{base}/decision", json=body).json()["status"] == "approved"
        assert client.get(f"/incidents/{incident['id']}").json()["status"] == "open"
        assert client.post(f"{base}/resume").json()["status"] == "executed"
        assert client.post(f"{base}/resume").status_code == 409
        assert client.get(f"/incidents/{incident['id']}").json()["status"] == "mitigated"
        assert client.get(base).json()["approval"]["status"] == "executed"
        assert len(client.get("/triage").json()) == 1
        assert client.get("/triage/tri-nope").status_code == 404
        assert client.post("/incidents/nope/triage").status_code == 404
        actions = [
            a["action"]
            for a in client.get("/audit", params={"correlation_id": run["correlation_id"]}).json()
        ]
        assert {"triage_started", "decision", "execution_claimed", "action_started"} <= set(actions)
