/**
 * Crypto utilities: password hashing, session tokens, id generation.
 * Uses WebCrypto (SubtleCrypto) — available in Cloudflare Workers.
 */

const enc = new TextEncoder();

/** Generate a cryptographically random token (hex). */
export function randomToken(bytes = 32): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Generate a short, sortable-ish unique id with a prefix. */
export function genId(prefix = 'id'): string {
  const rand = randomToken(8);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

/** SHA-256 hex digest. */
export async function sha256(input: string): Promise<string> {
  const data = enc.encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Password hash with a random salt using PBKDF2-SHA256.
 * Returns `pbkdf2$<iterations>$<salt>$<hash>` — salt and hash are hex.
 */
export async function hashPassword(password: string, iterations = 120_000): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']),
    256,
  );
  const saltHex = Array.from(salt, (b) => b.toString(16).padStart(2, '0')).join('');
  const hashHex = Array.from(new Uint8Array(key), (b) => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2$${iterations}$${saltHex}$${hashHex}`;
}

/** Verify a password against a stored `pbkdf2$...` hash. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const saltHex = parts[2];
  const hashHex = parts[3];
  const salt = new Uint8Array(
    (saltHex.match(/.{2}/g) ?? []).map((h) => parseInt(h, 16)),
  );
  const key = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']),
    256,
  );
  const hashHex2 = Array.from(new Uint8Array(key), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hashHex.length !== hashHex2.length) return false;
  let diff = 0;
  for (let i = 0; i < hashHex.length; i++) diff |= hashHex.charCodeAt(i) ^ hashHex2.charCodeAt(i);
  return diff === 0;
}

/** HMAC-SHA256 for webhook signature validation (hex). */
export async function hmacSha256(key: string, message: string): Promise<string> {
  const keyData = await crypto.subtle.importKey(
    'raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', keyData, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}
