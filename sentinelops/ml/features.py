"""Turn one run's observed telemetry into a (time step x signal) matrix."""

from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

import numpy as np

from ..schemas import LogLevel, LogRecord, MetricName, MetricSample

METRIC_SIGNALS = tuple(m.value for m in MetricName)
LOG_SIGNALS = ("warn_logs", "error_logs")
SIGNALS = METRIC_SIGNALS + LOG_SIGNALS


@dataclass(frozen=True)
class Features:
    correlation_id: str
    service: str
    times: list[datetime]
    x: np.ndarray  # shape (len(times), len(SIGNALS))


def featurize(metrics: Sequence[MetricSample], logs: Sequence[LogRecord]) -> Features:
    """One run of one service. Time steps come from the metric timestamps."""
    if not metrics:
        raise ValueError("no metrics")
    keys = {(r.correlation_id, r.service) for r in (*metrics, *logs)}
    if len(keys) != 1:
        raise ValueError(f"expected one run of one service, got {len(keys)}")
    (correlation_id, service) = keys.pop()

    times = sorted({m.ts for m in metrics})
    row = {t: i for i, t in enumerate(times)}
    x = np.full((len(times), len(SIGNALS)), np.nan)
    for m in metrics:
        x[row[m.ts], SIGNALS.index(m.name.value)] = m.value
    if np.isnan(x[:, : len(METRIC_SIGNALS)]).any():
        raise ValueError("every time step needs all metrics")
    x[:, len(METRIC_SIGNALS) :] = 0
    for log in logs:
        if log.level == LogLevel.INFO:
            continue
        i = max(0, bisect_right(times, log.ts) - 1)  # latest step at or before the log
        column = "warn_logs" if log.level == LogLevel.WARN else "error_logs"
        x[i, SIGNALS.index(column)] += 1
    return Features(correlation_id, service, times, x)
