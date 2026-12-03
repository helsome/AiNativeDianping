export class LedgerError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

export class LedgerValidationError extends LedgerError {
  constructor(message: string) {
    super(message, 'ledger_validation', 400);
  }
}

export class SessionOwnershipError extends LedgerError {
  constructor() {
    super('Session does not belong to the authenticated user', 'session_forbidden', 403);
  }
}

export class RunNotFoundError extends LedgerError {
  readonly runId: string;

  constructor(runId: string) {
    super(`Run not found: ${runId}`, 'run_not_found', 404);
    this.runId = runId;
  }
}

export class ProposalNotFoundError extends LedgerError {
  readonly proposalId: string;

  constructor(proposalId: string) {
    super(
      `Action proposal not found: ${proposalId}`,
      'proposal_not_found',
      404,
    );
    this.proposalId = proposalId;
  }
}

export class UnknownEventCursorError extends LedgerError {
  readonly runId: string;
  readonly lastEventId: string;

  constructor(runId: string, lastEventId: string) {
    super(
      `Unknown event cursor ${lastEventId} for run ${runId}`,
      'unknown_event_cursor',
      410,
    );
    this.runId = runId;
    this.lastEventId = lastEventId;
  }
}

export class EventIdConflictError extends LedgerError {
  readonly eventId: string;

  constructor(eventId: string) {
    super(
      `Event id ${eventId} belongs to another run`,
      'event_id_conflict',
      409,
    );
    this.eventId = eventId;
  }
}

export class EventSequenceConflictError extends LedgerError {
  readonly runId: string;
  readonly sequence: number;

  constructor(runId: string, sequence: number) {
    super(
      `Event sequence ${sequence} already exists for run ${runId}`,
      'event_sequence_conflict',
      409,
    );
    this.runId = runId;
    this.sequence = sequence;
  }
}

export class InvalidRunTransitionError extends LedgerError {
  readonly from: string;
  readonly to: string;

  constructor(from: string, to: string) {
    super(
      `Run status cannot transition from ${from} to ${to}`,
      'invalid_run_transition',
      409,
    );
    this.from = from;
    this.to = to;
  }
}

export class RunOwnershipConflictError extends LedgerError {
  readonly runId: string;

  constructor(runId: string, reason: string) {
    super(
      `Run ${runId} ownership conflict: ${reason}`,
      'run_ownership_conflict',
      409,
    );
    this.runId = runId;
  }
}

export class RunHasInFlightProposalsError extends LedgerError {
  readonly runId: string;
  readonly proposalIds: readonly string[];

  constructor(runId: string, proposalIds: readonly string[]) {
    super(
      `Run ${runId} cannot become terminal while proposals are in flight: ${proposalIds.join(', ')}`,
      'run_has_in_flight_proposals',
      409,
    );
    this.runId = runId;
    this.proposalIds = [...proposalIds];
  }
}

export class RunNotAcceptingProposalsError extends LedgerError {
  readonly runId: string;
  readonly runStatus: string;

  constructor(runId: string, runStatus: string) {
    super(
      `Run ${runId} cannot accept new proposals while ${runStatus}`,
      'run_not_accepting_proposals',
      409,
    );
    this.runId = runId;
    this.runStatus = runStatus;
  }
}

export class ProposalConflictError extends LedgerError {
  readonly proposalId: string;
  readonly reason: string;

  constructor(proposalId: string, reason: string) {
    super(
      `Action proposal ${proposalId} conflict: ${reason}`,
      'proposal_conflict',
      409,
    );
    this.proposalId = proposalId;
    this.reason = reason;
  }
}

export class ProposalExpiredError extends LedgerError {
  readonly proposalId: string;

  constructor(proposalId: string) {
    super(`Action proposal ${proposalId} has expired`, 'proposal_expired', 409);
    this.proposalId = proposalId;
  }
}

export class ProposalIdempotencyConflictError extends LedgerError {
  readonly idempotencyKey: string;

  constructor(idempotencyKey: string) {
    super(
      `Idempotency key ${idempotencyKey} belongs to a different proposal`,
      'proposal_idempotency_conflict',
      409,
    );
    this.idempotencyKey = idempotencyKey;
  }
}

export class UsageLedgerConflictError extends LedgerError {
  readonly runId: string;
  readonly turn: number;

  constructor(runId: string, turn: number) {
    super(
      `Usage snapshot for run ${runId} turn ${turn} differs from the persisted snapshot`,
      'usage_snapshot_conflict',
      409,
    );
    this.runId = runId;
    this.turn = turn;
  }
}
