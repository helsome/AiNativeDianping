import { describe, expect, it, vi } from 'vitest';

import {
  BudgetExceededError,
  BudgetGate,
  InMemoryBudgetStore,
  UnknownBudgetReservationError,
  type BudgetAtomicStore,
} from '../../src/gateway/budget-gate.js';

describe('BudgetGate', () => {
  it('allows spending inside both user and global limits', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 2 } });

    const reservation = await gate.reserve('u1', 0.5);
    await gate.commit(reservation, 0.4);

    await expect(gate.getSpent('u1')).resolves.toMatchObject({
      userUsd: 0.4,
      globalUsd: 0.4,
      reservedUserUsd: 0,
      reservedGlobalUsd: 0,
      remainingUserUsd: 0.6,
      remainingGlobalUsd: 1.6,
      overrunUsd: 0,
      globalOverrunUsd: 0,
    });
  });

  it('holds a reservation so a concurrent request cannot spend past the cap', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 10 } });

    const first = await gate.reserve('u1', 0.6);
    await expect(gate.reserve('u1', 0.6)).rejects.toBeInstanceOf(
      BudgetExceededError,
    );

    await gate.commit(first, 0.6);
    await expect(gate.getSpent('u1')).resolves.toMatchObject({
      userUsd: 0.6,
      remainingUserUsd: 0.4,
    });
  });

  it('lets only one of two same-instance concurrent reserves win a hard cap', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const results = await Promise.allSettled([
      gate.reserve('u1', 0.6),
      gate.reserve('u1', 0.6),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(BudgetExceededError);
  });

  it('rejects a global projection that crosses the site-wide cap', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 10, globalUsd: 1 } });

    await gate.charge('u1', 0.6);

    try {
      await gate.reserve('u2', 0.5);
      expect.fail('expected budget error');
    } catch (error) {
      expect(error).toBeInstanceOf(BudgetExceededError);
      expect((error as BudgetExceededError).scope).toBe('global');
      expect((error as BudgetExceededError).spentUsd).toBeCloseTo(0.6, 10);
    }
  });

  it('clamps commit so actual model cost cannot drive remaining budget negative', async () => {
    const gate = new BudgetGate({
      limits: { perUserUsd: 0.1, globalUsd: 1 },
    });

    const reservation = await gate.reserve('u1', 0);
    const spent = await gate.commit(reservation, 0.2);

    expect(spent.userUsd).toBeCloseTo(0.1, 10);
    expect(spent.remainingUserUsd).toBe(0);
    expect(spent.commitOverrunUsd).toBeCloseTo(0.1, 10);
    expect(spent.overrunUsd).toBeCloseTo(0.1, 10);
    expect(spent.globalOverrunUsd).toBeCloseTo(0.1, 10);
    expect(spent.chargedUsd).toBeCloseTo(0.1, 10);
    expect(spent.scope).toBe('user');
    await expect(gate.getSpent('u1')).resolves.toMatchObject({
      userUsd: 0.1,
      remainingUserUsd: 0,
      overrunUsd: 0.1,
      globalOverrunUsd: 0.1,
    });
  });

  it('bills the full actual cost when it exceeds the reservation but fits headroom', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const reservation = await gate.reserve('u1', 0.1);
    const spent = await gate.commit(reservation, 0.4);

    expect(spent.userUsd).toBeCloseTo(0.4, 10);
    expect(spent.commitOverrunUsd).toBe(0);
    expect(spent.overrunUsd).toBe(0);
    expect(spent.scope).toBeNull();
  });

  it('accounts concurrent 0.4 reservations with 0.6 actual as 1.2 real cost and cumulative debt', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const first = await gate.reserve('u1', 0.4);
    const second = await gate.reserve('u1', 0.4);
    const firstCommit = await gate.commit(first, 0.6);
    const secondCommit = await gate.commit(second, 0.6);

    expect(firstCommit.chargedUsd).toBeCloseTo(0.6, 10);
    expect(firstCommit.commitOverrunUsd).toBe(0);
    expect(secondCommit.chargedUsd).toBeCloseTo(0.4, 10);
    expect(secondCommit.commitOverrunUsd).toBeCloseTo(0.2, 10);

    const spent = await gate.getSpent('u1');
    expect(spent.userUsd).toBeCloseTo(1, 10);
    expect(spent.overrunUsd).toBeCloseTo(0.2, 10);
    expect(spent.globalOverrunUsd).toBeCloseTo(0.2, 10);
    expect(spent.userUsd + spent.overrunUsd).toBeCloseTo(1.2, 10);
    expect(spent.remainingUserUsd).toBe(0);
  });

  it('settles a reservation idempotently by reservation id after a retry', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const reservation = await gate.reserve('u1', 0.3);
    const first = await gate.commit(reservation, 0.5);
    const retry = await gate.commit(reservation, 0.5);

    expect(retry).toEqual(first);
    const spent = await gate.getSpent('u1');
    expect(spent.userUsd).toBeCloseTo(0.5, 10);
    expect(spent.overrunUsd).toBe(0);
  });

  it('releases an abandoned reservation', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const reservation = await gate.reserve('u1', 0.8);
    await expect(gate.reserve('u2', 0.5)).rejects.toBeInstanceOf(
      BudgetExceededError,
    );

    await gate.release(reservation);
    await expect(gate.reserve('u2', 0.5)).resolves.toMatchObject({
      userId: 'u2',
    });
  });

  it('rejects unknown reservations and invalid limits or initial spend', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    await expect(gate.commit('missing', 0.1)).rejects.toBeInstanceOf(
      UnknownBudgetReservationError,
    );
    expect(
      () => new BudgetGate({ limits: { perUserUsd: -1, globalUsd: 1 } }),
    ).toThrow(RangeError);
    expect(
      () =>
        new BudgetGate({
          limits: { perUserUsd: 1, globalUsd: 1 },
          initialGlobalUsd: Number.NaN,
        }),
    ).toThrow(RangeError);
    expect(
      () =>
        new BudgetGate({
          limits: { perUserUsd: 1, globalUsd: 1 },
          initialGlobalUsd: -0.1,
        }),
    ).toThrow(RangeError);
    await expect(gate.charge('u1', Number.NaN)).rejects.toThrow(RangeError);
  });

  it('recommends affordability after a response without double-counting reservations', async () => {
    const gate = new BudgetGate({ limits: { perUserUsd: 1, globalUsd: 1 } });

    const reservation = await gate.reserve('u1', 0.2);
    await expect(gate.assertCanAfford('u1', 0.5)).resolves.toBeUndefined();
    await gate.commit(reservation, 0.2);
    await expect(gate.assertCanAfford('u1', 0.5)).resolves.toBeUndefined();
    await expect(gate.assertCanAfford('u1', 0.9)).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
  });

  it('retries safely when a commit fails before the atomic apply', async () => {
    const inner = new InMemoryBudgetStore({
      limits: { perUserUsd: 1, globalUsd: 1 },
    });
    let failNext = true;
    const store = wrapStore(inner, {
      commit: async (reservationId, actualUsd) => {
        if (failNext) {
          failNext = false;
          throw new Error('connection reset before commit');
        }
        return inner.commit(reservationId, actualUsd);
      },
    });
    const gate = new BudgetGate({
      limits: { perUserUsd: 1, globalUsd: 1 },
      store,
    });

    const reservation = await gate.reserve('u1', 0.4);
    await expect(gate.commit(reservation, 0.4)).rejects.toThrow(
      'connection reset before commit',
    );
    const beforeRetry = await gate.getSpent('u1');
    expect(beforeRetry.userUsd).toBe(0);
    expect(beforeRetry.reservedUserUsd).toBeCloseTo(0.4, 10);

    const retried = await gate.commit(reservation, 0.4);
    expect(retried.chargedUsd).toBeCloseTo(0.4, 10);
    expect((await gate.getSpent('u1')).userUsd).toBeCloseTo(0.4, 10);
  });

  it('does not double charge when the commit applied but the response was lost', async () => {
    const inner = new InMemoryBudgetStore({
      limits: { perUserUsd: 1, globalUsd: 1 },
    });
    let loseResponse = true;
    const store = wrapStore(inner, {
      commit: async (reservationId, actualUsd) => {
        const result = await inner.commit(reservationId, actualUsd);
        if (loseResponse) {
          loseResponse = false;
          throw new Error('response lost after commit');
        }
        return result;
      },
    });
    const gate = new BudgetGate({
      limits: { perUserUsd: 1, globalUsd: 1 },
      store,
    });

    const reservation = await gate.reserve('u1', 0.4);
    await expect(gate.commit(reservation, 0.4)).rejects.toThrow(
      'response lost after commit',
    );
    expect((await gate.getSpent('u1')).userUsd).toBeCloseTo(0.4, 10);

    const retried = await gate.commit(reservation, 0.4);
    expect(retried.chargedUsd).toBeCloseTo(0.4, 10);
    expect((await gate.getSpent('u1')).userUsd).toBeCloseTo(0.4, 10);
  });

  it('delegates to an injected atomic store for multi-instance coordination', async () => {
    const inner = new InMemoryBudgetStore({
      limits: { perUserUsd: 1, globalUsd: 1 },
    });
    const store: BudgetAtomicStore = {
      reserve: vi.fn(inner.reserve.bind(inner)),
      commit: vi.fn(inner.commit.bind(inner)),
      release: vi.fn(inner.release.bind(inner)),
      getSpent: vi.fn(inner.getSpent.bind(inner)),
    };
    const gate = new BudgetGate({
      limits: { perUserUsd: 1, globalUsd: 1 },
      store,
    });

    const reservation = await gate.reserve('u1', 0.25);
    await gate.commit(reservation, 0.25);
    await gate.getSpent('u1');

    expect(store.reserve).toHaveBeenCalledOnce();
    expect(store.commit).toHaveBeenCalledWith(reservation.id, 0.25);
    expect(store.getSpent).toHaveBeenCalledWith('u1');
  });
});

function wrapStore(
  inner: BudgetAtomicStore,
  overrides: { commit?: BudgetAtomicStore['commit'] } = {},
): BudgetAtomicStore {
  return {
    reserve: (input) => inner.reserve(input),
    commit: overrides.commit ?? ((id, actual) => inner.commit(id, actual)),
    release: (id) => inner.release(id),
    getSpent: (userId) => inner.getSpent(userId),
  };
}
