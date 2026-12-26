export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface PageOptions {
  wide?: boolean;
  autoRefresh?: boolean;
}

export function renderPage(title: string, bodyHtml: string, options: PageOptions = {}): string {
  const maxWidth = options.wide ? '720px' : '520px';
  const refreshScript = options.autoRefresh
    ? `<script>
(function(){
  setInterval(function(){
    if (document.visibilityState === 'visible') {
      var ae = document.activeElement;
      var editing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT');
      if (!editing) { location.reload(); }
    }
  }, 30000);
})();
</script>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f6f8;
      --card: #ffffff;
      --text: #101828;
      --muted: #475467;
      --accent: #0f766e;
      --accent-hover: #115e59;
      --open: #067647;
      --open-bg: #ecfdf3;
      --closed: #b42318;
      --closed-bg: #fef3f2;
      --warn: #b54708;
      --warn-bg: #fffaeb;
      --info: #175cd3;
      --info-bg: #eff8ff;
      --wa: #16a34a;
      --wa-hover: #15803d;
      --border: #d0d5dd;
      --subtle: #f9fafb;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
      -webkit-tap-highlight-color: transparent;
    }
    main {
      max-width: ${maxWidth};
      margin: 0 auto;
      padding: 16px 14px 48px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      margin-bottom: 14px;
      box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
    }
    h1 { margin: 0 0 8px; font-size: 1.45rem; line-height: 1.25; }
    h2 { margin: 0 0 12px; font-size: 1.12rem; line-height: 1.3; }
    h3 { margin: 0 0 8px; font-size: 1rem; }
    p { margin: 0 0 12px; color: var(--muted); }
    .muted { color: var(--muted); font-size: 0.9rem; }
    .small { font-size: 0.84rem; color: var(--muted); }
    label {
      display: block;
      font-weight: 600;
      font-size: 0.95rem;
      margin-bottom: 6px;
    }
    input[type="text"],
    input[type="password"],
    input[type="tel"],
    input[type="url"],
    input[type="date"],
    input[type="time"],
    input[type="number"],
    select,
    textarea {
      width: 100%;
      min-height: 46px;
      padding: 10px 12px;
      font-size: 1rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: #fff;
      color: var(--text);
      margin-bottom: 12px;
    }
    textarea { min-height: 84px; resize: vertical; }
    .checkbox-row {
      display: flex;
      gap: 10px;
      align-items: flex-start;
      margin-bottom: 14px;
      font-size: 0.92rem;
    }
    .checkbox-row input[type="checkbox"] {
      width: 22px;
      height: 22px;
      margin: 2px 0 0;
      flex-shrink: 0;
    }
    button, .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      width: 100%;
      min-height: 48px;
      padding: 12px 16px;
      font-size: 1rem;
      font-weight: 600;
      border: 0;
      border-radius: 10px;
      background: var(--accent);
      color: #fff;
      text-decoration: none;
      cursor: pointer;
    }
    button:hover, .button:hover { background: var(--accent-hover); }
    .button-lg { min-height: 54px; font-size: 1.05rem; }
    .button-sm { min-height: 40px; padding: 8px 12px; font-size: 0.92rem; width: auto; }
    .button-secondary {
      background: #fff;
      color: var(--text);
      border: 1px solid var(--border);
    }
    .button-secondary:hover { background: #f2f4f7; }
    .button-danger { background: var(--closed); color: #fff; }
    .button-danger:hover { background: #912018; }
    .button-wa { background: var(--wa); color: #fff; }
    .button-wa:hover { background: var(--wa-hover); }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 0.85rem;
      font-weight: 700;
    }
    .badge-open { background: var(--open-bg); color: var(--open); }
    .badge-closed { background: var(--closed-bg); color: var(--closed); }
    .badge-booked { background: var(--info-bg); color: var(--info); }
    .badge-arrived { background: var(--warn-bg); color: var(--warn); }
    .badge-washing { background: #eef2ff; color: #3730a3; }
    .badge-ready { background: var(--open-bg); color: var(--open); }
    .badge-muted { background: #f2f4f7; color: var(--muted); }
    .alert {
      background: var(--closed-bg);
      color: var(--closed);
      border: 1px solid #fecdca;
      border-radius: 10px;
      padding: 12px;
      margin-bottom: 14px;
      font-weight: 500;
    }
    .alert-ok {
      background: var(--open-bg);
      color: var(--open);
      border: 1px solid #abefc6;
    }
    .alert-warn {
      background: var(--warn-bg);
      color: var(--warn);
      border: 1px solid #fedf89;
    }
    .row {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
    }
    .row > * { flex: 1 1 0; min-width: 120px; }
    .between {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .stat-box {
      background: var(--subtle);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
    }
    .stat-num { font-size: 1.8rem; font-weight: 800; line-height: 1.1; }
    .actions { display: flex; flex-direction: column; gap: 10px; }
    .nav {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .nav a, .nav button {
      width: auto;
      min-height: 40px;
      padding: 8px 12px;
      font-size: 0.92rem;
      border-radius: 10px;
      background: #fff;
      color: var(--text);
      border: 1px solid var(--border);
      text-decoration: none;
      font-weight: 600;
    }
    .nav a.active {
      background: var(--accent);
      color: #fff;
      border-color: var(--accent);
    }
    .tabs { display: flex; gap: 8px; margin-bottom: 14px; }
    .tabs a {
      flex: 1;
      text-align: center;
      padding: 12px;
      border-radius: 10px;
      background: #fff;
      color: var(--text);
      border: 1px solid var(--border);
      text-decoration: none;
      font-weight: 600;
    }
    .tabs a.active { background: var(--text); color: #fff; border-color: var(--text); }
    .job-card {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
      margin-bottom: 12px;
      background: #fff;
    }
    .token { font-size: 1.35rem; font-weight: 800; }
    .list-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 0;
      border-bottom: 1px solid #eaecf0;
      gap: 10px;
    }
    .list-item:last-child { border-bottom: 0; }
    .link {
      display: inline-block;
      color: var(--accent);
      text-decoration: none;
      font-weight: 600;
    }
    .days-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 12px;
    }
    .day-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #fff;
      font-weight: 600;
      font-size: 0.9rem;
    }
    .day-chip input { width: 18px; height: 18px; margin: 0; }
    details summary {
      cursor: pointer;
      font-weight: 600;
      padding: 8px 0;
      color: var(--accent);
    }
  </style>
</head>
<body>
  <main>
    ${bodyHtml}
  </main>
  ${refreshScript}
</body>
</html>`;
}

export function htmlResponse(html: string, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(html, { status, headers });
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

export function redirect(location: string, status = 302, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Location', location);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status, headers });
}
