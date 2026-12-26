import type { SettingsRow, ShopStatusInfo } from './types.ts';

function getFormatter(timezone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, ...options });
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', ...options });
  }
}

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function getLocalParts(isoUtc: string, timezone: string): {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  hour: number;
  minute: number;
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
} {
  const dateObj = new Date(isoUtc);
  const fmt = getFormatter(timezone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  });
  const parts = fmt.formatToParts(dateObj);
  const map: Record<string, string> = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  let hour = Number(map.hour ?? '0');
  if (hour === 24) {
    hour = 0;
  }
  const minute = Number(map.minute ?? '0');
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const date = `${map.year}-${map.month}-${map.day}`;

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dayOfWeek = weekdayMap[map.weekday ?? 'Sun'] ?? 0;
  return { date, time: `${hh}:${mm}`, hour, minute, dayOfWeek };
}

export function getLocalDateString(isoUtc: string, timezone: string): string {
  return getLocalParts(isoUtc, timezone).date;
}

export function formatLocalTime(isoUtc: string | null, timezone: string): string {
  if (!isoUtc) {
    return '—';
  }
  const dateObj = new Date(isoUtc);
  if (Number.isNaN(dateObj.getTime())) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dateObj);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dateObj);
  }
}

export function formatLocalDateTime(isoUtc: string | null, timezone: string): string {
  if (!isoUtc) {
    return '—';
  }
  const dateObj = new Date(isoUtc);
  if (Number.isNaN(dateObj.getTime())) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dateObj);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dateObj);
  }
}

/**
 * Converts a local date ("YYYY-MM-DD") and local time ("HH:MM") in the shop's
 * IANA timezone into a UTC ISO-8601 string ("YYYY-MM-DDTHH:mm:00.000Z").
 */
export function localToUtcIso(dateStr: string, timeStr: string, timezone: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const targetUtcMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);

  let guessMs = targetUtcMs;
  for (let i = 0; i < 3; i++) {
    const parts = getLocalParts(new Date(guessMs).toISOString(), timezone);
    const [ly, lm, ld] = parts.date.split('-').map(Number);
    const representedAsUtcMs = Date.UTC(ly, lm - 1, ld, parts.hour, parts.minute, 0, 0);
    const diff = targetUtcMs - representedAsUtcMs;
    if (diff === 0) {
      break;
    }
    guessMs += diff;
  }
  return new Date(guessMs).toISOString();
}

export function getDayBoundsUtc(dateStr: string, timezone: string): {
  startUtc: string;
  endUtc: string;
} {
  const startUtc = localToUtcIso(dateStr, '00:00', timezone);
  const nextDate = addDays(dateStr, 1);
  const endUtc = localToUtcIso(nextDate, '00:00', timezone);
  return { startUtc, endUtc };
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function timeToMinutes(timeStr: string): number {
  const [hh, mm] = timeStr.split(':').map(Number);
  return hh * 60 + mm;
}

export function minutesToTime(totalMinutes: number): string {
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Evaluates shop open/closed rules:
 * - Closed by default each day. Open only after staff tap Open today.
 * - Closed if staff tapped Close after opening today.
 * - Closes automatically at closing_time in the shop's timezone.
 * - If open and neither shop status nor queue has changed for 60 minutes,
 *   flags is_stale = true.
 */
export function computeShopStatus(
  settings: Pick<SettingsRow, 'timezone' | 'closing_time' | 'opened_at' | 'closed_at'>,
  lastQueueActivityAt: string | null,
  nowIso: string = new Date().toISOString(),
): ShopStatusInfo {
  const nowParts = getLocalParts(nowIso, settings.timezone);
  const nowMs = new Date(nowIso).getTime();

  const openedAt = settings.opened_at;
  const closedAt = settings.closed_at;

  const candidates = [openedAt, closedAt, lastQueueActivityAt]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((v) => ({ iso: v, ms: new Date(v).getTime() }))
    .filter((v) => !Number.isNaN(v.ms))
    .sort((a, b) => b.ms - a.ms);
  const lastUpdatedAt = candidates[0]?.iso ?? null;

  if (!openedAt) {
    return {
      is_open: false,
      is_stale: false,
      last_updated_at: lastUpdatedAt,
      reason: 'closed_default',
    };
  }

  const openedDate = getLocalDateString(openedAt, settings.timezone);
  if (openedDate !== nowParts.date) {
    return {
      is_open: false,
      is_stale: false,
      last_updated_at: lastUpdatedAt,
      reason: 'closed_default',
    };
  }

  if (closedAt) {
    const openedMs = new Date(openedAt).getTime();
    const closedMs = new Date(closedAt).getTime();
    if (closedMs >= openedMs) {
      return {
        is_open: false,
        is_stale: false,
        last_updated_at: lastUpdatedAt,
        reason: 'closed_manual',
      };
    }
  }

  const closingMinutes = timeToMinutes(settings.closing_time || '23:59');
  const currentMinutes = nowParts.hour * 60 + nowParts.minute;
  if (currentMinutes >= closingMinutes) {
    return {
      is_open: false,
      is_stale: false,
      last_updated_at: lastUpdatedAt,
      reason: 'closed_past_closing_time',
    };
  }

  // Stale if open and no queue/status update for 60 minutes
  const lastActivityMs = lastUpdatedAt ? new Date(lastUpdatedAt).getTime() : new Date(openedAt).getTime();
  const isStale = nowMs - lastActivityMs >= 60 * 60 * 1000;

  return {
    is_open: true,
    is_stale: isStale,
    last_updated_at: lastUpdatedAt,
    reason: 'open',
  };
}
