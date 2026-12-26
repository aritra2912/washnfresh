import { escapeHtml, renderPage } from '../http/html.ts';
import { messages } from '../i18n/en.ts';
import { formatLocalDateTime, formatLocalTime } from '../time.ts';
import type {
  JobDetail,
  ServiceRow,
  SettingsRow,
  ShopStatusInfo,
  SlotWithCount,
  VehicleType,
  WaitEstimate,
} from '../types.ts';

function vehicleLabel(type: VehicleType): string {
  return type === '2w' ? messages.app.vehicle2w : messages.app.vehicle4w;
}

function statusBadge(status: JobDetail['status']): string {
  const label = messages.status[status];
  const cls =
    status === 'booked'
      ? 'badge-booked'
      : status === 'arrived'
        ? 'badge-arrived'
        : status === 'washing'
          ? 'badge-washing'
          : status === 'ready'
            ? 'badge-ready'
            : 'badge-muted';
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

function formatWaitRange(wait: WaitEstimate): string {
  if (wait.vehicles_ahead === 0) {
    return messages.home.noWait;
  }
  return `${wait.min_minutes}–${wait.max_minutes} ${messages.app.minutesShort} (${messages.app.estimateLabel})`;
}

export function renderPublicHome(params: {
  settings: SettingsRow;
  shopStatus: ShopStatusInfo;
  wait2w: WaitEstimate;
  wait4w: WaitEstimate;
  services: ServiceRow[];
}): string {
  const { settings, shopStatus, wait2w, wait4w, services } = params;
  const shopName = settings.shop_name || messages.app.brandFallback;
  const statusClass = shopStatus.is_open ? 'badge-open' : 'badge-closed';
  const statusText = shopStatus.is_open ? messages.status.open : messages.status.closed;
  const updatedStr = shopStatus.last_updated_at
    ? formatLocalDateTime(shopStatus.last_updated_at, settings.timezone)
    : '—';

  const staleBanner = shopStatus.is_stale
    ? `<div class="alert alert-warn" role="status">${escapeHtml(messages.status.staleWarning)}</div>`
    : '';

  const contactButtons: string[] = [];
  if (settings.phone) {
    contactButtons.push(
      `<a class="button button-secondary" href="tel:${escapeHtml(settings.phone)}">${escapeHtml(messages.home.callButton)}</a>`,
    );
  }
  if (settings.map_url) {
    contactButtons.push(
      `<a class="button button-secondary" href="${escapeHtml(settings.map_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(messages.home.mapLink)}</a>`,
    );
  }

  const servicesHtml =
    services.length === 0
      ? `<p class="muted">${escapeHtml(messages.home.noServices)}</p>`
      : services
          .map(
            (sv) => `<div class="list-item">
              <div>
                <strong>${escapeHtml(sv.name)}</strong>
                <div class="small">${escapeHtml(vehicleLabel(sv.vehicle_type))} · ${sv.duration_min} ${escapeHtml(messages.app.minutesShort)}</div>
              </div>
              <strong>${sv.price}</strong>
            </div>`,
          )
          .join('');

  return renderPage(
    shopName,
    `<div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h1 style="margin:0;">${escapeHtml(shopName)}</h1>
        <span class="badge ${statusClass}">${escapeHtml(statusText)}</span>
      </div>
      <p class="small" style="margin-bottom:10px;">${escapeHtml(messages.status.lastUpdated)}: ${escapeHtml(updatedStr)}</p>
      ${staleBanner}
      ${settings.address ? `<p style="margin-bottom:12px;">${escapeHtml(settings.address)}</p>` : ''}
      <div class="actions">
        <a class="button button-lg" href="/book">${escapeHtml(messages.home.bookButton)}</a>
        ${contactButtons.length ? `<div class="row">${contactButtons.join('')}</div>` : ''}
      </div>
    </div>

    <div class="card">
      <h2>${escapeHtml(messages.home.waitHeading)}</h2>
      <div class="grid-2">
        <div class="stat-box">
          <div class="small"><strong>${escapeHtml(messages.app.vehicle2w)}</strong></div>
          <div class="stat-num">${wait2w.vehicles_ahead}</div>
          <div class="small">${escapeHtml(messages.home.vehiclesAhead)}</div>
          <div class="small" style="margin-top:6px;"><strong>${escapeHtml(formatWaitRange(wait2w))}</strong></div>
        </div>
        <div class="stat-box">
          <div class="small"><strong>${escapeHtml(messages.app.vehicle4w)}</strong></div>
          <div class="stat-num">${wait4w.vehicles_ahead}</div>
          <div class="small">${escapeHtml(messages.home.vehiclesAhead)}</div>
          <div class="small" style="margin-top:6px;"><strong>${escapeHtml(formatWaitRange(wait4w))}</strong></div>
        </div>
      </div>
      <p class="small" style="margin:10px 0 0;">${escapeHtml(messages.app.autoRefreshNote)}</p>
    </div>

    <div class="card">
      <h2>${escapeHtml(messages.home.servicesHeading)}</h2>
      ${servicesHtml}
    </div>

    <div style="text-align:center;margin-top:8px;">
      <a class="link small" href="/staff/login">${escapeHtml(messages.home.staffLink)}</a>
    </div>`,
    { autoRefresh: true },
  );
}

export function renderBookingPage(params: {
  settings: SettingsRow;
  vehicleType: VehicleType;
  selectedDate: string;
  services: ServiceRow[];
  slots: SlotWithCount[];
  errorMessage?: string;
  values?: {
    service_id?: string;
    slot_id?: string;
    name?: string;
    phone?: string;
    vehicle_no?: string;
  };
}): string {
  const { settings, vehicleType, selectedDate, services, slots, errorMessage, values } = params;
  const shopName = settings.shop_name || messages.app.brandFallback;
  const errorBlock = errorMessage
    ? `<div class="alert" role="alert">${escapeHtml(errorMessage)}</div>`
    : '';

  const serviceOptions = services
    .map((sv) => {
      const selected = values?.service_id === String(sv.id) ? 'selected' : '';
      return `<option value="${sv.id}" ${selected}>${escapeHtml(sv.name)} — ${sv.price} (${sv.duration_min} ${escapeHtml(messages.app.minutesShort)})</option>`;
    })
    .join('');

  const slotOptions = slots
    .map((sl) => {
      const selected = values?.slot_id === String(sl.id) ? 'selected' : '';
      const range = `${formatLocalTime(sl.starts_at, settings.timezone)}–${formatLocalTime(sl.ends_at, settings.timezone)}`;
      return `<option value="${sl.id}" ${selected}>${escapeHtml(range)} (${sl.available_places} ${escapeHtml(messages.book.placesLeft)})</option>`;
    })
    .join('');

  return renderPage(
    `${messages.book.title} — ${shopName}`,
    `<div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h1 style="margin:0;">${escapeHtml(messages.book.heading)}</h1>
        <a class="link small" href="/">${escapeHtml(messages.book.backHome)}</a>
      </div>
      ${errorBlock}

      <form method="get" action="/book" style="margin-bottom:14px;">
        <label for="vt_select">${escapeHtml(messages.book.step1)}</label>
        <div class="row">
          <select id="vt_select" name="vehicle_type">
            <option value="4w" ${vehicleType === '4w' ? 'selected' : ''}>${escapeHtml(messages.app.vehicle4w)}</option>
            <option value="2w" ${vehicleType === '2w' ? 'selected' : ''}>${escapeHtml(messages.app.vehicle2w)}</option>
          </select>
          <input type="date" name="date" value="${escapeHtml(selectedDate)}" aria-label="${escapeHtml(messages.book.dateLabel)}" />
        </div>
        <button type="submit" class="button-secondary button-sm" style="width:100%;">Update available slots</button>
      </form>

      <form method="post" action="/book">
        <input type="hidden" name="vehicle_type" value="${escapeHtml(vehicleType)}" />
        <input type="hidden" name="date" value="${escapeHtml(selectedDate)}" />

        <label for="service_id">${escapeHtml(messages.book.step2)}</label>
        <select id="service_id" name="service_id" required ${services.length === 0 ? 'disabled' : ''}>
          ${serviceOptions || `<option value="">${escapeHtml(messages.home.noServices)}</option>`}
        </select>

        <label for="slot_id">${escapeHtml(messages.book.step3)} (${escapeHtml(selectedDate)})</label>
        ${
          slots.length === 0
            ? `<div class="alert alert-warn">${escapeHtml(messages.book.noSlots)}</div>`
            : `<select id="slot_id" name="slot_id" required>${slotOptions}</select>`
        }

        <h3>${escapeHtml(messages.book.step4)}</h3>
        <label for="name">${escapeHtml(messages.book.nameLabel)}</label>
        <input id="name" name="name" type="text" required maxlength="80" value="${escapeHtml(values?.name ?? '')}" />

        <label for="phone">${escapeHtml(messages.book.phoneLabel)}</label>
        <input id="phone" name="phone" type="tel" required maxlength="20" placeholder="${escapeHtml(messages.book.phoneHint)}" value="${escapeHtml(values?.phone ?? '')}" />

        <label for="vehicle_no">${escapeHtml(messages.book.vehicleNoLabel)}</label>
        <input id="vehicle_no" name="vehicle_no" type="text" maxlength="24" value="${escapeHtml(values?.vehicle_no ?? '')}" />

        <h3>${escapeHtml(messages.book.step5)}</h3>
        <label class="checkbox-row" style="font-weight:400;">
          <input type="checkbox" name="privacy_accepted" value="1" required />
          <span>${escapeHtml(messages.book.privacyNotice)}</span>
        </label>

        <button type="submit" class="button-lg" ${slots.length === 0 || services.length === 0 ? 'disabled' : ''}>
          ${escapeHtml(messages.book.confirmButton)}
        </button>
      </form>
    </div>`,
  );
}

export function renderPrivateBookingPage(params: {
  settings: SettingsRow;
  job: JobDetail;
  secret: string;
  expectedReadyIso: string | null;
  notice?: string;
}): string {
  const { settings, job, secret, expectedReadyIso, notice } = params;
  const shopName = settings.shop_name || messages.app.brandFallback;
  const slotText = job.slot_starts_at
    ? `${formatLocalDateTime(job.slot_starts_at, settings.timezone)}–${formatLocalTime(job.slot_ends_at, settings.timezone)}`
    : '—';

  const noticeHtml = notice
    ? `<div class="alert alert-ok" role="status">${escapeHtml(notice)}</div>`
    : '';

  const expectedReadyHtml = expectedReadyIso
    ? `<div class="list-item"><span>${escapeHtml(messages.bookingPage.expectedReadyLabel)}</span><strong>${escapeHtml(formatLocalTime(expectedReadyIso, settings.timezone))}</strong></div>`
    : '';

  const cancelForm =
    job.status === 'booked'
      ? `<form method="post" action="/b/${encodeURIComponent(secret)}/cancel" onsubmit="return confirm('${escapeHtml(messages.bookingPage.cancelConfirm)}');">
          <button type="submit" class="button-danger">${escapeHtml(messages.bookingPage.cancelButton)}</button>
        </form>`
      : '';

  return renderPage(
    `${messages.bookingPage.title} #${job.token_no}`,
    `<div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h1 style="margin:0;">${escapeHtml(shopName)}</h1>
        ${statusBadge(job.status)}
      </div>
      ${noticeHtml}
      <div class="stat-box" style="text-align:center;margin:12px 0;">
        <div class="small">${escapeHtml(messages.bookingPage.tokenLabel)}</div>
        <div class="stat-num">#${job.token_no}</div>
      </div>

      <div class="list-item"><span>${escapeHtml(messages.bookingPage.vehicleLabel)}</span><strong>${escapeHtml(vehicleLabel(job.vehicle_type))}</strong></div>
      <div class="list-item"><span>${escapeHtml(messages.bookingPage.serviceLabel)}</span><strong>${escapeHtml(job.service_name)}</strong></div>
      <div class="list-item"><span>${escapeHtml(messages.bookingPage.slotLabel)}</span><strong>${escapeHtml(slotText)}</strong></div>
      <div class="list-item"><span>${escapeHtml(messages.bookingPage.statusLabel)}</span><strong>${escapeHtml(messages.status[job.status])}</strong></div>
      ${expectedReadyHtml}

      <div class="alert alert-warn" style="margin-top:14px;">
        ${escapeHtml(messages.bookingPage.saveLinkReminder)}
      </div>

      <div class="actions">
        ${cancelForm}
        <a class="button button-secondary" href="/">${escapeHtml(messages.bookingPage.backHome)}</a>
      </div>
      <p class="small" style="margin:12px 0 0;text-align:center;">${escapeHtml(messages.app.autoRefreshNote)}</p>
    </div>`,
    { autoRefresh: true },
  );
}
