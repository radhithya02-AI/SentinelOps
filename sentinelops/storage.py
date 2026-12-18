"""Storage contract and its SQLite implementation."""

import sqlite3
from collections.abc import Iterable
from contextlib import closing
from pathlib import Path
from typing import Protocol, TypeVar

from .schemas import (
    AuditTrace,
    Contract,
    Incident,
    LogRecord,
    MetricSample,
    Runbook,
    TriageState,
)

T = TypeVar("T", bound=Contract)

# model -> (table, timestamp field)
TABLES: dict[type[Contract], tuple[str, str]] = {
    Incident: ("incidents", "opened_at"),
    MetricSample: ("metrics", "ts"),
    LogRecord: ("logs", "ts"),
    Runbook: ("runbooks", "updated_at"),
    AuditTrace: ("audit_traces", "ts"),
    TriageState: ("triage_runs", "created_at"),
}


class Store(Protocol):
    def put(self, records: Iterable[Contract]) -> None:
        """Atomic upsert by id. Rejects AuditTrace."""

    def append_audit(self, trace: AuditTrace) -> None:
        """Insert only; a duplicate id is an error."""

    def get(self, model: type[T], record_id: str) -> T | None: ...

    def list(
        self, model: type[T], correlation_id: str | None = None, limit: int = 1000
    ) -> list[T]:
        """Ordered by (timestamp, id); audit traces by (timestamp, write order)."""

    def status_of(self, incident_id: str) -> str | None:
        """An incident's status, without the record that carries its labels. None if unknown."""

    def purge(self, correlation_id: str) -> None:
        """Delete one run's incident, telemetry and triage runs. Audit traces are never deleted."""


class SQLiteStore:
    def __init__(self, path: str | Path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = str(path)
        with closing(self._connect()) as db, db:
            for table, _ in TABLES.values():
                db.execute(
                    f"CREATE TABLE IF NOT EXISTS {table} (id TEXT PRIMARY KEY, "
                    "ts TEXT NOT NULL, correlation_id TEXT, payload TEXT NOT NULL)"
                )
                db.execute(
                    f"CREATE INDEX IF NOT EXISTS ix_{table} ON {table} (correlation_id, ts)"
                )
            for op in ("UPDATE", "DELETE"):
                db.execute(
                    f"CREATE TRIGGER IF NOT EXISTS audit_no_{op} BEFORE {op} ON audit_traces "
                    "BEGIN SELECT RAISE(ABORT, 'audit_traces is append-only'); END"
                )

    def _connect(self) -> sqlite3.Connection:
        # One connection per call: safe under FastAPI's threadpool.
        return sqlite3.connect(self.path)

    @staticmethod
    def _row(record: Contract) -> tuple:
        _, ts_field = TABLES[type(record)]
        return (
            record.id,
            getattr(record, ts_field).isoformat(),
            getattr(record, "correlation_id", None),
            record.model_dump_json(),
        )

    def put(self, records: Iterable[Contract]) -> None:
        with closing(self._connect()) as db, db:
            for record in records:
                if isinstance(record, AuditTrace):
                    raise TypeError("use append_audit for audit traces")
                table, _ = TABLES[type(record)]
                db.execute(f"INSERT OR REPLACE INTO {table} VALUES (?, ?, ?, ?)", self._row(record))

    def append_audit(self, trace: AuditTrace) -> None:
        with closing(self._connect()) as db, db:
            db.execute("INSERT INTO audit_traces VALUES (?, ?, ?, ?)", self._row(trace))

    def get(self, model: type[T], record_id: str) -> T | None:
        table, _ = TABLES[model]
        with closing(self._connect()) as db:
            row = db.execute(f"SELECT payload FROM {table} WHERE id = ?", (record_id,)).fetchone()
        return model.model_validate_json(row[0]) if row else None

    def status_of(self, incident_id: str) -> str | None:
        incident = self.get(Incident, incident_id)
        return incident.status.value if incident else None

    def purge(self, correlation_id: str) -> None:
        with closing(self._connect()) as db, db:
            for model in (Incident, MetricSample, LogRecord, TriageState):
                db.execute(f"DELETE FROM {TABLES[model][0]} WHERE correlation_id = ?", (correlation_id,))

    def list(
        self, model: type[T], correlation_id: str | None = None, limit: int = 1000
    ) -> list[T]:
        table, _ = TABLES[model]
        where = "WHERE correlation_id = ?" if correlation_id else ""
        params = (correlation_id, limit) if correlation_id else (limit,)
        # Audit ids are random and a coarse clock repeats timestamps, so break ties by rowid,
        # which follows write order on this insert-only table. Other tables are upserted.
        tie = "rowid" if model is AuditTrace else "id"
        with closing(self._connect()) as db:
            rows = db.execute(
                f"SELECT payload FROM {table} {where} ORDER BY ts, {tie} LIMIT ?", params
            ).fetchall()
        return [model.model_validate_json(r[0]) for r in rows]
