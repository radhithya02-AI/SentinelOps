"""Anomaly detectors. Fit on healthy runs; score any run causally (no look-ahead).

- IsolationForestDetector: unusual *combinations* of metric values at one instant.
- EwmaDetector: small *sustained* shifts in any metric or log count (control chart).
"""

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import IsolationForest

from ..schemas import AnomalyWindow, LogRecord, MetricSample
from .features import LOG_SIGNALS, METRIC_SIGNALS, SIGNALS, Features, featurize

Run = tuple[Sequence[MetricSample], Sequence[LogRecord]]
MIN_RUN = 2  # consecutive raw hits needed before a step is flagged


@dataclass(frozen=True)
class Scores:
    features: Features
    score: np.ndarray  # per step, score / threshold; higher is more anomalous
    flags: np.ndarray  # per step, bool
    contributions: np.ndarray  # (step, signal), >0 where the signal is implicated


def windows_from(scores: Scores, detector: str) -> list[AnomalyWindow]:
    f, windows, i, n = scores.features, [], 0, len(scores.flags)
    while i < n:
        if not scores.flags[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and scores.flags[j + 1]:
            j += 1
        strength = scores.contributions[i : j + 1].max(axis=0)
        key = f"{f.correlation_id}:{detector}:{f.times[i].isoformat()}"
        windows.append(
            AnomalyWindow(
                id=f"anw-{hashlib.sha1(key.encode()).hexdigest()[:16]}",
                correlation_id=f.correlation_id,
                service=f.service,
                detector=detector,
                start=f.times[i],
                end=f.times[j],
                signals=[SIGNALS[k] for k in np.argsort(-strength, kind="stable") if strength[k] > 0],
                score=round(float(scores.score[i : j + 1].max()), 4),
            )
        )
        i = j + 1
    return windows


class Detector:
    """Shared standardisation, threshold calibration and debouncing."""

    name: str

    def __init__(self, quantile: float = 0.995, margin: float = 1.0):
        self.quantile = quantile
        self.margin = margin
        self.threshold: float | None = None

    def fit(self, healthy_runs: Sequence[Run]) -> "Detector":
        matrices = [featurize(*run).x for run in healthy_runs]
        x = np.vstack(matrices)
        self.mean = x.mean(axis=0)
        # Floors stop near-constant signals (log counts are often all 0) giving infinite z-scores.
        floor = np.abs(self.mean) * 0.01 + 1e-6
        floor[len(METRIC_SIGNALS) :] = 0.5
        self.std = np.maximum(x.std(axis=0), floor)
        self._fit([self._z(m) for m in matrices])
        train = np.concatenate([self._raw(self._z(m))[0] for m in matrices])
        self.threshold = float(np.quantile(train, self.quantile)) * self.margin
        return self

    def score(self, metrics: Sequence[MetricSample], logs: Sequence[LogRecord]) -> Scores:
        if self.threshold is None:
            raise RuntimeError("call fit() first")
        features = featurize(metrics, logs)
        raw, contributions = self._raw(self._z(features.x))
        hit = raw > self.threshold
        flags = hit.copy()
        for lag in range(1, MIN_RUN):
            flags[lag:] &= hit[:-lag]
            flags[:lag] = False
        return Scores(features, raw / self.threshold, flags, contributions)

    def detect(
        self, metrics: Sequence[MetricSample], logs: Sequence[LogRecord]
    ) -> list[AnomalyWindow]:
        return windows_from(self.score(metrics, logs), self.name)

    def _z(self, x: np.ndarray) -> np.ndarray:
        return (x - self.mean) / self.std

    def _fit(self, healthy: list[np.ndarray]) -> None:
        pass

    def _raw(self, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        raise NotImplementedError


class IsolationForestDetector(Detector):
    """Metrics only: log counts are constant in quiet training data, which trees cannot split."""

    name = "iforest"

    def _fit(self, healthy):
        self.model = IsolationForest(n_estimators=200, random_state=0)
        self.model.fit(np.vstack(healthy)[:, : len(METRIC_SIGNALS)])

    def _raw(self, z):
        metrics = z[:, : len(METRIC_SIGNALS)]
        score = -self.model.score_samples(metrics)
        # The forest gives no attribution; name the metrics far from healthy (else the furthest).
        size = np.abs(metrics)
        part = np.where((size > 3) | (size == size.max(axis=1, keepdims=True)), size, 0)
        return score, np.hstack([part, np.zeros((len(z), len(LOG_SIGNALS)))])


class EwmaDetector(Detector):
    name = "ewma"

    def __init__(self, alpha: float = 0.3, quantile: float = 0.995, margin: float = 1.1):
        super().__init__(quantile, margin)
        self.alpha = alpha

    def _raw(self, z):
        smooth = np.empty_like(z)
        state = np.zeros(z.shape[1])
        for i, row in enumerate(z):
            state = self.alpha * row + (1 - self.alpha) * state
            smooth[i] = state
        stat = np.abs(smooth) / np.sqrt(self.alpha / (2 - self.alpha))
        score = stat.max(axis=1)
        limit = self.threshold if self.threshold is not None else np.inf
        return score, np.where(stat > limit, stat, 0)


class Ensemble:
    """A step is anomalous if either detector flags it."""

    name = "ensemble"

    def __init__(self, *detectors: Detector):
        self.detectors = detectors or (IsolationForestDetector(), EwmaDetector())

    def fit(self, healthy_runs: Sequence[Run]) -> "Ensemble":
        for detector in self.detectors:
            detector.fit(healthy_runs)
        return self

    def score(self, metrics: Sequence[MetricSample], logs: Sequence[LogRecord]) -> Scores:
        parts = [d.score(metrics, logs) for d in self.detectors]
        flags = np.logical_or.reduce([p.flags for p in parts])
        score = np.maximum.reduce([p.score for p in parts])
        # Weight each detector's attribution by its own scale so they are comparable.
        contributions = np.maximum.reduce(
            [p.contributions / max(p.contributions.max(), 1e-9) for p in parts]
        )
        return Scores(parts[0].features, score, flags, contributions)

    def detect(
        self, metrics: Sequence[MetricSample], logs: Sequence[LogRecord]
    ) -> list[AnomalyWindow]:
        return windows_from(self.score(metrics, logs), self.name)
