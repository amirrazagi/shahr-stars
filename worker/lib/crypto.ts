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

/** HMAC-SHA256 for webhook signature validation (hex). */
export async function hmacSha256(key: string, message: string): Promise<string> {
  const keyData = await crypto.subtle.importKey(
    'raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', keyData, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}
