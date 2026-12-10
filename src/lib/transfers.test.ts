import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, type ManagerTransferState, type Player, type Squad } from '../types';
import { buildGameweeks, selectActiveGameweek, selectUpcomingMatchday } from './gameweeks';
import {
  applyTransferPairsToSquad,
  buildTransferHistoryEntries,
  calculateNextGameweekFreeTransfers,
  calculateTransferSummary,
  canAcceptTransferSubmission,
  computeGameweekRolloverGrants,
  computeInitialManagerStates,
  formatTransferHitWarning,
  resolveEffectiveTransferBalance,
  validateTransferBatch,
} from './transfers';

const basePlayers: Player[] = [
  ['gk1', 'GK', 5.0, 'Mumbai City'],
  ['gk2', 'GK', 4.5, 'Mohun Bagan'],
  ['gk3', 'GK', 4.5, 'Kerala Blasters'],
  ['def1', 'DEF', 5.5, 'Mumbai City'],
  ['def2', 'DEF', 5.0, 'Mohun Bagan'],
  ['def3', 'DEF', 5.0, 'FC Goa'],
  ['def4', 'DEF', 4.5, 'Bengaluru FC'],
  ['def5', 'DEF', 4.5, 'Odisha FC'],
  ['def6', 'DEF', 5.0, 'East Bengal'],
  ['def7', 'DEF', 12.0, 'Chennaiyin FC'],
  ['mid1', 'MID', 9.0, 'Mumbai City'],
  ['mid2', 'MID', 8.5, 'Mohun Bagan'],
  ['mid3', 'MID', 8.0, 'FC Goa'],
  ['mid4', 'MID', 7.5, 'Bengaluru FC'],
  ['mid5', 'MID', 6.5, 'Odisha FC'],
  ['mid6', 'MID', 6.5, 'NorthEast United'],
  ['mid7', 'MID', 7.0, 'Mumbai City'], // 4th Mumbai City player when paired with gk1, def1, mid1
  ['mid8', 'MID', 6.0, 'Jamshedpur FC'],
  ['fwd1', 'FWD', 9.0, 'East Bengal'],
  ['fwd2', 'FWD', 8.0, 'Kerala Blasters'],
  ['fwd3', 'FWD', 7.0, 'Punjab FC'],
  ['fwd4', 'FWD', 7.0, 'Hyderabad FC'],
].map(([id, position, price, club]) => ({
  id: String(id),
  name: `Player ${id}`,
  club: String(club),
  position: position as Player['position'],
  price: Number(price),
  active: true,
  avatar: String(id),
}));

// Total cost: 5.0+4.5 + 5.5+5.0+5.0+4.5+4.5 + 9.0+8.5+8.0+7.5+6.5 + 9.0+8.0+7.0 = 97.5 CR (2.5 CR in bank)
const baseSquad: Squad = {
  playerIds: [
    'gk1',
    'gk2',
    'def1',
    'def2',
    'def3',
    'def4',
    'def5',
    'mid1',
    'mid2',
    'mid3',
    'mid4',
    'mid5',
    'fwd1',
    'fwd2',
    'fwd3',
  ],
  startingXI: [
    'gk1',
    'def1',
    'def2',
    'def3',
    'mid1',
    'mid2',
    'mid3',
    'mid4',
    'fwd1',
    'fwd2',
    'fwd3',
  ],
  benchPlayerIds: ['gk2', 'def4', 'def5', 'mid5'],
  captainId: 'mid1',
  viceCaptainId: 'fwd1',
  transferVersion: 0,
};

const openWindow = {
  status: 'draft',
  deadline: new Date(Date.now() + 60 * 60 * 1000),
  matchdayName: 'Gameweek 2',
};

describe('FPL-style free transfer calculations', () => {
  it('1. grants one free transfer per gameweek and computes zero deduction for 1 transfer with 1 FT', () => {
    const summary = calculateTransferSummary({
      openingFreeTransfers: 1,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 1,
    });
    expect(summary.freeTransfersUsed).toBe(1);
    expect(summary.extraTransfers).toBe(0);
    expect(summary.pointsDeduction).toBe(0);
    expect(summary.remainingFreeTransfers).toBe(0);
    expect(calculateNextGameweekFreeTransfers(summary.remainingFreeTransfers)).toBe(1);
    expect(formatTransferHitWarning(summary)).toBeNull();
  });

  it('2. rolls over unused free transfers to the next gameweek', () => {
    expect(calculateNextGameweekFreeTransfers(1)).toBe(2);
    expect(calculateNextGameweekFreeTransfers(2)).toBe(3);
    expect(calculateNextGameweekFreeTransfers(3)).toBe(4);
    expect(calculateNextGameweekFreeTransfers(4)).toBe(5);
  });

  it('3. & 8. caps accumulated free transfers at maximum 5 and keeps 5 on rollover', () => {
    expect(calculateNextGameweekFreeTransfers(5)).toBe(5);
    const summary = calculateTransferSummary({
      openingFreeTransfers: 5,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 6,
    });
    expect(summary.freeTransfersUsed).toBe(5);
    expect(summary.extraTransfers).toBe(1);
    expect(summary.pointsDeduction).toBe(4);
    expect(summary.remainingFreeTransfers).toBe(0);
  });

  it('4. 5. 6. 7. calculates points deductions across free and extra transfer counts', () => {
    // 1 transfer with 1 FT = 0 deduction
    expect(
      calculateTransferSummary({
        openingFreeTransfers: 1,
        confirmedTransfersInGameweek: 0,
        pendingTransfersCount: 1,
      }).pointsDeduction,
    ).toBe(0);

    // 2 transfers with 1 FT = -4
    const twoWithOne = calculateTransferSummary({
      openingFreeTransfers: 1,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 2,
    });
    expect(twoWithOne.freeTransfersUsed).toBe(1);
    expect(twoWithOne.extraTransfers).toBe(1);
    expect(twoWithOne.pointsDeduction).toBe(4);
    expect(formatTransferHitWarning(twoWithOne)).toBe(
      'You are making 2 transfers. You have 1 free transfer available. This will cost you 4 points.',
    );

    // 3 transfers with 1 FT = -8
    const threeWithOne = calculateTransferSummary({
      openingFreeTransfers: 1,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 3,
    });
    expect(threeWithOne.freeTransfersUsed).toBe(1);
    expect(threeWithOne.extraTransfers).toBe(2);
    expect(threeWithOne.pointsDeduction).toBe(8);

    // 2 transfers with 2 FTs = 0 deduction
    const twoWithTwo = calculateTransferSummary({
      openingFreeTransfers: 2,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 2,
    });
    expect(twoWithTwo.freeTransfersUsed).toBe(2);
    expect(twoWithTwo.extraTransfers).toBe(0);
    expect(twoWithTwo.pointsDeduction).toBe(0);
    expect(formatTransferHitWarning(twoWithTwo)).toBeNull();
  });

  it('11. tracks cumulative transfers across multiple confirmed batches in the same gameweek, including transferring a player back', () => {
    const playersById = new Map(basePlayers.map((p) => [p.id, p]));
    // Batch 1: mid5 -> mid6 (1 transfer with 1 FT = 0 deduction)
    const batch1Summary = calculateTransferSummary({
      openingFreeTransfers: 1,
      confirmedTransfersInGameweek: 0,
      pendingTransfersCount: 1,
    });
    expect(batch1Summary.pointsDeduction).toBe(0);
    const squadAfterBatch1 = applyTransferPairsToSquad(baseSquad, [
      { outPlayerId: 'mid5', inPlayerId: 'mid6' },
    ]);

    // Batch 2 later in same GW: mid6 -> mid5 (transferring back to previously owned player counts as transfer #2!)
    const batch2Validation = validateTransferBatch(
      squadAfterBatch1,
      [{ outPlayerId: 'mid6', inPlayerId: 'mid5' }],
      basePlayers,
      DEFAULT_RULES,
      openWindow,
    );
    expect(batch2Validation.valid).toBe(true);

    const batch2Summary = calculateTransferSummary({
      openingFreeTransfers: 1,
      confirmedTransfersInGameweek: 1,
      pendingTransfersCount: 1,
    });
    expect(batch2Summary.totalTransfersInGameweek).toBe(2);
    expect(batch2Summary.freeTransfersUsed).toBe(1);
    expect(batch2Summary.extraTransfers).toBe(1);
    expect(batch2Summary.batchPointsDeduction).toBe(4);
    expect(batch2Summary.pointsDeduction).toBe(4);

    const history = buildTransferHistoryEntries({
      uid: 'u1',
      username: 'manager1',
      matchdayId: 'gw2',
      matchdayNumber: 2,
      matchdayName: 'Gameweek 2',
      pairs: [{ outPlayerId: 'mid6', inPlayerId: 'mid5' }],
      playersById,
      openingFreeTransfers: 1,
      confirmedTransfersBeforeBatch: 1,
      batchId: 'b2',
      confirmedAtIso: '2026-10-01T10:00:00.000Z',
    });
    expect(history[0].transferNumberInGameweek).toBe(2);
    expect(history[0].usedFreeTransfer).toBe(false);
    expect(history[0].isExtraTransfer).toBe(true);
    expect(history[0].pointsDeduction).toBe(4);
  });
});

describe('Gameweek rollover, multi-fixture gameweeks, and initialization', () => {
  it('9. & 10. grants exactly one FT once per gameweek even across multiple fixtures and repeated runs', () => {
    const gameweeks = buildGameweeks(
      [
        { date: '2026-10-02T14:00:00Z', round: 'Gameweek 3', season: '2026/27' },
        { date: '2026-10-03T14:00:00Z', round: 'Gameweek 3', season: '2026/27' },
        { date: '2026-10-04T14:00:00Z', round: 'Gameweek 3', season: '2026/27' },
      ],
      '2026/27',
    );
    expect(gameweeks).toHaveLength(1);
    expect(gameweeks[0].fixtures).toHaveLength(3);

    const initialState: ManagerTransferState = {
      uid: 'u1',
      username: 'manager1',
      currentMatchdayId: 'gw2',
      currentMatchdayNumber: 2,
      openingFreeTransfers: 2,
      remainingFreeTransfers: 2,
      transfersMadeInCurrentGw: 0,
      pointsDeductionInCurrentGw: 0,
      initialMatchdayId: 'gw1',
      initialMatchdayNumber: 1,
      lastGrantedMatchdayId: 'gw2',
      lastGrantedMatchdayNumber: 2,
    };

    const firstPass = computeGameweekRolloverGrants({
      states: [initialState],
      existingGrantIds: new Set<string>(),
      targetMatchdayId: gameweeks[0].id,
      targetMatchdayNumber: 3,
      actorUid: 'admin1',
    });
    expect(firstPass.grants).toHaveLength(1);
    expect(firstPass.updatedStates[0].openingFreeTransfers).toBe(3);

    // Re-running the rollover process for the same gameweek grants 0 additional FTs.
    const secondPass = computeGameweekRolloverGrants({
      states: firstPass.updatedStates,
      existingGrantIds: new Set(firstPass.grants.map((g) => g.id)),
      targetMatchdayId: gameweeks[0].id,
      targetMatchdayNumber: 3,
      actorUid: 'admin1',
    });
    expect(secondPass.grants).toHaveLength(0);
    expect(secondPass.updatedStates).toHaveLength(0);
  });

  it('20. initializes balances for existing managers without granting past-gameweek rollovers', () => {
    const result = computeInitialManagerStates({
      managers: [
        { uid: 'u1', username: 'alpha' }, // uses default (1)
        { uid: 'u2', username: 'beta', initialFreeTransfers: 3 }, // admin-adjusted
        { uid: 'u3', username: 'gamma' }, // already initialized
      ],
      existingStateUids: new Set(['u3']),
      targetMatchdayId: 'gw5',
      targetMatchdayNumber: 5,
      defaultInitialFreeTransfers: 1,
      actorUid: 'admin1',
    });

    expect(result.states).toHaveLength(2);
    expect(result.states.find((s) => s.uid === 'u1')?.openingFreeTransfers).toBe(1);
    expect(result.states.find((s) => s.uid === 'u2')?.openingFreeTransfers).toBe(3);
    expect(result.grants).toHaveLength(2);
    expect(result.grants[0].grantType).toBe('season_initialization');
  });
});

describe('Transfer validation, deadline locking, and duplicate submission prevention', () => {
  it('12. enforces same-position replacement validation', () => {
    const result = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'mid5', inPlayerId: 'fwd4' }],
      basePlayers,
      DEFAULT_RULES,
      openWindow,
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('must match');
  });

  it('13. enforces squad budget validation (100 CR)', () => {
    // baseSquad is 97.5 CR (2.5 CR in bank). Replacing def5 (4.5) with def7 (12.0) = 105.0 CR.
    const result = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'def5', inPlayerId: 'def7' }],
      basePlayers,
      DEFAULT_RULES,
      openWindow,
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('Budget exceeded'))).toBe(true);
  });

  it('14. enforces maximum three players from one club', () => {
    // baseSquad already has 3 Mumbai City players: gk1, def1, mid1.
    // Replacing mid5 (Odisha FC) with mid7 (Mumbai City) would make 4 Mumbai City players.
    const result = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'mid5', inPlayerId: 'mid7' }],
      basePlayers,
      DEFAULT_RULES,
      openWindow,
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('no more than 3 players from Mumbai City'))).toBe(
      true,
    );
  });

  it('15. locks transfers after the gameweek deadline or when gameweek is published', () => {
    const expired = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'mid5', inPlayerId: 'mid6' }],
      basePlayers,
      DEFAULT_RULES,
      {
        status: 'draft',
        deadline: new Date(Date.now() - 1000),
        matchdayName: 'Gameweek 2',
      },
    );
    expect(expired.valid).toBe(false);
    expect(expired.errors[0]).toContain('deadline');

    const published = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'mid5', inPlayerId: 'mid6' }],
      basePlayers,
      DEFAULT_RULES,
      {
        status: 'published',
        deadline: new Date(Date.now() + 60 * 60 * 1000),
        matchdayName: 'Gameweek 2',
      },
    );
    expect(published.valid).toBe(false);
    expect(published.errors[0]).toContain('closed');
  });

  it('16. prevents duplicate or stale transfer submissions', () => {
    expect(
      canAcceptTransferSubmission({
        submissionId: 'sub-1',
        lastSubmissionId: 'sub-1',
        expectedTransferVersion: 0,
        actualTransferVersion: 0,
      }).ok,
    ).toBe(false);

    expect(
      canAcceptTransferSubmission({
        submissionId: 'sub-2',
        lastSubmissionId: 'sub-1',
        expectedTransferVersion: 0,
        actualTransferVersion: 1,
      }).ok,
    ).toBe(false);

    expect(
      canAcceptTransferSubmission({
        submissionId: 'sub-2',
        lastSubmissionId: 'sub-1',
        expectedTransferVersion: 1,
        actualTransferVersion: 1,
      }).ok,
    ).toBe(true);
  });

  it('transfers captaincy cleanly to incoming player when captain is transferred out', () => {
    // Replacing captain mid1 (Mumbai City) with mid8 (Jamshedpur FC) keeps valid 15-man squad & captain
    const result = validateTransferBatch(
      baseSquad,
      [{ outPlayerId: 'mid1', inPlayerId: 'mid8' }],
      basePlayers,
      DEFAULT_RULES,
      openWindow,
    );
    expect(result.valid).toBe(true);
    expect(result.nextSquad?.captainId).toBe('mid8');
    expect(result.nextSquad?.startingXI).toContain('mid8');
  });

  it('skips a stale configured draft matchday with a past deadline and selects the next upcoming gameweek', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    const selected = selectUpcomingMatchday(
      [
        {
          id: 'matchday_4',
          number: 4,
          status: 'draft',
          deadlineMs: Date.parse('2026-10-30T14:00:00Z'),
          autoGenerated: false,
        },
        {
          id: 'gw_8',
          number: 8,
          status: 'draft',
          deadlineMs: Date.parse('2026-12-04T14:00:00Z'),
          autoGenerated: true,
        },
        {
          id: 'gw_9',
          number: 9,
          status: 'draft',
          deadlineMs: Date.parse('2026-12-11T14:00:00Z'),
          autoGenerated: true,
        },
      ],
      'matchday_4',
      now,
    );
    expect(selected?.id).toBe('gw_9');
  });

  it('locks on the active gameweek after its deadline passes instead of jumping to future gameweeks', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    const matchdays = [
      {
        id: 'gw_8',
        number: 8,
        status: 'draft',
        deadlineMs: Date.parse('2026-12-09T12:30:00Z'),
        startAtMs: Date.parse('2026-12-09T14:00:00Z'),
        endAtMs: Date.parse('2026-12-12T14:00:00Z'),
        autoGenerated: true,
        freeTransfersGranted: true,
      },
      {
        id: 'gw_9',
        number: 9,
        status: 'draft',
        deadlineMs: Date.parse('2026-12-15T12:30:00Z'),
        startAtMs: Date.parse('2026-12-15T14:00:00Z'),
        endAtMs: Date.parse('2026-12-18T14:00:00Z'),
        autoGenerated: true,
        freeTransfersGranted: false,
      },
    ];

    const active = selectActiveGameweek(matchdays, {
      configuredMatchdayId: 'gw_8',
      transfersInitialized: true,
      nowMs: now,
    });
    expect(active?.id).toBe('gw_8');

    // Even before transfersInitialized is set, a live in-progress gameweek stays locked until it finishes.
    const liveActive = selectActiveGameweek(matchdays, {
      configuredMatchdayId: 'matchday_4',
      transfersInitialized: false,
      nowMs: now,
    });
    expect(liveActive?.id).toBe('gw_8');

    // Once GW 8 is published, the next upcoming open gameweek (GW 9) is selected.
    const afterPublish = selectActiveGameweek(
      [{ ...matchdays[0], status: 'published' }, matchdays[1]],
      {
        configuredMatchdayId: 'gw_8',
        transfersInitialized: true,
        nowMs: now,
      },
    );
    expect(afterPublish?.id).toBe('gw_9');
  });

  it('opens GW 10 immediately via selectUpcomingMatchday once GW 9 deadline passes and rolls over free transfers', () => {
    const nowAfterGw9Deadline = Date.parse('2026-12-10T16:00:00Z');
    const upcoming = selectUpcomingMatchday(
      [
        {
          id: 'gw_9',
          number: 9,
          status: 'draft',
          deadlineMs: Date.parse('2026-12-10T15:00:00Z'),
          autoGenerated: true,
        },
        {
          id: 'gw_10',
          number: 10,
          status: 'draft',
          deadlineMs: Date.parse('2026-12-17T15:00:00Z'),
          autoGenerated: true,
        },
      ],
      'gw_9',
      nowAfterGw9Deadline,
    );
    expect(upcoming?.id).toBe('gw_10');

    const gw9State: ManagerTransferState = {
      uid: 'u1',
      username: 'manager1',
      currentMatchdayId: 'gw_9',
      currentMatchdayNumber: 9,
      openingFreeTransfers: 2,
      remainingFreeTransfers: 1,
      transfersMadeInCurrentGw: 1,
      pointsDeductionInCurrentGw: 0,
      initialMatchdayId: 'gw_8',
      initialMatchdayNumber: 8,
      lastGrantedMatchdayId: 'gw_9',
      lastGrantedMatchdayNumber: 9,
    };

    const gw10Balance = resolveEffectiveTransferBalance({
      transferState: gw9State,
      gwSummary: null,
      targetMatchdayId: 'gw_10',
      targetMatchdayNumber: 10,
    });
    expect(gw10Balance.ready).toBe(true);
    expect(gw10Balance.needsRollover).toBe(true);
    expect(gw10Balance.openingFreeTransfers).toBe(2); // 1 remaining + 1 new = 2
    expect(gw10Balance.confirmedTransfersInGw).toBe(0);

    // Skipping multiple gameweeks caps at 5.
    const gw15Balance = resolveEffectiveTransferBalance({
      transferState: gw9State,
      gwSummary: null,
      targetMatchdayId: 'gw_15',
      targetMatchdayNumber: 15,
    });
    expect(gw15Balance.openingFreeTransfers).toBe(5);
  });
});
