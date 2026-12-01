/** Builds an unsigned JWT-shaped token whose `exp` is `expInSec` from now (negative = expired). */
export function makeJwt(expInSec: number, sub = 'TEST01'): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub, iat: now, exp: now + expInSec })}.signature_part_xyz`;
}
