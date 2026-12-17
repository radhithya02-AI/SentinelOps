import hashlib
from datetime import timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError

import sentinelops.ml
from sentinelops.evaluation import corpus, evaluate
from sentinelops.ml import Ensemble, EwmaDetector, IsolationForestDetector, RunbookRetriever
from sentinelops.ml.features import featurize
from sentinelops.schemas import AnomalyWindow, Scenario
from sentinelops.simulator import DEFAULT_START, generate, generate_healthy
from sentinelops.simulator.scenarios import SCENARIOS

SERVICES = [s.service for s in SCENARIOS.values()]


@pytest.fixture(scope="module")
def train():
    return [generate_healthy(s, seed) for s in SERVICES for seed in (1000, 1001, 1002)]


@pytest.fixture(scope="module")
def ensemble(train):
    return Ensemble().fit(train)


@pytest.mark.parametrize(
    "scenario, digest",
    [
        ("latency_saturation", "ebad64115398ca6ca6222c0aa9b8557e3a8f9897537913478f91d82390de3e00"),
        ("upstream_cascade", "88d2f6a45b6c05a9414d10998a0ac9b03ce0b6dabec4d4cb34dc6112d9866eac"),
        ("memory_leak", "7732768994e6144e4769d8e56d01bc28a9101fb50f794e1a887088303af6fabf"),
    ],
)
def test_default_simulator_output_is_unchanged_since_phase_1(scenario, digest):
    assert hashlib.sha256(generate(scenario, 7).model_dump_json().encode()).hexdigest() == digest


def test_healthy_telemetry_is_deterministic_and_quiet(ensemble):
    metrics, logs = generate_healthy("order-service", 3)
    assert (metrics, logs) == generate_healthy("order-service", 3)
    assert {log.level for log in logs} == {"INFO"}
    assert len(ensemble.detect(metrics, logs)) <= 2


@pytest.mark.parametrize("kind", [IsolationForestDetector, EwmaDetector])
@pytest.mark.parametrize("scenario", list(Scenario))
def test_each_detector_finds_the_fault(train, kind, scenario):
    bundle = generate(scenario, 2, baseline_steps=33)
    onset = bundle.incident.ground_truth.fault_start
    windows = kind().fit(train).detect(bundle.metrics, bundle.logs)
    late = [w for w in windows if w.end >= onset]
    assert late and late[-1].score > 1 and late[-1].signals
    # Found within the window, and nearly all flagged time is after the fault began.
    assert min(w.start for w in late) <= onset + timedelta(minutes=5)
    assert sum(w.end < onset for w in windows) <= 1


def test_hard_profile_is_deterministic_with_noisy_baseline():
    args = dict(noise=0.15, intensity=0.4, benign_log_rate=0.15)
    bundle = generate(Scenario.MEMORY_LEAK, 5, **args)
    assert bundle == generate(Scenario.MEMORY_LEAK, 5, **args)
    onset = bundle.incident.ground_truth.fault_start
    assert any(log.level in ("WARN", "ERROR") for log in bundle.logs if log.ts < onset)


def test_detector_guards(train):
    with pytest.raises(RuntimeError):
        EwmaDetector().score(*train[0])
    with pytest.raises(ValueError):
        featurize([], [])
    with pytest.raises(ValueError):  # two runs mixed together
        featurize(train[0][0] + train[1][0], [])


def test_window_contract():
    with pytest.raises(ValidationError):
        AnomalyWindow(
            id="anw-1", correlation_id="run-1", service="s", detector="d", score=1,
            signals=["error_rate"], start=DEFAULT_START, end=DEFAULT_START - timedelta(seconds=1),
        )


@pytest.mark.parametrize("scenario", list(Scenario))
def test_retrieval_ranks_the_right_runbook_and_ignores_labels(ensemble, scenario):
    bundle = generate(scenario, 4)
    windows = ensemble.detect(bundle.metrics, bundle.logs)
    books = corpus()
    matches = RunbookRetriever(books).rank(windows, bundle.logs)
    assert matches[0].runbook_id == bundle.incident.ground_truth.runbook_id
    assert matches[0].matched_signals and matches[0].score >= matches[1].score

    # Scramble everything that encodes the answer; the ranking must not move.
    blind = [
        r.model_copy(update={"id": f"rb-x{i}", "scenario": None, "service": "x"})
        for i, r in enumerate(books)
    ]
    again = RunbookRetriever(blind[::-1]).rank(windows, bundle.logs)
    assert [(m.title, m.score) for m in again] == [(m.title, m.score) for m in matches]


def test_retrieval_without_anomalies_returns_nothing():
    assert RunbookRetriever(corpus()).rank([], []) == []


def test_ml_package_cannot_see_labels():
    package = Path(sentinelops.ml.__file__).parent
    for path in [*package.glob("*.py"), *(package.parent / "agent").glob("*.py")]:
        source = path.read_text(encoding="utf-8")
        for word in ("ground_truth", "GroundTruth", "Incident", "simulator", "evaluation"):
            assert word not in source, f"{word} in {path.name}"


def test_evaluation_smoke():
    result = evaluate("clean", range(100, 101))
    assert result["runs"] == 3
    assert result["detection"]["ensemble"]["missed_runs"] == 0
    assert set(result["retrieval"]) == {s.value for s in Scenario}
