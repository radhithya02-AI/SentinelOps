"""Accounts, per-user isolation and deleting incidents."""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sentinelops.api import create_app
from sentinelops.config import Settings

ORIGIN = "https://console.example"


def settings(tmp_path, **extra):
    return Settings(_env_file=None, db_path=str(tmp_path / "t.db"), reasoner="rules", **extra)


@pytest.fixture(scope="module")
def hosted(tmp_path_factory):
    app = create_app(settings(tmp_path_factory.mktemp("hosted"), allowed_hosts="demo.test", cors_origins=ORIGIN))
    with TestClient(app) as client:
        yield client


@pytest.fixture
def local(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        yield client


def sign_up(client, name, password="correct horse"):
    response = client.post("/auth/signup", json={"username": name, "password": password})
    assert response.status_code == 201, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


def approve(client, headers, run):
    body = {"decision": "approved", "approver": "priya", "plan_hash": run["approval"]["plan_hash"]}
    assert client.post(f"/triage/{run['id']}/decision", json=body, headers=headers).status_code == 200
    return client.post(f"/triage/{run['id']}/resume", headers=headers)


def test_login_is_required_exactly_when_hosted(tmp_path):
    assert not settings(tmp_path).login_required
    assert settings(tmp_path, allowed_hosts="demo.test").login_required
    assert settings(tmp_path, allowed_hosts="demo.test", require_login=False).login_required is False
    assert settings(tmp_path, require_login=True).login_required


def test_a_hosted_server_refuses_every_data_route_without_a_token(hosted):
    for method, path in [
        ("post", "/simulate/memory_leak"), ("get", "/incidents"), ("get", "/incidents/x"),
        ("delete", "/incidents/x"), ("post", "/incidents/x/triage"), ("get", "/triage"),
        ("get", "/triage/tri-x"), ("post", "/triage/tri-x/resume"), ("get", "/audit"),
        ("get", "/metrics"), ("get", "/logs"), ("get", "/runbooks"), ("get", "/guardrails"),
        ("get", "/evaluation?seeds=1"), ("get", "/incidents/x/anomalies"), ("get", "/incidents/x/reveal"),
    ]:
        response = getattr(hosted, method)(path)
        assert response.status_code == 401, path
        assert response.headers["www-authenticate"] == "Bearer"
    assert hosted.post("/triage/tri-x/decision", json={}).status_code in (401, 422)
    assert hosted.get("/incidents", headers={"Authorization": "Bearer not-a-token"}).status_code == 401
    assert hosted.get("/health").json() == {"status": "ok", "mode": "mock"}
    assert hosted.get("/auth/session").json() == {"required": True, "username": None}


def test_sign_up_and_sign_in(hosted):
    for bad in [{"username": "ab", "password": "long enough"}, {"username": "has space", "password": "long enough"},
                {"username": "valid_name", "password": "short"}, {"username": "../evil", "password": "long enough"},
                {"username": "valid_name", "password": "long enough", "role": "admin"}]:
        assert hosted.post("/auth/signup", json=bad).status_code == 422, bad
    headers = sign_up(hosted, "Priya.N")
    assert hosted.get("/auth/session", headers=headers).json() == {"required": True, "username": "Priya.N"}
    # Names are unique whatever their case.
    assert hosted.post("/auth/signup", json={"username": "priya.n", "password": "another pass"}).status_code == 409
    ok = hosted.post("/auth/signin", json={"username": "priya.n", "password": "correct horse"})
    assert ok.status_code == 200 and ok.json()["username"] == "Priya.N"
    wrong = hosted.post("/auth/signin", json={"username": "Priya.N", "password": "wrong password"})
    unknown = hosted.post("/auth/signin", json={"username": "nobody.here", "password": "wrong password"})
    assert wrong.status_code == unknown.status_code == 401 and wrong.json() == unknown.json()


def test_passwords_and_tokens_are_not_stored_in_the_clear(hosted):
    token = sign_up(hosted, "hash.check", "plain-text-canary")["Authorization"].split()[1]
    with closing(sqlite3.connect(hosted.app.state.accounts.path)) as db:
        dump = repr(db.execute("SELECT * FROM users").fetchall() + db.execute("SELECT * FROM sessions").fetchall())
    assert "plain-text-canary" not in dump and token not in dump


def test_each_account_sees_only_its_own_data(hosted):
    a, b = sign_up(hosted, "alice.iso"), sign_up(hosted, "bob.iso")
    mine = hosted.post("/simulate/memory_leak?seed=5", headers=a).json()
    run = hosted.post(f"/incidents/{mine['id']}/triage", headers=a).json()
    cid = mine["correlation_id"]

    assert [i["id"] for i in hosted.get("/incidents", headers=a).json()] == [mine["id"]]
    assert hosted.get("/incidents", headers=b).json() == []
    for path in (f"/incidents/{mine['id']}", f"/incidents/{mine['id']}/anomalies", f"/incidents/{mine['id']}/reveal",
                 f"/triage/{run['id']}"):
        assert hosted.get(path, headers=b).status_code == 404, path
    for path in (f"/metrics?correlation_id={cid}", f"/logs?correlation_id={cid}", f"/audit?correlation_id={cid}",
                 f"/triage?correlation_id={cid}"):
        assert hosted.get(path, headers=b).json() == [], path
    assert hosted.post(f"/incidents/{mine['id']}/triage", headers=b).status_code == 404
    assert hosted.delete(f"/incidents/{mine['id']}", headers=b).status_code == 404
    body = {"decision": "approved", "approver": "mallory", "plan_hash": run["approval"]["plan_hash"]}
    assert hosted.post(f"/triage/{run['id']}/decision", json=body, headers=b).status_code == 404
    assert hosted.post(f"/triage/{run['id']}/resume", headers=b).status_code == 404

    # The same scenario and seed gives the same ids, so a shared store would have handed Bob Alice's incident.
    theirs = hosted.post("/simulate/memory_leak?seed=5", headers=b)
    assert theirs.status_code == 201 and theirs.json()["id"] == mine["id"]
    assert [t["action"] for t in hosted.get("/audit", params={"correlation_id": cid}, headers=b).json()] == ["simulate"]
    # Both finish their own remediation: one claim per incident per person.
    other = hosted.post(f"/incidents/{mine['id']}/triage", headers=b).json()
    assert approve(hosted, b, other).json()["status"] == "executed"
    assert hosted.get(f"/incidents/{mine['id']}", headers=a).json()["status"] == "open"
    assert approve(hosted, a, run).json()["status"] == "executed"


def test_sign_out_revokes_the_token(hosted):
    headers = sign_up(hosted, "carol.out")
    assert hosted.get("/incidents", headers=headers).status_code == 200
    assert hosted.post("/auth/signout", headers=headers).status_code == 204
    assert hosted.get("/incidents", headers=headers).status_code == 401
    assert hosted.post("/auth/signout", headers=headers).status_code == 204  # idempotent
    again = hosted.post("/auth/signin", json={"username": "carol.out", "password": "correct horse"})
    assert again.status_code == 200
    trail = hosted.get("/audit", headers={"Authorization": f"Bearer {again.json()['token']}"}).json()
    assert [t["action"] for t in trail] == ["account_created", "signed_out", "signed_in"]


def test_each_account_has_its_own_database_file_named_by_a_server_made_id(hosted):
    sign_up(hosted, "dave.file")
    files = {p.name for p in Path(hosted.app.state.accounts.path).parent.glob("users/*.db")}
    assert files and all(name.startswith("u-") for name in files)


def test_cors_preflight_allows_the_console_to_send_a_token_and_delete(hosted):
    asked = {"Origin": ORIGIN, "Access-Control-Request-Method": "DELETE",
             "Access-Control-Request-Headers": "authorization,content-type"}
    response = hosted.options("/incidents/x", headers=asked)
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert "DELETE" in response.headers["access-control-allow-methods"]
    assert "authorization" in response.headers["access-control-allow-headers"].lower()
    assert "access-control-allow-credentials" not in response.headers
    stranger = hosted.options("/incidents/x", headers=asked | {"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in stranger.headers


def test_local_mode_has_no_sign_in(local):
    assert local.get("/auth/session").json() == {"required": False, "username": None}
    assert local.post("/auth/signup", json={"username": "someone", "password": "long enough"}).status_code == 404
    assert local.get("/incidents").status_code == 200
    guard = next(g for g in local.get("/guardrails").json() if g["name"] == "Authentication")
    assert guard["status"] == "warn"


def test_delete_an_incident(local):
    incident = local.post("/simulate/memory_leak?seed=9").json()
    cid, iid = incident["correlation_id"], incident["id"]
    run = local.post(f"/incidents/{iid}/triage").json()
    # An open run must be decided first.
    assert local.delete(f"/incidents/{iid}").status_code == 409
    body = {"decision": "rejected", "approver": "sam", "plan_hash": run["approval"]["plan_hash"]}
    assert local.post(f"/triage/{run['id']}/decision", json=body).status_code == 200

    assert local.delete(f"/incidents/{iid}", headers={"X-Trace-Id": "c" * 32}).status_code == 204
    assert local.get(f"/incidents/{iid}").status_code == 404
    assert local.get("/incidents").json() == []
    for path in ("/metrics", "/logs", "/triage"):
        assert local.get(path, params={"correlation_id": cid}).json() == []
    assert local.get(f"/triage/{run['id']}").status_code == 404
    assert local.delete(f"/incidents/{iid}").status_code == 404

    # What was done stays on the record, and the deletion joins it.
    actions = [t["action"] for t in local.get("/audit", params={"correlation_id": cid}).json()]
    assert actions[0] == "simulate" and "triage_started" in actions and actions[-1] == "incident_deleted"
    # The same id cannot be reused, which would graft the old trail onto a new incident.
    again = local.post("/simulate/memory_leak?seed=9")
    assert again.status_code == 409 and "pick another seed" in again.json()["detail"]
    assert local.post("/simulate/memory_leak?seed=10").status_code == 201


def test_deleting_one_incident_leaves_the_others(local):
    keep = local.post("/simulate/memory_leak?seed=1").json()
    gone = local.post("/simulate/upstream_cascade?seed=1").json()
    assert local.delete(f"/incidents/{gone['id']}").status_code == 204
    assert [i["id"] for i in local.get("/incidents").json()] == [keep["id"]]
    assert local.get("/metrics", params={"correlation_id": keep["correlation_id"]}).json()
    assert local.get("/guardrails").status_code == 200
