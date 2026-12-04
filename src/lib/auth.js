/**
 * Farm login: one shared password, a signed session cookie.
 *
 * The cookie value is "<expiresAtMs>.<hmac>", signed with FARM_SESSION_SECRET.
 * Nothing secret is stored in it, so it can't be forged without the secret,
 * and changing FARM_SESSION_SECRET signs everyone out.
 *
 * Uses Web Crypto only, so the same code runs in middleware (Edge) and in
 * route handlers (Node).
 *
 * Env (set in Vercel, never in the repo):
 *   FARM_PASSWORD        the password typed on /login
 *   FARM_SESSION_SECRET  a long random string used to sign the cookie
 *
 * Path: src/lib/auth.js
 */

export const SESSION_COOKIE = 'farm_session';
export const SESSION_DAYS = 30;

const enc = new TextEncoder();

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

/** Compares two strings in time that doesn't depend on where they differ. */
export function safeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

/** True when both login env values are set. Without them the Farm stays locked. */
export function authConfigured() {
  return Boolean(process.env.FARM_PASSWORD && process.env.FARM_SESSION_SECRET);
}

export async function createSessionValue() {
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  const sig = await hmac(process.env.FARM_SESSION_SECRET, String(expires));
  return { value: `${expires}.${sig}`, expires: new Date(expires) };
}

export async function verifySessionValue(value) {
  if (!value || !process.env.FARM_SESSION_SECRET) return false;
  const [expires, sig] = String(value).split('.');
  if (!expires || !sig || !/^\d+$/.test(expires)) return false;
  if (Number(expires) < Date.now()) return false;
  const expected = await hmac(process.env.FARM_SESSION_SECRET, expires);
  return safeEqual(sig, expected);
}

/** Checks an "Authorization: Bearer <token>" header against an env value. */
export function bearerMatches(request, envValue) {
  if (!envValue) return false;
  const header = request.headers.get('authorization') || '';
  return safeEqual(header, `Bearer ${envValue}`);
}
