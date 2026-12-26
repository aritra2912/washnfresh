import { isValidTimezone } from './time.ts';
import type { VehicleType } from './types.ts';

export function isVehicleType(value: unknown): value is VehicleType {
  return value === '2w' || value === '4w';
}

export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTimeString(value: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(value)) {
    return false;
  }
  const [hh, mm] = value.split(':').map(Number);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

/**
 * Normalizes a phone number by stripping spaces, dashes, and parentheses while
 * keeping an optional leading '+' and digits. Returns null if invalid.
 */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return null;
  }
  return hasPlus ? `+${digits}` : digits;
}

/**
 * Strips everything except digits for wa.me URLs.
 */
export function phoneDigitsForWhatsApp(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function isValidHttpUrl(value: string): boolean {
  if (!value) {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parsePositiveInt(value: unknown, min = 1, max = 100000): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(n) || n < min || n > max) {
    return null;
  }
  return n;
}

export function parseNonNegativeInt(value: unknown, max = 1000000): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(n) || n < 0 || n > max) {
    return null;
  }
  return n;
}

export function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLen);
}

export function validateTimezoneOrUtc(tz: string): string | null {
  const trimmed = tz.trim();
  return isValidTimezone(trimmed) ? trimmed : null;
}

/**
 * Protects CSV exports from spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
