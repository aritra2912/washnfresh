import type { Env } from '../types.ts';

const HTTPS_COOKIE_NAME = '__Host-staff_session';
const HTTP_DEV_COOKIE_NAME = 'staff_session';
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return new Uint8Array(digest);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function isHttpsRequest(request: Request): boolean {
  return new URL(request.url).protocol === 'https:';
}

export function getSessionCookieName(request: Request): string {
  return isHttpsRequest(request) ? HTTPS_COOKIE_NAME : HTTP_DEV_COOKIE_NAME;
}

export function getConfiguredAccessKey(env: Env): string | null {
  const raw = env.STAFF_ACCESS_KEY;
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Constant-time check for the long, randomly generated staff access key.
 * Uses SHA-256 + XOR comparison instead of slow password hashing to fit
 * Cloudflare Workers free-tier CPU limits.
 */
export async function verifyAccessKey(candidate: string, configuredKey: string): Promise<boolean> {
  if (candidate.length === 0 || configuredKey.length === 0) {
    return false;
  }
  const [a, b] = await Promise.all([sha256Bytes(candidate), sha256Bytes(configuredKey)]);
  return constantTimeEqualBytes(a, b);
}

interface SessionPayload {
  iat: number;
  exp: number;
  nonce: string;
}

/**
 * Signs a session token using the configured STAFF_ACCESS_KEY.
 * Rotating STAFF_ACCESS_KEY immediately invalidates all issued sessions.
 */
export async function createSessionToken(
  configuredKey: string,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): Promise<string> {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);

  const payload: SessionPayload = {
    iat: now,
    exp: now + ttl,
    nonce: toBase64Url(nonceBytes),
  };

  const payloadPart = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(configuredKey);
  const sigBuffer = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadPart));
  const sigPart = toBase64Url(new Uint8Array(sigBuffer));

  return `${payloadPart}.${sigPart}`;
}

export async function verifySessionToken(
  token: string,
  configuredKey: string,
  options: { nowSeconds?: number } = {},
): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return false;
  }
  const [payloadPart, sigPart] = parts;
  if (!payloadPart || !sigPart) {
    return false;
  }

  const sigBytes = fromBase64Url(sigPart);
  if (!sigBytes) {
    return false;
  }

  const key = await importHmacKey(configuredKey);
  const expectedSigBuffer = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadPart));
  const expectedSigBytes = new Uint8Array(expectedSigBuffer);
  if (!constantTimeEqualBytes(sigBytes, expectedSigBytes)) {
    return false;
  }

  const payloadBytes = fromBase64Url(payloadPart);
  if (!payloadBytes) {
    return false;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return false;
  }

  if (
    typeof payload !== 'object' ||
    payload === null ||
    typeof (payload as SessionPayload).iat !== 'number' ||
    typeof (payload as SessionPayload).exp !== 'number' ||
    typeof (payload as SessionPayload).nonce !== 'string'
  ) {
    return false;
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const typed = payload as SessionPayload;
  if (typed.exp <= now || typed.iat > now + 60) {
    return false;
  }

  return true;
}

function parseCookies(cookieHeader: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

export function readSessionCookie(request: Request): string | null {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const name = getSessionCookieName(request);
  return cookies.get(name) ?? null;
}

export async function isStaffAuthenticated(
  request: Request,
  env: Env,
  options: { nowSeconds?: number } = {},
): Promise<boolean> {
  const configuredKey = getConfiguredAccessKey(env);
  if (!configuredKey) {
    return false;
  }
  const token = readSessionCookie(request);
  if (!token) {
    return false;
  }
  return verifySessionToken(token, configuredKey, options);
}

export function buildSetSessionCookie(
  request: Request,
  token: string,
  maxAgeSeconds: number = DEFAULT_SESSION_TTL_SECONDS,
): string {
  const secure = isHttpsRequest(request);
  const name = getSessionCookieName(request);
  const attrs = [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookie(request: Request): string {
  return buildSetSessionCookie(request, '', 0);
}
