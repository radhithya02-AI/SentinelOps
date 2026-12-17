"""Runbooks for problems that are not simulated, so retrieval has something to confuse."""

from ..schemas import Runbook, Scenario
from .generator import DEFAULT_START, runbook_for

# (slug, service, title, symptoms, steps). Services deliberately overlap the real runbooks.
_DECOYS = (
    ("db-pool", "checkout-api", "Database connection pool exhaustion",
     ("p99 latency elevated", "timeout acquiring database connection", "connection pool exhausted"),
     ("Inspect active database connections.", "Kill long-running queries.", "Resize the pool.")),
    ("tls-expiry", "checkout-api", "TLS certificate expiry",
     ("sudden error rate increase", "TLS handshake failure", "certificate expired"),
     ("Check certificate dates.", "Rotate the certificate.", "Reload the listener.")),
    ("queue-backlog", "order-service", "Message queue consumer backlog",
     ("consumer lag growing", "orders processed late", "request rate above consumer capacity"),
     ("Check consumer group lag.", "Add consumers.", "Replay the dead letter queue.")),
    ("db-deadlock", "order-service", "Database deadlocks on order writes",
     ("error rate increase on writes", "deadlock detected in logs", "transaction rolled back"),
     ("Find the conflicting transactions.", "Order lock acquisition.", "Retry the transaction.")),
    ("disk-full", "inventory-worker", "Disk full on worker volume",
     ("no space left on device", "write failures", "log rotation stopped"),
     ("Check volume usage.", "Delete old artifacts.", "Expand the volume.")),
    ("cpu-throttle", "inventory-worker", "CPU throttling from container limits",
     ("p99 latency rising", "throttled periods increasing", "slow batch processing"),
     ("Check CPU quota metrics.", "Raise the CPU limit.", "Profile the hot loop.")),
)


def decoy_runbooks() -> list[Runbook]:
    return [
        Runbook(
            id=f"rb-{slug}",
            updated_at=DEFAULT_START,
            service=service,
            title=f"Runbook: {title}",
            symptoms=list(symptoms),
            steps=list(steps),
        )
        for slug, service, title, symptoms, steps in _DECOYS
    ]


def runbook_library() -> list[Runbook]:
    """The full corpus: one runbook per simulated failure, plus the decoys."""
    return [runbook_for(s) for s in Scenario] + decoy_runbooks()
