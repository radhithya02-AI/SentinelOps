"""HTTP API. On localhost there is one implicit user. A hosted server (allowed_hosts set) needs a
sign-in, and each account gets its own database file. Approver names are self-reported."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from threading import Lock
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .agent import ClaudeReasoner, Conflict, NotFound, PermissionDenied, TriageRunner
from .agent.graph import MAX_STEPS, MIN_SUSTAINED, OPEN_RUNS
from .agent.tools import MAX_TOOL_CALLS
from .auth import Accounts, Credentials, Taken
from .config import Settings
from .evaluation import PROFILES, evaluate, evaluate_triage, training_runs
from .ml import Ensemble
from .schemas import (
    ApprovalDecision,
    AuditTrace,
    Incident,
    IncidentStatus,
    LogRecord,
    MetricSample,
    Runbook,
    Scenario,
    TriageState,
    TriageTarget,
)
from .simulator import generate
from .simulator.decoys import runbook_library
from .simulator.scenarios import SCENARIOS
from .storage import SQLiteStore, Store

Limit = Annotated[int, Query(ge=1, le=10_000)]
TraceHeader = Annotated[str | None, Header(pattern=r"^[0-9a-f]{32}$")]
Profile = Literal["clean", "hard"]
NO_LABELS = {"ground_truth"}  # only /reveal returns it
WEB = Path(__file__).parent / "web"


class Workspace:
    """One person's database and the runners wired to it."""

    def __init__(self, store: Store, runners: dict[str, TriageRunner]):
        self.store, self.runners = store, runners

    @property
    def runner(self) -> TriageRunner:
        return self.runners["clean"]  # decide() and resume() use no detector, so any runner serves them


def bearer(authorization: str | None) -> str | None:
    scheme, _, token = (authorization or "").partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


def get_workspace(request: Request, authorization: Annotated[str | None, Header()] = None) -> Workspace:
    state = request.app.state
    if state.accounts is None:  # local: one implicit user, the same database as before accounts
        return state.workspace_for("local")
    token = bearer(authorization)
    found = state.accounts.user_for(token) if token else None
    if found is None:
        raise HTTPException(401, "sign in to continue", headers={"WWW-Authenticate": "Bearer"})
    return state.workspace_for(found[0])


WorkspaceDep = Annotated[Workspace, Depends(get_workspace)]


def get_store(workspace: WorkspaceDep) -> Store:
    return workspace.store


StoreDep = Annotated[Store, Depends(get_store)]


def build_runner(
    store: Store, settings: Settings, profile: Profile = "clean", detector: Ensemble | None = None
) -> TriageRunner:
    """Wire the agent to the store. Detectors are fitted on that profile's healthy telemetry,
    unless a fitted one is passed in."""

    def mitigate(incident_id: str) -> None:
        incident = store.get(Incident, incident_id)
        if incident is None:
            raise ValueError("incident not found")
        store.put([incident.model_copy(update={"status": IncidentStatus.MITIGATED})])

    library = runbook_library()
    store.put(library)
    reasoner = ClaudeReasoner(settings.llm_model) if settings.reasoner == "claude" else None
    detector = detector or Ensemble().fit(training_runs(profile))
    return TriageRunner(store, detector, library, mitigate, reasoner)


def listed(value: str) -> list[str]:
    return [item.strip().rstrip("/") for item in value.split(",") if item.strip()]


def find_incident(store: Store, incident_id: str) -> Incident:
    found = store.get(Incident, incident_id)
    if found is None:
        raise HTTPException(404, "incident not found")
    return found


def profile_of(store: Store, incident: Incident) -> Profile:
    """Which baseline matches this incident's telemetry, as recorded when it was simulated."""
    for trace in store.list(AuditTrace, incident.correlation_id, 10_000):
        if trace.action == "simulate" and trace.target == incident.id:
            return trace.details.get("profile", "clean")
    return "clean"


def deleted_id(incident_id: str) -> str:
    return f"del-{incident_id}"


def runs_for(store: Store, incident: Incident) -> list[TriageState]:
    runs = store.list(TriageState, incident.correlation_id, 10_000)
    return [r for r in runs if r.incident_id == incident.id]


@cache  # deterministic, so one computation per seed count
def scorecard(seed_count: int) -> dict:
    seeds = range(100, 100 + seed_count)
    profiles = {}
    for name in PROFILES:
        result = evaluate(name, seeds)
        result["by_scenario"] = [
            {"scenario": s, "detector": d, "recall": recall, "mean_ttd_s": ttd}
            for (s, d), (recall, ttd) in result["by_scenario"].items()
        ]
        result["triage"] = evaluate_triage(name, seeds)
        profiles[name] = result
    return {
        "seeds": [seeds.start, seeds.stop],
        "profiles": profiles,
        "mismatched_baseline": evaluate_triage("hard", seeds, baseline="clean"),
    }


def guardrails(store: Store, settings: Settings, login: bool = False) -> list[dict]:
    """Invariants checked against the audit log, then the configured limits."""
    limit = 10_000
    traces = store.list(AuditTrace, limit=limit)
    approved = {
        t.details["run_id"] for t in traces
        if t.action == "decision" and t.details.get("decision") == "approved"
    }
    started = [t for t in traces if t.action == "action_started"]
    unapproved = sum(t.details["run_id"] not in approved for t in started)
    claims = [t.target for t in traces if t.action == "execution_claimed"]
    repeats = len(claims) - len(set(claims))

    def check(name: str, ok: bool, detail: str) -> dict:
        # A truncated log proves nothing, so do not report it as passing.
        status = "fail" if not ok else "unknown" if len(traces) >= limit else "ok"
        return {"name": name, "status": status, "detail": detail}

    return [
        check("Every write had an approval", not unapproved,
              f"{len(started)} actions, {unapproved} without approval"),
        check("One remediation per incident", not repeats,
              f"{len(claims)} remediations, {repeats} repeated"),
        {"name": "Actions", "status": "info", "detail": f"simulated ({settings.mode} mode)"},
        {"name": "Reasoner", "status": "info", "detail": settings.reasoner},
        {"name": "Loop limits", "status": "info",
         "detail": f"{MAX_STEPS} steps, {MAX_TOOL_CALLS} tool calls"},
        {"name": "Blip filter", "status": "info",
         "detail": f"anomalies under {MIN_SUSTAINED.seconds + 15} s escalate"},
        {"name": "Authentication", "status": "info",
         "detail": "sign-in required: each account has its own private data, approver names are self-reported"}
        if login else
        {"name": "Authentication", "status": "warn",
         "detail": "none: approver names are self-reported, keep on localhost"},
    ]


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        home = Path(settings.db_path).parent  # accounts and per-user databases live beside it
        detectors = {name: Ensemble().fit(training_runs(name)) for name in PROFILES}
        workspaces: dict[str, Workspace] = {}
        lock = Lock()

        def workspace_for(key: str) -> Workspace:
            # shortcut: kept for the life of the process, which is fine for a demo; evict when accounts grow.
            with lock:
                if key not in workspaces:
                    # The key is a server-made id, never a name, so it cannot point outside `users/`.
                    path = settings.db_path if key == "local" else home / "users" / f"{key}.db"
                    store = SQLiteStore(path)
                    runners = {n: build_runner(store, settings, n, detectors[n]) for n in PROFILES}
                    workspaces[key] = Workspace(store, runners)
                return workspaces[key]

        app.state.detectors = detectors
        app.state.workspace_for = workspace_for
        app.state.accounts = Accounts(home / "accounts.db") if settings.login_required else None
        if app.state.accounts is None:
            workspace_for("local")  # a bad database path fails at startup, not on the first request
        yield

    app = FastAPI(title="SentinelOps", version="0.1.0", lifespan=lifespan)
    # Without auth, refusing other Host names is what stops DNS rebinding.
    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=["localhost", "127.0.0.1", "testserver", *listed(settings.allowed_hosts)],
    )

    @app.middleware("http")
    async def content_policy(request: Request, call_next):
        response = await call_next(request)
        if not request.url.path.startswith(("/docs", "/redoc")):  # those load from a CDN
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; frame-ancestors 'none'"
            )
        return response

    # Added last, so it wraps the others and their refusals stay readable to the console.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=listed(settings.cors_origins),
        allow_methods=["GET", "POST", "DELETE"],
        # Sessions are bearer tokens in a header, not cookies, so no credentials mode is needed
        # and a cross-origin console works without SameSite settings.
        allow_headers=["Authorization", "Content-Type", "X-Trace-Id"],
    )

    for error, code in ((NotFound, 404), (Conflict, 409), (PermissionDenied, 403)):
        app.add_exception_handler(
            error, lambda _, exc, code=code: JSONResponse({"detail": str(exc)}, status_code=code)
        )

    @app.get("/health")
    def health():
        return {"status": "ok", "mode": settings.mode}

    def record(store: Store, correlation_id: str, action: str, target: str, trace_id: str | None = None,
               record_id: str | None = None) -> None:
        store.append_audit(
            AuditTrace(
                id=record_id or f"aud-{uuid4().hex}", ts=datetime.now(UTC), correlation_id=correlation_id,
                trace_id=trace_id or uuid4().hex, actor="api", action=action, target=target,
            )
        )

    def accounts_of(request: Request) -> Accounts:
        if request.app.state.accounts is None:
            raise HTTPException(404, "sign-in is off on this server")
        return request.app.state.accounts

    def sign_in(request: Request, user_id: str, username: str, action: str, trace_id: str | None) -> dict:
        record(request.app.state.workspace_for(user_id).store, "account", action, user_id, trace_id)
        return {"token": request.app.state.accounts.open_session(user_id), "username": username}

    @app.get("/auth/session")
    def auth_session(request: Request, authorization: Annotated[str | None, Header()] = None):
        accounts, token = request.app.state.accounts, bearer(authorization)
        found = accounts.user_for(token) if accounts and token else None
        return {"required": accounts is not None, "username": found[1] if found else None}

    @app.post("/auth/signup", status_code=201)
    def signup(credentials: Credentials, request: Request, x_trace_id: TraceHeader = None):
        try:
            user_id = accounts_of(request).create(credentials)
        except Taken as e:
            raise Conflict(str(e)) from None
        return sign_in(request, user_id, credentials.username, "account_created", x_trace_id)

    @app.post("/auth/signin")
    def signin(credentials: Credentials, request: Request, x_trace_id: TraceHeader = None):
        found = accounts_of(request).check(credentials)
        if found is None:
            raise HTTPException(401, "wrong username or password")
        return sign_in(request, *found, "signed_in", x_trace_id)

    @app.post("/auth/signout", status_code=204)
    def signout(request: Request, authorization: Annotated[str | None, Header()] = None) -> Response:
        accounts, token = accounts_of(request), bearer(authorization)
        found = accounts.user_for(token) if token else None
        if token and found:
            record(request.app.state.workspace_for(found[0]).store, "account", "signed_out", found[0])
            accounts.close_session(token)
        return Response(status_code=204)

    @app.get("/scenarios")
    def scenarios():
        return {
            "scenarios": [{"id": s.value, "service": SCENARIOS[s].service} for s in Scenario],
            "profiles": list(PROFILES),
        }

    @app.post("/simulate/{scenario}", status_code=201, response_model_exclude=NO_LABELS)
    def simulate(
        scenario: Scenario,
        store: StoreDep,
        seed: int | None = None,
        profile: Profile = "clean",
        x_trace_id: TraceHeader = None,
    ) -> Incident:
        seed = settings.seed if seed is None else seed
        fault_args = PROFILES[profile][0]
        bundle = generate(scenario, seed, tag="" if profile == "clean" else profile, **fault_args)
        existing = store.get(Incident, bundle.incident.id)
        if existing:  # writing it again would reopen a mitigated incident
            return existing
        if store.get(AuditTrace, deleted_id(bundle.incident.id)):
            # Its audit trail is permanent, so a second life under the same id would inherit the first's.
            raise Conflict("that scenario, telemetry and seed were deleted: pick another seed")
        store.put(bundle.records())
        store.append_audit(
            AuditTrace(
                id=f"aud-{uuid4().hex}",
                ts=datetime.now(UTC),
                correlation_id=bundle.incident.correlation_id,
                trace_id=x_trace_id or uuid4().hex,
                actor="api",
                action="simulate",
                target=bundle.incident.id,
                details={"seed": seed, "profile": profile},  # no scenario: it is the answer
            )
        )
        return bundle.incident

    @app.get("/incidents", response_model_exclude={"__all__": NO_LABELS})
    def incidents(store: StoreDep, correlation_id: str | None = None, limit: Limit = 1000) -> list[Incident]:
        return store.list(Incident, correlation_id, limit)

    @app.get("/incidents/{incident_id}", response_model_exclude=NO_LABELS)
    def incident(incident_id: str, store: StoreDep) -> Incident:
        return find_incident(store, incident_id)

    @app.delete("/incidents/{incident_id}", status_code=204)
    def delete_incident(incident_id: str, store: StoreDep, x_trace_id: TraceHeader = None) -> Response:
        found = find_incident(store, incident_id)
        with TriageRunner._lock:  # a triage run may be starting for it
            if any(r.status in OPEN_RUNS for r in runs_for(store, found)):
                raise Conflict("a triage run for this incident is still open: decide on it first")
            # The record of what was done stays, and marks the id as spent. Audit rows are never deleted.
            record(store, found.correlation_id, "incident_deleted", found.id, x_trace_id,
                   record_id=deleted_id(found.id))
            store.purge(found.correlation_id)
        return Response(status_code=204)

    @app.get("/incidents/{incident_id}/anomalies")
    def anomalies(incident_id: str, request: Request, store: StoreDep):
        found = find_incident(store, incident_id)
        profile = profile_of(store, found)
        detector = request.app.state.detectors[profile]
        metrics = store.list(MetricSample, found.correlation_id, 10_000)
        logs = store.list(LogRecord, found.correlation_id, 10_000)
        if not metrics:
            raise HTTPException(404, "no telemetry for this incident")
        scores = detector.score(metrics, logs)
        return {
            "profile": profile,
            # "Z" like every model field: the console compares these as text.
            "times": [t.isoformat().replace("+00:00", "Z") for t in scores.features.times],
            "scores": [round(float(v), 4) for v in scores.score],  # 1.0 is the threshold
            "windows": detector.detect(metrics, logs),
        }

    @app.get("/incidents/{incident_id}/reveal")
    def reveal(incident_id: str, store: StoreDep):
        """The simulator's answer, for scoring a finished triage. Never read by the agent."""
        found = find_incident(store, incident_id)
        runs = runs_for(store, found)
        if not runs or any(r.status in OPEN_RUNS for r in runs):
            raise HTTPException(409, "finish triage (including the decision) before revealing")
        truth = found.ground_truth
        if truth is None:
            raise HTTPException(404, "no ground truth for this incident")
        return {
            "ground_truth": truth,
            "runs": [
                {
                    "id": r.id,
                    "status": r.status,
                    "runbook_correct": bool(r.finding) and r.finding.runbook_id == truth.runbook_id,
                }
                for r in runs
            ],
        }

    @app.get("/metrics")
    def metrics(store: StoreDep, correlation_id: str | None = None, limit: Limit = 1000) -> list[MetricSample]:
        return store.list(MetricSample, correlation_id, limit)

    @app.get("/logs")
    def logs(store: StoreDep, correlation_id: str | None = None, limit: Limit = 1000) -> list[LogRecord]:
        return store.list(LogRecord, correlation_id, limit)

    @app.get("/runbooks")
    def runbooks(store: StoreDep, limit: Limit = 1000) -> list[Runbook]:
        return store.list(Runbook, limit=limit)

    @app.get("/audit")
    def audit(store: StoreDep, correlation_id: str | None = None, limit: Limit = 1000) -> list[AuditTrace]:
        return store.list(AuditTrace, correlation_id, limit)

    @app.post("/incidents/{incident_id}/triage", status_code=201)
    def start_triage(incident_id: str, workspace: WorkspaceDep, x_trace_id: TraceHeader = None) -> TriageState:
        found = find_incident(workspace.store, incident_id)
        # Only these three fields reach the agent. The runner refuses repeats (409).
        target = TriageTarget(
            incident_id=found.id, correlation_id=found.correlation_id, service=found.service
        )
        return workspace.runners[profile_of(workspace.store, found)].run(target, x_trace_id)

    @app.get("/triage")
    def triage_runs(store: StoreDep, correlation_id: str | None = None, limit: Limit = 1000) -> list[TriageState]:
        return store.list(TriageState, correlation_id, limit)

    @app.get("/triage/{run_id}")
    def triage_run(run_id: str, workspace: WorkspaceDep) -> TriageState:
        return workspace.runner.get(run_id)

    @app.post("/triage/{run_id}/decision")
    def decide(run_id: str, decision: ApprovalDecision, workspace: WorkspaceDep) -> TriageState:
        return workspace.runner.decide(run_id, decision)

    @app.post("/triage/{run_id}/resume")
    def resume(run_id: str, workspace: WorkspaceDep) -> TriageState:
        return workspace.runner.resume(run_id)

    @app.get("/evaluation")
    def evaluation(_: WorkspaceDep, seeds: Annotated[int, Query(ge=1, le=20)] = 5):
        # Computed from the simulator's fixed seeds and stored nowhere, so it holds no one's data;
        # it needs a sign-in so that strangers cannot spend the server's time.
        return scorecard(seeds)

    @app.get("/guardrails")
    def guardrail_status(store: StoreDep):
        return guardrails(store, settings, settings.login_required)

    # Last, so that it only catches paths no route claimed.
    app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
    return app
