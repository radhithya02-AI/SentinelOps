"""Seeded generator and replayer. No wall clock, no global randomness."""

import random
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime, timedelta

from ..schemas import (
    RATIO_METRICS,
    Contract,
    GroundTruth,
    Incident,
    LogLevel,
    LogRecord,
    MetricSample,
    Runbook,
    Scenario,
)
from .scenarios import BASELINE, SCENARIOS, ScenarioSpec

DEFAULT_START = datetime(2026, 1, 1, tzinfo=UTC)
STEP = timedelta(seconds=15)
BASELINE_STEPS = 40  # 10 minutes healthy
FAULT_STEPS = 40  # 10 minutes faulty


class Bundle(Contract):
    incident: Incident
    runbook: Runbook
    metrics: list[MetricSample]
    logs: list[LogRecord]

    def records(self) -> list[Contract]:
        return [self.incident, self.runbook, *self.metrics, *self.logs]


def runbook_for(scenario: Scenario) -> Runbook:
    spec = SCENARIOS[scenario]
    return Runbook(
        id=f"rb-{scenario.value.replace('_', '-')}",
        updated_at=DEFAULT_START,
        scenario=scenario,
        service=spec.service,
        title=f"Runbook: {spec.title}",
        symptoms=list(spec.symptoms),
        steps=list(spec.steps),
    )


# Unrelated problems that also occur on healthy systems (only when benign_log_rate > 0).
BENIGN_LOGS = (
    (LogLevel.WARN, ("Transient connection reset, retried", {"attempt": 1})),
    (LogLevel.WARN, ("Slow query took {n} ms", {})),
    (LogLevel.ERROR, ("Client disconnected before response was sent", {"status": 499})),
    (LogLevel.ERROR, ("ERROR failed to refresh feature flags, using cached copy", {})),
)


def _new_id(rng: random.Random, prefix: str) -> str:
    return f"{prefix}-{rng.getrandbits(64):016x}"


def _trace_id(rng: random.Random) -> str:
    return f"{rng.getrandbits(128):032x}"


def _simulate(
    spec: ScenarioSpec,
    rng: random.Random,
    correlation_id: str,
    start: datetime,
    total: int,
    onset: int,  # first faulty step; >= total means healthy throughout
    noise: float,
    intensity: float,
    benign_log_rate: float,
) -> tuple[list[MetricSample], list[LogRecord]]:
    metrics: list[MetricSample] = []
    logs: list[LogRecord] = []

    def log(ts: datetime, level: LogLevel, template: tuple[str, dict]) -> None:
        message, attrs = template
        n = rng.randint(100, 999)
        logs.append(
            LogRecord(
                id=_new_id(rng, "log"),
                ts=ts,
                correlation_id=correlation_id,
                trace_id=_trace_id(rng),
                service=spec.service,
                level=level,
                message=message.replace("{n}", str(n)),
                attributes={k: n if v == "{n}" else v for k, v in attrs.items()},
            )
        )

    for i in range(total):
        ts = start + i * STEP
        progress = max(0, i - onset + 1) / FAULT_STEPS
        ramp = min(1.0, progress if spec.linear else progress * 3)

        for name, base in BASELINE.items():
            level = base + (spec.peaks.get(name, base) - base) * ramp * intensity
            value = max(0.0, level * rng.gauss(1.0, noise))
            if name in RATIO_METRICS:
                value = min(1.0, value)
            metrics.append(
                MetricSample(
                    id=_new_id(rng, "met"),
                    ts=ts,
                    correlation_id=correlation_id,
                    service=spec.service,
                    name=name,
                    value=round(value, 6),
                )
            )

        log(ts, LogLevel.INFO, ("Request completed", {"status": 200, "duration_ms": "{n}"}))
        if benign_log_rate and rng.random() < benign_log_rate:
            log(ts, *rng.choice(BENIGN_LOGS))
        if ramp > 0 and i == total - 1:
            log(ts, LogLevel.FATAL, spec.final)
        elif ramp > 0.5:
            # Cycle rather than sample so every signature line is guaranteed to appear.
            log(ts, LogLevel.ERROR, spec.peak[i % len(spec.peak)])
        elif ramp > 0:
            log(ts, LogLevel.WARN, rng.choice(spec.early))
    return metrics, logs


def generate(
    scenario: Scenario,
    seed: int,
    start: datetime = DEFAULT_START,
    *,
    baseline_steps: int = BASELINE_STEPS,
    noise: float = 0.03,
    intensity: float = 1.0,
    benign_log_rate: float = 0.0,
    tag: str = "",
) -> Bundle:
    """Same arguments always yield an identical bundle.

    Ids ignore the noise arguments: pass `tag` to keep two profiles apart in one store.
    """
    scenario = Scenario(scenario)  # accept the plain string too
    spec = SCENARIOS[scenario]
    start = start.astimezone(UTC)
    # str seeding is stable across processes, unlike hash().
    rng = random.Random(f"{scenario}:{seed}:{start.isoformat()}" + (f":{tag}" if tag else ""))
    correlation_id = _new_id(rng, "run")
    total = baseline_steps + FAULT_STEPS
    metrics, logs = _simulate(
        spec, rng, correlation_id, start, total, baseline_steps, noise, intensity, benign_log_rate
    )

    fault_start = start + baseline_steps * STEP
    runbook = runbook_for(scenario)
    incident = Incident(
        id=_new_id(rng, "inc"),
        opened_at=fault_start,
        correlation_id=correlation_id,
        trace_id=_trace_id(rng),
        service=spec.service,
        title=spec.title,
        severity=spec.severity,
        ground_truth=GroundTruth(
            scenario=scenario,
            baseline_start=start,
            fault_start=fault_start,
            fault_end=start + (total - 1) * STEP,
            root_cause=spec.root_cause,
            runbook_id=runbook.id,
        ),
    )
    return Bundle(incident=incident, runbook=runbook, metrics=metrics, logs=logs)


def generate_healthy(
    service: str,
    seed: int,
    steps: int = BASELINE_STEPS + FAULT_STEPS,
    *,
    noise: float = 0.03,
    benign_log_rate: float = 0.0,
) -> tuple[list[MetricSample], list[LogRecord]]:
    """Fault-free telemetry, for fitting detectors and measuring false alarms."""
    spec = next(s for s in SCENARIOS.values() if s.service == service)
    rng = random.Random(f"healthy:{service}:{seed}")
    return _simulate(
        spec, rng, _new_id(rng, "run"), DEFAULT_START, steps, steps, noise, 1.0, benign_log_rate
    )


def replay(
    metrics: Iterable[MetricSample], logs: Iterable[LogRecord]
) -> Iterator[MetricSample | LogRecord]:
    """Merge telemetry into one stream in a stable order (no sleeping; callers pace it)."""
    yield from sorted([*metrics, *logs], key=lambda r: (r.ts, type(r).__name__, r.id))
