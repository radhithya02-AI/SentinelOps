# SentinelOps

Autonomous incident triage and root-cause engine. Done: Phase 1 (foundation, simulator), Phase 2
(anomaly detection, runbook retrieval, offline evaluation), Phase 3 (bounded triage with human
approval), Phase 4 (operator console), Phase 5 (hardening, CI). Actions are simulated: nothing touches real infrastructure.

## Layout
- `sentinelops/schemas.py`: domain contracts
- `sentinelops/storage.py`: `Store` protocol + SQLite
- `sentinelops/api.py`: FastAPI `create_app()`; `__main__.py` starts it on localhost
- `frontend/`: the console (React, TypeScript, Vite, Tailwind); `dev/backend.ts` starts the backend
  from Vite; `tests/` has unit, integration and Playwright end-to-end
- `sentinelops/web/`: first console, fallback (plain HTML/JS/CSS and SVG, no build step, no CDN)
- `sentinelops/config.py`: `SENTINEL_*` settings
- `sentinelops/simulator/`: `scenarios.py` (data), `generator.py` (`generate`, `generate_healthy`,
  `replay`), `decoys.py` (runbooks for unsimulated problems)
- `sentinelops/ml/`: `features.py`, `detectors.py` (Isolation Forest, EWMA, `Ensemble`),
  `retrieval.py` (TF-IDF + signal rerank)
- `sentinelops/evaluation.py`: detector, retrieval and triage metrics; reads labels
- `sentinelops/agent/`: `graph.py` (`TriageRunner`: run, decide, resume), `tools.py` (permissions,
  approval checks), `reasoners.py` (rules; optional Claude)
- `tests/`

## Commands (PowerShell, repo root)
- Setup: `python -m venv .venv; .venv\Scripts\python -m pip install -e ".[dev,llm]"` (installing `llm` costs nothing)
- Test: `.venv\Scripts\python -m pytest -q`
- Run: `npm --prefix frontend run dev` (console at http://localhost:5173, starts the backend)
- Backend only: `.venv\Scripts\python -m sentinelops` (first console at http://127.0.0.1:8000)
- Frontend tests: `npm --prefix frontend run test:unit` (also `test:integration`, `test:e2e`, `build`)
- Simulate: `Invoke-RestMethod -Method Post http://127.0.0.1:8000/simulate/memory_leak`
- Evaluate: `.venv\Scripts\python -m sentinelops.evaluation --seeds 100:120`
- Triage: `POST /incidents/{id}/triage`, `POST /triage/{run}/decision`, `POST /triage/{run}/resume`
- Claude reasoner (optional, billed, sends log lines to the API): `pip install -e ".[llm]"`, sign in
  with `ant auth login` (or set `ANTHROPIC_API_KEY` in the shell; `.env` is not read for it), then
  `SENTINEL_REASONER=claude`. Refusal fallbacks are on. Any failure falls back to the rules.
- Replay to stdout: `.venv\Scripts\python -m sentinelops.simulator upstream_cascade --seed 7`

## Invariants
- The console pairs a run's tool calls with its `tool:*` audit rows by order (tested), so
  `Store.list` returns audit traces with equal timestamps in write order.
- Contracts forbid unknown fields; timestamps are timezone-aware and stored in UTC.
- Every telemetry, incident and audit record carries a `correlation_id` (one per run).
- The simulator is deterministic: no wall clock, `uuid4` or global `random`.
  Default output is pinned by hash in `tests/test_ml.py`; new behaviour goes behind keyword args.
- `sentinelops/ml/` sees only metrics, logs and runbook text: no `Incident`, no labels
  (tested). Rankers ignore `Runbook.id`, `.scenario`, `.service`.
- Detectors are fitted on healthy runs only and are causal. Seeds: train 1000+, dev 0:20,
  report 100:120.
- `Incident.ground_truth` is for evaluation only; the only route returning it is
  `/incidents/{id}/reveal`, after every run is finished. The operator-facing incident title still
  names the fault. The agent gets
  only `TriageTarget` (ids and service): no title, severity or timestamps.
- Writes go only through `ToolBox.write`, which needs the approval, plan hash and execution claim
  in the audit log. The run record alone grants nothing. No tool can approve.
- Detectors are only as good as their baseline: `build_runner` fits on clean mock telemetry. Fed
  noisier healthy data, triage proposed a plan on 60 of 60 healthy runs; refit on matching healthy
  data before pointing it at any other telemetry.
- The API keeps one runner per telemetry profile, chosen from the incident's `simulate` audit row.
- Triage is refused (409) unless the incident is open, no run is pending or approved, and no
  execution was claimed. The guard is in `TriageRunner.run`, under a lock shared by all runners in
  the process; a refusal writes nothing. It reads the incident through `Store.status_of`, so
  `agent/` never loads the record that carries the labels.
- The v1 console in `sentinelops/web/` is locked.
- Approval gate buttons stay `type="button"`: Enter in a text field must never approve (tested).
- Console: server text goes in as text nodes only (no `innerHTML`); the CSP forbids inline script
  and style attributes. Only localhost Host names are accepted unless
  `SENTINEL_ALLOWED_HOSTS` adds more.
- `sentinelops/web/` has no browser test: `tests/test_console.py` drives the API and a real server,
  and checks that the script's ids and paths exist. `frontend/` is covered by Playwright.
- Frontend tests use throwaway databases, never `data/sentinelops.db`.
- Simulator run ids ignore `noise`/`intensity`/`benign_log_rate`: don't mix profiles in one store.
- At most one remediation per incident. A crash or failure mid-execution is not retried.
- Limits: 8 graph steps, 12 tool calls, no identical repeat call, one wider retrieval retry,
  anomalies shorter than 4 steps escalate without a plan.
- Audit traces are append-only (`append_audit`; SQLite triggers block update/delete).
- Every state-changing endpoint writes an audit trace.
- Callers depend on `Store`, not `SQLiteStore`.
- Accounts exist only when hosted (`Settings.login_required`: `SENTINEL_REQUIRE_LOGIN`, else true when
  `SENTINEL_ALLOWED_HOSTS` is set). Locally there is no login and one implicit user on the old db file.
  Each user has their own SQLite file (`users/u-*.db`), because incident ids are deterministic and
  execution claims are keyed by incident id: never share one store between users. Sessions are opaque
  bearer tokens stored as SHA-256 hashes (`sentinelops/auth.py`), so no secret key. `python -m sentinelops`
  binds to localhost only. Public hosting is opt-in, for a throwaway demo (`docs/deploy.md`, `render.yaml`).
- `DELETE /incidents/{id}` goes through `Store.purge`: removes incident, telemetry and runs, never audit
  rows; writes an `incident_deleted` trace; 409 while a run is open; the id cannot be simulated again.
