import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createDb } from '../src/db/index.ts';
import { createSqliteD1 } from './helpers/d1-sqlite.ts';

const MIGRATION_SQL = readFileSync(
  join(process.cwd(), 'migrations', '0001_init.sql'),
  'utf8',
);
const SEED_SQL = readFileSync(join(process.cwd(), 'seed', 'seed.sql'), 'utf8');

function setupMigratedDb() {
  const { db, raw } = createSqliteD1();
  raw.exec(MIGRATION_SQL);
  return { db, raw, shopDb: createDb(db) };
}

describe('database migration and seed data', () => {
  it('creates all required tables from 0001_init.sql', () => {
    const { raw } = setupMigratedDb();
    const rows = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[];
    assert.deepEqual(
      rows.map((r) => r.name),
      ['job_events', 'jobs', 'services', 'settings', 'slots'],
    );
  });

  it('seeds fake data idempotently and queries via db module', async () => {
    const { raw, shopDb } = setupMigratedDb();
    raw.exec(SEED_SQL);
    raw.exec(SEED_SQL);

    assert.equal(await shopDb.ping(), true);

    const settings = await shopDb.getSettings();
    assert.ok(settings);
    assert.equal(settings.id, 1);
    assert.equal(settings.retention_days, 30);
    assert.equal(settings.opened_at, null);

    const allServices = await shopDb.listServices();
    assert.equal(allServices.length, 5);

    const activeServices = await shopDb.listServices({ activeOnly: true });
    assert.equal(activeServices.length, 4);
  });

  it('enforces single-row settings constraint', () => {
    const { raw } = setupMigratedDb();
    raw.exec(SEED_SQL);

    assert.throws(() => {
      raw
        .prepare(
          `INSERT INTO settings (
            id, shop_name, address, map_url, phone, timezone,
            bays_2w, bays_4w, closing_time, message_template, retention_days
          ) VALUES (2, 'Other', 'Addr', '', '', 'UTC', 1, 1, '20:00', 'Hi', 30)`,
        )
        .run();
    });
  });

  it('enforces vehicle_type, slot time range, and price constraints', () => {
    const { raw } = setupMigratedDb();

    assert.throws(() => {
      raw
        .prepare("INSERT INTO services (name, vehicle_type, price, duration_min, active) VALUES ('Bad', '3w', 100, 15, 1)")
        .run();
    });

    assert.throws(() => {
      raw
        .prepare("INSERT INTO services (name, vehicle_type, price, duration_min, active) VALUES ('Neg', '2w', -10, 15, 1)")
        .run();
    });

    assert.throws(() => {
      raw
        .prepare(
          "INSERT INTO slots (starts_at, ends_at, vehicle_type, places, blocked) VALUES ('2026-12-27T08:00:00Z', '2026-12-27T07:00:00Z', '4w', 4, 0)",
        )
        .run();
    });
  });

  it('enforces job status and foreign key constraints', () => {
    const { raw } = setupMigratedDb();
    raw.exec(SEED_SQL);

    assert.throws(() => {
      raw
        .prepare(
          "INSERT INTO jobs (token_no, source, service_id, vehicle_type, status) VALUES (3, 'walkin', 1, '2w', 'unknown')",
        )
        .run();
    });

    assert.throws(() => {
      raw
        .prepare(
          "INSERT INTO jobs (token_no, source, service_id, vehicle_type, status) VALUES (3, 'walkin', 999, '2w', 'arrived')",
        )
        .run();
    });

    assert.throws(() => {
      raw
        .prepare("INSERT INTO job_events (job_id, from_status, to_status, created_at) VALUES (999, NULL, 'arrived', '2026-12-26T09:00:00Z')")
        .run();
    });
  });
});
