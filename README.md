<p align="center">
  <img src="docs/media/hero.svg" alt="SentinelOps: an anomaly score crosses its threshold, then waits for a person to approve" width="100%">
</p>

<p align="center">
  <b>Incident triage that investigates on its own and changes nothing on its own.</b><br>
  It scores the telemetry, cites runbooks, proposes a fix and stops until a named person approves that exact plan.<br>
  Runs on your machine with <b>zero paid API keys</b>. Telemetry and remediation are <b>simulated</b>.
</p>

<p align="center">
  <a href="https://sentinelops-plum.vercel.app"><b>▶ Live demo: sentinelops-plum.vercel.app</b></a><br>
  <sub>Sign up with any username and password, and enter nothing private. The free server sleeps when idle, so the first visit can take about a minute, and data resets.</sub>
</p>

<p align="center">
  <a href="https://github.com/radhithya02-AI/SentinelOps/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/radhithya02-AI/SentinelOps/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/radhithya02-AI/SentinelOps/actions/workflows/frontend.yml"><img alt="Frontend" src="https://github.com/radhithya02-AI/SentinelOps/actions/workflows/frontend.yml/badge.svg"></a>
  <img alt="Backend tests" src="https://img.shields.io/badge/pytest-85%20passing-1e47b8?labelColor=201d18">
  <img alt="Frontend tests" src="https://img.shields.io/badge/frontend%20tests-15%20unit%20·%209%20integration%20·%209%20E2E-1e47b8?labelColor=201d18">
  <img alt="Paid API keys" src="https://img.shields.io/badge/paid%20API%20keys-0-16603a?labelColor=201d18">
  <img alt="Stack" src="https://img.shields.io/badge/Python%20·%20FastAPI%20·%20React%20·%20TypeScript-5b2aa6?labelColor=201d18">
</p>

<p align="center">
  <img src="docs/media/demo.webp" alt="Demo: simulate an upstream cascade, replay the telemetry, run triage, approve the plan by name, read the audit trace and run the evaluation" width="880">
</p>

---

## What it does

| | |
|---|---|
| <img src="docs/media/approval-1280.png" alt="An incident waiting for approval: anomaly chart, root cause, evidence table and the approve and reject buttons" width="420"> | **Triage that stops at you.** Anomaly score against its threshold, a root cause with its confidence, the signals behind it, cited runbooks and a plan with its hash. Approving or rejecting needs your name, and Enter never approves. |
| <img src="docs/media/audit-1280.png" alt="Signals, logs, the proposed plan and the audit trace of one run" width="420"> | **Every step on record.** Signal sparklines, filtered logs and an audit trace that pairs each agent step with its tool call. The log is append-only. |
| <img src="docs/media/scorecard-1280.png" alt="Scorecard: right first action on unseen seeds, healthy runs given a plan, and detector recall by scenario" width="420"> | **A scorecard that shows the failure too.** It runs the offline evaluation on seeds the detectors never saw, including the case that goes wrong: noisy data judged against a clean baseline gets a plan for healthy runs. |
| <img src="docs/media/welcome-1280.png" alt="First-visit overview with the acceptance checkbox" width="420"> | **Acceptance before access.** A first visit explains the loop and needs a ticked box. The **?** button reopens it, and `?reset-onboarding` in the address clears it. |
| <img src="docs/media/tour-1280.png" alt="Step 3 of the five-step environment tour, with a map of the screen" width="420"> | **Five-step tour.** Queue, telemetry and replay, decision, audit and scorecard, each with where it is and when to use it. |

<details>
<summary><b>On a phone</b></summary>
<p>
  <img src="docs/media/console-375.png" alt="An incident on a phone" width="240">
  <img src="docs/media/approval-375.png" alt="The approval gate on a phone, above the taskbar" width="240">
  <img src="docs/media/incidents-375.png" alt="The incident drawer on a phone" width="240">
</p>
</details>

## Architecture

<p align="center"><img src="docs/media/architecture.svg" alt="The React console and the simulator talk to FastAPI; TriageRunner reads through detectors and retrieval, stops at a human approval gate, and only approved plans reach the simulated write tools; steps and writes go to an append-only audit log" width="100%"></p>

| Path | Owns |
| --- | --- |
| `sentinelops/simulator/` | Three seeded, deterministic fault scenarios |
| `sentinelops/ml/` | Isolation Forest + EWMA ensemble, TF-IDF runbook retrieval. Sees metrics, logs and runbook text only |
| `sentinelops/agent/` | `TriageRunner`, tool permissions, approval checks, rules reasoner (Claude is opt-in) |
| `sentinelops/storage.py` | `Store` protocol and SQLite |
| `sentinelops/api.py` | FastAPI, localhost only |
| `frontend/` | The console: React, TypeScript, Vite, Tailwind, Framer Motion, Recharts |
| `sentinelops/web/` | The first console, plain HTML and JS with no build step, kept as a fallback |

The console uses a warm paper and cobalt palette (cobalt for normal telemetry, amber for a breach,
violet for a person's decision), a bottom taskbar on small screens and a scan-bar transition that is
skipped when reduced motion is on.

## Safety guardrails

- **No write without approval.** Writes go through one tool that needs the recorded approval, the
  plan hash and an execution claim. No tool can approve.
- **One remediation per incident.** A repeat triage is refused with HTTP 409.
- **Bounded agent.** At most 8 graph steps and 12 tool calls, no identical repeat call. Anomalies
  shorter than 4 steps escalate without a plan.
- **Append-only audit.** SQLite triggers block update and delete.
- **No label leakage.** The agent gets ids and a service name. The simulator's answer comes from one
  route, after every run is finished.

## Quality gates

| Gate | Result |
| --- | --- |
| Backend (`pytest`) | 85 passing |
| Frontend unit (Vitest, jsdom) | 15 passing |
| Frontend integration (real backend through the Vite proxy) | 9 passing |
| End-to-end (Playwright: first visit to scorecard, three widths, backend loss) | 9 passing |
| Type check and production build | clean |
| CI | [`ci.yml`](.github/workflows/ci.yml): backend on Ubuntu and Windows, Python 3.11 and 3.13. [`frontend.yml`](.github/workflows/frontend.yml): build and all frontend tests on Ubuntu 24.04 |

Detector results on report seeds 100:120 (60 fault runs per profile, ensemble):

| Telemetry | Precision | Recall | F1 | Mean time to detect | Missed | False windows per healthy run |
| --- | --- | --- | --- | --- | --- | --- |
| Clean | 1.000 | 0.975 | 0.987 | 15.0 s | 0 | 0.00 |
| Noisy | 1.000 | 0.945 | 0.972 | 33.2 s | 0 | 0.05 |

These come from a simulator with three scenarios, not from production data.

## Quick start (PowerShell, repo root)

You need Python 3.11+ and Node 22.12+. No API keys.

```powershell
python -m venv .venv
```

```powershell
.venv\Scripts\python -m pip install -e ".[dev]"
```

```powershell
npm --prefix frontend install
```

```powershell
npm --prefix frontend run dev
```

Open http://localhost:5173. That one command starts the backend on port 8000 if it is not already
running. The first start fits the detectors, which takes a few seconds.

Without Node, `.venv\Scripts\python -m sentinelops` serves the first console at
http://127.0.0.1:8000.

On Linux or macOS, use `python3` and `.venv/bin/python`.

Settings are optional `SENTINEL_*` variables; see [.env.example](.env.example). The default reasoner
is `rules`: offline and deterministic. `claude` is opt-in, billed, sends log lines to the API, and
needs `pip install -e ".[llm]"` plus your own credentials.

## Public demo

The console can be hosted on Vercel and the API on a Python host such as Render. The steps, the
settings and what a public demo exposes are in [docs/deploy.md](docs/deploy.md).

1. Deploy the backend from [render.yaml](render.yaml) and copy its public URL.
2. Create a Vercel project with Root Directory `frontend`, set `VITE_API_BASE_URL` to that URL and
   deploy. Redeploy after any change to the variable.
3. Set `SENTINEL_CORS_ORIGINS` on the backend to the Vercel URL, then run the smoke check.

## Tests

```powershell
.venv\Scripts\python -m pip install -e ".[dev,llm]"
```

```powershell
.venv\Scripts\python -m pytest -q
```

```powershell
npm --prefix frontend run test:unit
```

```powershell
npm --prefix frontend run test:integration
```

```powershell
npm --prefix frontend run test:e2e
```

```powershell
npm --prefix frontend run build
```

Frontend tests use throwaway databases, never `data/sentinelops.db`. On Windows the end-to-end tests
use the installed Edge; elsewhere run `npx playwright install chromium` in `frontend/` once.

```powershell
.venv\Scripts\python -m sentinelops.evaluation --seeds 100:120
```

## Before relying on it

- **Accounts only when hosted.** Run locally, the server listens on localhost only and has no login.
  Hosted, visitors sign up and each account gets its own database: incidents, runs and audit trail are
  never shared. Passwords are scrypt-hashed, sessions are opaque bearer tokens that sign-out revokes.
  There is no rate limiting or recovery, so treat it as a demo. Approver names are whatever the
  operator types. Deleting an incident removes its data but keeps its audit trail.
- **Detectors need a matching healthy baseline.** Noisy telemetry judged against a clean baseline
  gets a remediation plan for healthy runs; the Scorecard shows how often.
- **Nothing is real.** Actions touch no infrastructure.

Data is kept in `data/sentinelops.db`. Stop the server and delete that file to start over.

API reference: http://127.0.0.1:8000/docs (loads its page assets from a CDN).
Development notes and invariants: [CLAUDE.md](CLAUDE.md).
