import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../types';
import {
  calculateSeasonRows,
  computeGameweekWinners,
  computeOverallWinners,
  getGameweekLeaderboardRows,
} from './fantasyScoring';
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

  it('computes per-gameweek winners and overall season winner accurately including ties and transfer hits', () => {
    const u1Squad = squad;
    const u2Squad: Squad = { ...squad, captainId: 'f2', viceCaptainId: 'f1' };
    const u3Squad: Squad = { ...squad, captainId: 'm1', viceCaptainId: 'f1' };
    const rows = calculateSeasonRows(
      [
        { uid: 'u1', username: 'alpha', squad: u1Squad },
        { uid: 'u2', username: 'beta', squad: u2Squad },
        { uid: 'u3', username: 'gamma', squad: u3Squad },
      ],
      {
        gw_1: { f1: { points: 10, played: true }, f2: { points: 8, played: true }, m1: { points: 4, played: true } },
        gw_2: { f1: { points: 5, played: true }, f2: { points: 12, played: true }, m1: { points: 4, played: true } },
      },
      DEFAULT_RULES,
      {},
      {
        matchdayNumbers: { gw_1: 1, gw_2: 2 },
        deductionsByMatchday: {
          gw_1: { u1: 0, u2: 4, u3: 0 },
          gw_2: { u1: 0, u2: 0, u3: 4 },
        },
      },
    );

    // GW1: u1 = 32 (f1*2+f2+m1), u2 = 30-4 = 26, u3 = 26 => winner alpha (32)
    // GW2: u1 = 26, u2 = 33 (f1+f2*2+m1), u3 = 25-4 = 21 => winner beta (33)
    // Overall: beta = 26+33 = 59, alpha = 32+26 = 58, gamma = 47 => overall winner beta
    const gwWinners = computeGameweekWinners(rows, [
      { id: 'gw_2', number: 2, name: 'Gameweek 2', published: '2026-12-10' },
      { id: 'gw_1', number: 1, name: 'Gameweek 1', published: '2026-12-03' },
    ]);
    expect(gwWinners[0].matchdayId).toBe('gw_2');
    expect(gwWinners[0].winners.map((w) => w.username)).toEqual(['beta']);
    expect(gwWinners[0].topScore).toBe(33);
    expect(gwWinners[1].winners.map((w) => w.username)).toEqual(['alpha']);
    expect(gwWinners[1].topScore).toBe(32);

    const overall = computeOverallWinners(rows);
    expect(overall.topScore).toBe(59);
    expect(overall.winners.map((w) => w.username)).toEqual(['beta']);

    const gw1Table = getGameweekLeaderboardRows(rows, 'gw_1');
    expect(gw1Table.map((r) => `${r.username}:${r.points}:${r.transferDeduction}`)).toEqual([
      'alpha:32:0',
      'beta:26:4',
      'gamma:26:0',
    ]);
  });

  it('allows negative gameweek and overall scores when transfer hits exceed gross points', () => {
    const rows = calculateSeasonRows(
      [
        { uid: 'u1', username: 'zero_plus_hit', squad },
        { uid: 'u2', username: 'two_plus_double_hit', squad: { ...squad, captainId: 'f2' } },
      ],
      {
        gw_9: {
          f1: { points: 0, played: true },
          f2: { points: 1, played: true },
        },
      },
      DEFAULT_RULES,
      {},
      {
        matchdayNumbers: { gw_9: 9 },
        deductionsByMatchday: {
          gw_9: { u1: 4, u2: 8 },
        },
      },
    );

    // u1: 1 gross (f1*2=0, f2=1) - 4 hit = -3; u2: 2 gross (f2*2=2) - 8 hit = -6
    expect(rows[0].username).toBe('zero_plus_hit');
    expect(rows[0].grossPoints).toBe(1);
    expect(rows[0].transferDeduction).toBe(4);
    expect(rows[0].points).toBe(-3);
    expect(rows[1].points).toBe(-6);
    expect(rows[1].matchdays.gw_9).toBe(-6);

    const zeroGrossRows = calculateSeasonRows(
      [{ uid: 'u1', username: 'zero_gross', squad }],
      { gw_9: { f1: { points: 0, played: true } } },
      DEFAULT_RULES,
      {},
      { matchdayNumbers: { gw_9: 9 }, deductionsByMatchday: { gw_9: { u1: 4 } } },
    );
    expect(zeroGrossRows[0].points).toBe(-4);
    expect(zeroGrossRows[0].matchdays.gw_9).toBe(-4);
  });
});
