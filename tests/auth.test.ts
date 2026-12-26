import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  createSessionToken,
  verifyAccessKey,
  verifySessionToken,
} from '../src/auth/session.ts';
import worker from '../src/index.ts';
import type { Env } from '../src/types.ts';
import { createSqliteD1 } from './helpers/d1-sqlite.ts';

const TEST_KEY = 'test-long-random-staff-access-key-0123456789abcdef';
const ROTATED_KEY = 'rotated-long-random-staff-access-key-fedcba9876543210';

const INIT_SQL = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
const RATE_SQL = readFileSync(new URL('../migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
const SEED_SQL = readFileSync(new URL('../seed/seed.sql', import.meta.url), 'utf8');

function makeEnv(staffAccessKey?: string): Env {
  const { db, raw } = createSqliteD1();
  raw.exec(INIT_SQL);
  raw.exec(RATE_SQL);
  raw.exec(SEED_SQL);
  return staffAccessKey !== undefined ? { DB: db, STAFF_ACCESS_KEY: staffAccessKey } : { DB: db };
}

function cookiePairFromSetCookie(setCookie: string): string {
  return setCookie.split(';')[0];
}

describe('staff access key and session tokens', () => {
  it('verifies exact access key and rejects mismatches', async () => {
    assert.equal(await verifyAccessKey(TEST_KEY, TEST_KEY), true);
    assert.equal(await verifyAccessKey('wrong-key', TEST_KEY), false);
    assert.equal(await verifyAccessKey('', TEST_KEY), false);
    assert.equal(await verifyAccessKey(`${TEST_KEY}x`, TEST_KEY), false);
  });

  it('creates and verifies valid session token', async () => {
    const now = 1_700_000_000;
    const token = await createSessionToken(TEST_KEY, { nowSeconds: now, ttlSeconds: 3600 });
    assert.equal(await verifySessionToken(token, TEST_KEY, { nowSeconds: now + 100 }), true);
    assert.equal(await verifySessionToken(token, TEST_KEY, { nowSeconds: now + 3601 }), false);
  });

  it('rejects tampered tokens and invalidates tokens on key rotation', async () => {
    const now = 1_700_000_000;
    const token = await createSessionToken(TEST_KEY, { nowSeconds: now, ttlSeconds: 3600 });
    const [payload, sig] = token.split('.');
    assert.equal(await verifySessionToken(`${payload}.tampered`, TEST_KEY, { nowSeconds: now }), false);
    assert.equal(await verifySessionToken(`tampered.${sig}`, TEST_KEY, { nowSeconds: now }), false);
    assert.equal(await verifySessionToken(token, ROTATED_KEY, { nowSeconds: now }), false);
  });
});

describe('staff route protection and sign-in flow', () => {
  it('allows public home page without authentication', async () => {
    const res = await worker.fetch(new Request('https://shop.example.com/'), makeEnv(TEST_KEY));
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Staff sign-in/);
  });

  it('blocks unauthenticated access to every staff page and API route', async () => {
    const env = makeEnv(TEST_KEY);

    const staffHome = await worker.fetch(new Request('https://shop.example.com/staff'), env);
    assert.equal(staffHome.status, 302);
    assert.equal(staffHome.headers.get('Location'), '/staff/login');

    const staffSub = await worker.fetch(new Request('https://shop.example.com/staff/settings'), env);
    assert.equal(staffSub.status, 302);
    assert.equal(staffSub.headers.get('Location'), '/staff/login');

    const apiMe = await worker.fetch(new Request('https://shop.example.com/api/staff/me'), env);
    assert.equal(apiMe.status, 401);

    const apiOther = await worker.fetch(new Request('https://shop.example.com/api/staff/queue'), env);
    assert.equal(apiOther.status, 401);
  });

  it('returns 503 when STAFF_ACCESS_KEY is not configured', async () => {
    const res = await worker.fetch(
      new Request('https://shop.example.com/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ access_key: TEST_KEY }),
      }),
      makeEnv(undefined),
    );
    assert.equal(res.status, 503);
  });

  it('rejects missing or invalid access key without setting a cookie', async () => {
    const env = makeEnv(TEST_KEY);

    const missing = await worker.fetch(
      new Request('https://shop.example.com/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ access_key: '   ' }),
      }),
      env,
    );
    assert.equal(missing.status, 400);
    assert.equal(missing.headers.get('Set-Cookie'), null);

    const invalid = await worker.fetch(
      new Request('https://shop.example.com/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ access_key: 'wrong-key' }),
      }),
      env,
    );
    assert.equal(invalid.status, 401);
    assert.equal(invalid.headers.get('Set-Cookie'), null);
  });

  it('signs in with Secure HttpOnly cookie on HTTPS and grants access until key rotates', async () => {
    const env = makeEnv(TEST_KEY);
    const loginRes = await worker.fetch(
      new Request('https://shop.example.com/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_key: TEST_KEY }).toString(),
      }),
      env,
    );

    assert.equal(loginRes.status, 303);
    assert.equal(loginRes.headers.get('Location'), '/staff');
    const setCookie = loginRes.headers.get('Set-Cookie');
    assert.ok(setCookie);
    assert.match(setCookie, /^__Host-staff_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);

    const cookie = cookiePairFromSetCookie(setCookie);

    const staffRes = await worker.fetch(
      new Request('https://shop.example.com/staff', { headers: { Cookie: cookie } }),
      env,
    );
    assert.equal(staffRes.status, 200);

    const apiRes = await worker.fetch(
      new Request('https://shop.example.com/api/staff/me', { headers: { Cookie: cookie } }),
      env,
    );
    assert.equal(apiRes.status, 200);
    assert.deepEqual(await apiRes.json(), { ok: true });

    // Rotating the key invalidates the existing session immediately
    const rotatedEnv = makeEnv(ROTATED_KEY);
    const afterRotateApi = await worker.fetch(
      new Request('https://shop.example.com/api/staff/me', { headers: { Cookie: cookie } }),
      rotatedEnv,
    );
    assert.equal(afterRotateApi.status, 401);

    const afterRotatePage = await worker.fetch(
      new Request('https://shop.example.com/staff', { headers: { Cookie: cookie } }),
      rotatedEnv,
    );
    assert.equal(afterRotatePage.status, 302);
    assert.equal(afterRotatePage.headers.get('Location'), '/staff/login');
  });

  it('uses non-Secure cookie on local HTTP dev and clears cookie on logout', async () => {
    const env = makeEnv(TEST_KEY);
    const loginRes = await worker.fetch(
      new Request('http://localhost:8787/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ access_key: TEST_KEY }),
      }),
      env,
    );
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('Set-Cookie');
    assert.ok(setCookie);
    assert.match(setCookie, /^staff_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.doesNotMatch(setCookie, /;\s*Secure/i);

    const logoutRes = await worker.fetch(
      new Request('http://localhost:8787/staff/logout', { method: 'POST' }),
      env,
    );
    assert.equal(logoutRes.status, 303);
    assert.equal(logoutRes.headers.get('Location'), '/staff/login');
    const clearCookie = logoutRes.headers.get('Set-Cookie');
    assert.ok(clearCookie);
    assert.match(clearCookie, /Max-Age=0/);
  });
});
