import { describe, expect, it } from 'vitest';
import {
  isValidUsername,
  normalizeUsernameInput,
  resolveLoginIdentifierToEmail,
  usernameToAuthEmail,
} from './authIdentity';

describe('authIdentity', () => {
  it('normalizes and validates usernames consistently', () => {
    expect(normalizeUsernameInput('Arjun_FC 10!')).toBe('arjun_fc10');
    expect(isValidUsername('arjun_fc')).toBe(true);
    expect(isValidUsername('ab')).toBe(false);
    expect(isValidUsername('bad-name')).toBe(false);
  });

  it('maps usernames to synthetic internal emails', () => {
    expect(usernameToAuthEmail('arjun_fc')).toBe('arjun_fc@users.touchline.local');
  });

  it('resolves both usernames and legacy email addresses for sign-in', () => {
    expect(resolveLoginIdentifierToEmail('arjun_fc')).toBe('arjun_fc@users.touchline.local');
    expect(resolveLoginIdentifierToEmail('  ARJUN_10  ')).toBe('arjun_10@users.touchline.local');
    expect(resolveLoginIdentifierToEmail('Manager@Gmail.com')).toBe('manager@gmail.com');
    expect(resolveLoginIdentifierToEmail('x')).toBeNull();
    expect(resolveLoginIdentifierToEmail('not-valid')).toBeNull();
    expect(resolveLoginIdentifierToEmail('bad@email')).toBeNull();
  });
});
