"""Failure scenarios as data. Adding one = a Scenario member plus an entry here."""

from dataclasses import dataclass

from ..schemas import MetricName as M
from ..schemas import Scenario, Severity

# Healthy level of every metric; each scenario overrides only what its fault moves.
BASELINE = {
    M.LATENCY_P99_MS: 120.0,
    M.ERROR_RATE: 0.004,
    M.THREAD_POOL_UTILIZATION: 0.35,
    M.HEAP_USED_RATIO: 0.45,
    M.REQUEST_RATE_RPS: 240.0,
}


@dataclass(frozen=True)
class ScenarioSpec:
    service: str
    title: str
    severity: Severity
    root_cause: str
    peaks: dict[M, float]
    linear: bool  # True: slow linear ramp (leak). False: saturates in a third of the window.
    # (message, attributes); "{n}" is filled with a random integer. Empty attributes = unstructured.
    early: tuple[tuple[str, dict], ...]
    peak: tuple[tuple[str, dict], ...]
    final: tuple[str, dict]
    symptoms: tuple[str, ...]
    steps: tuple[str, ...]


SCENARIOS: dict[Scenario, ScenarioSpec] = {
    Scenario.LATENCY_SATURATION: ScenarioSpec(
        service="checkout-api",
        title="p99 latency spike from thread-pool saturation",
        severity=Severity.SEV2,
        root_cause="Blocking calls exhausted the request thread pool; requests queued.",
        peaks={M.LATENCY_P99_MS: 2400.0, M.THREAD_POOL_UTILIZATION: 0.99, M.ERROR_RATE: 0.03},
        linear=False,
        early=(("Request queue depth rising", {"queue_depth": "{n}", "pool": "http-worker"}),),
        peak=(
            ("Thread pool exhausted, task rejected", {"pool": "http-worker", "active": 200}),
            ("WARN [http-worker-{n}] request blocked waiting for worker thread", {}),
        ),
        final=("Health check timed out waiting for a worker thread", {"pool": "http-worker"}),
        symptoms=("p99 latency far above baseline", "thread pool utilization near 100%"),
        steps=(
            "Confirm thread_pool_utilization and latency_p99_ms rose together.",
            "Capture a thread dump and find the blocking call.",
            "Scale out replicas or shed load.",
            "Move the blocking call to a bounded async executor with a timeout.",
        ),
    ),
    Scenario.UPSTREAM_CASCADE: ScenarioSpec(
        service="order-service",
        title="Error-rate cascade from upstream timeouts",
        severity=Severity.SEV1,
        root_cause="payment-gateway stopped responding in time; retries amplified the load.",
        peaks={M.ERROR_RATE: 0.42, M.LATENCY_P99_MS: 900.0, M.REQUEST_RATE_RPS: 520.0},
        linear=False,
        early=(("Upstream slow, retrying", {"upstream": "payment-gateway", "attempt": 2}),),
        peak=(
            ("Upstream timeout", {"upstream": "payment-gateway", "timeout_ms": 800, "status": 504}),
            ("ERROR ReadTimeout calling payment-gateway (request {n})", {}),
        ),
        final=("Circuit breaker opened", {"upstream": "payment-gateway", "failures": "{n}"}),
        symptoms=("error_rate climbing", "upstream timeout logs", "request rate inflated by retries"),
        steps=(
            "Check payment-gateway health and status page.",
            "Open the circuit breaker or enable the fallback path.",
            "Cap retries and add jittered backoff.",
            "Replay failed orders once the upstream recovers.",
        ),
    ),
    Scenario.MEMORY_LEAK: ScenarioSpec(
        service="inventory-worker",
        title="Memory leak leading to OOM kill",
        severity=Severity.SEV2,
        root_cause="An unbounded in-process cache retained entries until the heap ran out.",
        peaks={M.HEAP_USED_RATIO: 0.99, M.LATENCY_P99_MS: 600.0, M.ERROR_RATE: 0.06},
        linear=True,
        early=(("GC pause lengthening", {"gc_pause_ms": "{n}", "collector": "G1"}),),
        peak=(
            ("Full GC reclaimed little memory", {"gc_pause_ms": "{n}", "reclaimed_mb": 3}),
            ("java.lang.OutOfMemoryError: Java heap space at Cache.put (entry {n})", {}),
        ),
        final=("kernel: Out of memory: Killed process {n} (inventory-worker)", {}),
        symptoms=("heap_used_ratio rising steadily", "lengthening GC pauses", "OOM kill"),
        steps=(
            "Confirm heap_used_ratio rises without dropping after GC.",
            "Take a heap dump before restarting.",
            "Restart the instance to restore service.",
            "Bound the cache and add eviction.",
        ),
    ),
}
