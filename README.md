# WashnFresh — Car Wash Slots & Queue

An open-source, mobile-first web app for a single car wash shop. Customers can check whether the shop is open, see the live queue count and estimated wait range, and book a slot. Staff manage one shared queue (walk-ins + online bookings) and open a pre-filled WhatsApp pickup alert when a vehicle is ready.

One installation serves one shop. Each shop runs its own copy with its own Cloudflare D1 database.

## Features (v1)

- **Public status page (`/`)**: Shop details, map link, call button, live Open/Closed badge with last-updated time (plus a stale-status warning after 60 minutes without updates), vehicles ahead and wait range (0.8×–1.3× rounded to 5 min) per vehicle type, active services, and a Book a slot button. Auto-refreshes every 30 seconds while visible. Contains zero personal data.
- **Online booking (`/book`)**: 5-step flow (vehicle type → service → date & slot → details → privacy notice & confirm). Atomic booking ensures two simultaneous requests can never take the last place.
- **Private booking page (`/b/{secret}`)**: Token number, slot, service, status, expected ready time once arrived, and cancel button until arrival. Uses a 192-bit random secret; only its SHA-256 hash is stored.
- **Staff queue (`/staff`)**: Open/Close switch, Today & Upcoming tabs, large wet-hand-friendly buttons for each step, fast walk-in entry (only vehicle type & service required), 5-minute undo, manual no-show, and WhatsApp alert link (asks for confirmation before re-opening).
- **Slot setup (`/staff/slots`)**: Create single slots, bulk-create by days of week / hours / length, copy a day to other dates, edit online places (cannot reduce below booked count), and block/unblock slots with a list of booked customers to contact.
- **Settings (`/staff/settings`)**: Shop details, IANA time zone, bays for 2-wheelers and 4-wheelers, closing time, services CRUD, suggested median duration banner (after 30+ completed washes), WhatsApp message template, retention period, CSV export, and manual privacy clean-up trigger.
- **Daily privacy clean-up**: Cloudflare Cron Trigger removes `name`, `phone`, `vehicle_no`, and `secret_hash` from completed/cancelled/no-show jobs older than `retention_days`, while keeping anonymous timings.

## Stack

- TypeScript on **Cloudflare Workers**
- **Cloudflare D1** (SQLite) — all SQL lives in `src/db/index.ts` so it can be moved to another SQLite host
- **Zero runtime npm dependencies**
- Built-in `node:sqlite` + `node --test` for fast local tests

## Quick start (local)

1. **Install dependencies:**
   ```sh
   npm install
   ```
   *(On Windows PowerShell if script execution is disabled, use `npm.cmd`.)*

2. **Create `.dev.vars`:**
   ```sh
   node -e "console.log('STAFF_ACCESS_KEY=' + require('crypto').randomBytes(32).toString('base64url'))" > .dev.vars
   ```

3. **Apply local database migrations and seed fake data:**
   ```sh
   npm run db:migrate:local
   npm run db:seed:local
   ```

4. **Start the local dev server:**
   ```sh
   npm run dev
   ```
   Open `http://127.0.0.1:8787/` for the public page and `http://127.0.0.1:8787/staff/login` for staff sign-in (use the `STAFF_ACCESS_KEY` from `.dev.vars`).

5. **Run typecheck and tests:**
   ```sh
   npm run typecheck
   npm test
   ```

## Deploy to Cloudflare Workers

1. Log in with Wrangler:
   ```sh
   npx wrangler login
   ```
2. Create a D1 database:
   ```sh
   npx wrangler d1 create washnfresh-db
   ```
   Put the returned `database_id` into `wrangler.toml`.
3. Apply migrations to the remote database:
   ```sh
   npm run db:migrate:remote
   ```
4. Optionally seed sample data (or configure your shop on `/staff/settings` right after deploy):
   ```sh
   npx wrangler d1 execute washnfresh-db --remote --file=./seed/seed.sql
   ```
5. Generate and store your production staff access key secret:
   ```sh
   npx wrangler secret put STAFF_ACCESS_KEY
   ```
6. Deploy:
   ```sh
   npm run deploy
   ```

## Costs

Runs comfortably within Cloudflare's **Free Tier** for a single car wash shop:
- Workers Free: 100,000 requests/day
- D1 Free: 5 GB storage, 5M rows read/day, 100k rows written/day
- Cron Trigger: 1 daily job for privacy clean-up

## Backup & update

- **Export CSV anytime** from `/staff/settings` → *Download CSV export*.
- **Full database backup:**
  ```sh
  npx wrangler d1 export washnfresh-db --remote --output=backup.sql
  ```
- **Update:** Pull the latest code, run `npm run db:migrate:remote`, then `npm run deploy`.
- **Lost staff phone:** Rotate the access key with `npx wrangler secret put STAFF_ACCESS_KEY`. All existing staff sessions are invalidated immediately.

## Privacy & responsibility

Whoever deploys a copy of WashnFresh is responsible for its customer data and compliance with local privacy laws. Never commit `.dev.vars`, real customer data, or database exports.

## Licence

[MIT](./LICENSE)
