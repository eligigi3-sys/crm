import { requireTenantContext, assertTenantModuleEnabled, assertTenantRole } from './auth.js';

// ============================================================
// artista.js - דאשבורד ויומן פגישות לאתר ארטיסטה בלבד.
// כל הנתיבים נחסמים לכל עסק שאינו 'artista' - אין השפעה על Comics Events.
// ============================================================

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function todayIL() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function dateIL(value) {
  // created_at נשמר ב-UTC (CURRENT_TIMESTAMP) - ממירים לתאריך ישראלי
  if (!value) return '';
  const s = String(value);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return s.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

let meetingsTableReady = false;
async function ensureMeetingsTable(env) {
  if (meetingsTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS artista_meetings (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       tenant_id INTEGER NOT NULL,
       lead_id INTEGER NOT NULL,
       meeting_date TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'held',
       notes TEXT,
       outcome TEXT,
       created_at TEXT DEFAULT CURRENT_TIMESTAMP,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP
     )`
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS idx_artista_meetings_tenant_date ON artista_meetings(tenant_id, meeting_date)'
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS idx_artista_meetings_tenant_lead ON artista_meetings(tenant_id, lead_id)'
  ).run();
  meetingsTableReady = true;
}

let iplanTableReady = false;
async function ensureIplanTable(env) {
  if (iplanTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS artista_iplan_monthly (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       tenant_id INTEGER NOT NULL,
       month TEXT NOT NULL,
       leads_in INTEGER NOT NULL DEFAULT 0,
       meetings INTEGER NOT NULL DEFAULT 0,
       quotes INTEGER NOT NULL DEFAULT 0,
       notes TEXT,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
       UNIQUE (tenant_id, month)
     )`
  ).run();
  iplanTableReady = true;
}

const MEETING_STATUSES = ['scheduled', 'held', 'cancelled'];

function cleanText(v, max) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s ? s.slice(0, max) : null;
}

function validDate(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
}

// פגישות לתצוגה: שורות יומן הפגישות + פגישה "היסטורית" מ-leads.meeting_date לזוג שאין לו שורות יומן
async function loadMeetings(env, tenantId, leadIdFilter) {
  const rows = (await env.DB.prepare(
    `SELECT m.id, m.lead_id, m.meeting_date, m.status, m.notes, m.outcome, m.created_at, l.name AS couple_name, l.phone AS couple_phone, l.status AS couple_stage
       FROM artista_meetings m
       LEFT JOIN leads l ON l.id = m.lead_id AND l.tenant_id = m.tenant_id
      WHERE m.tenant_id = ?
      ORDER BY m.meeting_date DESC, m.id DESC`
  ).bind(tenantId).all()).results || [];

  const withRows = new Set(rows.map(r => Number(r.lead_id)));
  const legacy = (await env.DB.prepare(
    `SELECT id, name, phone, status, meeting_date FROM leads
      WHERE tenant_id = ? AND meeting_date IS NOT NULL AND meeting_date != ''`
  ).bind(tenantId).all()).results || [];
  const today = todayIL();
  legacy.forEach(l => {
    if (withRows.has(Number(l.id))) return;
    const d = String(l.meeting_date).slice(0, 10);
    if (!validDate(d)) return;
    rows.push({
      id: null,
      lead_id: l.id,
      meeting_date: d,
      status: d <= today ? 'held' : 'scheduled',
      notes: null,
      outcome: null,
      created_at: null,
      couple_name: l.name,
      couple_phone: l.phone,
      couple_stage: l.status,
      from_lead: true
    });
  });
  rows.sort((a, b) => String(b.meeting_date).localeCompare(String(a.meeting_date)));
  return leadIdFilter ? rows.filter(r => Number(r.lead_id) === Number(leadIdFilter)) : rows;
}

function monthKey(d) { return String(d || '').slice(0, 7); }

function isoWeekStart(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay()); // שבוע ישראלי מתחיל ביום ראשון
  return d.toISOString().slice(0, 10);
}

async function buildDashboard(env, tenantId) {
  const today = todayIL();
  const thisMonth = monthKey(today);
  const weekStart = isoWeekStart(today);
  const leads = (await env.DB.prepare(
    'SELECT id, name, status, created_at, price, close_probability, event_date FROM leads WHERE tenant_id = ?'
  ).bind(tenantId).all()).results || [];
  const meetings = await loadMeetings(env, tenantId, null);

  const leadsIn = { total: leads.length, week: 0, month: 0 };
  const byMonthLeads = {};
  leads.forEach(l => {
    const d = dateIL(l.created_at);
    if (d >= weekStart) leadsIn.week++;
    if (monthKey(d) === thisMonth) leadsIn.month++;
    if (d) byMonthLeads[monthKey(d)] = (byMonthLeads[monthKey(d)] || 0) + 1;
  });

  const m = { held: 0, scheduled: 0, cancelled: 0, held_week: 0, held_month: 0, upcoming_week: 0, no_notes: 0 };
  const byMonthMeetings = {};
  meetings.forEach(x => {
    if (x.status === 'cancelled') { m.cancelled++; return; }
    const isHeld = x.status === 'held';
    if (isHeld) {
      m.held++;
      if (x.meeting_date >= weekStart && x.meeting_date <= today) m.held_week++;
      if (monthKey(x.meeting_date) === thisMonth) m.held_month++;
      byMonthMeetings[monthKey(x.meeting_date)] = (byMonthMeetings[monthKey(x.meeting_date)] || 0) + 1;
      if (!x.notes && !x.outcome) m.no_notes++;
    } else {
      m.scheduled++;
      const wkEnd = new Date(today + 'T00:00:00Z');
      wkEnd.setUTCDate(wkEnd.getUTCDate() + 7);
      if (x.meeting_date >= today && x.meeting_date <= wkEnd.toISOString().slice(0, 10)) m.upcoming_week++;
    }
  });

  const stages = { lead: 0, quote: 0, closed: 0, cancelled: 0 };
  let closedRevenue = 0;
  leads.forEach(l => {
    const s = stages[l.status] !== undefined ? l.status : 'lead';
    stages[s]++;
    if (s === 'closed') closedRevenue += Number(l.price) || 0;
  });
  const decided = stages.closed + stages.cancelled;
  const closeRate = decided ? Math.round((stages.closed / decided) * 100) : null;
  const meetingsToClose = stages.closed ? Math.round((m.held / stages.closed) * 10) / 10 : null;

  const months = [];
  const base = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  for (let i = 5; i >= 0; i--) {
    const d = new Date(base);
    d.setUTCMonth(d.getUTCMonth() - i);
    const k = d.toISOString().slice(0, 7);
    months.push({ month: k, leads: byMonthLeads[k] || 0, meetings: byMonthMeetings[k] || 0 });
  }

  const recent = meetings.filter(x => x.status !== 'cancelled' && x.meeting_date <= today).slice(0, 8);
  const upcoming = meetings.filter(x => x.status === 'scheduled' && x.meeting_date >= today)
    .sort((a, b) => String(a.meeting_date).localeCompare(String(b.meeting_date))).slice(0, 8);

  return {
    today,
    leads_in: leadsIn,
    meetings: m,
    stages,
    close_rate: closeRate,
    meetings_per_close: meetingsToClose,
    closed_revenue: closedRevenue,
    months,
    recent_meetings: recent,
    upcoming_meetings: upcoming
  };
}

export async function handleArtista(request, env, path) {
  const method = request.method;
  const tenantCtx = await requireTenantContext(request, env);
  if (tenantCtx instanceof Response) return tenantCtx;
  if (String(tenantCtx.tenant.slug || '').toLowerCase() !== 'artista') {
    return json({ error: 'זמין רק באתר ארטיסטה' }, 403);
  }
  const moduleState = await assertTenantModuleEnabled(tenantCtx, env, 'leads');
  if (moduleState instanceof Response) return moduleState;
  const tenantId = tenantCtx.tenant.id;
  await ensureMeetingsTable(env);

  if (path === '/api/artista/dashboard' && method === 'GET') {
    return json(await buildDashboard(env, tenantId));
  }

  if (path === '/api/artista/iplan' && method === 'GET') {
    await ensureIplanTable(env);
    const rows = (await env.DB.prepare(
      'SELECT month, leads_in, meetings, quotes, notes FROM artista_iplan_monthly WHERE tenant_id = ? ORDER BY month DESC LIMIT 36'
    ).bind(tenantId).all()).results || [];
    return json({ months: rows });
  }

  if (path === '/api/artista/meetings' && method === 'GET') {
    const url = new URL(request.url);
    const leadId = url.searchParams.get('lead_id');
    return json({ meetings: await loadMeetings(env, tenantId, leadId ? Number(leadId) : null) });
  }

  const roleState = await assertTenantRole(tenantCtx, ['owner', 'admin', 'manager']);
  if (roleState instanceof Response && method !== 'GET') return roleState;

  if (path === '/api/artista/iplan' && method === 'PUT') {
    await ensureIplanTable(env);
    const b = await request.json();
    const month = String(b.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) return json({ error: 'חודש לא תקין' }, 400);
    const num = (v) => Math.max(0, Math.min(100000, Math.round(Number(v) || 0)));
    await env.DB.prepare(
      `INSERT INTO artista_iplan_monthly (tenant_id, month, leads_in, meetings, quotes, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(tenant_id, month) DO UPDATE SET leads_in = excluded.leads_in, meetings = excluded.meetings,
         quotes = excluded.quotes, notes = excluded.notes, updated_at = CURRENT_TIMESTAMP`
    ).bind(tenantId, month, num(b.leads_in), num(b.meetings), num(b.quotes), cleanText(b.notes, 500)).run();
    return json({ success: true });
  }

  if (path === '/api/artista/meetings' && method === 'POST') {
    const b = await request.json();
    const leadId = Number(b.lead_id);
    if (!leadId) return json({ error: 'יש לבחור זוג' }, 400);
    if (!validDate(b.meeting_date)) return json({ error: 'תאריך פגישה לא תקין' }, 400);
    const lead = await env.DB.prepare('SELECT id, meeting_date FROM leads WHERE id = ? AND tenant_id = ?').bind(leadId, tenantId).first();
    if (!lead) return json({ error: 'הזוג לא נמצא' }, 404);
    const status = MEETING_STATUSES.includes(b.status) ? b.status : (b.meeting_date <= todayIL() ? 'held' : 'scheduled');
    // פגישה "היסטורית" מ-leads.meeting_date שלא נרשמה ביומן - נשמרת כשורה כדי שלא תיעלם מהספירה
    const existing = await env.DB.prepare('SELECT COUNT(*) AS c FROM artista_meetings WHERE tenant_id = ? AND lead_id = ?').bind(tenantId, leadId).first();
    if (!existing.c && lead.meeting_date && validDate(String(lead.meeting_date).slice(0, 10)) && String(lead.meeting_date).slice(0, 10) !== b.meeting_date) {
      const ld = String(lead.meeting_date).slice(0, 10);
      await env.DB.prepare(
        'INSERT INTO artista_meetings (tenant_id, lead_id, meeting_date, status) VALUES (?, ?, ?, ?)'
      ).bind(tenantId, leadId, ld, ld <= todayIL() ? 'held' : 'scheduled').run();
    }
    const r = await env.DB.prepare(
      'INSERT INTO artista_meetings (tenant_id, lead_id, meeting_date, status, notes, outcome) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(tenantId, leadId, b.meeting_date, status, cleanText(b.notes, 4000), cleanText(b.outcome, 500)).run();
    return json({ success: true, id: r.meta.last_row_id });
  }

  const idMatch = path.match(/^\/api\/artista\/meetings\/(\d+)$/);
  if (idMatch && method === 'PUT') {
    const b = await request.json();
    const row = await env.DB.prepare('SELECT * FROM artista_meetings WHERE id = ? AND tenant_id = ?').bind(idMatch[1], tenantId).first();
    if (!row) return json({ error: 'הפגישה לא נמצאה' }, 404);
    const date = b.meeting_date !== undefined ? b.meeting_date : row.meeting_date;
    if (!validDate(date)) return json({ error: 'תאריך פגישה לא תקין' }, 400);
    const status = b.status !== undefined && MEETING_STATUSES.includes(b.status) ? b.status : row.status;
    const notes = b.notes !== undefined ? cleanText(b.notes, 4000) : row.notes;
    const outcome = b.outcome !== undefined ? cleanText(b.outcome, 500) : row.outcome;
    await env.DB.prepare(
      'UPDATE artista_meetings SET meeting_date = ?, status = ?, notes = ?, outcome = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?'
    ).bind(date, status, notes, outcome, idMatch[1], tenantId).run();
    return json({ success: true });
  }
  if (idMatch && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM artista_meetings WHERE id = ? AND tenant_id = ?').bind(idMatch[1], tenantId).run();
    return json({ success: true });
  }

  return json({ error: 'Route not found' }, 404);
}
