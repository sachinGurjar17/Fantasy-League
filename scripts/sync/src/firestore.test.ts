import { describe, expect, it } from 'vitest';
import { playerFields } from './firestore.js';

describe('Firestore GOAL API import safeguards', () => {
  it('preserves manual price, active flag, and manually overridden profile fields', () => {
    const patch = playerFields(
      {
        goalApiId: 'player-12',
        goalApiExternalId: '12',
        name: 'API Name',
        teamName: 'API Club',
        position: 'FWD',
        imageUrl: 'https://example.test/player.png',
        aggregateStatistics: { goals: '3' },
      },
      'gap_player-12',
      {
        price: 12.5,
        active: true,
        name: 'Corrected Name',
        position: 'MID',
        manualOverrideFields: ['name', 'position'],
      },
    );
    expect(patch).not.toHaveProperty('price');
    expect(patch).not.toHaveProperty('active');
    expect(patch.name).toBeUndefined();
    expect(patch.position).toBeUndefined();
    expect(patch.club).toBe('API Club');
    expect(patch.source).toBe('goal-api');
  });

  it('starts new provider players inactive and without an invented price or position', () => {
    const newPlayer = playerFields(
      { goalApiId: 'player-44', name: 'New Player', aggregateStatistics: {} },
      'gap_player-44',
      undefined,
    );
    expect(newPlayer).toMatchObject({
      price: 0,
      active: false,
      fantasyPriceSet: false,
      needsReview: true,
      reviewReasons: ['fantasy_price', 'position', 'club'],
    });
    expect(newPlayer.position).toBeUndefined();
  });
});
