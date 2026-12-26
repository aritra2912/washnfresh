import { computeMedian, canTransition, UNDO_WINDOW_MS } from '../queue.ts';
import { addDays, getDayBoundsUtc, getDayOfWeek, getLocalDateString, localToUtcIso, minutesToTime, timeToMinutes } from '../time.ts';
import type {
  JobDetail,
  JobEventRow,
  JobRow,
  JobStatus,
  ServiceDurationSuggestion,
  ServiceRow,
  SettingsRow,
  SlotRow,
  SlotWithCount,
  VehicleType,
} from '../types.ts';

export type BookingErrorCode =
  | 'SLOT_NOT_FOUND'
  | 'SLOT_BLOCKED'
  | 'SLOT_PAST'
  | 'SLOT_FULL'
  | 'VEHICLE_MISMATCH'
  | 'DUPLICATE_PHONE'
  | 'SERVICE_NOT_FOUND';

export type BookingResult =
  | { ok: true; job: JobDetail }
  | { ok: false; code: BookingErrorCode };

export interface SettingsUpdateInput {
  shop_name: string;
  address: string;
  map_url: string;
  phone: string;
  timezone: string;
  bays_2w: number;
  bays_4w: number;
  closing_time: string;
  message_template: string;
  retention_days: number;
}

export interface ServiceInput {
  name: string;
  vehicle_type: VehicleType;
  price: number;
  duration_min: number;
  active: number;
}

export interface WalkInInput {
  vehicle_type: VehicleType;
  service_id: number;
  name: string | null;
  phone: string | null;
  vehicle_no: string | null;
}

export interface OnlineBookingInput {
  slot_id: number;
  service_id: number;
  vehicle_type: VehicleType;
  name: string;
  phone: string;
  vehicle_no: string | null;
  secret_hash: string;
}

export interface SlotCreateInput {
  date: string;
  start_time: string;
  end_time: string;
  vehicle_type: VehicleType;
  places: number;
}

export interface BulkSlotInput {
  start_date: string;
  end_date: string;
  days_of_week: number[]; // 0=Sun..6=Sat
  day_start: string;
  day_end: string;
  slot_length_min: number;
  vehicle_type: VehicleType;
  places: number;
}

export interface BlockedSlotContact {
  slot_id: number;
  job_id: number;
  token_no: number;
  name: string | null;
  phone: string | null;
  vehicle_no: string | null;
  status: JobStatus;
}

/**
 * Single database access module.
 * Keeping all SQL queries here allows swapping Cloudflare D1 for another
 * SQLite-compatible host later without touching route handlers.
 */
export interface ShopDb {
  ping(): Promise<boolean>;

  // Settings & Shop Open/Close
  getSettings(): Promise<SettingsRow | null>;
  updateSettings(input: SettingsUpdateInput): Promise<void>;
  setShopOpenState(open: boolean, nowIso?: string): Promise<void>;

  // Services
  listServices(options?: { activeOnly?: boolean; vehicleType?: VehicleType }): Promise<ServiceRow[]>;
  getServiceById(id: number): Promise<ServiceRow | null>;
  createService(input: ServiceInput): Promise<number>;
  updateService(id: number, input: ServiceInput): Promise<boolean>;
  updateServiceDuration(id: number, durationMin: number): Promise<boolean>;
  getServiceDurationSuggestions(): Promise<ServiceDurationSuggestion[]>;

  // Slots
  listSlotsForRange(startUtc: string, endUtc: string, vehicleType?: VehicleType): Promise<SlotWithCount[]>;
  getSlotById(id: number): Promise<SlotWithCount | null>;
  createSlot(timezone: string, input: SlotCreateInput): Promise<{ id: number }>;
  createSlotsBulk(timezone: string, input: BulkSlotInput): Promise<number>;
  copyDaySlots(timezone: string, sourceDate: string, targetDates: string[]): Promise<number>;
  updateSlotPlaces(id: number, places: number): Promise<{ ok: true } | { ok: false; code: 'NOT_FOUND' | 'BELOW_BOOKED'; bookedCount?: number }>;
  setSlotBlocked(id: number, blocked: boolean): Promise<boolean>;
  listContactsForSlot(slotId: number): Promise<BlockedSlotContact[]>;

  // Jobs & Queue
  getJobById(id: number): Promise<JobDetail | null>;
  getJobBySecretHash(secretHash: string): Promise<JobDetail | null>;
  listTodayJobs(timezone: string, nowIso?: string): Promise<JobDetail[]>;
  listUpcomingJobs(timezone: string, nowIso?: string): Promise<JobDetail[]>;
  listActiveJobsForWait(): Promise<JobDetail[]>;
  getLastQueueActivityAt(): Promise<string | null>;
  createWalkIn(timezone: string, input: WalkInInput, nowIso?: string): Promise<JobDetail | null>;
  createOnlineBookingAtomic(timezone: string, input: OnlineBookingInput, nowIso?: string): Promise<BookingResult>;
  transitionJobStatus(jobId: number, toStatus: JobStatus, nowIso?: string): Promise<{ ok: true; job: JobDetail } | { ok: false; code: 'NOT_FOUND' | 'INVALID_TRANSITION' }>;
  cancelJobBySecret(secretHash: string, nowIso?: string): Promise<{ ok: true; job: JobDetail } | { ok: false; code: 'NOT_FOUND' | 'CANNOT_CANCEL' }>;
  undoLastJobChange(jobId: number, nowIso?: string): Promise<{ ok: true; job: JobDetail } | { ok: false; code: 'NOT_FOUND' | 'CANNOT_UNDO' }>;
  markAlertOpened(jobId: number, nowIso?: string): Promise<JobDetail | null>;

  // Privacy clean-up & CSV export
  cleanupPersonalData(retentionDays: number, nowIso?: string): Promise<number>;
  listAllJobsForExport(): Promise<Array<JobRow & { service_name: string; slot_starts_at: string | null; slot_ends_at: string | null }>>;

  // Rate limiting
  checkAndIncrementRateLimit(bucket: string, limit: number, windowSeconds: number, nowSeconds?: number): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
}

const JOB_DETAIL_SELECT = `
  SELECT
    j.id, j.token_no, j.secret_hash, j.source, j.slot_id, j.service_id,
    j.vehicle_type, j.name, j.phone, j.vehicle_no, j.status,
    j.booked_at, j.arrived_at, j.started_at, j.ready_at, j.alert_opened_at,
    j.collected_at, j.cancelled_at,
    sv.name AS service_name,
    sv.duration_min AS service_duration_min,
    sv.price AS service_price,
    sl.starts_at AS slot_starts_at,
    sl.ends_at AS slot_ends_at,
    (SELECT e.id FROM job_events e WHERE e.job_id = j.id ORDER BY e.id DESC LIMIT 1) AS last_event_id,
    (SELECT e.from_status FROM job_events e WHERE e.job_id = j.id ORDER BY e.id DESC LIMIT 1) AS last_event_from,
    (SELECT e.to_status FROM job_events e WHERE e.job_id = j.id ORDER BY e.id DESC LIMIT 1) AS last_event_to,
    (SELECT e.created_at FROM job_events e WHERE e.job_id = j.id ORDER BY e.id DESC LIMIT 1) AS last_event_at
  FROM jobs j
  JOIN services sv ON sv.id = j.service_id
  LEFT JOIN slots sl ON sl.id = j.slot_id
`;

function timestampColumnForStatus(status: JobStatus): string | null {
  switch (status) {
    case 'booked':
      return 'booked_at';
    case 'arrived':
      return 'arrived_at';
    case 'washing':
      return 'started_at';
    case 'ready':
      return 'ready_at';
    case 'collected':
      return 'collected_at';
    case 'cancelled':
      return 'cancelled_at';
    case 'no_show':
      return null;
  }
}

export function createDb(d1: D1Database): ShopDb {
  const getTokenDateBounds = (timezone: string, nowIso: string) => {
    const todayStr = getLocalDateString(nowIso, timezone);
    return getDayBoundsUtc(todayStr, timezone);
  };

  const api: ShopDb = {
    async ping(): Promise<boolean> {
      const row = await d1.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      return row?.ok === 1;
    },

    async getSettings(): Promise<SettingsRow | null> {
      const row = await d1
        .prepare(
          `SELECT
            id, shop_name, address, map_url, phone, timezone,
            bays_2w, bays_4w, closing_time, opened_at, closed_at,
            message_template, retention_days
          FROM settings
          WHERE id = ?1`,
        )
        .bind(1)
        .first<SettingsRow>();
      return row ?? null;
    },

    async updateSettings(input: SettingsUpdateInput): Promise<void> {
      await d1
        .prepare(
          `UPDATE settings
          SET shop_name = ?1,
              address = ?2,
              map_url = ?3,
              phone = ?4,
              timezone = ?5,
              bays_2w = ?6,
              bays_4w = ?7,
              closing_time = ?8,
              message_template = ?9,
              retention_days = ?10
          WHERE id = 1`,
        )
        .bind(
          input.shop_name,
          input.address,
          input.map_url,
          input.phone,
          input.timezone,
          input.bays_2w,
          input.bays_4w,
          input.closing_time,
          input.message_template,
          input.retention_days,
        )
        .run();
    },

    async setShopOpenState(open: boolean, nowIso = new Date().toISOString()): Promise<void> {
      if (open) {
        await d1
          .prepare('UPDATE settings SET opened_at = ?1, closed_at = NULL WHERE id = 1')
          .bind(nowIso)
          .run();
      } else {
        await d1
          .prepare('UPDATE settings SET closed_at = ?1 WHERE id = 1')
          .bind(nowIso)
          .run();
      }
    },

    async listServices(options = {}): Promise<ServiceRow[]> {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (options.activeOnly) {
        clauses.push(`active = ?${params.length + 1}`);
        params.push(1);
      }
      if (options.vehicleType) {
        clauses.push(`vehicle_type = ?${params.length + 1}`);
        params.push(options.vehicleType);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const result = await d1
        .prepare(
          `SELECT id, name, vehicle_type, price, duration_min, active
          FROM services
          ${where}
          ORDER BY vehicle_type, id`,
        )
        .bind(...params)
        .all<ServiceRow>();
      return result.results;
    },

    async getServiceById(id: number): Promise<ServiceRow | null> {
      const row = await d1
        .prepare('SELECT id, name, vehicle_type, price, duration_min, active FROM services WHERE id = ?1')
        .bind(id)
        .first<ServiceRow>();
      return row ?? null;
    },

    async createService(input: ServiceInput): Promise<number> {
      const res = await d1
        .prepare(
          `INSERT INTO services (name, vehicle_type, price, duration_min, active)
          VALUES (?1, ?2, ?3, ?4, ?5)`,
        )
        .bind(input.name, input.vehicle_type, input.price, input.duration_min, input.active)
        .run();
      return Number(res.meta.last_row_id);
    },

    async updateService(id: number, input: ServiceInput): Promise<boolean> {
      const res = await d1
        .prepare(
          `UPDATE services
          SET name = ?1, vehicle_type = ?2, price = ?3, duration_min = ?4, active = ?5
          WHERE id = ?6`,
        )
        .bind(input.name, input.vehicle_type, input.price, input.duration_min, input.active, id)
        .run();
      return Number(res.meta.changes) > 0;
    },

    async updateServiceDuration(id: number, durationMin: number): Promise<boolean> {
      const res = await d1
        .prepare('UPDATE services SET duration_min = ?1 WHERE id = ?2')
        .bind(durationMin, id)
        .run();
      return Number(res.meta.changes) > 0;
    },

    async getServiceDurationSuggestions(): Promise<ServiceDurationSuggestion[]> {
      const services = await api.listServices();
      const rows = await d1
        .prepare(
          `SELECT service_id, started_at, ready_at
          FROM jobs
          WHERE started_at IS NOT NULL
            AND ready_at IS NOT NULL
            AND status IN ('ready', 'collected')`,
        )
        .all<{ service_id: number; started_at: string; ready_at: string }>();

      const byService = new Map<number, number[]>();
      for (const row of rows.results) {
        const diffMin = (new Date(row.ready_at).getTime() - new Date(row.started_at).getTime()) / 60000;
        if (Number.isFinite(diffMin) && diffMin > 0 && diffMin < 600) {
          const list = byService.get(row.service_id) ?? [];
          list.push(diffMin);
          byService.set(row.service_id, list);
        }
      }

      const suggestions: ServiceDurationSuggestion[] = [];
      for (const sv of services) {
        const durations = byService.get(sv.id) ?? [];
        if (durations.length >= 30) {
          const median = Math.max(1, computeMedian(durations));
          if (median !== sv.duration_min) {
            suggestions.push({
              service_id: sv.id,
              service_name: sv.name,
              vehicle_type: sv.vehicle_type,
              current_duration_min: sv.duration_min,
              completed_count: durations.length,
              median_actual_min: median,
            });
          }
        }
      }
      return suggestions;
    },

    async listSlotsForRange(startUtc: string, endUtc: string, vehicleType?: VehicleType): Promise<SlotWithCount[]> {
      const params: unknown[] = [startUtc, endUtc];
      let typeClause = '';
      if (vehicleType) {
        typeClause = 'AND s.vehicle_type = ?3';
        params.push(vehicleType);
      }
      const res = await d1
        .prepare(
          `SELECT
            s.id, s.starts_at, s.ends_at, s.vehicle_type, s.places, s.blocked,
            (
              SELECT COUNT(*)
              FROM jobs j
              WHERE j.slot_id = s.id AND j.status NOT IN ('cancelled', 'no_show')
            ) AS booked_count
          FROM slots s
          WHERE s.starts_at >= ?1 AND s.starts_at < ?2 ${typeClause}
          ORDER BY s.starts_at, s.vehicle_type, s.id`,
        )
        .bind(...params)
        .all<SlotRow & { booked_count: number }>();

      return res.results.map((r) => ({
        ...r,
        booked_count: Number(r.booked_count),
        available_places: Math.max(0, r.places - Number(r.booked_count)),
      }));
    },

    async getSlotById(id: number): Promise<SlotWithCount | null> {
      const r = await d1
        .prepare(
          `SELECT
            s.id, s.starts_at, s.ends_at, s.vehicle_type, s.places, s.blocked,
            (
              SELECT COUNT(*)
              FROM jobs j
              WHERE j.slot_id = s.id AND j.status NOT IN ('cancelled', 'no_show')
            ) AS booked_count
          FROM slots s
          WHERE s.id = ?1`,
        )
        .bind(id)
        .first<SlotRow & { booked_count: number }>();
      if (!r) {
        return null;
      }
      return {
        ...r,
        booked_count: Number(r.booked_count),
        available_places: Math.max(0, r.places - Number(r.booked_count)),
      };
    },

    async createSlot(timezone: string, input: SlotCreateInput): Promise<{ id: number }> {
      const startsAt = localToUtcIso(input.date, input.start_time, timezone);
      const endsAt = localToUtcIso(input.date, input.end_time, timezone);
      const res = await d1
        .prepare(
          `INSERT INTO slots (starts_at, ends_at, vehicle_type, places, blocked)
          VALUES (?1, ?2, ?3, ?4, 0)`,
        )
        .bind(startsAt, endsAt, input.vehicle_type, input.places)
        .run();
      return { id: Number(res.meta.last_row_id) };
    },

    async createSlotsBulk(timezone: string, input: BulkSlotInput): Promise<number> {
      const startMin = timeToMinutes(input.day_start);
      const endMin = timeToMinutes(input.day_end);
      const daySet = new Set(input.days_of_week);

      const statements: D1PreparedStatement[] = [];
      let currentDate = input.start_date;
      let guard = 0;
      while (currentDate <= input.end_date && guard < 366) {
        guard++;
        if (daySet.has(getDayOfWeek(currentDate))) {
          for (let m = startMin; m + input.slot_length_min <= endMin; m += input.slot_length_min) {
            const startsAt = localToUtcIso(currentDate, minutesToTime(m), timezone);
            const endsAt = localToUtcIso(currentDate, minutesToTime(m + input.slot_length_min), timezone);
            statements.push(
              d1
                .prepare(
                  `INSERT INTO slots (starts_at, ends_at, vehicle_type, places, blocked)
                  SELECT ?1, ?2, ?3, ?4, 0
                  WHERE NOT EXISTS (
                    SELECT 1 FROM slots WHERE starts_at = ?1 AND ends_at = ?2 AND vehicle_type = ?3
                  )`,
                )
                .bind(startsAt, endsAt, input.vehicle_type, input.places),
            );
          }
        }
        currentDate = addDays(currentDate, 1);
      }

      if (statements.length === 0) {
        return 0;
      }
      const results = await d1.batch(statements);
      return results.reduce((sum, r) => sum + Number(r.meta.changes ?? 0), 0);
    },

    async copyDaySlots(timezone: string, sourceDate: string, targetDates: string[]): Promise<number> {
      const { startUtc, endUtc } = getDayBoundsUtc(sourceDate, timezone);
      const sourceSlots = await api.listSlotsForRange(startUtc, endUtc);
      if (sourceSlots.length === 0 || targetDates.length === 0) {
        return 0;
      }

      const statements: D1PreparedStatement[] = [];
      for (const targetDate of targetDates) {
        if (targetDate === sourceDate) {
          continue;
        }
        for (const slot of sourceSlots) {
          const startTime = new Intl.DateTimeFormat('en-GB', {
            timeZone: timezone,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(new Date(slot.starts_at));
          const endTime = new Intl.DateTimeFormat('en-GB', {
            timeZone: timezone,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(new Date(slot.ends_at));
          const startsAt = localToUtcIso(targetDate, startTime, timezone);
          const endsAt = localToUtcIso(targetDate, endTime, timezone);
          statements.push(
            d1
              .prepare(
                `INSERT INTO slots (starts_at, ends_at, vehicle_type, places, blocked)
                SELECT ?1, ?2, ?3, ?4, ?5
                WHERE NOT EXISTS (
                  SELECT 1 FROM slots WHERE starts_at = ?1 AND ends_at = ?2 AND vehicle_type = ?3
                )`,
              )
              .bind(startsAt, endsAt, slot.vehicle_type, slot.places, slot.blocked),
          );
        }
      }

      if (statements.length === 0) {
        return 0;
      }
      const results = await d1.batch(statements);
      return results.reduce((sum, r) => sum + Number(r.meta.changes ?? 0), 0);
    },

    async updateSlotPlaces(id: number, places: number) {
      const slot = await api.getSlotById(id);
      if (!slot) {
        return { ok: false, code: 'NOT_FOUND' as const };
      }
      if (places < slot.booked_count) {
        return { ok: false, code: 'BELOW_BOOKED' as const, bookedCount: slot.booked_count };
      }
      await d1.prepare('UPDATE slots SET places = ?1 WHERE id = ?2').bind(places, id).run();
      return { ok: true as const };
    },

    async setSlotBlocked(id: number, blocked: boolean): Promise<boolean> {
      const res = await d1
        .prepare('UPDATE slots SET blocked = ?1 WHERE id = ?2')
        .bind(blocked ? 1 : 0, id)
        .run();
      return Number(res.meta.changes) > 0;
    },

    async listContactsForSlot(slotId: number): Promise<BlockedSlotContact[]> {
      const res = await d1
        .prepare(
          `SELECT slot_id, id AS job_id, token_no, name, phone, vehicle_no, status
          FROM jobs
          WHERE slot_id = ?1 AND status NOT IN ('cancelled', 'no_show')
          ORDER BY token_no`,
        )
        .bind(slotId)
        .all<BlockedSlotContact>();
      return res.results;
    },

    async getJobById(id: number): Promise<JobDetail | null> {
      const row = await d1
        .prepare(`${JOB_DETAIL_SELECT} WHERE j.id = ?1`)
        .bind(id)
        .first<JobDetail>();
      return row ?? null;
    },

    async getJobBySecretHash(secretHash: string): Promise<JobDetail | null> {
      const row = await d1
        .prepare(`${JOB_DETAIL_SELECT} WHERE j.secret_hash = ?1`)
        .bind(secretHash)
        .first<JobDetail>();
      return row ?? null;
    },

    async listTodayJobs(timezone: string, nowIso = new Date().toISOString()): Promise<JobDetail[]> {
      const todayStr = getLocalDateString(nowIso, timezone);
      const { startUtc, endUtc } = getDayBoundsUtc(todayStr, timezone);
      const res = await d1
        .prepare(
          `${JOB_DETAIL_SELECT}
          WHERE
            (j.status IN ('arrived', 'washing', 'ready'))
            OR (sl.starts_at >= ?1 AND sl.starts_at < ?2)
            OR (j.slot_id IS NULL AND COALESCE(j.arrived_at, j.booked_at, j.collected_at) >= ?1 AND COALESCE(j.arrived_at, j.booked_at, j.collected_at) < ?2)
            OR (j.collected_at >= ?1 AND j.collected_at < ?2)
          ORDER BY j.token_no ASC, j.id ASC`,
        )
        .bind(startUtc, endUtc)
        .all<JobDetail>();
      return res.results;
    },

    async listUpcomingJobs(timezone: string, nowIso = new Date().toISOString()): Promise<JobDetail[]> {
      const todayStr = getLocalDateString(nowIso, timezone);
      const { endUtc } = getDayBoundsUtc(todayStr, timezone);
      const res = await d1
        .prepare(
          `${JOB_DETAIL_SELECT}
          WHERE j.status = 'booked'
            AND sl.starts_at >= ?1
          ORDER BY sl.starts_at ASC, j.token_no ASC`,
        )
        .bind(endUtc)
        .all<JobDetail>();
      return res.results;
    },

    async listActiveJobsForWait(): Promise<JobDetail[]> {
      const res = await d1
        .prepare(
          `${JOB_DETAIL_SELECT}
          WHERE j.status IN ('arrived', 'washing')`,
        )
        .all<JobDetail>();
      return res.results;
    },

    async getLastQueueActivityAt(): Promise<string | null> {
      const row = await d1
        .prepare('SELECT MAX(created_at) AS last_at FROM job_events')
        .first<{ last_at: string | null }>();
      return row?.last_at ?? null;
    },

    async createWalkIn(timezone: string, input: WalkInInput, nowIso = new Date().toISOString()): Promise<JobDetail | null> {
      const service = await api.getServiceById(input.service_id);
      if (!service || service.vehicle_type !== input.vehicle_type) {
        return null;
      }
      const { startUtc, endUtc } = getTokenDateBounds(timezone, nowIso);
      const insertRes = await d1
        .prepare(
          `INSERT INTO jobs (
            token_no, secret_hash, source, slot_id, service_id, vehicle_type,
            name, phone, vehicle_no, status, arrived_at
          ) VALUES (
            COALESCE((
              SELECT MAX(token_no) FROM jobs
              WHERE COALESCE(arrived_at, booked_at) >= ?1
                AND COALESCE(arrived_at, booked_at) < ?2
            ), 0) + 1,
            NULL, 'walkin', NULL, ?3, ?4, ?5, ?6, ?7, 'arrived', ?8
          )`,
        )
        .bind(
          startUtc,
          endUtc,
          input.service_id,
          input.vehicle_type,
          input.name,
          input.phone,
          input.vehicle_no,
          nowIso,
        )
        .run();

      const jobId = Number(insertRes.meta.last_row_id);
      await d1
        .prepare('INSERT INTO job_events (job_id, from_status, to_status, created_at) VALUES (?1, NULL, ?2, ?3)')
        .bind(jobId, 'arrived', nowIso)
        .run();

      return api.getJobById(jobId);
    },

    async createOnlineBookingAtomic(
      timezone: string,
      input: OnlineBookingInput,
      nowIso = new Date().toISOString(),
    ): Promise<BookingResult> {
      const service = await api.getServiceById(input.service_id);
      if (!service || service.active !== 1 || service.vehicle_type !== input.vehicle_type) {
        return { ok: false, code: 'SERVICE_NOT_FOUND' };
      }

      const { startUtc, endUtc } = getTokenDateBounds(timezone, nowIso);

      // Single atomic INSERT...SELECT checks: slot exists, not blocked, not past,
      // matching vehicle_type, booked count < places, and no active booking for phone.
      const insertRes = await d1
        .prepare(
          `INSERT INTO jobs (
            token_no, secret_hash, source, slot_id, service_id, vehicle_type,
            name, phone, vehicle_no, status, booked_at
          )
          SELECT
            COALESCE((
              SELECT MAX(j0.token_no) FROM jobs j0
              WHERE COALESCE(j0.booked_at, j0.arrived_at) >= ?1
                AND COALESCE(j0.booked_at, j0.arrived_at) < ?2
            ), 0) + 1,
            ?3, 'online', s.id, ?4, s.vehicle_type, ?5, ?6, ?7, 'booked', ?8
          FROM slots s
          WHERE s.id = ?9
            AND s.blocked = 0
            AND s.ends_at > ?8
            AND s.vehicle_type = ?10
            AND (
              SELECT COUNT(*) FROM jobs j1
              WHERE j1.slot_id = s.id AND j1.status NOT IN ('cancelled', 'no_show')
            ) < s.places
            AND NOT EXISTS (
              SELECT 1 FROM jobs j2
              WHERE j2.phone = ?6 AND j2.status IN ('booked', 'arrived', 'washing', 'ready')
            )`,
        )
        .bind(
          startUtc,
          endUtc,
          input.secret_hash,
          input.service_id,
          input.name,
          input.phone,
          input.vehicle_no,
          nowIso,
          input.slot_id,
          input.vehicle_type,
        )
        .run();

      if (Number(insertRes.meta.changes) === 1) {
        const jobId = Number(insertRes.meta.last_row_id);
        await d1
          .prepare('INSERT INTO job_events (job_id, from_status, to_status, created_at) VALUES (?1, NULL, ?2, ?3)')
          .bind(jobId, 'booked', nowIso)
          .run();
        const job = await api.getJobById(jobId);
        if (job) {
          return { ok: true, job };
        }
      }

      // Diagnose why the atomic insert matched 0 rows
      const slot = await api.getSlotById(input.slot_id);
      if (!slot) {
        return { ok: false, code: 'SLOT_NOT_FOUND' };
      }
      if (slot.vehicle_type !== input.vehicle_type) {
        return { ok: false, code: 'VEHICLE_MISMATCH' };
      }
      if (slot.blocked === 1) {
        return { ok: false, code: 'SLOT_BLOCKED' };
      }
      if (slot.ends_at <= nowIso) {
        return { ok: false, code: 'SLOT_PAST' };
      }
      const existingPhone = await d1
        .prepare(
          `SELECT id FROM jobs
          WHERE phone = ?1 AND status IN ('booked', 'arrived', 'washing', 'ready')
          LIMIT 1`,
        )
        .bind(input.phone)
        .first<{ id: number }>();
      if (existingPhone) {
        return { ok: false, code: 'DUPLICATE_PHONE' };
      }
      return { ok: false, code: 'SLOT_FULL' };
    },

    async transitionJobStatus(jobId: number, toStatus: JobStatus, nowIso = new Date().toISOString()) {
      const job = await api.getJobById(jobId);
      if (!job) {
        return { ok: false as const, code: 'NOT_FOUND' as const };
      }
      if (!canTransition(job.status, toStatus)) {
        return { ok: false as const, code: 'INVALID_TRANSITION' as const };
      }

      const tsCol = timestampColumnForStatus(toStatus);
      if (tsCol) {
        await d1
          .prepare(`UPDATE jobs SET status = ?1, ${tsCol} = ?2 WHERE id = ?3 AND status = ?4`)
          .bind(toStatus, nowIso, jobId, job.status)
          .run();
      } else {
        await d1
          .prepare('UPDATE jobs SET status = ?1 WHERE id = ?2 AND status = ?3')
          .bind(toStatus, jobId, job.status)
          .run();
      }

      await d1
        .prepare('INSERT INTO job_events (job_id, from_status, to_status, created_at) VALUES (?1, ?2, ?3, ?4)')
        .bind(jobId, job.status, toStatus, nowIso)
        .run();

      const updated = await api.getJobById(jobId);
      return { ok: true as const, job: updated! };
    },

    async cancelJobBySecret(secretHash: string, nowIso = new Date().toISOString()) {
      const job = await api.getJobBySecretHash(secretHash);
      if (!job) {
        return { ok: false as const, code: 'NOT_FOUND' as const };
      }
      if (job.status !== 'booked') {
        return { ok: false as const, code: 'CANNOT_CANCEL' as const };
      }
      const res = await api
        .transitionJobStatus(job.id, 'cancelled', nowIso);
      if (!res.ok) {
        return { ok: false as const, code: 'CANNOT_CANCEL' as const };
      }
      return { ok: true as const, job: res.job };
    },

    async undoLastJobChange(jobId: number, nowIso = new Date().toISOString()) {
      const job = await api.getJobById(jobId);
      if (!job) {
        return { ok: false as const, code: 'NOT_FOUND' as const };
      }
      const lastEvent = await d1
        .prepare('SELECT id, job_id, from_status, to_status, created_at FROM job_events WHERE job_id = ?1 ORDER BY id DESC LIMIT 1')
        .bind(jobId)
        .first<JobEventRow>();

      if (!lastEvent || !lastEvent.from_status || lastEvent.to_status !== job.status) {
        return { ok: false as const, code: 'CANNOT_UNDO' as const };
      }
      const nowMs = new Date(nowIso).getTime();
      const eventMs = new Date(lastEvent.created_at).getTime();
      if (nowMs - eventMs > UNDO_WINDOW_MS) {
        return { ok: false as const, code: 'CANNOT_UNDO' as const };
      }

      const tsColToClear = timestampColumnForStatus(lastEvent.to_status);
      if (tsColToClear) {
        await d1
          .prepare(`UPDATE jobs SET status = ?1, ${tsColToClear} = NULL WHERE id = ?2`)
          .bind(lastEvent.from_status, jobId)
          .run();
      } else {
        await d1
          .prepare('UPDATE jobs SET status = ?1 WHERE id = ?2')
          .bind(lastEvent.from_status, jobId)
          .run();
      }

      await d1.prepare('DELETE FROM job_events WHERE id = ?1').bind(lastEvent.id).run();
      const updated = await api.getJobById(jobId);
      return { ok: true as const, job: updated! };
    },

    async markAlertOpened(jobId: number, nowIso = new Date().toISOString()): Promise<JobDetail | null> {
      await d1
        .prepare('UPDATE jobs SET alert_opened_at = ?1 WHERE id = ?2')
        .bind(nowIso, jobId)
        .run();
      return api.getJobById(jobId);
    },

    async cleanupPersonalData(retentionDays: number, nowIso = new Date().toISOString()): Promise<number> {
      const cutoffIso = new Date(new Date(nowIso).getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
      const res = await d1
        .prepare(
          `UPDATE jobs
          SET name = NULL,
              phone = NULL,
              vehicle_no = NULL,
              secret_hash = NULL
          WHERE (name IS NOT NULL OR phone IS NOT NULL OR vehicle_no IS NOT NULL OR secret_hash IS NOT NULL)
            AND status IN ('collected', 'cancelled', 'no_show')
            AND COALESCE(collected_at, cancelled_at, arrived_at, booked_at) < ?1`,
        )
        .bind(cutoffIso)
        .run();

      // Also prune expired rate limit buckets
      const nowSec = Math.floor(new Date(nowIso).getTime() / 1000);
      await d1.prepare('DELETE FROM rate_limits WHERE reset_at < ?1').bind(nowSec).run();

      return Number(res.meta.changes ?? 0);
    },

    async listAllJobsForExport() {
      const res = await d1
        .prepare(
          `SELECT
            j.id, j.token_no, j.secret_hash, j.source, j.slot_id, j.service_id,
            j.vehicle_type, j.name, j.phone, j.vehicle_no, j.status,
            j.booked_at, j.arrived_at, j.started_at, j.ready_at, j.alert_opened_at,
            j.collected_at, j.cancelled_at,
            sv.name AS service_name,
            sl.starts_at AS slot_starts_at,
            sl.ends_at AS slot_ends_at
          FROM jobs j
          JOIN services sv ON sv.id = j.service_id
          LEFT JOIN slots sl ON sl.id = j.slot_id
          ORDER BY j.id DESC`,
        )
        .all<JobRow & { service_name: string; slot_starts_at: string | null; slot_ends_at: string | null }>();
      return res.results;
    },

    async checkAndIncrementRateLimit(
      bucket: string,
      limit: number,
      windowSeconds: number,
      nowSeconds = Math.floor(Date.now() / 1000),
    ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
      const existing = await d1
        .prepare('SELECT bucket, count, reset_at FROM rate_limits WHERE bucket = ?1')
        .bind(bucket)
        .first<{ bucket: string; count: number; reset_at: number }>();

      if (!existing || existing.reset_at <= nowSeconds) {
        const resetAt = nowSeconds + windowSeconds;
        await d1
          .prepare(
            `INSERT INTO rate_limits (bucket, count, reset_at) VALUES (?1, 1, ?2)
            ON CONFLICT(bucket) DO UPDATE SET count = 1, reset_at = ?2`,
          )
          .bind(bucket, resetAt)
          .run();
        return { allowed: true, retryAfterSeconds: 0 };
      }

      if (existing.count >= limit) {
        return { allowed: false, retryAfterSeconds: Math.max(1, existing.reset_at - nowSeconds) };
      }

      await d1
        .prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket = ?1')
        .bind(bucket)
        .run();
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };

  return api;
}
