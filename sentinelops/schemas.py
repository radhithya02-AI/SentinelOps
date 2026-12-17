"""Domain contracts. Phase 2 (ML) and Phase 3 (agents) build against these."""

from datetime import UTC
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

UtcDatetime = Annotated[AwareDatetime, AfterValidator(lambda d: d.astimezone(UTC))]
RecordId = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{2,63}$")]
TraceId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]  # W3C trace-id shape
NonEmpty = Annotated[str, StringConstraints(min_length=1)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


class Scenario(StrEnum):
    LATENCY_SATURATION = "latency_saturation"
    UPSTREAM_CASCADE = "upstream_cascade"
    MEMORY_LEAK = "memory_leak"


class MetricName(StrEnum):
    LATENCY_P99_MS = "latency_p99_ms"
    ERROR_RATE = "error_rate"
    THREAD_POOL_UTILIZATION = "thread_pool_utilization"
    HEAP_USED_RATIO = "heap_used_ratio"
    REQUEST_RATE_RPS = "request_rate_rps"


RATIO_METRICS = (
    MetricName.ERROR_RATE,
    MetricName.THREAD_POOL_UTILIZATION,
    MetricName.HEAP_USED_RATIO,
)


class LogLevel(StrEnum):
    INFO = "INFO"
    WARN = "WARN"
    ERROR = "ERROR"
    FATAL = "FATAL"


class Severity(StrEnum):
    SEV1 = "sev1"
    SEV2 = "sev2"
    SEV3 = "sev3"


class IncidentStatus(StrEnum):
    OPEN = "open"
    MITIGATED = "mitigated"
    RESOLVED = "resolved"


class MetricSample(Contract):
    id: RecordId
    ts: UtcDatetime
    correlation_id: RecordId
    service: NonEmpty
    name: MetricName
    value: float = Field(ge=0)

    @model_validator(mode="after")
    def _ratio_bounds(self):
        if self.name in RATIO_METRICS and self.value > 1:
            raise ValueError(f"{self.name} must be within [0, 1]")
        return self


class LogRecord(Contract):
    """Structured logs fill `attributes`; unstructured ones leave it empty."""

    id: RecordId
    ts: UtcDatetime
    correlation_id: RecordId
    trace_id: TraceId
    service: NonEmpty
    level: LogLevel
    message: NonEmpty
    attributes: dict[str, str | int | float] = Field(default_factory=dict)


class Runbook(Contract):
    id: RecordId
    updated_at: UtcDatetime
    scenario: Scenario | None = None  # simulator label; rankers must not read it
    service: NonEmpty
    title: NonEmpty
    symptoms: list[NonEmpty] = Field(min_length=1)
    steps: list[NonEmpty] = Field(min_length=1)


class GroundTruth(Contract):
    """Evaluation labels. Never feed this to a detector or agent under test."""

    scenario: Scenario
    baseline_start: UtcDatetime
    fault_start: UtcDatetime  # [baseline_start, fault_start) is healthy
    fault_end: UtcDatetime  # [fault_start, fault_end] is faulty
    root_cause: NonEmpty
    runbook_id: RecordId

    @model_validator(mode="after")
    def _ordered(self):
        if not self.baseline_start < self.fault_start < self.fault_end:
            raise ValueError("need baseline_start < fault_start < fault_end")
        return self


class Incident(Contract):
    id: RecordId
    opened_at: UtcDatetime
    correlation_id: RecordId
    trace_id: TraceId
    service: NonEmpty
    title: NonEmpty
    severity: Severity
    status: IncidentStatus = IncidentStatus.OPEN
    ground_truth: GroundTruth | None = None  # None for real (non-simulated) incidents


class AnomalyWindow(Contract):
    id: RecordId
    correlation_id: RecordId
    service: NonEmpty
    detector: NonEmpty
    start: UtcDatetime  # first confirmed step
    end: UtcDatetime  # last flagged step, inclusive
    signals: list[NonEmpty] = Field(min_length=1)  # strongest first
    score: float = Field(ge=0)  # peak score / threshold; higher is more anomalous

    @model_validator(mode="after")
    def _ordered(self):
        if self.end < self.start:
            raise ValueError("end must not precede start")
        return self


class RunbookMatch(Contract):
    runbook_id: RecordId
    title: NonEmpty
    score: float = Field(ge=0)
    matched_signals: list[NonEmpty] = Field(default_factory=list)


class AuditTrace(Contract):
    id: RecordId
    ts: UtcDatetime
    correlation_id: RecordId
    trace_id: TraceId
    actor: NonEmpty
    action: NonEmpty
    target: NonEmpty
    details: dict[str, str | int | float] = Field(default_factory=dict)


# --- Phase 3: triage ---


class ActionName(StrEnum):
    """Every state-changing tool. Anything not listed here cannot be planned."""

    RESTART_SERVICE = "restart_service"
    SCALE_SERVICE = "scale_service"
    OPEN_CIRCUIT_BREAKER = "open_circuit_breaker"
    MARK_MITIGATED = "mark_incident_mitigated"


class ApprovalStatus(StrEnum):
    PENDING_APPROVAL = "pending_approval"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXECUTED = "executed"


class RunStatus(StrEnum):
    RUNNING = "running"
    PENDING_APPROVAL = "pending_approval"
    APPROVED = "approved"  # decided, waiting for resume
    EXECUTED = "executed"
    REJECTED = "rejected"
    ESCALATED = "escalated"  # nothing safe to automate; a human takes over
    NO_ANOMALY = "no_anomaly"
    FAILED = "failed"


class TriageTarget(Contract):
    """All a triage run is told. No title, severity or timestamps: they reveal the answer."""

    incident_id: RecordId
    correlation_id: RecordId
    service: NonEmpty


class SignalSummary(Contract):
    signal: NonEmpty
    typical: float  # median outside anomaly windows
    peak: float  # maximum inside them


class ToolCallRecord(Contract):
    ts: UtcDatetime
    tool: NonEmpty
    permission: Literal["read", "write"]
    arguments: dict[str, str | int | float]
    outcome: Literal["ok", "denied", "error"]
    detail: str = ""


class PlannedAction(Contract):
    tool: ActionName
    service: NonEmpty
    replicas: int | None = Field(default=None, ge=1, le=5)  # added replicas, scale_service only


class RemediationPlan(Contract):
    actions: list[PlannedAction] = Field(min_length=1)
    runbook_steps: list[NonEmpty]  # shown to the approver; not executed


class Finding(Contract):
    root_cause: NonEmpty
    confidence: float = Field(ge=0, le=1)
    runbook_id: RecordId
    evidence: list[NonEmpty] = Field(min_length=1)
    reasoner: NonEmpty  # who produced it: "rules" or "claude"


class Approval(Contract):
    status: ApprovalStatus
    plan_hash: NonEmpty
    approver: str | None = None
    comment: str = ""
    decided_at: UtcDatetime | None = None


class ApprovalDecision(Contract):
    decision: Literal["approved", "rejected"]
    approver: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    plan_hash: NonEmpty  # must match the plan the approver was shown
    comment: Annotated[str, StringConstraints(max_length=500)] = ""


class TriageState(BaseModel):
    """Mutable run state. The audit log, not this record, is the authority on approvals."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    id: RecordId
    incident_id: RecordId
    correlation_id: RecordId
    service: NonEmpty
    trace_id: TraceId
    created_at: UtcDatetime
    updated_at: UtcDatetime
    status: RunStatus = RunStatus.RUNNING
    reason: str = ""
    steps_taken: int = 0
    windows: list[AnomalyWindow] = Field(default_factory=list)
    signals: list[SignalSummary] = Field(default_factory=list)
    candidates: list[RunbookMatch] = Field(default_factory=list)
    finding: Finding | None = None
    plan: RemediationPlan | None = None
    approval: Approval | None = None
    tool_calls: list[ToolCallRecord] = Field(default_factory=list)
