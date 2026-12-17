"""Offline evaluation. Reads ground truth; nothing under agent/ or ml/ does.

Run: python -m sentinelops.evaluation --seeds 100:120
"""

import argparse
import random
import tempfile
from pathlib import Path
from statistics import mean

from .agent import TriageRunner
from .ml import Ensemble, EwmaDetector, IsolationForestDetector, RunbookRetriever
from .schemas import ActionName, RunStatus, Scenario, TriageTarget
from .simulator import generate, generate_healthy
from .simulator.decoys import runbook_library as corpus
from .simulator.scenarios import SCENARIOS
from .storage import SQLiteStore

# "clean" is the Phase 1 default data. "hard" has noisier metrics, faults at 40% strength and
# unrelated WARN/ERROR logs during healthy operation.
PROFILES = {
    "clean": ({}, {}),
    "hard": (
        {"noise": 0.15, "intensity": 0.4, "benign_log_rate": 0.15},
        {"noise": 0.15, "benign_log_rate": 0.15},
    ),
}
TRAIN_SEEDS = range(1000, 1005)  # disjoint from every evaluation seed
EXPECTED_ACTION = {
    Scenario.LATENCY_SATURATION: ActionName.SCALE_SERVICE,
    Scenario.UPSTREAM_CASCADE: ActionName.OPEN_CIRCUIT_BREAKER,
    Scenario.MEMORY_LEAK: ActionName.RESTART_SERVICE,
}


def training_runs(profile: str) -> list:
    """Healthy telemetry matching a profile, for fitting its detectors."""
    healthy_args = PROFILES[profile][1]
    return [
        generate_healthy(s.service, seed, **healthy_args)
        for s in SCENARIOS.values()
        for seed in TRAIN_SEEDS
    ]


def evaluate_triage(profile: str, seeds: range, baseline: str | None = None) -> dict:
    """Run the whole triage workflow up to the approval gate on faulty and healthy runs.

    `baseline` is the profile the detectors are fitted on (default: the matching one).
    """
    fault_args, healthy_args = PROFILES[profile]
    out = {"fault_runs": 0, "right_action": 0, "healthy_runs": 0, "healthy_plans": 0}
    with tempfile.TemporaryDirectory() as tmp:
        store = SQLiteStore(Path(tmp) / "eval.db")
        detector = Ensemble().fit(training_runs(baseline or profile))
        runner = TriageRunner(store, detector, corpus(), lambda _: None)
        for scenario in Scenario:
            service = SCENARIOS[scenario].service
            for seed in seeds:
                bundle = generate(scenario, seed, **fault_args)
                store.put(bundle.records())
                i = bundle.incident
                run = runner.run(TriageTarget(
                    incident_id=i.id, correlation_id=i.correlation_id, service=service
                ))
                out["fault_runs"] += 1
                out["right_action"] += int(
                    run.status == RunStatus.PENDING_APPROVAL
                    and run.plan.actions[0].tool == EXPECTED_ACTION[scenario]
                )

                metrics, logs = generate_healthy(service, seed, **healthy_args)
                store.put([*metrics, *logs])
                cid = metrics[0].correlation_id
                run = runner.run(TriageTarget(
                    incident_id=f"inc-{cid}", correlation_id=cid, service=service
                ))
                out["healthy_runs"] += 1
                out["healthy_plans"] += int(run.plan is not None)
    return out


def _prf(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if tp else 0.0
    return precision, recall, f1


def evaluate(profile: str, seeds: range) -> dict:
    fault_args, healthy_args = PROFILES[profile]
    services = [s.service for s in SCENARIOS.values()]
    train = [generate_healthy(s, seed, **healthy_args) for s in services for seed in TRAIN_SEEDS]
    iforest, ewma = IsolationForestDetector(), EwmaDetector()
    ensemble = Ensemble(iforest, ewma).fit(train)
    retriever = RunbookRetriever(corpus())
    text_only = RunbookRetriever(corpus(), rerank_weight=0)

    counts = {d.name: {"tp": 0, "fp": 0, "fn": 0, "ttd": [], "missed": 0, "false_alarms": 0}
              for d in (iforest, ewma, ensemble)}
    split = {}  # (scenario, detector) -> (recall, mean time-to-detect in seconds)
    retrieval = {s.value: {"top1": [], "top3": [], "top1_text_only": [], "top1_no_logs": []} for s in Scenario}

    for scenario in Scenario:
        service = SCENARIOS[scenario].service
        for seed in seeds:
            onset = random.Random(f"eval-onset:{seed}").randint(30, 50)
            bundle = generate(scenario, seed, baseline_steps=onset, **fault_args)
            truth = bundle.incident.ground_truth
            healthy = generate_healthy(service, seed, **healthy_args)
            for detector in (iforest, ewma, ensemble):
                c = counts[detector.name]
                scores = detector.score(bundle.metrics, bundle.logs)
                first = None
                for ts, flagged in zip(scores.features.times, scores.flags):
                    faulty = ts >= truth.fault_start
                    c["tp"] += int(flagged and faulty)
                    c["fp"] += int(flagged and not faulty)
                    c["fn"] += int(not flagged and faulty)
                    if flagged and faulty and first is None:
                        first = ts
                if first is None:
                    c["missed"] += 1
                else:
                    c["ttd"].append((first - truth.fault_start).total_seconds())
                c["false_alarms"] += len(detector.detect(*healthy))

            windows = ensemble.detect(bundle.metrics, bundle.logs)
            wanted = truth.runbook_id
            ranked = [m.runbook_id for m in retriever.rank(windows, bundle.logs)]
            plain = [m.runbook_id for m in text_only.rank(windows, bundle.logs)]
            r = retrieval[scenario.value]
            r["top1"].append(ranked[:1] == [wanted])
            r["top3"].append(wanted in ranked)
            r["top1_text_only"].append(plain[:1] == [wanted])
            # Ablation: query from detected metric signals alone, no log wording.
            bare = [m.runbook_id for m in retriever.rank(windows, [])]
            r["top1_no_logs"].append(bare[:1] == [wanted])

        for name, c in counts.items():
            # Counters are cumulative, so subtract what earlier scenarios added.
            tp, fn, ttds = c.get("seen", (0, 0, 0))
            hits, misses, new = c["tp"] - tp, c["fn"] - fn, c["ttd"][ttds:]
            split[scenario.value, name] = (hits / (hits + misses), mean(new) if new else None)
            c["seen"] = (c["tp"], c["fn"], len(c["ttd"]))

    detection = {}
    for name, c in counts.items():
        precision, recall, f1 = _prf(c["tp"], c["fp"], c["fn"])
        detection[name] = {
            "precision": precision,
            "recall": recall,
            "f1": f1,
            "mean_ttd_s": mean(c["ttd"]) if c["ttd"] else None,  # detected runs only
            "missed_runs": c["missed"],
            "false_windows_per_healthy_run": c["false_alarms"] / (len(seeds) * len(Scenario)),
        }
    return {
        "runs": len(seeds) * len(Scenario),
        "detection": detection,
        "by_scenario": split,
        "retrieval": {s: {k: mean(v) for k, v in r.items()} for s, r in retrieval.items()},
    }


def report(profile: str, result: dict) -> str:
    lines = [f"== profile: {profile} ({result['runs']} fault runs) =="]
    lines.append("detector   precision recall   f1    mean_ttd_s missed false_win/healthy_run")
    for name, d in result["detection"].items():
        ttd = "-" if d["mean_ttd_s"] is None else f"{d['mean_ttd_s']:.1f}"
        lines.append(
            f"{name:<10} {d['precision']:>8.3f} {d['recall']:>6.3f} {d['f1']:>6.3f} {ttd:>10} "
            f"{d['missed_runs']:>6} {d['false_windows_per_healthy_run']:>10.2f}"
        )
    lines.append("scenario             detector   recall mean_ttd_s")
    for (scenario, name), (recall, ttd) in result["by_scenario"].items():
        shown = "-" if ttd is None else f"{ttd:.1f}"
        lines.append(f"{scenario:<20} {name:<10} {recall:>6.3f} {shown:>10}")
    lines.append("retrieval            top1   top3   top1_without_rerank top1_without_logs")
    for name, r in result["retrieval"].items():
        lines.append(
            f"{name:<20} {r['top1']:>4.2f}   {r['top3']:>4.2f}   {r['top1_text_only']:>4.2f}                {r['top1_no_logs']:>4.2f}"
        )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m sentinelops.evaluation")
    parser.add_argument("--seeds", default="100:120", help="start:stop (stop excluded)")
    parser.add_argument("--profile", choices=list(PROFILES), help="default: all")
    args = parser.parse_args()
    start, stop = map(int, args.seeds.split(":"))
    if stop <= start:
        parser.error("need start < stop")
    for profile in [args.profile] if args.profile else PROFILES:
        print(report(profile, evaluate(profile, range(start, stop))), end="\n\n")


if __name__ == "__main__":
    main()
