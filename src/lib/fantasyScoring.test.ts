import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../types';
import { calculateSeasonRows } from './fantasyScoring';
import type { Squad } from '../types';
const squad: Squad = {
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
  startingXI: ['g1', 'd1', 'd2', 'd3', 'm1', 'm2', 'm3', 'm4', 'f1', 'f2', 'f3'],
  benchPlayerIds: ['g2', 'd4', 'd5', 'm5'],
  captainId: 'f1',
  viceCaptainId: 'f2',
};
const managers = [{ uid: 'u1', username: 'keeper', squad }];
describe('client-derived scoring', () => {
  it('derives a captain-boosted matchday and season total from base scores', () => {
    const rows = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 10, played: true }, f2: { points: 8, played: true } } },
      DEFAULT_RULES,
    );
    expect(rows[0].matchdays.md1).toBe(28);
    expect(rows[0].points).toBe(28);
  });
  it('gives vice-captain multiplier only when captain did not play', () => {
    const rows = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 10, played: false }, f2: { points: 8, played: true } } },
      DEFAULT_RULES,
    );
    expect(rows[0].matchdays.md1).toBe(16);
  });
  it('replaces a corrected published score instead of adding it twice', () => {
    const before = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 5, played: true } } },
      DEFAULT_RULES,
    );
    const corrected = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 8, played: true } } },
      DEFAULT_RULES,
    );
    expect(before[0].points).toBe(10);
    expect(corrected[0].points).toBe(16);
  });
  it('sums published matchdays and ranks by derived total', () => {
    const rows = calculateSeasonRows(
      [
        { uid: 'a', username: 'alpha', squad },
        { uid: 'b', username: 'beta', squad: { ...squad, captainId: 'f2' } },
      ],
      { md1: { f1: { points: 5, played: true } }, md2: { f1: { points: 7, played: true } } },
      DEFAULT_RULES,
    );
    expect(rows[0].username).toBe('alpha');
    expect(rows[0].points).toBe(24);
    expect(rows[0].matchdays).toEqual({ md1: 10, md2: 14 });
  });

  it('17. applies extra transfer deduction once to the gameweek total on the gameweek leaderboard', () => {
    // Example from spec: Starting XI = 65, Captain bonus = 8 (f1 scores 8), deduction = -4 => 69.
    const rows = calculateSeasonRows(
      managers,
      {
        md1: {
          g1: { points: 6, played: true },
          d1: { points: 6, played: true },
          d2: { points: 6, played: true },
          d3: { points: 5, played: true },
          m1: { points: 6, played: true },
          m2: { points: 6, played: true },
          m3: { points: 6, played: true },
          m4: { points: 6, played: true },
          f1: { points: 8, played: true },
          f2: { points: 5, played: true },
          f3: { points: 5, played: true },
        },
      },
      DEFAULT_RULES,
      {},
      {
        deductionsByMatchday: { md1: { u1: 4 } },
      },
    );
    expect(rows[0].grossMatchdays.md1).toBe(73); // 65 + 8 captain bonus
    expect(rows[0].deductionsByMatchday.md1).toBe(4);
    expect(rows[0].matchdays.md1).toBe(69);
    expect(rows[0].points).toBe(69);
  });

  it('18. computes cumulative season points across multiple gameweeks with snapshot preservation and deductions', () => {
    const gw2Squad: Squad = {
      ...squad,
      playerIds: squad.playerIds.map((id) => (id === 'f3' ? 'f4' : id)),
      startingXI: squad.startingXI.map((id) => (id === 'f3' ? 'f4' : id)),
    };
    const rows = calculateSeasonRows(
      [{ uid: 'u1', username: 'keeper', squad: gw2Squad }],
      {
        md1: { f1: { points: 5, played: true }, f3: { points: 6, played: true }, f4: { points: 20, played: true } },
        md2: { f1: { points: 7, played: true }, f3: { points: 0, played: true }, f4: { points: 9, played: true } },
      },
      DEFAULT_RULES,
      {},
      {
        matchdayNumbers: { md1: 1, md2: 2 },
        squadsByMatchday: {
          md1: { u1: squad },
          md2: { u1: gw2Squad },
        },
        deductionsByMatchday: {
          md1: { u1: 0 },
          md2: { u1: 4 },
        },
      },
    );
    // GW1 uses md1 snapshot (f3=6, f1=5*2=10 => 16, f4 ignored)
    expect(rows[0].matchdays.md1).toBe(16);
    // GW2 uses md2 snapshot (f1=7*2=14, f4=9 => 23 gross - 4 hit = 19 net)
    expect(rows[0].grossMatchdays.md2).toBe(23);
    expect(rows[0].matchdays.md2).toBe(19);
    expect(rows[0].points).toBe(35);
    expect(rows[0].transferDeduction).toBe(4);
  });

  it('19. recalculates gameweek scores without duplicating transfer deductions', () => {
    const firstCalc = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 5, played: true } } },
      DEFAULT_RULES,
      {},
      { deductionsByMatchday: { md1: { u1: 4 } } },
    );
    const secondCalc = calculateSeasonRows(
      managers,
      { md1: { f1: { points: 8, played: true } } },
      DEFAULT_RULES,
      {},
      { deductionsByMatchday: { md1: { u1: 4 } } },
    );
    expect(firstCalc[0].points).toBe(6); // 10 - 4
    expect(secondCalc[0].points).toBe(12); // 16 - 4 (not 16 - 8!)
    expect(secondCalc[0].transferDeduction).toBe(4);
  });
});
