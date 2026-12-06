import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, type Player } from '../types';
import { scoreSquad, validateSquad } from './validation';
const players: Player[] = [
  ['p01', 'GK', 5.5],
  ['p02', 'GK', 5],
  ['p03', 'DEF', 5],
  ['p04', 'DEF', 5.5],
  ['p05', 'DEF', 5],
  ['p06', 'DEF', 4.5],
  ['p07', 'DEF', 5.5],
  ['p08', 'DEF', 4],
  ['p09', 'MID', 9],
  ['p10', 'MID', 8.5],
  ['p11', 'MID', 8],
  ['p12', 'MID', 7.5],
  ['p13', 'MID', 7],
  ['p14', 'MID', 6],
  ['p15', 'FWD', 9],
  ['p16', 'FWD', 8],
  ['p17', 'FWD', 7],
  ['p18', 'FWD', 7],
  ['p19', 'DEF', 4.5],
  ['p20', 'MID', 5.5],
  ['p21', 'FWD', 6],
  ['p22', 'GK', 4.5],
  ['p23', 'DEF', 4],
  ['p24', 'MID', 5],
].map(([id, position, price], index) => ({
  id: String(id),
  name: `Test player ${String(id).slice(1)}`,
  club: `Test club ${index % 8}`,
  position: String(position) as Player['position'],
  price: Number(price),
  active: true,
  avatar: String(id),
}));
const squad = {
  playerIds: [
    'p01',
    'p02',
    'p03',
    'p04',
    'p05',
    'p06',
    'p07',
    'p09',
    'p10',
    'p11',
    'p12',
    'p13',
    'p15',
    'p16',
    'p17',
  ],
  startingXI: ['p01', 'p03', 'p04', 'p05', 'p09', 'p10', 'p11', 'p12', 'p13', 'p15', 'p16'],
  benchPlayerIds: ['p02', 'p06', 'p07', 'p17'],
  captainId: 'p09',
  viceCaptainId: 'p15',
};
describe('squad validation', () => {
  it('accepts the default valid squad within budget', () =>
    expect(validateSquad(squad, players, DEFAULT_RULES)).toEqual([]));
  it('rejects an over-budget squad', () => {
    const expensive = players.map((p) => (p.id === 'p01' ? { ...p, price: 100 } : p));
    expect(validateSquad(squad, expensive, DEFAULT_RULES)).toContain(
      'Budget exceeded by 94.5 credits.',
    );
  });
  it('checks squad count, positional limits, starting XI and bench', () => {
    expect(
      validateSquad({ ...squad, playerIds: squad.playerIds.slice(1) }, players, DEFAULT_RULES).join(
        ' ',
      ),
    ).toContain('Select exactly 15 players');
    expect(
      validateSquad({ ...squad, benchPlayerIds: ['p02'] }, players, DEFAULT_RULES).join(' '),
    ).toContain('Starting XI and bench');
  });
  it('requires different captain and vice-captain in the starting XI', () => {
    expect(
      validateSquad({ ...squad, viceCaptainId: squad.captainId }, players, DEFAULT_RULES),
    ).toContain('Captain and vice-captain must be different players.');
    expect(validateSquad({ ...squad, captainId: 'p02' }, players, DEFAULT_RULES)).toContain(
      'Captain and vice-captain must be in the starting XI.',
    );
  });
});
describe('fantasy scoring', () => {
  it('applies captain and vice multipliers to starting players', () => {
    const score = scoreSquad(
      squad,
      { p01: 2, p03: 2, p04: 2, p05: 2, p09: 10, p10: 2, p11: 2, p12: 2, p13: 2, p15: 8, p16: 2 },
      {},
      2,
      1.5,
    );
    expect(score).toEqual({
      basePoints: 36,
      captainBonus: 10,
      viceCaptainBonus: 0,
      totalPoints: 46,
    });
  });
  it('gives the vice multiplier only when the captain did not play, and zeros unplayed points', () => {
    const score = scoreSquad(
      squad,
      { p01: 2, p03: 2, p04: 2, p05: 2, p09: 10, p10: 2, p11: 2, p12: 2, p13: 2, p15: 8, p16: 2 },
      { p09: false },
      2,
      2,
    );
    expect(score.basePoints).toBe(26);
    expect(score.captainBonus).toBe(0);
    expect(score.viceCaptainBonus).toBe(8);
    expect(score.totalPoints).toBe(34);
  });
  it('does not boost vice-captain while captain played', () => {
    const score = scoreSquad(
      squad,
      { p01: 2, p03: 2, p04: 2, p05: 2, p09: 10, p10: 2, p11: 2, p12: 2, p13: 2, p15: 8, p16: 2 },
      { p09: true },
      2,
      1.5,
    );
    expect(score.viceCaptainBonus).toBe(0);
  });
});
