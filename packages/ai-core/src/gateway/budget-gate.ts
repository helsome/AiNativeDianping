import { randomUUID } from 'node:crypto';

const EPSILON = 1e-9;
/** How long settled reservation outcomes stay available for safe retries. */
const SETTLED_RETENTION_MS = 60 * 60 * 1_000;

export interface BudgetLimits {
  perUserUsd: number;
  globalUsd: number;
}

export interface BudgetSpent {
  userUsd: number;
  globalUsd: number;
  reservedUserUsd: number;
  reservedGlobalUsd: number;
  remainingUserUsd: number;
  remainingGlobalUsd: number;
  /** Cumulative provider cost for this user that exceeded the hard cap. */
  overrunUsd: number;
  /** Cumulative provider cost across all users that exceeded the hard cap. */
  globalOverrunUsd: number;
}

export interface BudgetCommitResult extends BudgetSpent {
  reservationId: string;
  /** Provider cost already incurred for the run. */
  actualUsd: number;
  /** Amount actually charged against the hard cap. */
  chargedUsd: number;
  /** New debt created by this commit (never negative). */
  commitOverrunUsd: number;
  /** Cap that clamped this commit, or null when fully charged. */
  scope: BudgetScope | null;
  /** Limit belonging to `scope` (0 when `scope` is null). */
  limitUsd: number;
  /** Spent amount belonging to `scope` before this commit. */
  spentUsdBefore: number;
}

export interface BudgetReservation {
  id: string;
  userId: string;
  amountUsd: number;
  runId?: string | undefined;
}

export interface BudgetReserveInput {
  userId: string;
  amountUsd: number;
  limits: BudgetLimits;
  runId?: string | undefined;
}

/**
 * Atomic budget store seam. The default implementation is process-local, so it
 * coordinates concurrent requests within one Node process only. A multi-instance
 * deployment must inject a store backed by an atomic datastore (for example a
 * Postgres row-level `SELECT ... FOR UPDATE` implementation) that also persists
 * cumulative overrun debt and keeps `commit` idempotent by reservation id.
 */
export interface BudgetAtomicStore {
  reserve(input: BudgetReserveInput): Promise<BudgetReservation>;
  /**
   * Settles a reservation exactly once. Retrying with the same reservation id
   * must return the original result instead of charging again. Implementations
   * that cannot determine the outcome must reject; callers surface a distinct
   * uncertain settlement instead of assuming success.
   */
  commit(reservationId: string, actualUsd: number): Promise<BudgetCommitResult>;
  recordActual?(reservationId: string, actualUsd: number): Promise<void>;
  reconcile?(): Promise<readonly BudgetCommitResult[]>;
  release(reservationId: string): Promise<void>;
  getSpent(userId: string): Promise<BudgetSpent>;
}

export interface BudgetGateOptions {
  limits: BudgetLimits;
  initialGlobalUsd?: number | undefined;
  initialUsersUsd?: Readonly<Record<string, number>> | undefined;
  store?: BudgetAtomicStore | undefined;
}

export type BudgetScope = 'user' | 'global';

export class BudgetExceededError extends Error {
  readonly code = 'budget_exceeded';
  readonly status = 402;
  readonly scope: BudgetScope;
  readonly userId: string;
  readonly limitUsd: number;
  readonly spentUsd: number;
  readonly requestedUsd: number;

  constructor(
    scope: BudgetScope,
    userId: string,
    limitUsd: number,
    spentUsd: number,
    requestedUsd: number,
  ) {
    super(
      `${scope} budget exceeded for ${userId}: spent ${spentUsd} + requested ${requestedUsd} > limit ${limitUsd}`,
    );
    this.name = 'BudgetExceededError';
    this.scope = scope;
    this.userId = userId;
    this.limitUsd = limitUsd;
    this.spentUsd = spentUsd;
    this.requestedUsd = requestedUsd;
  }
}

/**
 * Provider cost was already incurred and exceeded what the hard cap could
 * charge. The overrun is persisted as debt; the gate cannot roll the provider
 * bill back.
 */
export class BudgetOverrunError extends BudgetExceededError {
  readonly reservationId: string;
  readonly actualUsd: number;
  readonly chargedUsd: number;
  readonly commitOverrunUsd: number;

  constructor(result: BudgetCommitResult, userId: string) {
    const scope = result.scope ?? 'user';
    super(
      scope,
      userId,
      result.limitUsd,
      result.spentUsdBefore,
      result.actualUsd,
    );
    this.name = 'BudgetOverrunError';
    this.reservationId = result.reservationId;
    this.actualUsd = result.actualUsd;
    this.chargedUsd = result.chargedUsd;
    this.commitOverrunUsd = result.commitOverrunUsd;
  }
}

/**
 * The commit call failed or its outcome cannot be determined. The reservation is
 * intentionally not released so a reconciler can retry `commit` safely. Callers
 * must surface this as a partial/uncertain settlement, never as business success.
 */
export class BudgetSettlementUncertainError extends Error {
  readonly code = 'budget_settlement_uncertain';
  readonly status = 409;
  readonly reservationId: string;
  readonly userId: string;
  readonly actualUsd: number;
  override readonly cause: unknown;

  constructor(input: {
    reservationId: string;
    userId: string;
    actualUsd: number;
    cause?: unknown;
  }) {
    super(
      `Budget settlement is uncertain for reservation ${input.reservationId}`,
    );
    this.name = 'BudgetSettlementUncertainError';
    this.reservationId = input.reservationId;
    this.userId = input.userId;
    this.actualUsd = input.actualUsd;
    this.cause = input.cause;
  }
}

export class UnknownBudgetReservationError extends Error {
  readonly code = 'unknown_budget_reservation';
  readonly status = 409;
  readonly reservationId: string;

  constructor(reservationId: string) {
    super(`Budget reservation not found: ${reservationId}`);
    this.name = 'UnknownBudgetReservationError';
    this.reservationId = reservationId;
  }
}

interface StoredReservation {
  userId: string;
  amountUsd: number;
}

interface SettledReservation {
  result: BudgetCommitResult;
  settledAt: number;
}

export class InMemoryBudgetStore implements BudgetAtomicStore {
  private readonly limits: BudgetLimits;
  private globalUsd: number;
  private readonly usersUsd = new Map<string, number>();
  private readonly reservations = new Map<string, StoredReservation>();
  private readonly reservedUsersUsd = new Map<string, number>();
  private readonly overrunUsersUsd = new Map<string, number>();
  private readonly settledReservations = new Map<string, SettledReservation>();
  private reservedGlobalUsd = 0;
  private overrunGlobalUsd = 0;

  constructor(options: BudgetGateOptions) {
    assertLimit('perUserUsd', options.limits.perUserUsd);
    assertLimit('globalUsd', options.limits.globalUsd);
    assertInitial('initialGlobalUsd', options.initialGlobalUsd ?? 0);
    this.limits = { ...options.limits };
    this.globalUsd = options.initialGlobalUsd ?? 0;
    for (const [userId, spent] of Object.entries(
      options.initialUsersUsd ?? {},
    )) {
      assertInitial(`initialUsersUsd.${userId}`, spent);
      this.usersUsd.set(userId, spent);
    }
  }

  async reserve(input: BudgetReserveInput): Promise<BudgetReservation> {
    assertUserId(input.userId);
    assertSpend(input.amountUsd);
    const userSpent = this.usersUsd.get(input.userId) ?? 0;
    const userReserved = this.reservedUsersUsd.get(input.userId) ?? 0;
    const requested = input.amountUsd;

    if (
      userSpent + userReserved + requested >
      input.limits.perUserUsd + EPSILON
    ) {
      throw new BudgetExceededError(
        'user',
        input.userId,
        input.limits.perUserUsd,
        userSpent + userReserved,
        requested,
      );
    }
    if (
      this.globalUsd + this.reservedGlobalUsd + requested >
      input.limits.globalUsd + EPSILON
    ) {
      throw new BudgetExceededError(
        'global',
        input.userId,
        input.limits.globalUsd,
        this.globalUsd + this.reservedGlobalUsd,
        requested,
      );
    }

    const reservation: BudgetReservation = {
      id: randomUUID(),
      userId: input.userId,
      amountUsd: requested,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
    };
    this.reservations.set(reservation.id, {
      userId: input.userId,
      amountUsd: requested,
    });
    this.reservedUsersUsd.set(input.userId, userReserved + requested);
    this.reservedGlobalUsd += requested;
    return { ...reservation };
  }

  async commit(
    reservationId: string,
    actualUsd: number,
  ): Promise<BudgetCommitResult> {
    assertSpend(actualUsd);
    this.pruneSettled();
    const settled = this.settledReservations.get(reservationId);
    if (settled !== undefined) return cloneCommitResult(settled.result);

    const reservation = this.reservations.get(reservationId);
    if (reservation === undefined) {
      throw new UnknownBudgetReservationError(reservationId);
    }
    this.removeReservation(reservationId, reservation);

    const userSpent = this.usersUsd.get(reservation.userId) ?? 0;
    const globalSpent = this.globalUsd;
    const userHeadroom = Math.max(0, this.limits.perUserUsd - userSpent);
    const globalHeadroom = Math.max(0, this.limits.globalUsd - globalSpent);
    const charged = Math.min(actualUsd, userHeadroom, globalHeadroom);
    const commitOverrunUsd = Math.max(0, actualUsd - charged);

    this.usersUsd.set(reservation.userId, userSpent + charged);
    this.globalUsd += charged;
    if (commitOverrunUsd > 0) {
      this.overrunUsersUsd.set(
        reservation.userId,
        (this.overrunUsersUsd.get(reservation.userId) ?? 0) + commitOverrunUsd,
      );
      this.overrunGlobalUsd += commitOverrunUsd;
    }

    const scope: BudgetScope | null =
      commitOverrunUsd === 0
        ? null
        : userHeadroom <= globalHeadroom
          ? 'user'
          : 'global';
    const result: BudgetCommitResult = {
      ...this.spentFor(reservation.userId),
      reservationId,
      actualUsd,
      chargedUsd: charged,
      commitOverrunUsd,
      scope,
      limitUsd:
        scope === 'global' ? this.limits.globalUsd : this.limits.perUserUsd,
      spentUsdBefore: scope === 'global' ? globalSpent : userSpent,
    };
    this.settledReservations.set(reservationId, {
      result: cloneCommitResult(result),
      settledAt: Date.now(),
    });
    return cloneCommitResult(result);
  }

  async release(reservationId: string): Promise<void> {
    const reservation = this.reservations.get(reservationId);
    if (reservation === undefined) return;
    this.removeReservation(reservationId, reservation);
  }

  async getSpent(userId: string): Promise<BudgetSpent> {
    return this.spentFor(userId);
  }

  private removeReservation(
    reservationId: string,
    reservation: StoredReservation,
  ): void {
    this.reservations.delete(reservationId);
    const userReserved =
      (this.reservedUsersUsd.get(reservation.userId) ?? 0) -
      reservation.amountUsd;
    if (userReserved <= EPSILON) {
      this.reservedUsersUsd.delete(reservation.userId);
    } else {
      this.reservedUsersUsd.set(reservation.userId, userReserved);
    }
    this.reservedGlobalUsd = Math.max(
      0,
      this.reservedGlobalUsd - reservation.amountUsd,
    );
  }

  private pruneSettled(): void {
    const cutoff = Date.now() - SETTLED_RETENTION_MS;
    for (const [id, settled] of this.settledReservations) {
      if (settled.settledAt < cutoff) this.settledReservations.delete(id);
    }
  }

  private spentFor(userId: string): BudgetSpent {
    const userUsd = this.usersUsd.get(userId) ?? 0;
    const reservedUserUsd = this.reservedUsersUsd.get(userId) ?? 0;
    return {
      userUsd,
      globalUsd: this.globalUsd,
      reservedUserUsd,
      reservedGlobalUsd: this.reservedGlobalUsd,
      remainingUserUsd: Math.max(
        0,
        this.limits.perUserUsd - userUsd - reservedUserUsd,
      ),
      remainingGlobalUsd: Math.max(
        0,
        this.limits.globalUsd - this.globalUsd - this.reservedGlobalUsd,
      ),
      overrunUsd: this.overrunUsersUsd.get(userId) ?? 0,
      globalOverrunUsd: this.overrunGlobalUsd,
    };
  }
}

/**
 * Reservation-based budget gate. The default `InMemoryBudgetStore` is atomic for
 * concurrent requests inside a single Node process only; a multi-instance
 * deployment must inject a `BudgetAtomicStore` backed by an atomic datastore.
 *
 * Provider cost is already incurred when it arrives here. When it exceeds the
 * remaining hard cap, the charged amount is clamped and the difference is
 * persisted as overrun debt for reconciliation; the gate enforces
 * authorization/accounting and never performs a physical rollback.
 */
export class BudgetGate {
  readonly limits: BudgetLimits;
  private readonly store: BudgetAtomicStore;

  constructor(options: BudgetGateOptions) {
    assertLimit('perUserUsd', options.limits.perUserUsd);
    assertLimit('globalUsd', options.limits.globalUsd);
    assertInitial('initialGlobalUsd', options.initialGlobalUsd ?? 0);
    for (const [userId, spent] of Object.entries(
      options.initialUsersUsd ?? {},
    )) {
      assertInitial(`initialUsersUsd.${userId}`, spent);
    }
    this.limits = { ...options.limits };
    this.store = options.store ?? new InMemoryBudgetStore(options);
  }

  reserve(
    userId: string,
    projectedUsd = 0,
    runId?: string,
  ): Promise<BudgetReservation> {
    assertUserId(userId);
    assertSpend(projectedUsd);
    return this.store.reserve({
      userId,
      amountUsd: projectedUsd,
      limits: this.limits,
      ...(runId === undefined ? {} : { runId }),
    });
  }

  commit(
    reservation: BudgetReservation | string,
    actualUsd: number,
  ): Promise<BudgetCommitResult> {
    assertSpend(actualUsd);
    const reservationId =
      typeof reservation === 'string' ? reservation : reservation.id;
    return this.store.commit(reservationId, actualUsd);
  }

  async recordActual(
    reservation: BudgetReservation | string,
    actualUsd: number,
  ): Promise<void> {
    assertSpend(actualUsd);
    const reservationId =
      typeof reservation === 'string' ? reservation : reservation.id;
    await this.store.recordActual?.(reservationId, actualUsd);
  }

  async reconcile(): Promise<readonly BudgetCommitResult[]> {
    return (await this.store.reconcile?.()) ?? [];
  }

  release(reservation: BudgetReservation | string): Promise<void> {
    const reservationId =
      typeof reservation === 'string' ? reservation : reservation.id;
    return this.store.release(reservationId);
  }

  getSpent(userId: string): Promise<BudgetSpent> {
    assertUserId(userId);
    return this.store.getSpent(userId);
  }

  /**
   * Advisory affordability check used after a model response when the actual
   * cost is known. The hard cap is still enforced by reservation and clamped
   * commit; this lets the gateway surface `budget_exceeded` before committing.
   */
  async assertCanAfford(userId: string, additionalUsd: number): Promise<void> {
    assertSpend(additionalUsd);
    const spent = await this.store.getSpent(userId);
    if (spent.userUsd + additionalUsd > this.limits.perUserUsd + EPSILON) {
      throw new BudgetExceededError(
        'user',
        userId,
        this.limits.perUserUsd,
        spent.userUsd,
        additionalUsd,
      );
    }
    if (spent.globalUsd + additionalUsd > this.limits.globalUsd + EPSILON) {
      throw new BudgetExceededError(
        'global',
        userId,
        this.limits.globalUsd,
        spent.globalUsd,
        additionalUsd,
      );
    }
  }

  /** Immediate reservation + commit for callers that already know the cost. */
  async charge(userId: string, actualUsd: number): Promise<BudgetCommitResult> {
    const reservation = await this.reserve(userId, actualUsd);
    return this.commit(reservation, actualUsd);
  }
}

function cloneCommitResult(result: BudgetCommitResult): BudgetCommitResult {
  return { ...result };
}

function assertLimit(field: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(
      `Budget limit ${field} must be a non-negative finite number`,
    );
  }
}

function assertInitial(field: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(
      `Budget initial value ${field} must be a non-negative finite number`,
    );
  }
}

function assertSpend(value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError('Budget spend must be a non-negative finite number');
  }
}

function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new RangeError('Budget userId must be a non-empty string');
  }
}
