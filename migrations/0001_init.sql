-- Initial schema for Car Wash Slots and Queue (v1)
-- All timestamps are stored as ISO-8601 UTC strings.

PRAGMA foreign_keys = ON;

CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  shop_name TEXT NOT NULL,
  address TEXT NOT NULL,
  map_url TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  bays_2w INTEGER NOT NULL DEFAULT 1 CHECK (bays_2w >= 1),
  bays_4w INTEGER NOT NULL DEFAULT 1 CHECK (bays_4w >= 1),
  closing_time TEXT NOT NULL DEFAULT '20:00',
  opened_at TEXT,
  closed_at TEXT,
  message_template TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days >= 1)
);

CREATE TABLE services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('2w', '4w')),
  price INTEGER NOT NULL CHECK (price >= 0),
  duration_min INTEGER NOT NULL CHECK (duration_min > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('2w', '4w')),
  places INTEGER NOT NULL CHECK (places >= 0),
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  CHECK (ends_at > starts_at)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_no INTEGER NOT NULL CHECK (token_no > 0),
  secret_hash TEXT,
  source TEXT NOT NULL CHECK (source IN ('online', 'walkin')),
  slot_id INTEGER REFERENCES slots(id),
  service_id INTEGER NOT NULL REFERENCES services(id),
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('2w', '4w')),
  name TEXT,
  phone TEXT,
  vehicle_no TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('booked', 'arrived', 'washing', 'ready', 'collected', 'cancelled', 'no_show')
  ),
  booked_at TEXT,
  arrived_at TEXT,
  started_at TEXT,
  ready_at TEXT,
  alert_opened_at TEXT,
  collected_at TEXT,
  cancelled_at TEXT
);

CREATE TABLE job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  from_status TEXT CHECK (
    from_status IS NULL OR
    from_status IN ('booked', 'arrived', 'washing', 'ready', 'collected', 'cancelled', 'no_show')
  ),
  to_status TEXT NOT NULL CHECK (
    to_status IN ('booked', 'arrived', 'washing', 'ready', 'collected', 'cancelled', 'no_show')
  ),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_services_active_type ON services (active, vehicle_type);
CREATE INDEX idx_slots_starts_type ON slots (starts_at, vehicle_type);
CREATE INDEX idx_jobs_status ON jobs (status);
CREATE INDEX idx_jobs_slot_id ON jobs (slot_id);
CREATE INDEX idx_jobs_phone ON jobs (phone);
CREATE INDEX idx_jobs_secret_hash ON jobs (secret_hash);
CREATE INDEX idx_job_events_job_id ON job_events (job_id);
