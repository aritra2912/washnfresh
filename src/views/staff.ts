import { escapeHtml, renderPage } from '../http/html.ts';
import { messages } from '../i18n/en.ts';
import { whatsAppLinkNotifier } from '../notifier.ts';
import { canUndoJob, NEXT_PRIMARY_STATUS } from '../queue.ts';
import { formatLocalDateTime, formatLocalTime } from '../time.ts';
import type { BlockedSlotContact } from '../db/index.ts';
import type {
  JobDetail,
  ServiceDurationSuggestion,
  ServiceRow,
  SettingsRow,
  ShopStatusInfo,
  SlotWithCount,
  VehicleType,
} from '../types.ts';

function vehicleLabel(type: VehicleType): string {
  return type === '2w' ? messages.app.vehicle2w : messages.app.vehicle4w;
}

function renderStaffNav(active: 'queue' | 'slots' | 'settings'): string {
  return `<div class="nav">
    <a href="/staff" class="${active === 'queue' ? 'active' : ''}">${escapeHtml(messages.staff.navQueue)}</a>
    <a href="/staff/slots" class="${active === 'slots' ? 'active' : ''}">${escapeHtml(messages.staff.navSlots)}</a>
    <a href="/staff/settings" class="${active === 'settings' ? 'active' : ''}">${escapeHtml(messages.staff.navSettings)}</a>
    <a href="/">${escapeHtml(messages.staff.navPublic)}</a>
    <form method="post" action="/staff/logout" style="margin:0;">
      <button type="submit">${escapeHtml(messages.auth.signOutButton)}</button>
    </form>
  </div>`;
}

function primaryActionLabel(status: JobDetail['status']): string {
  switch (status) {
    case 'booked':
      return messages.staff.actionMarkArrived;
    case 'arrived':
      return messages.staff.actionStartWash;
    case 'washing':
      return messages.staff.actionMarkReady;
    case 'ready':
      return messages.staff.actionCollected;
    default:
      return '';
  }
}

export function renderLoginPage(errorMessage?: string): string {
  const errorBlock = errorMessage
    ? `<div class="alert" role="alert">${escapeHtml(errorMessage)}</div>`
    : '';
  return renderPage(
    messages.auth.loginTitle,
    `<div class="card">
      <h1>${escapeHtml(messages.auth.loginHeading)}</h1>
      ${errorBlock}
      <form method="post" action="/staff/login" autocomplete="off">
        <label for="access_key">${escapeHtml(messages.auth.accessKeyLabel)}</label>
        <input
          id="access_key"
          name="access_key"
          type="password"
          placeholder="${escapeHtml(messages.auth.accessKeyPlaceholder)}"
          required
          autofocus
        />
        <button type="submit" class="button-lg">${escapeHtml(messages.auth.signInButton)}</button>
      </form>
      <div style="text-align:center;margin-top:12px;">
        <a class="link small" href="/">${escapeHtml(messages.staff.backHomeLink)}</a>
      </div>
    </div>`,
  );
}

export function renderStaffQueuePage(params: {
  settings: SettingsRow;
  shopStatus: ShopStatusInfo;
  tab: 'today' | 'upcoming';
  jobs: JobDetail[];
  services: ServiceRow[];
  nowMs?: number;
}): string {
  const { settings, shopStatus, tab, jobs, services, nowMs = Date.now() } = params;
  const openBadge = shopStatus.is_open
    ? `<span class="badge badge-open">${escapeHtml(messages.staff.shopIsOpen)}</span>`
    : `<span class="badge badge-closed">${escapeHtml(messages.staff.shopIsClosed)}</span>`;

  const toggleButton = shopStatus.is_open
    ? `<form method="post" action="/staff/shop/close" style="margin:0;">
        <button type="submit" class="button-danger button-sm">${escapeHtml(messages.staff.closeShopButton)}</button>
      </form>`
    : `<form method="post" action="/staff/shop/open" style="margin:0;">
        <button type="submit" class="button-sm">${escapeHtml(messages.staff.openShopButton)}</button>
      </form>`;

  const services2w = services.filter((s) => s.active === 1 && s.vehicle_type === '2w');
  const services4w = services.filter((s) => s.active === 1 && s.vehicle_type === '4w');
  const allActiveServices = [...services4w, ...services2w];

  const serviceOptionsHtml = allActiveServices
    .map(
      (s) =>
        `<option value="${s.id}" data-vt="${s.vehicle_type}">${escapeHtml(s.name)} (${escapeHtml(vehicleLabel(s.vehicle_type))})</option>`,
    )
    .join('');

  const jobCardsHtml =
    jobs.length === 0
      ? `<div class="card"><p class="muted" style="margin:0;">${escapeHtml(tab === 'today' ? messages.staff.emptyToday : messages.staff.emptyUpcoming)}</p></div>`
      : jobs
          .map((job) => {
            const nextStatus = NEXT_PRIMARY_STATUS[job.status];
            const displayName = job.name || messages.staff.noName;
            const slotInfo = job.slot_starts_at
              ? ` · ${formatLocalDateTime(job.slot_starts_at, settings.timezone)}`
              : '';
            const sourceLabel = job.source === 'online' ? messages.staff.sourceOnline : messages.staff.sourceWalkIn;
            const statusClass =
              job.status === 'booked'
                ? 'badge-booked'
                : job.status === 'arrived'
                  ? 'badge-arrived'
                  : job.status === 'washing'
                    ? 'badge-washing'
                    : job.status === 'ready'
                      ? 'badge-ready'
                      : 'badge-muted';

            let waBlock = '';
            if (job.status === 'ready' && job.phone) {
              const alertTime = job.alert_opened_at
                ? formatLocalTime(job.alert_opened_at, settings.timezone)
                : '';
              const wa = whatsAppLinkNotifier.prepareReadyAlert({
                phone: job.phone,
                name: job.name,
                vehicleType: job.vehicle_type,
                shopName: settings.shop_name,
                tokenNo: job.token_no,
                messageTemplate: settings.message_template,
              });
              const repeatPrompt = job.alert_opened_at
                ? `if(!confirm('${escapeHtml(messages.staff.alertRepeatConfirm.replace('{time}', alertTime))}')) return false;`
                : '';
              waBlock = `<div style="margin-bottom:8px;">
                <a class="button button-wa button-lg" href="${escapeHtml(wa.url)}" target="_blank" rel="noopener noreferrer"
                   onclick="${repeatPrompt} fetch('/api/staff/jobs/${job.id}/alert-opened',{method:'POST'}).then(function(){setTimeout(function(){location.reload();},400);});">
                  ${escapeHtml(messages.staff.sendWhatsAppButton)}
                </a>
                ${
                  job.alert_opened_at
                    ? `<div class="small" style="margin-top:4px;text-align:center;">${escapeHtml(messages.staff.alertOpenedAt)} ${escapeHtml(alertTime)}</div>`
                    : ''
                }
              </div>`;
            }

            const primaryBtn = nextStatus
              ? `<form method="post" action="/staff/jobs/${job.id}/status" style="margin:0;">
                  <input type="hidden" name="status" value="${nextStatus}" />
                  <input type="hidden" name="tab" value="${tab}" />
                  <button type="submit" class="button-lg">${escapeHtml(primaryActionLabel(job.status))}</button>
                </form>`
              : '';

            const secondaryActions: string[] = [];
            if (job.status === 'booked') {
              secondaryActions.push(
                `<form method="post" action="/staff/jobs/${job.id}/status" style="margin:0;">
                  <input type="hidden" name="status" value="no_show" />
                  <input type="hidden" name="tab" value="${tab}" />
                  <button type="submit" class="button-secondary button-sm">${escapeHtml(messages.staff.actionNoShow)}</button>
                </form>`,
              );
            }
            if (canUndoJob(job, nowMs)) {
              secondaryActions.push(
                `<form method="post" action="/staff/jobs/${job.id}/undo" style="margin:0;">
                  <input type="hidden" name="tab" value="${tab}" />
                  <button type="submit" class="button-secondary button-sm">${escapeHtml(messages.staff.actionUndo)}</button>
                </form>`,
              );
            }

            return `<div class="job-card">
              <div class="between" style="margin-bottom:6px;">
                <span class="token">#${job.token_no}</span>
                <span class="badge ${statusClass}">${escapeHtml(messages.status[job.status])}</span>
              </div>
              <div style="margin-bottom:10px;">
                <strong>${escapeHtml(displayName)}</strong>
                ${job.vehicle_no ? ` <span class="small">(${escapeHtml(job.vehicle_no)})</span>` : ''}
                <div class="small">${escapeHtml(vehicleLabel(job.vehicle_type))} · ${escapeHtml(job.service_name)} · ${escapeHtml(sourceLabel)}${escapeHtml(slotInfo)}</div>
              </div>
              ${waBlock}
              ${primaryBtn}
              ${secondaryActions.length ? `<div class="row" style="margin-top:8px;">${secondaryActions.join('')}</div>` : ''}
            </div>`;
          })
          .join('');

  return renderPage(
    messages.staff.queueTitle,
    `${renderStaffNav('queue')}
    <div class="card">
      <div class="between">
        ${openBadge}
        ${toggleButton}
      </div>
    </div>

    <div class="card" style="padding:14px;">
      <details>
        <summary style="font-size:1.05rem;">${escapeHtml(messages.staff.addWalkInButton)}</summary>
        <form method="post" action="/staff/walkin" style="margin-top:10px;">
          <label for="wi_vt">${escapeHtml(messages.book.step1)}</label>
          <select id="wi_vt" name="vehicle_type" required onchange="filterWalkInServices(this.value)">
            <option value="4w">${escapeHtml(messages.app.vehicle4w)}</option>
            <option value="2w">${escapeHtml(messages.app.vehicle2w)}</option>
          </select>

          <label for="wi_sv">${escapeHtml(messages.book.step2)}</label>
          <select id="wi_sv" name="service_id" required>
            ${serviceOptionsHtml}
          </select>

          <label for="wi_name">${escapeHtml(messages.staff.walkInOptionalName)}</label>
          <input id="wi_name" name="name" type="text" maxlength="80" />

          <label for="wi_phone">${escapeHtml(messages.staff.walkInOptionalPhone)}</label>
          <input id="wi_phone" name="phone" type="tel" maxlength="20" placeholder="${escapeHtml(messages.book.phoneHint)}" />

          <label for="wi_veh">${escapeHtml(messages.staff.walkInOptionalVehicle)}</label>
          <input id="wi_veh" name="vehicle_no" type="text" maxlength="24" />

          <button type="submit" class="button-lg">${escapeHtml(messages.staff.walkInSubmit)}</button>
        </form>
      </details>
    </div>

    <div class="tabs">
      <a href="/staff?tab=today" class="${tab === 'today' ? 'active' : ''}">${escapeHtml(messages.staff.tabToday)}</a>
      <a href="/staff?tab=upcoming" class="${tab === 'upcoming' ? 'active' : ''}">${escapeHtml(messages.staff.tabUpcoming)}</a>
    </div>

    ${jobCardsHtml}

    <script>
      function filterWalkInServices(vt) {
        var sel = document.getElementById('wi_sv');
        if (!sel) return;
        var firstVisible = -1;
        for (var i = 0; i < sel.options.length; i++) {
          var opt = sel.options[i];
          var match = opt.getAttribute('data-vt') === vt;
          opt.hidden = !match;
          if (match && firstVisible === -1) firstVisible = i;
        }
        if (firstVisible !== -1) sel.selectedIndex = firstVisible;
      }
      filterWalkInServices('4w');
    </script>`,
    { wide: true, autoRefresh: true },
  );
}

export function renderStaffSlotsPage(params: {
  settings: SettingsRow;
  viewDate: string;
  slots: SlotWithCount[];
  contactsBySlot: Map<number, BlockedSlotContact[]>;
  notice?: string;
  error?: string;
}): string {
  const { settings, viewDate, slots, contactsBySlot, notice, error } = params;
  const noticeHtml = notice ? `<div class="alert alert-ok">${escapeHtml(notice)}</div>` : '';
  const errorHtml = error ? `<div class="alert">${escapeHtml(error)}</div>` : '';

  const slotsHtml =
    slots.length === 0
      ? `<p class="muted">${escapeHtml(messages.slots.noSlotsForDate)}</p>`
      : slots
          .map((sl) => {
            const range = `${formatLocalTime(sl.starts_at, settings.timezone)}–${formatLocalTime(sl.ends_at, settings.timezone)}`;
            const blockedBadge = sl.blocked
              ? `<span class="badge badge-closed">${escapeHtml(messages.slots.blockedBadge)}</span>`
              : '';
            const contacts = contactsBySlot.get(sl.id) ?? [];
            const contactsHtml =
              sl.blocked && contacts.length > 0
                ? `<div class="alert alert-warn" style="margin-top:8px;margin-bottom:0;">
                    <strong>${escapeHtml(messages.slots.contactsHeading)}</strong>
                    ${contacts
                      .map(
                        (c) =>
                          `<div class="small">#${c.token_no} ${escapeHtml(c.name ?? '—')} · ${escapeHtml(c.phone ?? '—')} ${c.vehicle_no ? `(${escapeHtml(c.vehicle_no)})` : ''}</div>`,
                      )
                      .join('')}
                  </div>`
                : '';

            return `<div class="job-card">
              <div class="between" style="margin-bottom:8px;">
                <div>
                  <strong>${escapeHtml(range)}</strong> · ${escapeHtml(vehicleLabel(sl.vehicle_type))}
                  <div class="small">${sl.booked_count} ${escapeHtml(messages.slots.bookedLabel)} / ${sl.places}</div>
                </div>
                ${blockedBadge}
              </div>
              <div class="row">
                <form method="post" action="/staff/slots/${sl.id}/places" style="display:flex;gap:8px;margin:0;align-items:center;">
                  <input type="hidden" name="view_date" value="${escapeHtml(viewDate)}" />
                  <input type="number" name="places" min="${sl.booked_count}" value="${sl.places}" style="margin:0;width:90px;" />
                  <button type="submit" class="button-secondary button-sm">${escapeHtml(messages.slots.updatePlacesButton)}</button>
                </form>
                <form method="post" action="/staff/slots/${sl.id}/block" style="margin:0;text-align:right;">
                  <input type="hidden" name="view_date" value="${escapeHtml(viewDate)}" />
                  <input type="hidden" name="blocked" value="${sl.blocked ? '0' : '1'}" />
                  <button type="submit" class="button-sm ${sl.blocked ? '' : 'button-danger'}">
                    ${escapeHtml(sl.blocked ? messages.slots.unblockButton : messages.slots.blockButton)}
                  </button>
                </form>
              </div>
              ${contactsHtml}
            </div>`;
          })
          .join('');

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayCheckboxes = dayNames
    .map(
      (label, idx) =>
        `<label class="day-chip"><input type="checkbox" name="days" value="${idx}" ${idx >= 1 && idx <= 6 ? 'checked' : ''} />${label}</label>`,
    )
    .join('');

  return renderPage(
    messages.slots.title,
    `${renderStaffNav('slots')}
    <div class="card">
      <h1>${escapeHtml(messages.slots.heading)}</h1>
      ${noticeHtml}
      ${errorHtml}
      <form method="get" action="/staff/slots" class="row" style="margin-bottom:12px;">
        <input type="date" name="date" value="${escapeHtml(viewDate)}" style="margin:0;" />
        <button type="submit" class="button-secondary button-sm">${escapeHtml(messages.slots.dateLabel)}</button>
      </form>
      ${slotsHtml}
    </div>

    <div class="card">
      <details>
        <summary>${escapeHtml(messages.slots.createSingleHeading)}</summary>
        <form method="post" action="/staff/slots" style="margin-top:8px;">
          <input type="hidden" name="view_date" value="${escapeHtml(viewDate)}" />
          <label>${escapeHtml(messages.slots.dateLabel)}</label>
          <input type="date" name="date" value="${escapeHtml(viewDate)}" required />
          <div class="row">
            <div>
              <label>${escapeHtml(messages.slots.startTimeLabel)}</label>
              <input type="time" name="start_time" value="07:00" required />
            </div>
            <div>
              <label>${escapeHtml(messages.slots.endTimeLabel)}</label>
              <input type="time" name="end_time" value="07:30" required />
            </div>
          </div>
          <div class="row">
            <div>
              <label>${escapeHtml(messages.book.step1)}</label>
              <select name="vehicle_type">
                <option value="4w">${escapeHtml(messages.app.vehicle4w)}</option>
                <option value="2w">${escapeHtml(messages.app.vehicle2w)}</option>
              </select>
            </div>
            <div>
              <label>${escapeHtml(messages.slots.placesLabel)}</label>
              <input type="number" name="places" min="1" max="100" value="4" required />
            </div>
          </div>
          <button type="submit">${escapeHtml(messages.slots.createButton)}</button>
        </form>
      </details>

      <details>
        <summary>${escapeHtml(messages.slots.bulkHeading)}</summary>
        <form method="post" action="/staff/slots/bulk" style="margin-top:8px;">
          <input type="hidden" name="view_date" value="${escapeHtml(viewDate)}" />
          <div class="row">
            <div>
              <label>${escapeHtml(messages.slots.startDateLabel)}</label>
              <input type="date" name="start_date" value="${escapeHtml(viewDate)}" required />
            </div>
            <div>
              <label>${escapeHtml(messages.slots.endDateLabel)}</label>
              <input type="date" name="end_date" value="${escapeHtml(viewDate)}" required />
            </div>
          </div>
          <label>${escapeHtml(messages.slots.daysLabel)}</label>
          <div class="days-grid">${dayCheckboxes}</div>
          <div class="row">
            <div>
              <label>${escapeHtml(messages.slots.dayStartLabel)}</label>
              <input type="time" name="day_start" value="08:00" required />
            </div>
            <div>
              <label>${escapeHtml(messages.slots.dayEndLabel)}</label>
              <input type="time" name="day_end" value="18:00" required />
            </div>
          </div>
          <div class="row">
            <div>
              <label>${escapeHtml(messages.slots.slotLengthLabel)}</label>
              <input type="number" name="slot_length_min" min="10" max="240" value="30" required />
            </div>
            <div>
              <label>${escapeHtml(messages.book.step1)}</label>
              <select name="vehicle_type">
                <option value="4w">${escapeHtml(messages.app.vehicle4w)}</option>
                <option value="2w">${escapeHtml(messages.app.vehicle2w)}</option>
              </select>
            </div>
            <div>
              <label>${escapeHtml(messages.slots.placesLabel)}</label>
              <input type="number" name="places" min="1" max="100" value="4" required />
            </div>
          </div>
          <button type="submit">${escapeHtml(messages.slots.bulkCreateButton)}</button>
        </form>
      </details>

      <details>
        <summary>${escapeHtml(messages.slots.copyHeading)}</summary>
        <form method="post" action="/staff/slots/copy" style="margin-top:8px;">
          <input type="hidden" name="view_date" value="${escapeHtml(viewDate)}" />
          <label>${escapeHtml(messages.slots.copySourceLabel)}</label>
          <input type="date" name="source_date" value="${escapeHtml(viewDate)}" required />
          <label>${escapeHtml(messages.slots.copyTargetsLabel)}</label>
          <input type="text" name="target_dates" placeholder="2026-12-28, 2026-12-29" required />
          <button type="submit">${escapeHtml(messages.slots.copyButton)}</button>
        </form>
      </details>
    </div>`,
    { wide: true },
  );
}

export function renderStaffSettingsPage(params: {
  settings: SettingsRow;
  services: ServiceRow[];
  suggestions: ServiceDurationSuggestion[];
  notice?: string;
  error?: string;
}): string {
  const { settings, services, suggestions, notice, error } = params;
  const noticeHtml = notice ? `<div class="alert alert-ok">${escapeHtml(notice)}</div>` : '';
  const errorHtml = error ? `<div class="alert">${escapeHtml(error)}</div>` : '';

  const suggestionsHtml =
    suggestions.length > 0
      ? `<div class="card">
          <h2>${escapeHtml(messages.settings.suggestionsHeading)}</h2>
          ${suggestions
            .map(
              (sg) => `<div class="list-item">
                <div>
                  <strong>${escapeHtml(sg.service_name)}</strong>
                  <div class="small">${escapeHtml(vehicleLabel(sg.vehicle_type))} · ${sg.completed_count} washes · current ${sg.current_duration_min} min → median ${sg.median_actual_min} min</div>
                </div>
                <form method="post" action="/staff/services/${sg.service_id}/apply-duration" style="margin:0;">
                  <input type="hidden" name="duration_min" value="${sg.median_actual_min}" />
                  <button type="submit" class="button-sm">${escapeHtml(messages.settings.applySuggestionButton)}</button>
                </form>
              </div>`,
            )
            .join('')}
        </div>`
      : '';

  const servicesHtml = services
    .map(
      (sv) => `<form method="post" action="/staff/services/${sv.id}" class="job-card">
        <div class="row">
          <div>
            <label>${escapeHtml(messages.settings.serviceNameLabel)}</label>
            <input type="text" name="name" value="${escapeHtml(sv.name)}" required maxlength="80" />
          </div>
          <div>
            <label>${escapeHtml(messages.book.step1)}</label>
            <select name="vehicle_type">
              <option value="2w" ${sv.vehicle_type === '2w' ? 'selected' : ''}>${escapeHtml(messages.app.vehicle2w)}</option>
              <option value="4w" ${sv.vehicle_type === '4w' ? 'selected' : ''}>${escapeHtml(messages.app.vehicle4w)}</option>
            </select>
          </div>
        </div>
        <div class="row">
          <div>
            <label>${escapeHtml(messages.settings.priceLabel)}</label>
            <input type="number" name="price" min="0" value="${sv.price}" required />
          </div>
          <div>
            <label>${escapeHtml(messages.settings.durationLabel)}</label>
            <input type="number" name="duration_min" min="1" value="${sv.duration_min}" required />
          </div>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" name="active" value="1" ${sv.active === 1 ? 'checked' : ''} />
          <span>${escapeHtml(messages.settings.activeLabel)}</span>
        </label>
        <button type="submit" class="button-secondary button-sm">${escapeHtml(messages.settings.saveServiceButton)}</button>
      </form>`,
    )
    .join('');

  return renderPage(
    messages.settings.title,
    `${renderStaffNav('settings')}
    ${noticeHtml}
    ${errorHtml}

    <div class="card">
      <h1>${escapeHtml(messages.settings.heading)}</h1>
      <form method="post" action="/staff/settings">
        <label>${escapeHtml(messages.settings.shopNameLabel)}</label>
        <input type="text" name="shop_name" value="${escapeHtml(settings.shop_name)}" required maxlength="100" />

        <label>${escapeHtml(messages.settings.addressLabel)}</label>
        <input type="text" name="address" value="${escapeHtml(settings.address)}" required maxlength="200" />

        <label>${escapeHtml(messages.settings.mapUrlLabel)}</label>
        <input type="url" name="map_url" value="${escapeHtml(settings.map_url)}" maxlength="300" />

        <div class="row">
          <div>
            <label>${escapeHtml(messages.settings.phoneLabel)}</label>
            <input type="tel" name="phone" value="${escapeHtml(settings.phone)}" maxlength="20" />
          </div>
          <div>
            <label>${escapeHtml(messages.settings.timezoneLabel)}</label>
            <input type="text" name="timezone" value="${escapeHtml(settings.timezone)}" required maxlength="60" />
          </div>
        </div>

        <div class="row">
          <div>
            <label>${escapeHtml(messages.settings.bays2wLabel)}</label>
            <input type="number" name="bays_2w" min="1" max="50" value="${settings.bays_2w}" required />
          </div>
          <div>
            <label>${escapeHtml(messages.settings.bays4wLabel)}</label>
            <input type="number" name="bays_4w" min="1" max="50" value="${settings.bays_4w}" required />
          </div>
          <div>
            <label>${escapeHtml(messages.settings.closingTimeLabel)}</label>
            <input type="time" name="closing_time" value="${escapeHtml(settings.closing_time)}" required />
          </div>
        </div>

        <label>${escapeHtml(messages.settings.messageTemplateLabel)}</label>
        <textarea name="message_template" required maxlength="500">${escapeHtml(settings.message_template)}</textarea>
        <p class="small" style="margin-top:-8px;">${escapeHtml(messages.settings.messageTemplateHint)}</p>

        <label>${escapeHtml(messages.settings.retentionDaysLabel)}</label>
        <input type="number" name="retention_days" min="1" max="3650" value="${settings.retention_days}" required />

        <button type="submit">${escapeHtml(messages.settings.saveSettingsButton)}</button>
      </form>
    </div>

    ${suggestionsHtml}

    <div class="card">
      <h2>${escapeHtml(messages.settings.servicesHeading)}</h2>
      ${servicesHtml}
      <details>
        <summary>+ ${escapeHtml(messages.settings.addServiceHeading)}</summary>
        <form method="post" action="/staff/services" style="margin-top:8px;">
          <div class="row">
            <div>
              <label>${escapeHtml(messages.settings.serviceNameLabel)}</label>
              <input type="text" name="name" required maxlength="80" />
            </div>
            <div>
              <label>${escapeHtml(messages.book.step1)}</label>
              <select name="vehicle_type">
                <option value="4w">${escapeHtml(messages.app.vehicle4w)}</option>
                <option value="2w">${escapeHtml(messages.app.vehicle2w)}</option>
              </select>
            </div>
          </div>
          <div class="row">
            <div>
              <label>${escapeHtml(messages.settings.priceLabel)}</label>
              <input type="number" name="price" min="0" value="200" required />
            </div>
            <div>
              <label>${escapeHtml(messages.settings.durationLabel)}</label>
              <input type="number" name="duration_min" min="1" value="30" required />
            </div>
          </div>
          <label class="checkbox-row">
            <input type="checkbox" name="active" value="1" checked />
            <span>${escapeHtml(messages.settings.activeLabel)}</span>
          </label>
          <button type="submit">${escapeHtml(messages.settings.addServiceButton)}</button>
        </form>
      </details>
    </div>

    <div class="card">
      <h2>${escapeHtml(messages.settings.exportHeading)}</h2>
      <div class="actions">
        <a class="button button-secondary" href="/api/staff/export.csv">${escapeHtml(messages.settings.exportCsvButton)}</a>
        <form method="post" action="/staff/cleanup" style="margin:0;">
          <button type="submit" class="button-secondary">${escapeHtml(messages.settings.cleanupButton)}</button>
        </form>
      </div>
    </div>`,
    { wide: true },
  );
}
