export const SYNTHETIC_EMAIL_DOMAIN = 'users.touchline.local';

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

/** Normalize user input for a Touchline handle (lowercase letters, digits, underscores). */
export function normalizeUsernameInput(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

/** Check whether a normalized username satisfies Touchline and Firestore constraints. */
export function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username);
}

/** Map a validated username to its internal Firebase Auth email identifier. */
export function usernameToAuthEmail(username: string): string {
  return `${username.trim().toLowerCase()}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

/**
 * Resolve a login identifier to a Firebase Auth email.
 * - If the user entered an email containing `@`, preserve it so legacy email-registered accounts
 *   and admins can still sign in seamlessly.
 * - Otherwise, normalize as a username and map to `<username>@users.touchline.local`.
 */
export function resolveLoginIdentifierToEmail(identifier: string): string | null {
  const trimmed = identifier.trim();
  if (!trimmed) return null;
  if (trimmed.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? trimmed.toLowerCase() : null;
  }
  const normalized = trimmed.toLowerCase();
  if (!isValidUsername(normalized)) return null;
  return usernameToAuthEmail(normalized);
}
