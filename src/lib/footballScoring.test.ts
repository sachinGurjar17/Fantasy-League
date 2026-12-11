import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOOTBALL_SCORING,
  type PlayerMatchStats,
  type Position,
  type Squad,
} from '../types';
import {
  calculateGameweekPlayerScores,
  calculatePlayerMatchPoints,
  canEditGameweekScores,
} from './footballScoring';
import { scoreSquad } from './validation';

function stats(
  positionAtMatch: Position,
  updates: Partial<PlayerMatchStats> = {},
): PlayerMatchStats {
  return {
    playerId: 'player-1',
    fixtureId: 'fixture-1',
    matchdayId: 'gw-1',
    positionAtMatch,
    minutes: 0,
    goals: 0,
    assists: 0,
    goalsConceded: 0,
    saves: 0,
    penaltiesSaved: 0,
    penaltiesMissed: 0,
    yellowCards: 0,
    redCardType: 'none',
    ownGoals: 0,
    clearances: 0,
    blocks: 0,
    interceptions: 0,
    tackles: 0,
    ballRecoveries: 0,
    bonusPoints: 0,
    source: 'manual',
    manualOverride: true,
    ...updates,
  };
}

describe('fixture player points', () => {
  it('awards zero below one minute, one point at 1–59 minutes and two total at 60', () => {
    expect(
      calculatePlayerMatchPoints(stats('MID', { minutes: 0 }), DEFAULT_FOOTBALL_SCORING).appearance,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(stats('MID', { minutes: 1 }), DEFAULT_FOOTBALL_SCORING).appearance,
    ).toBe(1);
    expect(
      calculatePlayerMatchPoints(stats('MID', { minutes: 59 }), DEFAULT_FOOTBALL_SCORING)
        .appearance,
    ).toBe(1);
    expect(
      calculatePlayerMatchPoints(stats('MID', { minutes: 60 }), DEFAULT_FOOTBALL_SCORING)
        .appearance,
    ).toBe(2);
  });

  it('uses the goalkeeper, defender, midfielder and forward goal values', () => {
    expect(
      ['GK', 'DEF', 'MID', 'FWD'].map(
        (position) =>
          calculatePlayerMatchPoints(
            stats(position as Position, { goals: 1 }),
            DEFAULT_FOOTBALL_SCORING,
          ).goals,
      ),
    ).toEqual([10, 6, 5, 4]);
  });

  it('awards assist points for every assist', () => {
    expect(
      calculatePlayerMatchPoints(stats('FWD', { assists: 2 }), DEFAULT_FOOTBALL_SCORING).assists,
    ).toBe(6);
  });

  it('requires 60 minutes and no goals conceded on the pitch for clean sheets', () => {
    expect(
      calculatePlayerMatchPoints(stats('GK', { minutes: 59 }), DEFAULT_FOOTBALL_SCORING).cleanSheet,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(stats('GK', { minutes: 60 }), DEFAULT_FOOTBALL_SCORING).cleanSheet,
    ).toBe(4);
    expect(
      calculatePlayerMatchPoints(stats('DEF', { minutes: 60 }), DEFAULT_FOOTBALL_SCORING)
        .cleanSheet,
    ).toBe(4);
    expect(
      calculatePlayerMatchPoints(stats('MID', { minutes: 60 }), DEFAULT_FOOTBALL_SCORING)
        .cleanSheet,
    ).toBe(1);
    expect(
      calculatePlayerMatchPoints(stats('FWD', { minutes: 60 }), DEFAULT_FOOTBALL_SCORING)
        .cleanSheet,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(
        stats('DEF', { minutes: 90, goalsConceded: 1 }),
        DEFAULT_FOOTBALL_SCORING,
      ).cleanSheet,
    ).toBe(0);
  });

  it('awards goalkeeper saves by floor division at 2, 3, 6 and 8 saves', () => {
    expect(
      [2, 3, 6, 8].map(
        (saves) =>
          calculatePlayerMatchPoints(stats('GK', { saves }), DEFAULT_FOOTBALL_SCORING).saves,
      ),
    ).toEqual([0, 1, 2, 2]);
    expect(
      calculatePlayerMatchPoints(stats('DEF', { saves: 9 }), DEFAULT_FOOTBALL_SCORING).saves,
    ).toBe(0);
  });

  it('awards penalty saves only to goalkeepers', () => {
    expect(
      calculatePlayerMatchPoints(stats('GK', { penaltiesSaved: 1 }), DEFAULT_FOOTBALL_SCORING)
        .penaltiesSaved,
    ).toBe(5);
    expect(
      calculatePlayerMatchPoints(stats('DEF', { penaltiesSaved: 1 }), DEFAULT_FOOTBALL_SCORING)
        .penaltiesSaved,
    ).toBe(0);
  });

  it('deducts goals conceded for goalkeepers and defenders using floor division only', () => {
    expect(
      [1, 2, 3, 4].map(
        (goalsConceded) =>
          calculatePlayerMatchPoints(stats('GK', { goalsConceded }), DEFAULT_FOOTBALL_SCORING)
            .goalsConceded,
      ),
    ).toEqual([0, -1, -1, -2]);
    expect(
      [1, 2, 3, 4].map(
        (goalsConceded) =>
          calculatePlayerMatchPoints(stats('DEF', { goalsConceded }), DEFAULT_FOOTBALL_SCORING)
            .goalsConceded,
      ),
    ).toEqual([0, -1, -1, -2]);
    expect(
      calculatePlayerMatchPoints(stats('MID', { goalsConceded: 4 }), DEFAULT_FOOTBALL_SCORING)
        .goalsConceded,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(stats('FWD', { goalsConceded: 4 }), DEFAULT_FOOTBALL_SCORING)
        .goalsConceded,
    ).toBe(0);
  });

  it('counts a yellow plus one second-yellow dismissal without duplicating the dismissal card', () => {
    expect(
      calculatePlayerMatchPoints(stats('MID', { yellowCards: 1 }), DEFAULT_FOOTBALL_SCORING)
        .yellowCards,
    ).toBe(-1);
    expect(
      calculatePlayerMatchPoints(
        stats('MID', { redCardType: 'straight' }),
        DEFAULT_FOOTBALL_SCORING,
      ).redCard,
    ).toBe(-3);
    const secondYellow = calculatePlayerMatchPoints(
      stats('MID', { yellowCards: 1, redCardType: 'second-yellow' }),
      DEFAULT_FOOTBALL_SCORING,
    );
    expect(secondYellow.yellowCards + secondYellow.redCard).toBe(-4);
    expect(
      calculatePlayerMatchPoints(
        stats('MID', { yellowCards: 0, redCardType: 'second-yellow' }),
        DEFAULT_FOOTBALL_SCORING,
      ).total,
    ).toBe(-3);
  });

  it('deducts own goals and missed penalties', () => {
    const score = calculatePlayerMatchPoints(
      stats('FWD', { ownGoals: 1, penaltiesMissed: 1 }),
      DEFAULT_FOOTBALL_SCORING,
    );
    expect(score.ownGoals).toBe(-2);
    expect(score.penaltiesMissed).toBe(-2);
  });

  it('awards a defender the CBIT threshold once', () => {
    expect(
      calculatePlayerMatchPoints(
        stats('DEF', { clearances: 4, blocks: 2, interceptions: 2, tackles: 1 }),
        DEFAULT_FOOTBALL_SCORING,
      ).defensiveContributions,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(
        stats('DEF', { clearances: 4, blocks: 2, interceptions: 2, tackles: 2 }),
        DEFAULT_FOOTBALL_SCORING,
      ).defensiveContributions,
    ).toBe(2);
    expect(
      calculatePlayerMatchPoints(stats('DEF', { clearances: 15 }), DEFAULT_FOOTBALL_SCORING)
        .defensiveContributions,
    ).toBe(2);
  });

  it('awards midfielder and forward CBIRT thresholds once', () => {
    const actions = { clearances: 4, blocks: 2, interceptions: 2, tackles: 2, ballRecoveries: 1 };
    expect(
      calculatePlayerMatchPoints(stats('MID', actions), DEFAULT_FOOTBALL_SCORING)
        .defensiveContributions,
    ).toBe(0);
    expect(
      calculatePlayerMatchPoints(
        stats('MID', { ...actions, ballRecoveries: 2 }),
        DEFAULT_FOOTBALL_SCORING,
      ).defensiveContributions,
    ).toBe(2);
    expect(
      calculatePlayerMatchPoints(
        stats('FWD', { ...actions, ballRecoveries: 2 }),
        DEFAULT_FOOTBALL_SCORING,
      ).defensiveContributions,
    ).toBe(2);
    expect(
      calculatePlayerMatchPoints(
        stats('GK', { clearances: 20, ballRecoveries: 20 }),
        DEFAULT_FOOTBALL_SCORING,
      ).defensiveContributions,
    ).toBe(0);
  });

  it('accepts manual tied bonus values', () => {
    const first = calculatePlayerMatchPoints(
      stats('MID', { bonusPoints: 2 }),
      DEFAULT_FOOTBALL_SCORING,
    );
    const tied = calculatePlayerMatchPoints(
      stats('DEF', { bonusPoints: 2 }),
      DEFAULT_FOOTBALL_SCORING,
    );
    expect(first.bonus).toBe(2);
    expect(tied.bonus).toBe(2);
  });

  it('aggregates multiple fixtures without adding points twice on recalculation', () => {
    const player = {
      id: 'player-1',
      name: 'Player',
      club: 'Club',
      position: 'MID' as const,
      price: 5,
      active: true,
      avatar: 'p',
    };
    const fixtures = [
      { id: 'fixture-1', stats: [stats('MID', { minutes: 60, goals: 1 })] },
      {
        id: 'fixture-2',
        stats: [stats('MID', { fixtureId: 'fixture-2', minutes: 30, assists: 1 })],
      },
    ];
    const first = calculateGameweekPlayerScores(fixtures, [player], DEFAULT_FOOTBALL_SCORING);
    const second = calculateGameweekPlayerScores(fixtures, [player], DEFAULT_FOOTBALL_SCORING);
    expect(first['player-1'].points).toBe(12);
    expect(first['player-1'].played).toBe(true);
    expect(Object.keys(first['player-1'].fixtureBreakdowns)).toHaveLength(2);
    expect(second).toEqual(first);
  });
});

const autosubSquad: Squad = {
  playerIds: [
    'g1',
    'g2',
    'd1',
    'd2',
    'd3',
    'd4',
    'd5',
    'm1',
    'm2',
    'm3',
    'm4',
    'm5',
    'f1',
    'f2',
    'f3',
  ],
  startingXI: ['g1', 'd1', 'd2', 'd3', 'd4', 'm1', 'm2', 'm3', 'f1', 'f2', 'f3'],
  benchPlayerIds: ['g2', 'd5', 'm4', 'm5'],
  captainId: 'f1',
  viceCaptainId: 'f2',
};
const positions: Record<string, Position> = {
  g1: 'GK',
  g2: 'GK',
  d1: 'DEF',
  d2: 'DEF',
  d3: 'DEF',
  d4: 'DEF',
  d5: 'DEF',
  m1: 'MID',
  m2: 'MID',
  m3: 'MID',
  m4: 'MID',
  m5: 'MID',
  f1: 'FWD',
  f2: 'FWD',
  f3: 'FWD',
};

describe('gameweek squad scoring', () => {
  it('doubles the captain and uses a 2x vice-captain only when the captain did not play', () => {
    const captainPlayed = scoreSquad(autosubSquad, { f1: 10, f2: 8 }, { f1: true, f2: true }, 2, 2);
    expect(captainPlayed.totalPoints).toBe(28);
    const captainAbsent = scoreSquad(
      autosubSquad,
      { f1: 10, f2: 8 },
      { f1: false, f2: true },
      2,
      2,
    );
    expect(captainAbsent.totalPoints).toBe(16);
    expect(
      scoreSquad(autosubSquad, { f1: 10, f2: 8 }, { f1: false, f2: false }, 2, 2).totalPoints,
    ).toBe(0);
  });

  it('substitutes bench players in order while preserving a valid formation and reserve goalkeeper', () => {
    const score = scoreSquad(
      autosubSquad,
      {
        g1: 2,
        g2: 5,
        d1: 9,
        d2: 2,
        d3: 2,
        d4: 2,
        d5: 3,
        m1: 9,
        m2: 2,
        m3: 2,
        m4: 4,
        m5: 1,
        f1: 2,
        f2: 2,
        f3: 2,
      },
      { g1: true, g2: false, d1: false, m1: false },
      2,
      2,
      positions,
    );
    expect(score.basePoints).toBe(25);
    expect(score.totalPoints).toBe(27);

    const keeperOut = scoreSquad(
      autosubSquad,
      { g1: 0, g2: 5, d1: 1, d2: 1, d3: 1, d4: 1, m1: 1, m2: 1, m3: 1, f1: 1, f2: 1, f3: 1 },
      { g1: false, g2: true },
      2,
      2,
      positions,
    );
    expect(keeperOut.basePoints).toBe(15);

    // 3-4-3 XI where 1 DEF (d3) and 1 MID (m3) miss, and bench order is [g2, m4, d4, d5]:
    // Bench #1 (m4) should still enter alongside Bench #2 (d4) because d4 restores 3 DEF.
    const multiSubSquad = {
      ...autosubSquad,
      startingXI: ['g1', 'd1', 'd2', 'd3', 'm1', 'm2', 'm3', 'f1', 'f2', 'f3', 'm5'],
      benchPlayerIds: ['g2', 'm4', 'd4', 'd5'],
    };
    const multiSub = scoreSquad(
      multiSubSquad,
      {
        g1: 2,
        d1: 2,
        d2: 2,
        d3: 0,
        d4: 6,
        d5: 1,
        m1: 2,
        m2: 2,
        m3: 0,
        m4: 8,
        m5: 2,
        f1: 2,
        f2: 2,
        f3: 2,
      },
      { g1: true, g2: false, d3: false, m3: false, m4: true, d4: true, d5: true },
      2,
      2,
      positions,
    );
    // Remaining 9 starters = 18 pts + m4 (8) + d4 (6) = 32 base + 2 captain = 34
    expect(multiSub.basePoints).toBe(32);
    expect(multiSub.totalPoints).toBe(34);
  });

  it('does not edit a published gameweek until it has been explicitly reopened', () => {
    expect(canEditGameweekScores('published')).toBe(false);
    expect(canEditGameweekScores('draft')).toBe(true);
  });
});
