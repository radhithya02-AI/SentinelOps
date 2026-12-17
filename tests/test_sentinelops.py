import hashlib
import sqlite3
import subprocess
import sys
from contextlib import closing
from datetime import datetime
from statistics import mean

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from sentinelops.api import create_app
from sentinelops.config import Settings
from sentinelops.schemas import (
    AuditTrace,
    Incident,
    LogRecord,
    MetricName,
    MetricSample,
    Runbook,
    Scenario,
)
from sentinelops.simulator import DEFAULT_START, generate, replay
from sentinelops.storage import SQLiteStore

SAMPLE = dict(
    id="met-1", ts=DEFAULT_START, correlation_id="run-1", service="s",
    name=MetricName.ERROR_RATE, value=0.5,
)


@pytest.mark.parametrize(
    "bad",
    [
        {"ts": datetime(2026, 1, 1)},  # naive
        {"value": 1.5},  # ratio out of range
        {"value": -1},
        {"value": float("nan")},
        {"id": "Bad Id"},
        {"surprise": 1},
    ],
)
def test_schema_rejects(bad):
    with pytest.raises(ValidationError):
        MetricSample(**(SAMPLE | bad))


def test_other_contracts_reject():
    b = generate(Scenario.MEMORY_LEAK, 1)
    truth = b.incident.ground_truth
    audit = AuditTrace(
        id="aud-1", ts=DEFAULT_START, correlation_id="run-1", trace_id="a" * 32,
        actor="t", action="a", target="x",
    )
    for valid, bad in (
        (b.incident, {"severity": "sev9"}),
        (truth, {"fault_end": truth.baseline_start}),  # ordering rule
        (b.logs[0], {"trace_id": "xyz"}),
        (b.runbook, {"steps": []}),
        (audit, {"ts": datetime(2026, 1, 1)}),  # naive
    ):
        with pytest.raises(ValidationError):
            type(valid).model_validate(valid.model_dump() | bad)


def test_timestamps_normalise_to_utc():
    m = MetricSample(**(SAMPLE | {"ts": "2026-01-01T05:30:00+05:30"}))
    assert m.ts == DEFAULT_START and m.ts.utcoffset().total_seconds() == 0


@pytest.mark.parametrize("scenario", list(Scenario))
def test_replay_is_reproducible(scenario):
    a, b = generate(scenario, 7), generate(scenario, 7)
    assert a.model_dump_json() == b.model_dump_json()
    assert list(replay(a.metrics, a.logs)) == list(replay(reversed(b.metrics), reversed(b.logs)))
    assert a.model_dump_json() != generate(scenario, 8).model_dump_json()


def test_reproducible_across_processes():
    code = (
        "import hashlib; from sentinelops.simulator import generate;"
        "print(hashlib.sha256(generate('memory_leak', 7).model_dump_json().encode()).hexdigest())"
    )
    other = subprocess.check_output([sys.executable, "-c", code], text=True).strip()
    here = generate(Scenario.MEMORY_LEAK, 7).model_dump_json().encode()
    assert other == hashlib.sha256(here).hexdigest()


@pytest.mark.parametrize(
    "scenario, metric, min_ratio, log_text",
    [
        (Scenario.LATENCY_SATURATION, MetricName.LATENCY_P99_MS, 8, "Thread pool exhausted"),
        (Scenario.UPSTREAM_CASCADE, MetricName.ERROR_RATE, 20, "Upstream timeout"),
        (Scenario.MEMORY_LEAK, MetricName.HEAP_USED_RATIO, 1.5, "Out of memory"),
    ],
)
def test_scenario_signature(scenario, metric, min_ratio, log_text):
    bundle = generate(scenario, 1)
    truth = bundle.incident.ground_truth
    series = [m for m in bundle.metrics if m.name == metric]
    healthy = mean(m.value for m in series if m.ts < truth.fault_start)
    faulty = [m.value for m in series if m.ts >= truth.fault_start]
    assert mean(faulty[-10:]) / healthy > min_ratio
    assert any(log_text in r.message for r in bundle.logs)
    assert all(r.level == "INFO" for r in bundle.logs if r.ts < truth.fault_start)
    assert any(not r.attributes for r in bundle.logs)  # unstructured lines exist
    assert bundle.runbook.id == truth.runbook_id


def test_store_round_trip_and_append_only_audit(tmp_path):
    path = tmp_path / "s.db"
    store = SQLiteStore(path)
    bundle = generate(Scenario.UPSTREAM_CASCADE, 3)
    store.put(bundle.records())
    store.put(bundle.records())  # idempotent
    cid = bundle.incident.correlation_id
    assert store.get(Incident, bundle.incident.id) == bundle.incident
    assert store.get(Runbook, bundle.runbook.id) == bundle.runbook
    assert store.list(MetricSample, cid) == sorted(bundle.metrics, key=lambda r: (r.ts, r.id))
    assert store.list(LogRecord, cid) == sorted(bundle.logs, key=lambda r: (r.ts, r.id))

    trace = AuditTrace(
        id="aud-1", ts=DEFAULT_START, correlation_id=cid, trace_id="a" * 32,
        actor="t", action="a", target="x",
    )
    store.append_audit(trace)
    assert store.list(AuditTrace, cid) == [trace]
    with pytest.raises(sqlite3.IntegrityError):
        store.append_audit(trace)
    with pytest.raises(TypeError):
        store.put([trace])
    with closing(sqlite3.connect(path)) as db, pytest.raises(sqlite3.IntegrityError):
        db.execute("DELETE FROM audit_traces")


def test_api_round_trip(tmp_path):
    app = create_app(Settings(_env_file=None, db_path=str(tmp_path / "api.db"), reasoner="rules"))
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "ok", "mode": "mock"}
        created = client.post("/simulate/memory_leak?seed=5", headers={"X-Trace-Id": "b" * 32})
        assert created.status_code == 201
        incident = Incident.model_validate(created.json())
        query = {"correlation_id": incident.correlation_id}
        assert client.get(f"/incidents/{incident.id}").json() == created.json()
        assert client.get("/incidents").json() == [created.json()]
        expected = generate(Scenario.MEMORY_LEAK, 5)
        metrics = client.get("/metrics", params=query).json()
        assert len(metrics) == len(expected.metrics)
        assert len(client.get("/logs", params=query).json()) == len(expected.logs)
        books = {r["id"] for r in client.get("/runbooks").json()}
        assert expected.runbook.id in books and len(books) == 9
        audit = client.get("/audit", params=query).json()
        assert [(a["action"], a["trace_id"]) for a in audit] == [("simulate", "b" * 32)]

        assert client.get("/incidents/nope").status_code == 404
        assert client.post("/simulate/unknown").status_code == 422
        assert client.get("/metrics?limit=0").status_code == 422
        bad = client.post("/simulate/memory_leak", headers={"X-Trace-Id": "zz"})
        assert bad.status_code == 422
