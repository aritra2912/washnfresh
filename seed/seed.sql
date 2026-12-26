-- Fake development seed data only. Never use real customer data.
-- Idempotent for repeated local runs when starting from a fresh schema.

INSERT OR IGNORE INTO settings (
  id,
  shop_name,
  address,
  map_url,
  phone,
  timezone,
  bays_2w,
  bays_4w,
  closing_time,
  opened_at,
  closed_at,
  message_template,
  retention_days
) VALUES (
  1,
  'Example Car Wash',
  '123 Demo Street, Sample Town',
  'https://maps.example.com/?q=Example+Car+Wash',
  '+10000000000',
  'UTC',
  2,
  2,
  '20:00',
  NULL,
  NULL,
  'Hi {name}, your {vehicle_type} is ready at {shop_name}. Token {token}. Please collect it at your earliest convenience.',
  30
);

INSERT OR IGNORE INTO services (id, name, vehicle_type, price, duration_min, active) VALUES
  (1, 'Quick Wash (2W)', '2w', 100, 15, 1),
  (2, 'Foam Wash (2W)', '2w', 180, 25, 1),
  (3, 'Exterior Wash (4W)', '4w', 300, 30, 1),
  (4, 'Full Wash & Vacuum (4W)', '4w', 550, 45, 1),
  (5, 'Interior Detail (4W)', '4w', 900, 60, 0);

INSERT OR IGNORE INTO slots (id, starts_at, ends_at, vehicle_type, places, blocked) VALUES
  (1, '2026-12-27T07:00:00Z', '2026-12-27T07:30:00Z', '4w', 4, 0),
  (2, '2026-12-27T07:30:00Z', '2026-12-27T08:00:00Z', '4w', 4, 0),
  (3, '2026-12-27T07:00:00Z', '2026-12-27T07:30:00Z', '2w', 4, 0),
  (4, '2026-12-27T07:30:00Z', '2026-12-27T08:00:00Z', '2w', 4, 0);

INSERT OR IGNORE INTO jobs (
  id,
  token_no,
  secret_hash,
  source,
  slot_id,
  service_id,
  vehicle_type,
  name,
  phone,
  vehicle_no,
  status,
  booked_at,
  arrived_at,
  started_at,
  ready_at,
  alert_opened_at,
  collected_at,
  cancelled_at
) VALUES
  (
    1,
    1,
    '0000000000000000000000000000000000000000000000000000000000000001',
    'online',
    1,
    3,
    '4w',
    'Demo Customer One',
    '+10000000001',
    'DEMO-0001',
    'booked',
    '2026-12-26T08:00:00Z',
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL
  ),
  (
    2,
    2,
    NULL,
    'walkin',
    NULL,
    1,
    '2w',
    'Demo Walk-in Two',
    NULL,
    NULL,
    'arrived',
    NULL,
    '2026-12-26T08:15:00Z',
    NULL,
    NULL,
    NULL,
    NULL,
    NULL
  );

INSERT OR IGNORE INTO job_events (id, job_id, from_status, to_status, created_at) VALUES
  (1, 1, NULL, 'booked', '2026-12-26T08:00:00Z'),
  (2, 2, NULL, 'arrived', '2026-12-26T08:15:00Z');
