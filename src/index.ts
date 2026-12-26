import {
  buildClearSessionCookie,
  buildSetSessionCookie,
  createSessionToken,
  getConfiguredAccessKey,
  isStaffAuthenticated,
  verifyAccessKey,
} from './auth/session.ts';
import { generateBookingSecret, hashSecret } from './crypto.ts';
import { createDb } from './db/index.ts';
import type { ShopDb } from './db/index.ts';
import { escapeHtml, htmlResponse, jsonResponse, redirect, renderPage } from './http/html.ts';
import { messages } from './i18n/en.ts';
import { whatsAppLinkNotifier } from './notifier.ts';
import { canUndoJob, computeExpectedReadyIso, computeWaitEstimate, sortQueueJobs } from './queue.ts';
import { computeShopStatus, getDayBoundsUtc, getLocalDateString } from './time.ts';
import type { BlockedSlotContact } from './db/index.ts';
import type { Env, JobStatus, SettingsRow, VehicleType } from './types.ts';
import {
  csvEscape,
  isValidDateString,
  isValidHttpUrl,
  isValidTimeString,
  isVehicleType,
  normalizePhone,
  parseNonNegativeInt,
  parsePositiveInt,
  sanitizeText,
  validateTimezoneOrUtc,
} from './validate.ts';
import { renderBookingPage, renderPrivateBookingPage, renderPublicHome } from './views/public.ts';
import {
  renderLoginPage,
  renderStaffQueuePage,
  renderStaffSettingsPage,
  renderStaffSlotsPage,
} from './views/staff.ts';

function wantsJson(request: Request): boolean {
  const accept = request.headers.get('Accept') ?? '';
  const contentType = request.headers.get('Content-Type') ?? '';
  return accept.includes('application/json') || contentType.includes('application/json');
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) {
    return cfIp.trim();
  }
  const forwarded = request.headers.get('X-Forwarded-For');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return 'local';
}

function defaultSettings(): SettingsRow {
  return {
    id: 1,
    shop_name: messages.app.brandFallback,
    address: '',
    map_url: '',
    phone: '',
    timezone: 'UTC',
    bays_2w: 1,
    bays_4w: 1,
    closing_time: '20:00',
    opened_at: null,
    closed_at: null,
    message_template:
      'Hi {name}, your {vehicle_type} is ready at {shop_name}. Token {token}. Please collect it at your earliest convenience.',
    retention_days: 30,
  };
}

async function getSettingsOrDefault(db: ShopDb): Promise<SettingsRow> {
  return (await db.getSettings()) ?? defaultSettings();
}

async function readSubmittedAccessKey(request: Request): Promise<string | null> {
  const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    try {
      const body = (await request.json()) as { access_key?: unknown };
      return typeof body?.access_key === 'string' ? body.access_key.trim() : null;
    } catch {
      return null;
    }
  }
  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    try {
      const form = await request.formData();
      const value = form.get('access_key');
      return typeof value === 'string' ? value.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function parseFormOrJson(request: Request): Promise<Record<string, string | string[]>> {
  const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
  const out: Record<string, string | string[]> = {};
  if (contentType.includes('application/json')) {
    try {
      const data = (await request.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(data ?? {})) {
        if (Array.isArray(v)) {
          out[k] = v.map((item) => String(item));
        } else if (v !== null && v !== undefined) {
          out[k] = String(v);
        }
      }
    } catch {
      return {};
    }
    return out;
  }
  try {
    const form = await request.formData();
    for (const [k, v] of form.entries()) {
      const str = String(v);
      const existing = out[k];
      if (existing === undefined) {
        out[k] = str;
      } else if (Array.isArray(existing)) {
        existing.push(str);
      } else {
        out[k] = [existing, str];
      }
    }
  } catch {
    return {};
  }
  return out;
}

function strField(data: Record<string, string | string[]>, key: string): string {
  const val = data[key];
  if (Array.isArray(val)) {
    return val[0] ?? '';
  }
  return val ?? '';
}

function arrField(data: Record<string, string | string[]>, key: string): string[] {
  const val = data[key];
  if (Array.isArray(val)) {
    return val;
  }
  return val ? [val] : [];
}

async function handleLoginPost(request: Request, env: Env, db: ShopDb): Promise<Response> {
  const configuredKey = getConfiguredAccessKey(env);
  if (!configuredKey) {
    if (wantsJson(request)) {
      return jsonResponse({ error: messages.auth.notConfigured }, 503);
    }
    return htmlResponse(renderLoginPage(messages.auth.notConfigured), 503);
  }

  // Rate limit sign-in attempts per IP: 10 attempts per 15 minutes
  const ip = getClientIp(request);
  const rl = await db.checkAndIncrementRateLimit(`login:${ip}`, 10, 15 * 60);
  if (!rl.allowed) {
    const headers = { 'Retry-After': String(rl.retryAfterSeconds) };
    if (wantsJson(request)) {
      return jsonResponse({ error: messages.auth.rateLimited }, 429, headers);
    }
    return htmlResponse(renderLoginPage(messages.auth.rateLimited), 429, headers);
  }

  const submittedKey = await readSubmittedAccessKey(request);
  if (!submittedKey) {
    if (wantsJson(request)) {
      return jsonResponse({ error: messages.auth.missingKey }, 400);
    }
    return htmlResponse(renderLoginPage(messages.auth.missingKey), 400);
  }

  const valid = await verifyAccessKey(submittedKey, configuredKey);
  if (!valid) {
    if (wantsJson(request)) {
      return jsonResponse({ error: messages.auth.invalidKey }, 401);
    }
    return htmlResponse(renderLoginPage(messages.auth.invalidKey), 401);
  }

  const token = await createSessionToken(configuredKey);
  const setCookie = buildSetSessionCookie(request, token);
  if (wantsJson(request)) {
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': setCookie });
  }
  return redirect('/staff', 303, { 'Set-Cookie': setCookie });
}

async function buildPublicStatusPayload(db: ShopDb, nowIso = new Date().toISOString()) {
  const settings = await getSettingsOrDefault(db);
  const [activeJobs, lastActivity, services] = await Promise.all([
    db.listActiveJobsForWait(),
    db.getLastQueueActivityAt(),
    db.listServices({ activeOnly: true }),
  ]);
  const shopStatus = computeShopStatus(settings, lastActivity, nowIso);
  const nowMs = new Date(nowIso).getTime();
  const wait2w = computeWaitEstimate(activeJobs, '2w', settings.bays_2w, nowMs);
  const wait4w = computeWaitEstimate(activeJobs, '4w', settings.bays_4w, nowMs);

  return {
    settings,
    shopStatus,
    wait2w,
    wait4w,
    services,
  };
}

function buildCsvExport(
  rows: Awaited<ReturnType<ShopDb['listAllJobsForExport']>>,
): string {
  const header = [
    'id',
    'token_no',
    'source',
    'status',
    'vehicle_type',
    'service_name',
    'slot_starts_at',
    'slot_ends_at',
    'name',
    'phone',
    'vehicle_no',
    'booked_at',
    'arrived_at',
    'started_at',
    'ready_at',
    'alert_opened_at',
    'collected_at',
    'cancelled_at',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.token_no,
        r.source,
        r.status,
        r.vehicle_type,
        r.service_name,
        r.slot_starts_at ?? '',
        r.slot_ends_at ?? '',
        r.name ?? '',
        r.phone ?? '',
        r.vehicle_no ?? '',
        r.booked_at ?? '',
        r.arrived_at ?? '',
        r.started_at ?? '',
        r.ready_at ?? '',
        r.alert_opened_at ?? '',
        r.collected_at ?? '',
        r.cancelled_at ?? '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\n');
}

function parseJobStatus(value: string): JobStatus | null {
  const allowed: JobStatus[] = [
    'booked',
    'arrived',
    'washing',
    'ready',
    'collected',
    'cancelled',
    'no_show',
  ];
  return allowed.includes(value as JobStatus) ? (value as JobStatus) : null;
}

async function handlePublicBookingSubmit(
  request: Request,
  db: ShopDb,
  asJson: boolean,
): Promise<Response> {
  const settings = await getSettingsOrDefault(db);
  const nowIso = new Date().toISOString();

  // Rate limit booking attempts per IP: 15 per 10 minutes
  const ip = getClientIp(request);
  const rl = await db.checkAndIncrementRateLimit(`book:${ip}`, 15, 10 * 60);
  if (!rl.allowed) {
    const headers = { 'Retry-After': String(rl.retryAfterSeconds) };
    if (asJson) {
      return jsonResponse({ error: messages.book.errors.rateLimited, code: 'RATE_LIMITED' }, 429, headers);
    }
    const today = getLocalDateString(nowIso, settings.timezone);
    const services = await db.listServices({ activeOnly: true, vehicleType: '4w' });
    const { startUtc, endUtc } = getDayBoundsUtc(today, settings.timezone);
    const slots = (await db.listSlotsForRange(startUtc, endUtc, '4w')).filter(
      (s) => s.blocked === 0 && s.available_places > 0 && s.ends_at > nowIso,
    );
    return htmlResponse(
      renderBookingPage({
        settings,
        vehicleType: '4w',
        selectedDate: today,
        services,
        slots,
        errorMessage: messages.book.errors.rateLimited,
      }),
      429,
      headers,
    );
  }

  const data = await parseFormOrJson(request);
  const rawVt = strField(data, 'vehicle_type');
  const vehicleType: VehicleType = isVehicleType(rawVt) ? rawVt : '4w';
  const rawDate = strField(data, 'date');
  const selectedDate = isValidDateString(rawDate) ? rawDate : getLocalDateString(nowIso, settings.timezone);
  const serviceId = parsePositiveInt(strField(data, 'service_id'));
  const slotId = parsePositiveInt(strField(data, 'slot_id'));
  const name = sanitizeText(strField(data, 'name'), 80);
  const rawPhone = strField(data, 'phone');
  const vehicleNo = sanitizeText(strField(data, 'vehicle_no'), 24) || null;
  const privacyVal = strField(data, 'privacy_accepted');
  const privacyAccepted = privacyVal === '1' || privacyVal === 'true' || privacyVal === 'on';

  const reRenderError = async (errorMessage: string, statusCode = 400) => {
    if (asJson) {
      return jsonResponse({ error: errorMessage }, statusCode);
    }
    const services = await db.listServices({ activeOnly: true, vehicleType });
    const { startUtc, endUtc } = getDayBoundsUtc(selectedDate, settings.timezone);
    const slots = (await db.listSlotsForRange(startUtc, endUtc, vehicleType)).filter(
      (s) => s.blocked === 0 && s.available_places > 0 && s.ends_at > nowIso,
    );
    return htmlResponse(
      renderBookingPage({
        settings,
        vehicleType,
        selectedDate,
        services,
        slots,
        errorMessage,
        values: {
          service_id: serviceId ? String(serviceId) : '',
          slot_id: slotId ? String(slotId) : '',
          name,
          phone: rawPhone,
          vehicle_no: vehicleNo ?? '',
        },
      }),
      statusCode,
    );
  };

  if (!serviceId || !slotId || !name || !privacyAccepted) {
    return reRenderError(messages.book.errors.missingFields, 400);
  }
  const phone = normalizePhone(rawPhone);
  if (!phone) {
    return reRenderError(messages.book.errors.invalidPhone, 400);
  }

  const secret = generateBookingSecret();
  const secretHash = await hashSecret(secret);

  const result = await db.createOnlineBookingAtomic(
    settings.timezone,
    {
      slot_id: slotId,
      service_id: serviceId,
      vehicle_type: vehicleType,
      name,
      phone,
      vehicle_no: vehicleNo,
      secret_hash: secretHash,
    },
    nowIso,
  );

  if (!result.ok) {
    const statusCode =
      result.code === 'SLOT_FULL' || result.code === 'DUPLICATE_PHONE' || result.code === 'SLOT_BLOCKED'
        ? 409
        : result.code === 'SLOT_NOT_FOUND' || result.code === 'SERVICE_NOT_FOUND'
          ? 404
          : 400;
    const msg = messages.book.errors[result.code];
    if (asJson) {
      return jsonResponse({ error: msg, code: result.code }, statusCode);
    }
    return reRenderError(msg, statusCode);
  }

  if (asJson) {
    return jsonResponse(
      {
        ok: true,
        id: result.job.id,
        token_no: result.job.token_no,
        secret,
        booking_url: `/b/${secret}`,
      },
      201,
    );
  }
  return redirect(`/b/${secret}`, 303);
}

function notFoundHtml(): Response {
  return htmlResponse(
    renderPage(messages.errors.notFound, `<div class="card"><p>${escapeHtml(messages.errors.notFound)}</p></div>`),
    404,
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();
    const db = createDb(env.DB);

    // ─── Public status page ───────────────────────────────────────────
    if (pathname === '/') {
      if (method !== 'GET' && method !== 'HEAD') {
        return jsonResponse({ error: messages.errors.methodNotAllowed }, 405);
      }
      const payload = await buildPublicStatusPayload(db);
      return htmlResponse(renderPublicHome(payload), 200, { 'Cache-Control': 'no-store' });
    }

    // Strictly anonymous public status API (NO personal data ever)
    if (pathname === '/api/public/status' && method === 'GET') {
      const { settings, shopStatus, wait2w, wait4w, services } = await buildPublicStatusPayload(db);
      return jsonResponse({
        shop: {
          name: settings.shop_name,
          address: settings.address,
          map_url: settings.map_url,
          phone: settings.phone,
          timezone: settings.timezone,
          closing_time: settings.closing_time,
        },
        status: shopStatus,
        waits: {
          '2w': wait2w,
          '4w': wait4w,
        },
        services: services.map((sv) => ({
          id: sv.id,
          name: sv.name,
          vehicle_type: sv.vehicle_type,
          price: sv.price,
          duration_min: sv.duration_min,
        })),
      });
    }

    // Public available slots API
    if (pathname === '/api/public/slots' && method === 'GET') {
      const settings = await getSettingsOrDefault(db);
      const nowIso = new Date().toISOString();
      const rawDate = url.searchParams.get('date') ?? '';
      const dateStr = isValidDateString(rawDate) ? rawDate : getLocalDateString(nowIso, settings.timezone);
      const rawVt = url.searchParams.get('vehicle_type') ?? '';
      const vt = isVehicleType(rawVt) ? rawVt : undefined;
      const { startUtc, endUtc } = getDayBoundsUtc(dateStr, settings.timezone);
      const slots = (await db.listSlotsForRange(startUtc, endUtc, vt)).filter(
        (s) => s.blocked === 0 && s.available_places > 0 && s.ends_at > nowIso,
      );
      return jsonResponse({
        date: dateStr,
        slots: slots.map((s) => ({
          id: s.id,
          starts_at: s.starts_at,
          ends_at: s.ends_at,
          vehicle_type: s.vehicle_type,
          available_places: s.available_places,
        })),
      });
    }

    // Public booking API
    if (pathname === '/api/public/bookings' && method === 'POST') {
      return handlePublicBookingSubmit(request, db, true);
    }

    // Public booking page
    if (pathname === '/book') {
      if (method === 'GET' || method === 'HEAD') {
        const settings = await getSettingsOrDefault(db);
        const nowIso = new Date().toISOString();
        const rawVt = url.searchParams.get('vehicle_type') ?? '4w';
        const vehicleType: VehicleType = isVehicleType(rawVt) ? rawVt : '4w';
        const rawDate = url.searchParams.get('date') ?? '';
        const selectedDate = isValidDateString(rawDate)
          ? rawDate
          : getLocalDateString(nowIso, settings.timezone);
        const services = await db.listServices({ activeOnly: true, vehicleType });
        const { startUtc, endUtc } = getDayBoundsUtc(selectedDate, settings.timezone);
        const slots = (await db.listSlotsForRange(startUtc, endUtc, vehicleType)).filter(
          (s) => s.blocked === 0 && s.available_places > 0 && s.ends_at > nowIso,
        );
        return htmlResponse(
          renderBookingPage({ settings, vehicleType, selectedDate, services, slots }),
          200,
          { 'Cache-Control': 'no-store' },
        );
      }
      if (method === 'POST') {
        return handlePublicBookingSubmit(request, db, false);
      }
      return jsonResponse({ error: messages.errors.methodNotAllowed }, 405);
    }

    // Private booking page /b/{secret} and /b/{secret}/cancel
    const bookingMatch = pathname.match(/^\/b\/([A-Za-z0-9_-]{16,128})(\/cancel)?$/);
    if (bookingMatch) {
      const secret = bookingMatch[1];
      const isCancel = Boolean(bookingMatch[2]);
      const secretHash = await hashSecret(secret);
      const settings = await getSettingsOrDefault(db);

      if (isCancel && method === 'POST') {
        const res = await db.cancelJobBySecret(secretHash);
        if (!res.ok) {
          if (wantsJson(request)) {
            return jsonResponse({ error: messages.bookingPage.notFound }, res.code === 'NOT_FOUND' ? 404 : 409);
          }
          return redirect(`/b/${secret}`, 303);
        }
        if (wantsJson(request)) {
          return jsonResponse({ ok: true, status: res.job.status });
        }
        return redirect(`/b/${secret}?cancelled=1`, 303);
      }

      if (!isCancel && (method === 'GET' || method === 'HEAD')) {
        const job = await db.getJobBySecretHash(secretHash);
        if (!job) {
          return htmlResponse(
            renderPage(
              messages.bookingPage.title,
              `<div class="card"><p>${escapeHtml(messages.bookingPage.notFound)}</p><a class="button button-secondary" href="/">${escapeHtml(messages.bookingPage.backHome)}</a></div>`,
            ),
            404,
            { 'Cache-Control': 'no-store' },
          );
        }
        const activeJobs = await db.listActiveJobsForWait();
        const bays = job.vehicle_type === '2w' ? settings.bays_2w : settings.bays_4w;
        const expectedReadyIso = computeExpectedReadyIso(job, activeJobs, bays);
        const notice = url.searchParams.get('cancelled') === '1'
          ? messages.bookingPage.cancelledNotice
          : undefined;
        return htmlResponse(
          renderPrivateBookingPage({ settings, job, secret, expectedReadyIso, notice }),
          200,
          { 'Cache-Control': 'no-store' },
        );
      }

      return jsonResponse({ error: messages.errors.methodNotAllowed }, 405);
    }

    // ─── Staff sign-in & sign-out ─────────────────────────────────────
    if (pathname === '/staff/login') {
      if (method === 'GET' || method === 'HEAD') {
        if (await isStaffAuthenticated(request, env)) {
          return redirect('/staff', 302);
        }
        return htmlResponse(renderLoginPage(), 200, { 'Cache-Control': 'no-store' });
      }
      if (method === 'POST') {
        return handleLoginPost(request, env, db);
      }
      return jsonResponse({ error: messages.errors.methodNotAllowed }, 405);
    }

    if (pathname === '/staff/logout') {
      if (method !== 'POST') {
        return jsonResponse({ error: messages.errors.methodNotAllowed }, 405);
      }
      const clearCookie = buildClearSessionCookie(request);
      if (wantsJson(request)) {
        return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
      }
      return redirect('/staff/login', 303, { 'Set-Cookie': clearCookie });
    }

    // ─── Protected Staff API routes (/api/staff/*) ────────────────────
    if (pathname === '/api/staff' || pathname.startsWith('/api/staff/')) {
      if (!(await isStaffAuthenticated(request, env))) {
        return jsonResponse({ error: messages.auth.unauthorizedApi }, 401);
      }

      if (pathname === '/api/staff/me' && method === 'GET') {
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/staff/queue' && method === 'GET') {
        const settings = await getSettingsOrDefault(db);
        const tab = url.searchParams.get('tab') === 'upcoming' ? 'upcoming' : 'today';
        const nowIso = new Date().toISOString();
        const [jobsRaw, lastActivity] = await Promise.all([
          tab === 'today' ? db.listTodayJobs(settings.timezone, nowIso) : db.listUpcomingJobs(settings.timezone, nowIso),
          db.getLastQueueActivityAt(),
        ]);
        const jobs = tab === 'today' ? sortQueueJobs(jobsRaw, nowIso) : jobsRaw;
        const shopStatus = computeShopStatus(settings, lastActivity, nowIso);
        const nowMs = new Date(nowIso).getTime();
        return jsonResponse({
          shop_status: shopStatus,
          tab,
          jobs: jobs.map((j) => ({
            ...j,
            can_undo: canUndoJob(j, nowMs),
          })),
        });
      }

      if (pathname === '/api/staff/shop' && method === 'POST') {
        const data = await parseFormOrJson(request);
        const open = strField(data, 'open') === 'true' || strField(data, 'open') === '1';
        await db.setShopOpenState(open);
        const settings = await getSettingsOrDefault(db);
        const lastActivity = await db.getLastQueueActivityAt();
        return jsonResponse({ ok: true, shop_status: computeShopStatus(settings, lastActivity) });
      }

      if (pathname === '/api/staff/walkin' && method === 'POST') {
        const settings = await getSettingsOrDefault(db);
        const data = await parseFormOrJson(request);
        const vt = strField(data, 'vehicle_type');
        const serviceId = parsePositiveInt(strField(data, 'service_id'));
        if (!isVehicleType(vt) || !serviceId) {
          return jsonResponse({ error: messages.errors.serverError }, 400);
        }
        const rawPhone = strField(data, 'phone');
        const phone = rawPhone.trim() ? normalizePhone(rawPhone) : null;
        if (rawPhone.trim() && !phone) {
          return jsonResponse({ error: messages.book.errors.invalidPhone }, 400);
        }
        const job = await db.createWalkIn(settings.timezone, {
          vehicle_type: vt,
          service_id: serviceId,
          name: sanitizeText(strField(data, 'name'), 80) || null,
          phone,
          vehicle_no: sanitizeText(strField(data, 'vehicle_no'), 24) || null,
        });
        if (!job) {
          return jsonResponse({ error: messages.book.errors.SERVICE_NOT_FOUND }, 400);
        }
        return jsonResponse({ ok: true, job }, 201);
      }

      const jobActionMatch = pathname.match(/^\/api\/staff\/jobs\/(\d+)\/(status|undo|alert-opened)$/);
      if (jobActionMatch && method === 'POST') {
        const jobId = Number(jobActionMatch[1]);
        const action = jobActionMatch[2];
        if (action === 'status') {
          const data = await parseFormOrJson(request);
          const toStatus = parseJobStatus(strField(data, 'status'));
          if (!toStatus) {
            return jsonResponse({ error: 'Invalid status' }, 400);
          }
          const res = await db.transitionJobStatus(jobId, toStatus);
          if (!res.ok) {
            return jsonResponse({ error: res.code }, res.code === 'NOT_FOUND' ? 404 : 409);
          }
          let whatsapp = null;
          if (res.job.status === 'ready' && res.job.phone) {
            const settings = await getSettingsOrDefault(db);
            whatsapp = whatsAppLinkNotifier.prepareReadyAlert({
              phone: res.job.phone,
              name: res.job.name,
              vehicleType: res.job.vehicle_type,
              shopName: settings.shop_name,
              tokenNo: res.job.token_no,
              messageTemplate: settings.message_template,
            });
          }
          return jsonResponse({ ok: true, job: res.job, whatsapp });
        }
        if (action === 'undo') {
          const res = await db.undoLastJobChange(jobId);
          if (!res.ok) {
            return jsonResponse({ error: res.code }, res.code === 'NOT_FOUND' ? 404 : 409);
          }
          return jsonResponse({ ok: true, job: res.job });
        }
        if (action === 'alert-opened') {
          const job = await db.markAlertOpened(jobId);
          if (!job) {
            return jsonResponse({ error: 'NOT_FOUND' }, 404);
          }
          return jsonResponse({ ok: true, alert_opened_at: job.alert_opened_at });
        }
      }

      if (pathname === '/api/staff/settings') {
        if (method === 'GET') {
          return jsonResponse({ settings: await getSettingsOrDefault(db) });
        }
        if (method === 'POST' || method === 'PUT') {
          const data = await parseFormOrJson(request);
          const shopName = sanitizeText(strField(data, 'shop_name'), 100);
          const address = sanitizeText(strField(data, 'address'), 200);
          const mapUrl = sanitizeText(strField(data, 'map_url'), 300);
          const phone = sanitizeText(strField(data, 'phone'), 20);
          const timezone = validateTimezoneOrUtc(strField(data, 'timezone'));
          const bays2w = parsePositiveInt(strField(data, 'bays_2w'), 1, 50);
          const bays4w = parsePositiveInt(strField(data, 'bays_4w'), 1, 50);
          const closingTime = strField(data, 'closing_time').trim();
          const messageTemplate = sanitizeText(strField(data, 'message_template'), 500);
          const retentionDays = parsePositiveInt(strField(data, 'retention_days'), 1, 3650);
          if (
            !shopName ||
            !timezone ||
            !bays2w ||
            !bays4w ||
            !isValidTimeString(closingTime) ||
            !messageTemplate ||
            !retentionDays ||
            !isValidHttpUrl(mapUrl)
          ) {
            return jsonResponse({ error: messages.settings.invalidInput }, 400);
          }
          await db.updateSettings({
            shop_name: shopName,
            address,
            map_url: mapUrl,
            phone,
            timezone,
            bays_2w: bays2w,
            bays_4w: bays4w,
            closing_time: closingTime,
            message_template: messageTemplate,
            retention_days: retentionDays,
          });
          return jsonResponse({ ok: true, settings: await getSettingsOrDefault(db) });
        }
      }

      if (pathname === '/api/staff/services' && method === 'GET') {
        return jsonResponse({ services: await db.listServices() });
      }

      if (pathname === '/api/staff/export.csv' && method === 'GET') {
        const rows = await db.listAllJobsForExport();
        const csv = buildCsvExport(rows);
        return new Response(csv, {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="washnfresh-export.csv"',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      if (pathname === '/api/staff/cleanup' && method === 'POST') {
        const settings = await getSettingsOrDefault(db);
        const redacted = await db.cleanupPersonalData(settings.retention_days);
        return jsonResponse({ ok: true, redacted });
      }

      return jsonResponse({ error: messages.errors.notFound }, 404);
    }

    // ─── Protected Staff Page routes (/staff/*) ────────────────────────
    if (pathname === '/staff' || pathname.startsWith('/staff/')) {
      if (!(await isStaffAuthenticated(request, env))) {
        return redirect('/staff/login', 302);
      }

      const settings = await getSettingsOrDefault(db);

      // Queue page
      if (pathname === '/staff' && (method === 'GET' || method === 'HEAD')) {
        const tab = url.searchParams.get('tab') === 'upcoming' ? 'upcoming' : 'today';
        const nowIso = new Date().toISOString();
        const [jobsRaw, services, lastActivity] = await Promise.all([
          tab === 'today' ? db.listTodayJobs(settings.timezone, nowIso) : db.listUpcomingJobs(settings.timezone, nowIso),
          db.listServices({ activeOnly: true }),
          db.getLastQueueActivityAt(),
        ]);
        const jobs = tab === 'today' ? sortQueueJobs(jobsRaw, nowIso) : jobsRaw;
        const shopStatus = computeShopStatus(settings, lastActivity, nowIso);
        return htmlResponse(
          renderStaffQueuePage({
            settings,
            shopStatus,
            tab,
            jobs,
            services,
            nowMs: new Date(nowIso).getTime(),
          }),
          200,
          { 'Cache-Control': 'no-store' },
        );
      }

      if (pathname === '/staff/shop/open' && method === 'POST') {
        await db.setShopOpenState(true);
        return redirect('/staff', 303);
      }

      if (pathname === '/staff/shop/close' && method === 'POST') {
        await db.setShopOpenState(false);
        return redirect('/staff', 303);
      }

      if (pathname === '/staff/walkin' && method === 'POST') {
        const data = await parseFormOrJson(request);
        const vt = strField(data, 'vehicle_type');
        const serviceId = parsePositiveInt(strField(data, 'service_id'));
        if (isVehicleType(vt) && serviceId) {
          const rawPhone = strField(data, 'phone');
          const phone = rawPhone.trim() ? normalizePhone(rawPhone) : null;
          await db.createWalkIn(settings.timezone, {
            vehicle_type: vt,
            service_id: serviceId,
            name: sanitizeText(strField(data, 'name'), 80) || null,
            phone,
            vehicle_no: sanitizeText(strField(data, 'vehicle_no'), 24) || null,
          });
        }
        return redirect('/staff?tab=today', 303);
      }

      const staffJobAction = pathname.match(/^\/staff\/jobs\/(\d+)\/(status|undo)$/);
      if (staffJobAction && method === 'POST') {
        const jobId = Number(staffJobAction[1]);
        const action = staffJobAction[2];
        const data = await parseFormOrJson(request);
        const tab = strField(data, 'tab') === 'upcoming' ? 'upcoming' : 'today';
        if (action === 'status') {
          const toStatus = parseJobStatus(strField(data, 'status'));
          if (toStatus) {
            await db.transitionJobStatus(jobId, toStatus);
          }
        } else {
          await db.undoLastJobChange(jobId);
        }
        return redirect(`/staff?tab=${tab}`, 303);
      }

      // Slots management page
      if (pathname === '/staff/slots') {
        if (method === 'GET' || method === 'HEAD') {
          const nowIso = new Date().toISOString();
          const rawDate = url.searchParams.get('date') ?? '';
          const viewDate = isValidDateString(rawDate) ? rawDate : getLocalDateString(nowIso, settings.timezone);
          const { startUtc, endUtc } = getDayBoundsUtc(viewDate, settings.timezone);
          const slots = await db.listSlotsForRange(startUtc, endUtc);
          const contactsBySlot = new Map<number, BlockedSlotContact[]>();
          for (const sl of slots) {
            if (sl.blocked === 1) {
              contactsBySlot.set(sl.id, await db.listContactsForSlot(sl.id));
            }
          }
          const notice = url.searchParams.get('notice') ?? undefined;
          const error = url.searchParams.get('error') ?? undefined;
          return htmlResponse(
            renderStaffSlotsPage({ settings, viewDate, slots, contactsBySlot, notice, error }),
            200,
            { 'Cache-Control': 'no-store' },
          );
        }

        if (method === 'POST') {
          const data = await parseFormOrJson(request);
          const viewDate = isValidDateString(strField(data, 'view_date'))
            ? strField(data, 'view_date')
            : getLocalDateString(new Date().toISOString(), settings.timezone);
          const dateStr = strField(data, 'date');
          const startTime = strField(data, 'start_time');
          const endTime = strField(data, 'end_time');
          const vt = strField(data, 'vehicle_type');
          const places = parsePositiveInt(strField(data, 'places'), 1, 100);
          if (
            !isValidDateString(dateStr) ||
            !isValidTimeString(startTime) ||
            !isValidTimeString(endTime) ||
            endTime <= startTime ||
            !isVehicleType(vt) ||
            !places
          ) {
            return redirect(`/staff/slots?date=${viewDate}&error=${encodeURIComponent(messages.slots.invalidInput)}`, 303);
          }
          await db.createSlot(settings.timezone, {
            date: dateStr,
            start_time: startTime,
            end_time: endTime,
            vehicle_type: vt,
            places,
          });
          return redirect(`/staff/slots?date=${dateStr}&notice=${encodeURIComponent(messages.slots.createdMessage)}`, 303);
        }
      }

      if (pathname === '/staff/slots/bulk' && method === 'POST') {
        const data = await parseFormOrJson(request);
        const viewDate = isValidDateString(strField(data, 'view_date'))
          ? strField(data, 'view_date')
          : getLocalDateString(new Date().toISOString(), settings.timezone);
        const startDate = strField(data, 'start_date');
        const endDate = strField(data, 'end_date');
        const dayStart = strField(data, 'day_start');
        const dayEnd = strField(data, 'day_end');
        const slotLength = parsePositiveInt(strField(data, 'slot_length_min'), 10, 240);
        const vt = strField(data, 'vehicle_type');
        const places = parsePositiveInt(strField(data, 'places'), 1, 100);
        const days = arrField(data, 'days')
          .map((d) => Number(d))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);

        if (
          !isValidDateString(startDate) ||
          !isValidDateString(endDate) ||
          endDate < startDate ||
          !isValidTimeString(dayStart) ||
          !isValidTimeString(dayEnd) ||
          dayEnd <= dayStart ||
          !slotLength ||
          !isVehicleType(vt) ||
          !places ||
          days.length === 0
        ) {
          return redirect(`/staff/slots?date=${viewDate}&error=${encodeURIComponent(messages.slots.invalidInput)}`, 303);
        }
        const count = await db.createSlotsBulk(settings.timezone, {
          start_date: startDate,
          end_date: endDate,
          days_of_week: days,
          day_start: dayStart,
          day_end: dayEnd,
          slot_length_min: slotLength,
          vehicle_type: vt,
          places,
        });
        return redirect(
          `/staff/slots?date=${startDate}&notice=${encodeURIComponent(`${messages.slots.createdMessage} (${count})`)}`,
          303,
        );
      }

      if (pathname === '/staff/slots/copy' && method === 'POST') {
        const data = await parseFormOrJson(request);
        const viewDate = isValidDateString(strField(data, 'view_date'))
          ? strField(data, 'view_date')
          : getLocalDateString(new Date().toISOString(), settings.timezone);
        const sourceDate = strField(data, 'source_date');
        const targetDates = strField(data, 'target_dates')
          .split(',')
          .map((s) => s.trim())
          .filter(isValidDateString);
        if (!isValidDateString(sourceDate) || targetDates.length === 0) {
          return redirect(`/staff/slots?date=${viewDate}&error=${encodeURIComponent(messages.slots.invalidInput)}`, 303);
        }
        const count = await db.copyDaySlots(settings.timezone, sourceDate, targetDates);
        return redirect(
          `/staff/slots?date=${viewDate}&notice=${encodeURIComponent(`${messages.slots.copiedMessage} (${count})`)}`,
          303,
        );
      }

      const slotUpdateMatch = pathname.match(/^\/staff\/slots\/(\d+)\/(places|block)$/);
      if (slotUpdateMatch && method === 'POST') {
        const slotId = Number(slotUpdateMatch[1]);
        const action = slotUpdateMatch[2];
        const data = await parseFormOrJson(request);
        const viewDate = isValidDateString(strField(data, 'view_date'))
          ? strField(data, 'view_date')
          : getLocalDateString(new Date().toISOString(), settings.timezone);
        if (action === 'places') {
          const places = parseNonNegativeInt(strField(data, 'places'), 100);
          if (places === null) {
            return redirect(`/staff/slots?date=${viewDate}&error=${encodeURIComponent(messages.slots.invalidInput)}`, 303);
          }
          const res = await db.updateSlotPlaces(slotId, places);
          if (!res.ok) {
            return redirect(`/staff/slots?date=${viewDate}&error=${encodeURIComponent(messages.slots.belowBookedError)}`, 303);
          }
        } else {
          const blocked = strField(data, 'blocked') === '1';
          await db.setSlotBlocked(slotId, blocked);
        }
        return redirect(`/staff/slots?date=${viewDate}&notice=${encodeURIComponent(messages.slots.updatedMessage)}`, 303);
      }

      // Settings page
      if (pathname === '/staff/settings') {
        if (method === 'GET' || method === 'HEAD') {
          const [services, suggestions] = await Promise.all([
            db.listServices(),
            db.getServiceDurationSuggestions(),
          ]);
          const notice = url.searchParams.get('notice') ?? undefined;
          const error = url.searchParams.get('error') ?? undefined;
          return htmlResponse(
            renderStaffSettingsPage({ settings, services, suggestions, notice, error }),
            200,
            { 'Cache-Control': 'no-store' },
          );
        }
        if (method === 'POST') {
          const data = await parseFormOrJson(request);
          const shopName = sanitizeText(strField(data, 'shop_name'), 100);
          const address = sanitizeText(strField(data, 'address'), 200);
          const mapUrl = sanitizeText(strField(data, 'map_url'), 300);
          const phone = sanitizeText(strField(data, 'phone'), 20);
          const timezone = validateTimezoneOrUtc(strField(data, 'timezone'));
          const bays2w = parsePositiveInt(strField(data, 'bays_2w'), 1, 50);
          const bays4w = parsePositiveInt(strField(data, 'bays_4w'), 1, 50);
          const closingTime = strField(data, 'closing_time').trim();
          const messageTemplate = sanitizeText(strField(data, 'message_template'), 500);
          const retentionDays = parsePositiveInt(strField(data, 'retention_days'), 1, 3650);

          if (
            !shopName ||
            !timezone ||
            !bays2w ||
            !bays4w ||
            !isValidTimeString(closingTime) ||
            !messageTemplate ||
            !retentionDays ||
            !isValidHttpUrl(mapUrl)
          ) {
            return redirect(`/staff/settings?error=${encodeURIComponent(messages.settings.invalidInput)}`, 303);
          }

          await db.updateSettings({
            shop_name: shopName,
            address,
            map_url: mapUrl,
            phone,
            timezone,
            bays_2w: bays2w,
            bays_4w: bays4w,
            closing_time: closingTime,
            message_template: messageTemplate,
            retention_days: retentionDays,
          });
          return redirect(`/staff/settings?notice=${encodeURIComponent(messages.settings.savedMessage)}`, 303);
        }
      }

      if (pathname === '/staff/services' && method === 'POST') {
        const data = await parseFormOrJson(request);
        const name = sanitizeText(strField(data, 'name'), 80);
        const vt = strField(data, 'vehicle_type');
        const price = parseNonNegativeInt(strField(data, 'price'));
        const duration = parsePositiveInt(strField(data, 'duration_min'), 1, 600);
        const active = strField(data, 'active') === '1' ? 1 : 0;
        if (name && isVehicleType(vt) && price !== null && duration) {
          await db.createService({ name, vehicle_type: vt, price, duration_min: duration, active });
        }
        return redirect(`/staff/settings?notice=${encodeURIComponent(messages.settings.savedMessage)}`, 303);
      }

      const serviceEditMatch = pathname.match(/^\/staff\/services\/(\d+)(\/apply-duration)?$/);
      if (serviceEditMatch && method === 'POST') {
        const serviceId = Number(serviceEditMatch[1]);
        const isApplyDuration = Boolean(serviceEditMatch[2]);
        const data = await parseFormOrJson(request);
        if (isApplyDuration) {
          const duration = parsePositiveInt(strField(data, 'duration_min'), 1, 600);
          if (duration) {
            await db.updateServiceDuration(serviceId, duration);
          }
        } else {
          const name = sanitizeText(strField(data, 'name'), 80);
          const vt = strField(data, 'vehicle_type');
          const price = parseNonNegativeInt(strField(data, 'price'));
          const duration = parsePositiveInt(strField(data, 'duration_min'), 1, 600);
          const active = strField(data, 'active') === '1' ? 1 : 0;
          if (name && isVehicleType(vt) && price !== null && duration) {
            await db.updateService(serviceId, {
              name,
              vehicle_type: vt,
              price,
              duration_min: duration,
              active,
            });
          }
        }
        return redirect(`/staff/settings?notice=${encodeURIComponent(messages.settings.savedMessage)}`, 303);
      }

      if (pathname === '/staff/cleanup' && method === 'POST') {
        const redacted = await db.cleanupPersonalData(settings.retention_days);
        return redirect(
          `/staff/settings?notice=${encodeURIComponent(`${messages.settings.cleanupDone} ${redacted}`)}`,
          303,
        );
      }

      return notFoundHtml();
    }

    return notFoundHtml();
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const db = createDb(env.DB);
    const settings = await getSettingsOrDefault(db);
    await db.cleanupPersonalData(settings.retention_days);
  },
} satisfies ExportedHandler<Env>;
