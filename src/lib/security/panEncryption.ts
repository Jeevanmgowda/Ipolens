import crypto from 'crypto';

/**
 * Enterprise PAN Encryption & Masking Service (AES-256-GCM)
 * Compliant with SEBI privacy guidelines & Indian Digital Personal Data Protection (DPDP) Act.
 */

// Secret encryption key derived from environment.
// Resolved lazily so `next build` (which runs with NODE_ENV=production) does not
// fail when secrets are only present at runtime.
const DEV_ONLY_KEY = 'ipolens_dev_safe_encryption_key_2025';
let cachedKey: Buffer | null = null;

function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  const rawKey = process.env.PAN_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET;
  if (!rawKey) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('PAN_ENCRYPTION_KEY must be set in production to encrypt PAN data.');
    }
    return crypto.createHash('sha256').update(DEV_ONLY_KEY).digest();
  }
  if (!process.env.PAN_ENCRYPTION_KEY && process.env.NODE_ENV === 'production') {
    // Not removed: PANs already stored may be encrypted under this key. But rotating the auth
    // secret would make every stored PAN unreadable and break duplicate / ownership checks.
    console.warn(
      '[PAN Security] PAN_ENCRYPTION_KEY is not set; PANs are encrypted with NEXTAUTH_SECRET. ' +
        'Set PAN_ENCRYPTION_KEY to the current NEXTAUTH_SECRET value before ever rotating it.'
    );
  }
  // Derive 32-byte key using sha256
  cachedKey = crypto.createHash('sha256').update(rawKey).digest();
  return cachedKey;
}

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Encrypts a raw 10-character PAN number using AES-256-GCM.
 * Output format: "iv:authTag:ciphertext" (all in hex).
 */
export function encryptPan(pan: string): string {
  const cleanPan = pan.trim().toUpperCase();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getEncryptionKey(), iv);

  let encrypted = cipher.update(cleanPan, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypts an AES-256-GCM encrypted PAN string.
 * Validates integrity via GCM authentication tag.
 */
export function decryptPan(encryptedPanPayload: string): string {
  if (!encryptedPanPayload || !encryptedPanPayload.includes(':')) {
    // If not encrypted (e.g. legacy plain text), return as is
    return encryptedPanPayload;
  }

  try {
    const parts = encryptedPanPayload.split(':');
    if (parts.length !== 3) {
      return encryptedPanPayload;
    }

    const [ivHex, authTagHex, cipherTextHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, getEncryptionKey(), iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(cipherTextHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted.toUpperCase();
  } catch (err) {
    console.error('[PAN Security] Decryption error:', err);
    return '**********';
  }
}

/**
 * Mask a PAN according to SEBI & IT Department display standards.
 * Example: 'ABCDE1234F' -> 'ABCDE****F' (or 'XXXXXX1234F')
 */
export function maskPan(pan: string, style: 'sebi' | 'income_tax' = 'sebi'): string {
  if (!pan) return '**********';
  const clean = pan.trim().toUpperCase();
  if (clean.length !== 10) {
    return clean.slice(0, 2) + '******' + clean.slice(-2);
  }

  if (style === 'income_tax') {
    // Format: XXXXX1234F
    return 'XXXXX' + clean.slice(5);
  }

  // SEBI format: ABCDE****F (shows entity type letter, e.g. P for individual, H for HUF, C for Company)
  return clean.slice(0, 5) + '****' + clean.slice(9);
}

/**
 * Returns true if string matches standard Indian PAN format (5 letters, 4 digits, 1 letter)
 */
export function isValidPan(pan: string): boolean {
  if (!pan) return false;
  return /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(pan.trim().toUpperCase());
}

/**
 * Keyed hash of a PAN for ownership look-ups (allotment checks) without storing
 * the PAN in plain text. HMAC-SHA256 with a key derived from the PAN encryption
 * secret (domain-separated), so a leaked hash cannot be brute-forced over the
 * ~10^10 PAN space without the server secret (docs/security/AUDIT_2026-11-27.md, M1/M8).
 */
export function hashPanForLookup(pan: string): string {
  const clean = (pan || '').trim().toUpperCase();
  const lookupKey = crypto.createHash('sha256').update('ipolens-pan-lookup:').update(getEncryptionKey()).digest();
  return crypto.createHmac('sha256', lookupKey).update(clean).digest('hex');
}

/** Encrypts a server-only secret (e.g. a two-factor key) with a key derived for that purpose alone. */
export function sealSecret(purpose: string, plain: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, purposeKey(purpose), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

/** Reverses sealSecret. Throws when the value was tampered with or sealed under another key. */
export function openSecret(purpose: string, sealed: string): string {
  const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
  const decipher = crypto.createDecipheriv(ALGORITHM, purposeKey(purpose), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function purposeKey(purpose: string): Buffer {
  return crypto.createHmac('sha256', getEncryptionKey()).update(`ipolens-secret:${purpose}`).digest();
}

/** True when the value is a full, unmasked PAN. */
export function isRawPan(value?: string | null): boolean {
  return Boolean(value && /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value.trim().toUpperCase()));
}
