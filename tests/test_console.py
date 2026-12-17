"""Phase 4: the console's API, and a smoke test against a real server process."""

import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import sentinelops
from sentinelops.api import create_app
from sentinelops.config import Settings

WEB = Path(sentinelops.__file__).parent / "web"


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    path = tmp_path_factory.mktemp("console") / "c.db"
    app = create_app(Settings(_env_file=None, db_path=str(path), reasoner="rules"))
    with TestClient(app) as c:
        yield c


def simulate(client, scenario, seed, profile="clean"):
    response = client.post(f"/simulate/{scenario}?seed={seed}&profile={profile}")
    assert response.status_code == 201
    return response.json()


def triage(client, incident):
    return client.post(f"/incidents/{incident['id']}/triage")


def decide(client, run, decision):
    body = {"decision": decision, "approver": "priya", "plan_hash": run["approval"]["plan_hash"]}
    return client.post(f"/triage/{run['id']}/decision", json=body)


def actions(client, incident):
    query = {"correlation_id": incident["correlation_id"], "limit": 10_000}
    return [t["action"] for t in client.get("/audit", params=query).json()]


def test_approve_flow_then_no_second_triage(client):
    incident = simulate(client, "memory_leak", 7)
    reveal = f"/incidents/{incident['id']}/reveal"
    assert client.get(reveal).status_code == 409  # nothing triaged yet

    run = triage(client, incident).json()
    assert run["status"] == "pending_approval"
    assert triage(client, incident).status_code == 409  # one open run at a time
    assert client.get(reveal).status_code == 409  # no peeking before the decision

    assert decide(client, run, "approved").status_code == 200
    assert client.post(f"/triage/{run['id']}/resume").json()["status"] == "executed"
    assert {"simulate", "decision", "execution_claimed", "action_started"} <= set(
        actions(client, incident)
    )
    again = triage(client, incident)
    assert again.status_code == 409 and "mitigated" in again.json()["detail"]
    assert len(client.get("/triage", params={"correlation_id": run["correlation_id"]}).json()) == 1

    # Simulating the same incident again must not reopen it.
    assert simulate(client, "memory_leak", 7)["status"] == "mitigated"

    answer = client.get(reveal).json()
    assert answer["ground_truth"]["scenario"] == "memory_leak"
    assert answer["runs"][0]["runbook_correct"] is True


def test_reject_flow_allows_another_triage(client):
    incident = simulate(client, "upstream_cascade", 7)
    run = triage(client, incident).json()
    assert decide(client, run, "rejected").json()["status"] == "rejected"
    assert client.post(f"/triage/{run['id']}/resume").status_code == 409
    assert "action_started" not in actions(client, incident)
    assert triage(client, incident).status_code == 201


def test_labels_only_leave_through_reveal(client):
    incident = simulate(client, "latency_saturation", 7)
    run = triage(client, incident).json()
    for payload in (
        incident,
        client.get("/incidents").json(),
        client.get(f"/incidents/{incident['id']}").json(),
        client.get(f"/incidents/{incident['id']}/anomalies").json(),
        run,
    ):
        assert "ground_truth" not in json.dumps(payload)
    audit = client.get("/audit", params={"correlation_id": incident["correlation_id"]}).json()
    assert "latency_saturation" not in json.dumps([t["details"] for t in audit])


def test_noisy_profile_is_separate_and_uses_its_own_baseline(client):
    clean = simulate(client, "upstream_cascade", 11)
    noisy = simulate(client, "upstream_cascade", 11, "hard")
    assert clean["correlation_id"] != noisy["correlation_id"]
    scores = client.get(f"/incidents/{noisy['id']}/anomalies").json()
    assert scores["profile"] == "hard" and scores["windows"]
    assert len(scores["times"]) == len(scores["scores"])
    assert {w["start"] for w in scores["windows"]} <= set(scores["times"])
    query = {"correlation_id": noisy["correlation_id"]}
    assert {m["ts"] for m in client.get("/metrics", params=query).json()} == set(scores["times"])
    run = triage(client, noisy).json()
    assert run["plan"]["actions"][0]["tool"] == "open_circuit_breaker"
    assert client.post("/simulate/memory_leak?profile=loud").status_code == 422


def test_scorecard_and_guardrails(client):
    card = client.get("/evaluation?seeds=1").json()
    assert set(card["profiles"]) == {"clean", "hard"}
    for result in card["profiles"].values():
        assert result["triage"]["right_action"] == result["triage"]["fault_runs"] == 3
        assert result["triage"]["healthy_plans"] == 0
    assert client.get("/evaluation?seeds=999").status_code == 422

    checks = {c["name"]: c["status"] for c in client.get("/guardrails").json()}
    assert checks["Every write had an approval"] == "ok"
    assert checks["One remediation per incident"] == "ok"
    assert checks["Authentication"] == "warn"


def test_console_is_served_and_only_to_local_hosts(client):
    page = client.get("/")
    assert page.status_code == 200 and 'id="gate"' in page.text
    assert "default-src 'self'" in page.headers["content-security-policy"]
    for asset in ("app.js", "style.css"):
        assert client.get(f"/{asset}").status_code == 200
    assert client.get("/health", headers={"Host": "evil.example"}).status_code == 400


def test_console_script_matches_the_page_and_the_api(client):
    script = (WEB / "app.js").read_text(encoding="utf-8")
    page = (WEB / "index.html").read_text(encoding="utf-8")
    assert set(re.findall(r'\$\("([\w-]+)"\)', script)) <= set(re.findall(r'id="([\w-]+)"', page))
    assert "innerHTML" not in script  # server text must never be parsed as markup

    routes = [re.sub(r"\{\w+\}", "[^/]+", path) for path in client.app.openapi()["paths"]]
    called = [p.split("?")[0] for p in re.findall(r'api\([`"](/[^`"]*)', script)]
    assert len(called) >= 10
    for path in called:
        concrete = re.sub(r"\$\{[^}]+\}", "x", path)
        assert any(re.fullmatch(route, concrete) for route in routes), path


def test_single_command_server_end_to_end(tmp_path):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = os.environ | {
        "SENTINEL_DB_PATH": str(tmp_path / "e2e.db"),
        "SENTINEL_REASONER": "rules",
    }
    server = subprocess.Popen(
        [sys.executable, "-m", "sentinelops", "--port", str(port)],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )

    def call(path, body=None, method=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
            method=method or ("GET" if body is None else "POST"),
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
            return json.loads(raw) if "json" in response.headers["content-type"] else raw

    try:
        for _ in range(300):
            try:
                call("/health")
                break
            except urllib.error.URLError:
                assert server.poll() is None, "server exited during startup"
                time.sleep(0.2)
        assert b"SentinelOps Console" in call("/")
        incident = call("/simulate/memory_leak?seed=3", method="POST")
        run = call(f"/incidents/{incident['id']}/triage", method="POST")
        assert run["status"] == "pending_approval"
        call(f"/triage/{run['id']}/decision", {
            "decision": "approved", "approver": "priya",
            "plan_hash": run["approval"]["plan_hash"],
        })
        assert call(f"/triage/{run['id']}/resume", method="POST")["status"] == "executed"
        assert call(f"/incidents/{incident['id']}")["status"] == "mitigated"
        audit = call(f"/audit?correlation_id={incident['correlation_id']}")
        assert "action_started" in {t["action"] for t in audit}
    finally:
        server.terminate()
        server.wait(timeout=20)


def test_enter_cannot_submit_the_approval_gate():
    page = (WEB / "index.html").read_text(encoding="utf-8")
    gate = re.search(r'<form id="gate".*?</form>', page, re.S).group()
    buttons = re.findall(r"<button[^>]*>", gate)
    assert len(buttons) == 2 and all('type="button"' in b for b in buttons)


def test_no_inline_styles_the_csp_would_block():
    page = (WEB / "index.html").read_text(encoding="utf-8")
    script = (WEB / "app.js").read_text(encoding="utf-8")
    assert "style=" not in page and "<style" not in page
    assert not re.search(r"\bstyle\s*:|[\"']style[\"']", script)
