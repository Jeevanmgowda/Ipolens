/**
 * App lock rules shared by the browser and the server (no browser or Node APIs here).
 */

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;
/** Wrong PINs in a row (across all of the account's devices) before the device is signed out. */
export const MAX_PIN_ATTEMPTS = 5;

export const AUTO_LOCK_OPTIONS: ReadonlyArray<{ seconds: number; label: string }> = [
  { seconds: 0, label: 'Immediately' },
  { seconds: 60, label: 'After 1 minute' },
  { seconds: 5 * 60, label: 'After 5 minutes' },
  { seconds: 15 * 60, label: 'After 15 minutes' },
  { seconds: 60 * 60, label: 'After 1 hour' },
];
export const DEFAULT_AUTO_LOCK_SECONDS = 60;

export function isValidAutoLockSeconds(value: unknown): value is number {
  return typeof value === 'number' && AUTO_LOCK_OPTIONS.some((o) => o.seconds === value);
}

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === 'string' && new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`).test(pin);
}

/** PINs that are too easy to guess (repeated or sequential digits). */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const asc = '01234567890123456789';
  const desc = '98765432109876543210';
  return asc.includes(pin) || desc.includes(pin);
}

/** Why a new PIN is not acceptable, or null when it is. */
export function newPinProblem(pin: unknown): string | null {
  if (!isValidPin(pin)) return `PIN must be ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits.`;
  if (isWeakPin(pin)) return 'That PIN is too easy to guess. Avoid repeated or sequential digits.';
  return null;
}
