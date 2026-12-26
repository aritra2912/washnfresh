import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { generateBookingSecret, hashSecret } from '../src/crypto.ts';
import { createDb } from '../src/db/index.ts';
import worker from '../src/index.ts';
import { whatsAppLinkNotifier } from '../src/notifier.ts';
import { canUndoJob, computeWaitEstimate, sortQueueJobs } from '../src/queue.ts';
import { computeShopStatus } from '../src/time.ts';
import type { Env, JobDetail } from '../src/types.ts';
import { csvEscape } from '../src/validate.ts';
import { createSqliteD1 } from './helpers/d1-sqlite.ts';

const TEST_KEY = 'test-long-random-staff-access-key-0123456789abcdef';
const INIT_SQL = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
const RATE_SQL = readFileSync(new URL('../migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
const SEED_SQL = readFileSync(new URL('../seed/seed.sql', import.meta.url), 'utf8');

function setup() {
  const { db, raw } = createSqliteD1();
  raw.exec(INIT_SQL);
  raw.exec(RATE_SQL);
  raw.exec(SEED_SQL);
  const env: Env = { DB: db, STAFF_ACCESS_KEY: TEST_KEY };
  const shopDb = createDb(db);
  return { db, raw, env, shopDb };
}

async function loginCookie(env: Env): Promise<string> {
  const res = await worker.fetch(
    new Request('https://shop.example.com/staff/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ access_key: TEST_KEY }),
    }),
    env,
  );
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('Set-Cookie');
  assert.ok(setCookie);
  return setCookie.split(';')[0];
}

describe('shop status, stale warning, and wait estimates', () => {
  it('shows Closed by default each morning and closes at closing_time', () => {
    const base = {
      timezone: 'UTC',
      closing_time: '20:00',
      opened_at: '2026-12-25T08:00:00Z',
      closed_at: null,
    };
    const nextMorning = computeShopStatus(base, null, '2026-12-26T08:00:00Z');
    assert.equal(nextMorning.is_open, false);
    assert.equal(nextMorning.reason, 'closed_default');

    const openedToday = { ...base, opened_at: '2026-12-26T08:00:00Z' };
    const openNow = computeShopStatus(openedToday, '2026-12-26T08:20:00Z', '2026-12-26T08:40:00Z');
    assert.equal(openNow.is_open, true);
    assert.equal(openNow.is_stale, false);

    const staleNow = computeShopStatus(openedToday, '2026-12-26T08:00:00Z', '2026-12-26T09:05:00Z');
    assert.equal(staleNow.is_open, true);
    assert.equal(staleNow.is_stale, true);

    const afterClose = computeShopStatus(openedToday, '2026-12-26T19:50:00Z', '2026-12-26T20:00:00Z');
    assert.equal(afterClose.is_open, false);
    assert.equal(afterClose.reason, 'closed_past_closing_time');
  });

  it('computes 0.8x to 1.3x wait range rounded to 5 minutes per vehicle type', () => {
    const jobs = [
      { vehicle_type: '4w' as const, status: 'arrived' as const, service_duration_min: 30, started_at: null },
      { vehicle_type: '4w' as const, status: 'arrived' as const, service_duration_min: 30, started_at: null },
      { vehicle_type: '2w' as const, status: 'arrived' as const, service_duration_min: 15, started_at: null },
    ];
    const w4 = computeWaitEstimate(jobs, '4w', 2);
    assert.equal(w4.vehicles_ahead, 2);
    assert.equal(w4.raw_minutes, 30);
    assert.equal(w4.min_minutes, 25); // 24 rounded to 5
    assert.equal(w4.max_minutes, 40); // 39 rounded to 5

    const w2 = computeWaitEstimate(jobs, '2w', 2);
    assert.equal(w2.vehicles_ahead, 1);
    assert.equal(w2.min_minutes, 5);
    assert.equal(w2.max_minutes, 10);
  });

  it('prioritizes arrived bookings whose slot has started before waiting walk-ins', () => {
    const mk = (partial: Partial<JobDetail>): JobDetail => ({
      id: 1,
      token_no: 1,
      secret_hash: null,
      source: 'walkin',
      slot_id: null,
      service_id: 3,
      vehicle_type: '4w',
      name: null,
      phone: null,
      vehicle_no: null,
      status: 'arrived',
      booked_at: null,
      arrived_at: '2026-12-26T08:00:00Z',
      started_at: null,
      ready_at: null,
      alert_opened_at: null,
      collected_at: null,
      cancelled_at: null,
      service_name: 'Exterior Wash',
      service_duration_min: 30,
      service_price: 300,
      slot_starts_at: null,
      slot_ends_at: null,
      last_event_id: null,
      last_event_from: null,
      last_event_to: null,
      last_event_at: null,
      ...partial,
    });

    const walkinEarly = mk({ id: 1, token_no: 1, source: 'walkin', arrived_at: '2026-12-26T08:00:00Z' });
    const bookingStarted = mk({
      id: 2,
      token_no: 2,
      source: 'online',
      arrived_at: '2026-12-26T08:05:00Z',
      slot_starts_at: '2026-12-26T08:00:00Z',
    });
    const sorted = sortQueueJobs([walkinEarly, bookingStarted], '2026-12-26T08:10:00Z');
    assert.equal(sorted[0].id, 2);
    assert.equal(sorted[1].id, 1);
  });
});

describe('notifier module', () => {
  it('builds the right wa.me URL and pre-filled message', () => {
    const res = whatsAppLinkNotifier.prepareReadyAlert({
      phone: '+91 98765-43210',
      name: 'Arun',
      vehicleType: '4w',
      shopName: 'Example Car Wash',
      tokenNo: 7,
      messageTemplate:
        'Hi {name}, your {vehicle_type} is ready at {shop_name}. Token {token}. Please collect it at your earliest convenience.',
    });
    assert.equal(res.mode, 'whatsapp_link');
    assert.ok(res.url.startsWith('https://wa.me/919876543210?text='));
    assert.equal(
      res.message,
      'Hi Arun, your 4-wheeler is ready at Example Car Wash. Token 7. Please collect it at your earliest convenience.',
    );
  });
});

describe('atomic online booking and slot rules', () => {
  it('handles simultaneous requests for the last place with one booking and one slot full', async () => {
    const { shopDb } = setup();
    const { id: slotId } = await shopDb.createSlot('UTC', {
      date: '2027-01-10',
      start_time: '09:00',
      end_time: '09:30',
      vehicle_type: '4w',
      places: 1,
    });
    const nowIso = '2026-12-26T10:00:00Z';
    const [r1, r2] = await Promise.all([
      shopDb.createOnlineBookingAtomic(
        'UTC',
        {
          slot_id: slotId,
          service_id: 3,
          vehicle_type: '4w',
          name: 'User A',
          phone: '+15550000001',
          vehicle_no: 'CAR-A',
          secret_hash: await hashSecret(generateBookingSecret()),
        },
        nowIso,
      ),
      shopDb.createOnlineBookingAtomic(
        'UTC',
        {
          slot_id: slotId,
          service_id: 3,
          vehicle_type: '4w',
          name: 'User B',
          phone: '+15550000002',
          vehicle_no: 'CAR-B',
          secret_hash: await hashSecret(generateBookingSecret()),
        },
        nowIso,
      ),
    ]);
    const successes = [r1, r2].filter((r) => r.ok);
    const failures = [r1, r2].filter((r) => !r.ok);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    if (!failures[0].ok) {
      assert.equal(failures[0].code, 'SLOT_FULL');
    }
  });

  it('rejects a fifth booking in a 4-place slot and isolates 2W from 4W', async () => {
    const { shopDb } = setup();
    const { id: slot4w } = await shopDb.createSlot('UTC', {
      date: '2027-01-11',
      start_time: '10:00',
      end_time: '10:30',
      vehicle_type: '4w',
      places: 4,
    });
    const { id: slot2w } = await shopDb.createSlot('UTC', {
      date: '2027-01-11',
      start_time: '10:00',
      end_time: '10:30',
      vehicle_type: '2w',
      places: 2,
    });
    const nowIso = '2026-12-26T10:00:00Z';

    for (let i = 1; i <= 4; i++) {
      const r = await shopDb.createOnlineBookingAtomic(
        'UTC',
        {
          slot_id: slot4w,
          service_id: 3,
          vehicle_type: '4w',
          name: `Customer ${i}`,
          phone: `+1555111000${i}`,
          vehicle_no: null,
          secret_hash: await hashSecret(generateBookingSecret()),
        },
        nowIso,
      );
      assert.equal(r.ok, true);
    }

    const fifth = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slot4w,
        service_id: 3,
        vehicle_type: '4w',
        name: 'Customer 5',
        phone: '+15551110005',
        vehicle_no: null,
        secret_hash: await hashSecret(generateBookingSecret()),
      },
      nowIso,
    );
    assert.equal(fifth.ok, false);
    if (!fifth.ok) {
      assert.equal(fifth.code, 'SLOT_FULL');
    }

    // 2W slot still accepts bookings unaffected by 4W
    const twoW = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slot2w,
        service_id: 1,
        vehicle_type: '2w',
        name: 'Bike Customer',
        phone: '+15552220001',
        vehicle_no: null,
        secret_hash: await hashSecret(generateBookingSecret()),
      },
      nowIso,
    );
    assert.equal(twoW.ok, true);

    // Reducing 4W places below booked count is rejected
    const reduceRes = await shopDb.updateSlotPlaces(slot4w, 3);
    assert.equal(reduceRes.ok, false);
    if (!reduceRes.ok) {
      assert.equal(reduceRes.code, 'BELOW_BOOKED');
    }
  });

  it('frees the slot place when cancelled before arrival and blocks duplicate active phone', async () => {
    const { shopDb } = setup();
    const { id: slotId } = await shopDb.createSlot('UTC', {
      date: '2027-01-12',
      start_time: '11:00',
      end_time: '11:30',
      vehicle_type: '4w',
      places: 1,
    });
    const nowIso = '2026-12-26T10:00:00Z';
    const secret = generateBookingSecret();
    const secretHash = await hashSecret(secret);

    const first = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slotId,
        service_id: 3,
        vehicle_type: '4w',
        name: 'First',
        phone: '+15553330001',
        vehicle_no: null,
        secret_hash: secretHash,
      },
      nowIso,
    );
    assert.equal(first.ok, true);

    // Duplicate active phone rejected even on another slot
    const { id: slot2 } = await shopDb.createSlot('UTC', {
      date: '2027-01-12',
      start_time: '12:00',
      end_time: '12:30',
      vehicle_type: '4w',
      places: 2,
    });
    const dup = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slot2,
        service_id: 3,
        vehicle_type: '4w',
        name: 'First Again',
        phone: '+15553330001',
        vehicle_no: null,
        secret_hash: await hashSecret(generateBookingSecret()),
      },
      nowIso,
    );
    assert.equal(dup.ok, false);
    if (!dup.ok) {
      assert.equal(dup.code, 'DUPLICATE_PHONE');
    }

    // Cancel frees place
    const cancelled = await shopDb.cancelJobBySecret(secretHash, nowIso);
    assert.equal(cancelled.ok, true);

    const second = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slotId,
        service_id: 3,
        vehicle_type: '4w',
        name: 'Second',
        phone: '+15553330002',
        vehicle_no: null,
        secret_hash: await hashSecret(generateBookingSecret()),
      },
      nowIso,
    );
    assert.equal(second.ok, true);
  });

  it('supports walk-ins, status transitions, 5-min undo, and bulk/copy slots', async () => {
    const { shopDb } = setup();
    const t0 = '2026-12-26T10:00:00Z';
    const job = await shopDb.createWalkIn(
      'UTC',
      { vehicle_type: '4w', service_id: 3, name: null, phone: null, vehicle_no: null },
      t0,
    );
    assert.ok(job);
    assert.equal(job.status, 'arrived');

    const washing = await shopDb.transitionJobStatus(job.id, 'washing', '2026-12-26T10:02:00Z');
    assert.equal(washing.ok, true);
    assert.equal(canUndoJob(washing.ok ? washing.job : job, new Date('2026-12-26T10:04:00Z').getTime()), true);
    assert.equal(canUndoJob(washing.ok ? washing.job : job, new Date('2026-12-26T10:10:00Z').getTime()), false);

    const undone = await shopDb.undoLastJobChange(job.id, '2026-12-26T10:04:00Z');
    assert.equal(undone.ok, true);
    if (undone.ok) {
      assert.equal(undone.job.status, 'arrived');
      assert.equal(undone.job.started_at, null);
    }

    const bulkCount = await shopDb.createSlotsBulk('UTC', {
      start_date: '2027-02-01',
      end_date: '2027-02-01',
      days_of_week: [1], // Monday
      day_start: '08:00',
      day_end: '10:00',
      slot_length_min: 30,
      vehicle_type: '4w',
      places: 4,
    });
    assert.equal(bulkCount, 4);

    const copied = await shopDb.copyDaySlots('UTC', '2027-02-01', ['2027-02-02', '2027-02-03']);
    assert.equal(copied, 8);
  });
});

describe('privacy, public API leak checks, CSV export, and retention clean-up', () => {
  it('contains zero personal data on public page and public API', async () => {
    const { env } = setup();
    const resApi = await worker.fetch(new Request('https://shop.example.com/api/public/status'), env);
    assert.equal(resApi.status, 200);
    const jsonText = await resApi.text();
    assert.doesNotMatch(jsonText, /Demo Customer One/);
    assert.doesNotMatch(jsonText, /\+10000000001/);
    assert.doesNotMatch(jsonText, /DEMO-0001/);
    assert.doesNotMatch(jsonText, /Demo Walk-in Two/);

    const resPage = await worker.fetch(new Request('https://shop.example.com/'), env);
    assert.equal(resPage.status, 200);
    const html = await resPage.text();
    assert.doesNotMatch(html, /Demo Customer One/);
    assert.doesNotMatch(html, /\+10000000001/);
    assert.doesNotMatch(html, /DEMO-0001/);
    assert.doesNotMatch(html, /Demo Walk-in Two/);
  });

  it('removes personal data after retention_days while keeping anonymous timings', async () => {
    const { shopDb } = setup();
    const secretHash = await hashSecret(generateBookingSecret());
    const { id: slotId } = await shopDb.createSlot('UTC', {
      date: '2026-10-01',
      start_time: '09:00',
      end_time: '09:30',
      vehicle_type: '4w',
      places: 2,
    });
    const booking = await shopDb.createOnlineBookingAtomic(
      'UTC',
      {
        slot_id: slotId,
        service_id: 3,
        vehicle_type: '4w',
        name: 'Old Customer',
        phone: '+15559998888',
        vehicle_no: 'OLD-123',
        secret_hash: secretHash,
      },
      '2026-09-30T10:00:00Z',
    );
    assert.equal(booking.ok, true);
    if (!booking.ok) return;

    await shopDb.transitionJobStatus(booking.job.id, 'arrived', '2026-10-01T09:00:00Z');
    await shopDb.transitionJobStatus(booking.job.id, 'washing', '2026-10-01T09:05:00Z');
    await shopDb.transitionJobStatus(booking.job.id, 'ready', '2026-10-01T09:35:00Z');
    await shopDb.transitionJobStatus(booking.job.id, 'collected', '2026-10-01T09:45:00Z');

    const redacted = await shopDb.cleanupPersonalData(30, '2026-12-26T10:00:00Z');
    assert.equal(redacted, 1);

    const after = await shopDb.getJobById(booking.job.id);
    assert.ok(after);
    assert.equal(after.name, null);
    assert.equal(after.phone, null);
    assert.equal(after.vehicle_no, null);
    assert.equal(after.secret_hash, null);
    assert.equal(after.started_at, '2026-10-01T09:05:00Z');
    assert.equal(after.ready_at, '2026-10-01T09:35:00Z');
    assert.equal(after.collected_at, '2026-10-01T09:45:00Z');
  });

  it('escapes formula injection in CSV export and serves staff CSV', async () => {
    assert.equal(csvEscape('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    const { env } = setup();
    const cookie = await loginCookie(env);
    const res = await worker.fetch(
      new Request('https://shop.example.com/api/staff/export.csv', {
        headers: { Cookie: cookie },
      }),
      env,
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type') ?? '', /text\/csv/);
    const body = await res.text();
    assert.match(body, /^id,token_no,source,status/);
  });

  it('rate limits repeated failed staff login attempts', async () => {
    const { env } = setup();
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const res = await worker.fetch(
        new Request('https://shop.example.com/staff/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'CF-Connecting-IP': '203.0.113.42',
          },
          body: JSON.stringify({ access_key: 'wrong-key' }),
        }),
        env,
      );
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
  });
});
