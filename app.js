/* Sales visit app. Plain JS, no build step. Data lives in the Google Sheet; this keeps a copy on the phone. */
(() => {
'use strict';
const TARGET = 90, PER_DAY = 5;
const LS = { cfg: 'sv_cfg', data: 'sv_data', out: 'sv_outbox', draft: 'sv_draft' };
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { banner('Phone storage is full. Unsent visits may be lost.'); } };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();

/* ---------- dates (local time, never toISOString) ---------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d, 12); };
const today = () => ymd(new Date());
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const monthOf = (s) => String(s).slice(0, 7);
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const nice = (s) => { const d = parse(s); return `${WD[d.getDay()]} ${d.getDate()} ${MN[d.getMonth()].slice(0, 3)}`; };
const dmy = (s) => { const d = parse(s); return `${d.getDate()}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`; };
const isWork = (s) => { const w = parse(s).getDay(); return w > 0 && w < 6; };
const nextWork = (s) => { let d = addDays(s, 1); while (!isWork(d)) d = addDays(d, 1); return d; };
const workdays = (m) => { const out = []; let d = m + '-01'; while (monthOf(d) === m) { if (isWork(d)) out.push(d); d = addDays(d, 1); } return out; };
const nextWeekday = (from, w) => { let d = addDays(from, 1); while (parse(d).getDay() !== w) d = addDays(d, 1); return d; };
const mondayOf = (s) => { const w = parse(s).getDay(); return addDays(s, w === 0 ? -6 : 1 - w); };
const shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1, 12); return ymd(d).slice(0, 7); };

/* ---------- state ---------- */
let cfg = load(LS.cfg, null);
let data = load(LS.data, null);
let outbox = load(LS.out, []);
const ui = { month: today().slice(0, 7), calDay: today(), calMode: 'week', clinic: null, q: '', postpone: null, swap: null };

function banner(msg, ok) { const b = $('#banner'); if (!msg) { b.hidden = true; return; } b.textContent = msg; b.className = 'banner' + (ok ? ' ok' : ''); b.hidden = false; if (ok) setTimeout(() => { b.hidden = true; }, 2500); }

/* ---------- server ---------- */
async function api(action, body) {
  const res = await fetch(cfg.url, { method: 'POST', body: JSON.stringify(Object.assign({ key: cfg.key, action }, body || {})), redirect: 'follow' });
  if (!res.ok) throw new Error('Server error ' + res.status);
  const j = await res.json();
  if (!j.ok) { const e = new Error(j.error || 'Failed'); e.server = true; throw e; }
  return j;
}
function queue(action, body, label) {
  const job = Object.assign({ id: uid(), action, label, ts: Date.now() }, body);
  outbox.push(job); save(LS.out, outbox); applyLocal(job); render(); flush();
  return job;
}
let flushing = false;
async function flush() {
  if (flushing || !cfg) return;
  flushing = true;
  try {
    while (outbox.length) {
      const job = outbox[0];
      const { label, ts, ...body } = job;
      try { await api(job.action, body); } catch (e) {
        if (e.server) { job.error = e.message; save(LS.out, outbox); banner(`Not saved: ${job.label}. ${e.message}`); }
        else banner(navigator.onLine ? `Couldn't reach the sheet. ${outbox.length} saved on phone, will retry.` : `No internet. ${outbox.length} saved on phone, will send when you're back online.`);
        break;
      }
      outbox.shift(); save(LS.out, outbox);
      if (!outbox.length) banner('Saved to your sheet ✅', true);
    }
  } finally { flushing = false; }
  if (!outbox.length) await refresh();
}
async function refresh() {
  if (!cfg) return;
  try { const j = await api('getData'); data = j.data; data.fetched = Date.now(); save(LS.data, data); outbox.forEach(applyLocal); render(); }
  catch (e) { if (!data) $('#view').innerHTML = `<div class="card">Couldn't load your sheet: ${esc(e.message)}. <a href="#settings">Check settings</a></div>`; }
}
/* show queued changes straight away, before the sheet confirms them */
function applyLocal(job) {
  if (!data) return;
  if (job.action === 'addVisit' && !data.visits.some((v) => v.pendingId === job.id)) {
    const v = job.visit; data.visits.push(Object.assign({ row: 0, pendingId: job.id }, v));
  }
  if (job.action === 'planOp') {
    const o = job.op, p = data.plan.find((x) => x.ID === o.pid);
    if (o.type === 'postpone' && p) { p['PLANNED DATE'] = o.date; p['TIME SLOT'] = o.slot || ''; p.STATUS = 'postponed'; }
    if ((o.type === 'cancel' || o.type === 'remove') && p) p.STATUS = o.type === 'cancel' ? 'cancelled' : 'removed';
    if (o.type === 'swap' && p && !data.plan.some((x) => x.ID === 'tmp-' + job.id)) { p.STATUS = 'removed'; data.plan.push({ ID: 'tmp-' + job.id, MONTH: p.MONTH, ORDER: p.ORDER, ACCOUNT: o.account, AREA: o.area, 'PLANNED DATE': p['PLANNED DATE'], 'TIME SLOT': p['TIME SLOT'], STATUS: 'planned' }); }
    if (o.type === 'add' && !data.plan.some((x) => x.ID === 'tmp-' + job.id)) data.plan.push({ ID: 'tmp-' + job.id, MONTH: o.month, ORDER: 999, ACCOUNT: o.account, AREA: o.area, 'PLANNED DATE': o.date, 'TIME SLOT': o.slot || '', STATUS: 'planned' });
  }
  if (job.action === 'followupOp') {
    const o = job.op, f = data.followups.find((x) => x.ID === o.fid);
    if (o.type === 'create' && !data.followups.some((x) => x.ID === 'tmp-' + job.id)) { const n = o.f; data.followups.push({ ID: 'tmp-' + job.id, ACCOUNT: n.account, DATE: n.date || '', REPEAT: n.repeat || 'none', WEEKDAY: n.weekday || '', 'TIME SLOT': n.slot || '', TIME: n.time || '', REASON: n.reason || '', PRIORITY: n.priority || 'Medium', REMARKS: n.remarks || '', STATUS: 'open', 'LAST DONE': '' }); }
    if (f && o.type === 'complete') { if (f.REPEAT === 'weekly') f['LAST DONE'] = o.date; else f.STATUS = 'done'; }
    if (f && o.type === 'postpone') { f.DATE = o.date; if (o.slot) f['TIME SLOT'] = o.slot; }
    if (f && o.type === 'delete') f.STATUS = 'deleted';
    if (f && o.type === 'edit') { const m = { account: 'ACCOUNT', date: 'DATE', repeat: 'REPEAT', weekday: 'WEEKDAY', slot: 'TIME SLOT', time: 'TIME', reason: 'REASON', priority: 'PRIORITY', remarks: 'REMARKS' }; Object.keys(o.f).forEach((k) => { f[m[k]] = o.f[k]; }); }
  }
  if (job.action === 'saveClinicInfo') {
    const c = job.info, r = data.clinicInfo.find((x) => norm(x.ACCOUNT) === norm(c.account));
    const row = { ACCOUNT: c.account, AREA: c.area, ADDRESS: c.address, CONTACT: c.contact, PHONE: c.phone, NOTES: c.notes };
    if (r) Object.assign(r, row); else data.clinicInfo.push(row);
  }
}

/* ---------- derived data ---------- */
function accounts() {
  const map = new Map(), order = [];
  const get = (name, area) => { const k = norm(name); if (!map.has(k)) { map.set(k, { name: String(name).trim(), area: area || '', grade: '', existing: '', pipeline: '', visits: [] }); order.push(k); } return map.get(k); };
  data.visits.forEach((v) => {
    const a = get(v.account, v.area);
    if (v.grade) a.grade = v.grade; if (v.existing) a.existing = v.existing; if (v.pipeline) a.pipeline = v.pipeline;
    if (v.date) a.visits.push(v);
  });
  data.plan.forEach((p) => get(p.ACCOUNT, p.AREA));
  data.clinicInfo.forEach((c) => { const a = get(c.ACCOUNT, c.AREA); a.info = c; });
  return order.map((k) => { const a = map.get(k); a.visits.sort((x, y) => (x.date < y.date ? 1 : -1)); a.last = a.visits[0]; return a; });
}
const hasPlan = (m) => data.plan.some((p) => p.MONTH === m && p['ADDED HOW'] === 'auto');
const accountByName = (name) => accounts().find((a) => norm(a.name) === norm(name));
const areas = () => [...new Set(data.visits.map((v) => v.area).filter(Boolean))];
function visitedIn(m) { const s = new Map(); data.visits.forEach((v) => { if (v.date && monthOf(v.date) === m) { const k = norm(v.account); if (!s.has(k)) s.set(k, v.date); } }); return s; }
function monthStats(m) {
  const vis = visitedIn(m), done = vis.size, days = workdays(m), t = today();
  const past = days.filter((d) => d <= t).length, left = days.filter((d) => d > t).length;
  const perDay = {}; data.visits.forEach((v) => { if (v.date && monthOf(v.date) === m) perDay[v.date] = (perDay[v.date] || 0) + 1; });
  const firsts = {}; vis.forEach((d) => { firsts[d] = (firsts[d] || 0) + 1; });
  const rows = data.visits.filter((v) => v.date && monthOf(v.date) === m).length;
  return { done, remaining: Math.max(0, TARGET - done), pct: Math.min(100, Math.round(done / TARGET * 100)), days, past, left, perDay, firsts, rows, avg: past ? done / past : 0 };
}
function planFor(m) {
  const vis = visitedIn(m), t = today();
  return data.plan.filter((p) => p.MONTH === m && p.STATUS !== 'removed').map((p) => {
    const visited = vis.has(norm(p.ACCOUNT));
    let status = visited ? 'visited' : p.STATUS || 'planned';
    if (!visited && (status === 'planned' || status === 'postponed') && p['PLANNED DATE'] && p['PLANNED DATE'] < t) status = 'overdue';
    return Object.assign({}, p, { status, date: p['PLANNED DATE'], slot: p['TIME SLOT'] });
  }).sort((a, b) => (a.date === b.date ? a.ORDER - b.ORDER : a.date < b.date ? -1 : 1));
}
function followupsOn(day) {
  return data.followups.filter((f) => {
    if (f.STATUS !== 'open') return false;
    if (f.REPEAT === 'weekly') return WD[parse(day).getDay()] === f.WEEKDAY && (!f.DATE || day >= f.DATE) && (!f['LAST DONE'] || day > f['LAST DONE']);
    return f.DATE === day || (day === today() && f.DATE && f.DATE < day);
  });
}
const slotText = (s) => s ? ({ Morning: '🌅 Morning', Afternoon: '🌇 Afternoon' }[s] || '⏰ ' + s) : '';
const prioText = (p) => ({ High: '🔴 High', Medium: '🟡 Medium', Low: '🟢 Low' }[p] || p);

/* ---------- router ---------- */
const routes = { home: viewHome, tasks: viewTasks, add: viewAdd, calendar: viewCalendar, clinics: viewClinics, plan: viewPlan, settings: viewSettings };
function route() { return (location.hash.slice(1) || 'home').split('?')[0]; }
function render() {
  const r = cfg ? route() : 'settings';
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === r || (r === 'plan' && a.dataset.tab === 'clinics')));
  if (r !== 'settings' && !data) { $('#view').innerHTML = '<p class="muted pad">Loading your sheet…</p>'; return; }
  if (r !== 'add') ui.saved = null;
  if (r === 'add' && $('#visitForm')) return; // don't wipe a form being filled
  $('#view').innerHTML = (routes[r] || viewHome)();
  bindAfter(r);
}
window.addEventListener('hashchange', () => { ui.saved = null; ui.postpone = null; render(); });

/* ---------- Home ---------- */
function viewHome() {
  const m = ui.month, s = monthStats(m), [y, mo] = m.split('-').map(Number);
  const C = 2 * Math.PI * 66, dash = (s.pct / 100) * C;
  const days = Object.keys(s.perDay).sort();
  const max = Math.max(5, ...Object.values(s.perDay));
  const bars = s.days.filter((d) => d <= today() || s.perDay[d]).map((d) => { const v = s.perDay[d] || 0; return `<div title="${nice(d)}: ${v}">${v ? `<span>${v}</span><i style="height:${Math.round(v / max * 86)}px"></i>` : '<i class="z"></i>'}<span>${parse(d).getDate()}</span></div>`; }).join('');
  let best = days.reduce((b, d) => (s.perDay[d] > (s.perDay[b] || 0) ? d : b), days[0]);
  const isNow = m === today().slice(0, 7);
  const need = s.left ? Math.ceil(s.remaining / s.left) : 0;
  const summary = !s.rows ? 'No visits logged this month yet.' :
    `${s.rows} visit rows, ${s.done} different accounts${s.rows > s.done ? ` (${s.rows - s.done} repeat visits counted once)` : ''}. Best day ${nice(best)} with ${s.perDay[best]}.` +
    (isNow && s.remaining ? ` You need about ${need} a day for the rest of the month.` : '') + (s.done >= TARGET ? ' Target reached 🎉' : '');
  return `<div class="head"><div><div class="muted small">Monthly progress 📈</div><h1>${MN[mo - 1]} ${y}</h1></div>
    <div class="row" style="flex:none"><button aria-label="Previous month" data-act="mprev">‹</button><button aria-label="Next month" data-act="mnext">›</button></div></div>
  <div class="card" style="display:flex;gap:14px;align-items:center">
    <svg class="ring" width="140" height="140" viewBox="0 0 160 160" role="img" aria-label="${s.pct} percent of target"><circle cx="80" cy="80" r="66" fill="none" stroke="#efe9f7" stroke-width="16"/><circle class="v" cx="80" cy="80" r="66" fill="none" stroke="#9cc3f0" stroke-width="16" stroke-linecap="round" stroke-dasharray="${dash} ${C}" transform="rotate(-90 80 80)"/><text x="80" y="80" text-anchor="middle" font-size="34" font-weight="700" fill="#111827">${s.pct}%</text><text x="80" y="104" text-anchor="middle" font-size="13" fill="#4b5563">of ${TARGET} target</text></svg>
    <div style="flex:1;display:flex;flex-direction:column;gap:8px"><div><b style="font-size:28px">${s.done}</b><div class="muted small">accounts visited</div></div><div><b style="font-size:22px;color:#b45309">${s.remaining}</b><div class="muted small">to reach ${TARGET}</div></div></div>
  </div>
  <div class="grid3"><div class="stat"><b>${s.avg.toFixed(1)}</b><span>per working day</span></div><div class="stat"><b>${s.left}</b><span>working days left</span></div><div class="stat"><b>${s.past}</b><span>working days so far</span></div></div>
  <div class="card"><div class="head"><h2>Visits per day 📊</h2><span class="tiny muted">rows logged</span></div><div class="bars">${bars || '<p class="muted small">No data</p>'}</div></div>
  <div class="card" style="display:flex;gap:14px;align-items:center">
    <svg width="72" height="72" viewBox="0 0 64 64" role="img" aria-label="Done ${s.done}, remaining ${s.remaining}"><circle cx="32" cy="32" r="24" fill="none" stroke="#fbd5c0" stroke-width="14"/><circle cx="32" cy="32" r="24" fill="none" stroke="#9fdcbc" stroke-width="14" stroke-dasharray="${Math.min(1, s.done / TARGET) * 150.8} 150.8" transform="rotate(-90 32 32)"/></svg>
    <div class="small" style="flex:1"><div><span class="dot d-visited"></span> Done ${s.done}</div><div><span class="dot" style="background:#fbd5c0"></span> Remaining ${s.remaining}</div><div class="muted" style="margin-top:4px">${esc(summary)}</div></div>
  </div>
  ${data.visits.some((v) => v.rawDate) ? `<div class="card warn small">Some rows have a date typed as text, so they are not counted. Fix them in the sheet.</div>` : ''}
  <p class="tiny muted">Counts each account once per month. Working days are Monday to Friday. Updated ${data.fetched ? new Date(data.fetched).toLocaleTimeString() : '—'} · <a href="#settings">Settings</a></p>`;
}

/* ---------- Tasks ---------- */
function planCard(p, opts = {}) {
  const a = accountByName(p.ACCOUNT) || { visits: [] }, last = a.last;
  const meta = [p.AREA || a.area, a.grade && a.grade.replace(' clients', '').replace(' top', '').replace(' new expansion', ''), last ? 'last ' + dmy(last.date) : 'never visited', last && last.next].filter(Boolean).join(' · ');
  const info = a.info && [a.info.ADDRESS, a.info.CONTACT, a.info.PHONE].filter(Boolean).join(' · ');
  const st = { visited: 'Visited ✅', planned: 'Planned', postponed: 'Moved', overdue: 'Overdue', cancelled: 'Cancelled' }[p.status];
  const open = ui.postpone === p.ID;
  const canAct = p.status !== 'visited' && p.status !== 'cancelled';
  return `<div class="card item"><div class="top"><a class="name" href="#clinics" data-clinic="${esc(p.ACCOUNT)}" style="color:inherit;text-decoration:none">${esc(p.ACCOUNT)}</a><span class="pill s-${p.status}">${st}</span></div>
    <div class="tiny muted">${esc(meta)}${p.slot ? ' · ' + esc(slotText(p.slot)) : ''}${opts.showDate ? ' · ' + nice(p.date) : ''}</div>${info ? `<div class="tiny">${esc(info)}</div>` : ''}
    ${canAct && !open ? `<div class="grid3"><button class="good" data-act="visited" data-acc="${esc(p.ACCOUNT)}">Visited</button><button data-act="ppOpen" data-pid="${esc(p.ID)}">Postpone</button><button data-act="cancel" data-pid="${esc(p.ID)}">Cancel</button></div>` : ''}
    ${open ? postponePanel(p.ID, 'plan') : ''}</div>`;
}
function postponePanel(id, kind) {
  const st = ui.pp || (ui.pp = { date: nextWork(today()), slot: 'Morning', mode: 'date' });
  const ch = (v, cur, act) => `<button class="chip" aria-pressed="${v === cur}" data-act="${act}" data-v="${esc(v)}">${esc(v)}</button>`;
  const quick = [['Tomorrow', addDays(today(), 1)], ['Next working day', nextWork(today())], ['In a week', addDays(today(), 7)]];
  return `<div class="card" style="background:#f7f3fb;display:flex;flex-direction:column;gap:8px;padding:10px">
    <b class="small">Postpone to</b>
    <div class="chips">${quick.map(([l, d]) => `<button class="chip" aria-pressed="${st.date === d}" data-act="ppDate" data-v="${d}">${l}</button>`).join('')}</div>
    <div><label for="ppDate">📅 Pick a date</label><input id="ppDate" type="date" value="${st.date}" min="${today()}"></div>
    <div><label>Or the next…</label><div class="chips">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((w) => ch(w, st.wd, 'ppWd')).join('')}</div></div>
    <div><label>Time</label><div class="chips">${['Morning', 'Afternoon'].map((s) => `<button class="chip" aria-pressed="${st.slot === s}" data-act="ppSlot" data-v="${s}">${slotText(s)}</button>`).join('')}<input id="ppTime" type="time" aria-label="Set time" value="${/^\d/.test(st.slot) ? st.slot : ''}" style="width:130px"></div></div>
    <div class="row"><button data-act="ppClose">Back</button><button class="good" data-act="ppSave" data-kind="${kind}" data-id="${esc(id)}">Move to ${nice(st.date)}</button></div></div>`;
}
function viewTasks() {
  const t = today(), m = t.slice(0, 7), plan = planFor(m);
  if (!hasPlan(m)) return `<div class="head"><h1>Today's visits ☀️</h1></div><div class="card"><p>No plan for ${MN[+m.slice(5) - 1]} yet.</p><p class="small muted">The app picks your accounts in sheet order (last month's list if there is one) and spreads them about ${PER_DAY} a day, one area a day. You can change it after.</p><button class="primary big" data-act="initPlan" data-m="${m}">Make this month's plan 🎯</button></div>`;
  const todays = plan.filter((p) => p.date === t && p.status !== 'cancelled');
  const overdue = plan.filter((p) => p.status === 'overdue');
  const tm = nextWork(t), tom = planFor(monthOf(tm)).filter((p) => p.date === tm && p.status !== 'cancelled' && p.status !== 'visited');
  const fu = followupsOn(t);
  const up = []; for (let d = addDays(t, 1), i = 0; i < 14; i++, d = addDays(d, 1)) followupsOn(d).forEach((f) => up.push([d, f]));
  return `<div class="head"><div><div class="muted small">${nice(t)}${isWork(t) ? '' : ' · weekend'}</div><h1>Today's visits ☀️</h1></div><button class="primary" style="flex:none" data-act="addToday">＋ Add account</button></div>
  ${todays.length ? todays.map((p) => planCard(p)).join('') : '<div class="card muted small">Nothing planned today.</div>'}
  ${fu.length ? `<div class="card"><h2>📌 Follow-ups today</h2><div class="list">${fu.map(fuRow).join('')}</div></div>` : ''}
  ${overdue.length ? `<details class="card"><summary><b>⏳ ${overdue.length} outstanding</b> <span class="small muted">from earlier days</span></summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">${overdue.map((p) => planCard(p, { showDate: true })).join('')}</div></details>` : ''}
  <div class="card"><h2>🌤️ ${nice(tm)}${tom.length ? ' · ' + esc([...new Set(tom.map((p) => p.AREA))].join(', ')) : ''}</h2>${tom.length ? `<div class="small muted">${tom.map((p) => esc(p.ACCOUNT) + (p.slot ? ' (' + esc(slotText(p.slot)) + ')' : '')).join(', ')}</div>` : '<div class="small muted">Nothing planned.</div>'}</div>
  ${up.length ? `<div class="card"><h2>Upcoming follow-ups</h2><div class="list">${up.slice(0, 8).map(([d, f]) => `<div class="small"><b>${nice(d)}</b> · ${esc(f.ACCOUNT)} · ${esc(f.REASON)} ${f['TIME SLOT'] ? '· ' + esc(slotText(f['TIME SLOT'])) : ''}</div>`).join('')}</div></div>` : ''}
  <a class="btn" href="#plan">🎯 Monthly plan</a>`;
}
function fuRow(f) {
  return `<div class="item"><div class="top"><span class="name">${esc(f.ACCOUNT)}</span><span class="pill s-planned">${esc(prioText(f.PRIORITY))}</span></div>
  <div class="tiny muted">${esc(f.REASON)}${f.REPEAT === 'weekly' ? ' · every ' + esc(f.WEEKDAY) : f.DATE ? ' · ' + nice(f.DATE) : ''}${f['TIME SLOT'] ? ' · ' + esc(slotText(f['TIME SLOT'])) : ''}${f.TIME ? ' ' + esc(f.TIME) : ''}${f.REMARKS ? ' · ' + esc(f.REMARKS) : ''}</div>
  ${ui.postpone === f.ID ? postponePanel(f.ID, 'fu') : `<div class="row"><button class="good" data-act="fuDone" data-fid="${esc(f.ID)}">Done</button><button data-act="ppOpen" data-pid="${esc(f.ID)}">Postpone</button><button data-act="fuEdit" data-fid="${esc(f.ID)}">Edit</button><button data-act="fuDel" data-fid="${esc(f.ID)}" aria-label="Delete follow-up">🗑️</button></div>`}</div>`;
}

/* ---------- Add Visit ---------- */
function viewAdd() {
  if (ui.saved) { const s = ui.saved; return `<div class="card" style="text-align:center;padding:28px"><div style="font-size:42px">✅</div><h1>Visit saved</h1><p class="muted">${esc(s.account)} · ${dmy(s.date)}<br>${outbox.some((j) => j.id === s.sid) ? (navigator.onLine ? 'Sending to your sheet…' : 'No internet: kept on your phone, sent automatically when you are back online.') : 'In your sheet now.'}</p><div class="row"><a class="btn" href="#tasks">Back to today</a><button class="primary" data-act="another">Add another</button></div></div>`; }
  const pre = new URLSearchParams(location.hash.split('?')[1] || '');
  const d = load(LS.draft, null);
  const acc = pre.get('acc') || (d && d.account) || '';
  const o = data.options || {};
  const a = acc ? accountByName(acc) : null;
  const last = a && a.last;
  const v = Object.assign({ date: today(), time: new Date().toTimeString().slice(0, 5), account: acc, area: a ? a.area : '', grade: a ? a.grade : '', existing: a ? a.existing : '', pipeline: '', purpose: last ? (last.purpose.includes('Maint') ? 'Maintenance' : last.purpose.split(',')[0].trim()) : '', p1: last ? last.p1 : '', e1: '', people: '', p2: '', e2: '', remarks: '', next: '', nextDate: last ? last.nextDate : '', contact: a && a.info ? a.info.CONTACT : '', notes: '' }, d && d.account === acc ? d : {});
  const opt = (list, cur) => ['<option value=""></option>'].concat((list || []).map((x) => `<option ${norm(x) === norm(cur) ? 'selected' : ''}>${esc(x.trim())}</option>`)).join('');
  const multi = (list, cur) => { const set = String(cur || '').split(',').map(norm); return (list || []).map((x) => `<option ${set.includes(norm(x)) ? 'selected' : ''}>${esc(x.trim())}</option>`).join(''); };
  const chips = (name, list, cur, multiOk) => `<div class="chips" data-chips="${name}" data-multi="${multiOk ? 1 : ''}">${(list || []).map((x) => `<button type="button" class="chip" aria-pressed="${String(cur || '').split(',').map(norm).includes(norm(x))}" data-v="${esc(x.trim())}">${esc(x.trim())}</button>`).join('')}</div><input type="hidden" name="${name}" value="${esc(cur)}">`;
  const accs = accounts();
  return `<div class="head"><h1>Add visit 📝</h1><span class="tiny muted">Goes to AREAS (NEW)</span></div>
  <form id="visitForm" autocomplete="off" style="display:flex;flex-direction:column;gap:10px">
    <input type="hidden" name="sid" value="${esc((d && d.sid) || uid())}">
    <div class="field"><label for="f-acc">Clinic</label><input id="f-acc" name="account" list="accList" value="${esc(v.account)}" placeholder="Type to search" required><datalist id="accList">${accs.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
      <div id="accInfo" class="tiny muted">${a ? esc([a.area, a.grade, a.existing && 'existing ' + a.existing, last ? 'last visit ' + dmy(last.date) : 'not visited yet'].filter(Boolean).join(' · ')) : 'Pick a clinic, or type a new name'}</div></div>
    <div id="newArea" class="field" ${a || !acc ? 'hidden' : ''}><label for="f-area">New clinic: area</label><select id="f-area" name="area">${opt(areas(), v.area)}</select></div>
    <div class="row"><div class="field"><label for="f-date">Date</label><input id="f-date" type="date" name="date" value="${esc(v.date)}" required></div><div class="field"><label for="f-time">Time</label><input id="f-time" type="time" name="time" value="${esc(v.time)}"></div></div>
    <div class="row"><div class="field"><label for="f-grade">Grade</label><select id="f-grade" name="grade">${opt(o.grade, v.grade)}</select></div><div class="field"><label for="f-pipe">Master pipeline</label><input id="f-pipe" name="pipeline" value="${esc(v.pipeline)}" placeholder="e.g. YES (DEC W2 26)"></div></div>
    <div class="field"><label for="f-ex">Existing products</label><select id="f-ex" name="existing" multiple>${multi(o.existing, v.existing)}</select></div>
    <div><label>Visit purpose</label>${chips('purpose', o.purpose, v.purpose, true)}</div>
    <div class="field"><label for="f-p1">Product 1</label><select id="f-p1" name="p1">${opt(o.p1, v.p1)}</select></div>
    <div><label>Engagement level (P1)</label>${chips('e1', o.e1, v.e1)}</div>
    <div><label>People engaged</label>${chips('people', o.people, v.people)}</div>
    <details class="field" ${v.p2 ? 'open' : ''}><summary class="small">Product 2 (optional)</summary><div style="margin-top:6px"><select name="p2" aria-label="Product 2">${opt(o.p2, v.p2)}</select><label style="margin-top:8px">Engagement level (P2)</label>${chips('e2', o.e2, v.e2)}</div></details>
    <div class="field"><label for="f-rem">Remarks</label><select id="f-rem" name="remarks" multiple>${multi(o.remarks, v.remarks)}</select></div>
    <div class="field"><label for="f-next">Next action plan</label><select id="f-next" name="next">${opt(o.next, v.next)}</select></div>
    <div class="field"><label for="f-nd">Next action date</label><select id="f-nd" name="nextDate">${opt(o.nextDate, v.nextDate)}</select></div>
    <div class="field"><label for="f-con">Contact person / doctor</label><input id="f-con" name="contact" value="${esc(v.contact)}"></div>
    <div class="field"><label for="f-notes">Notes (optional)</label><textarea id="f-notes" name="notes">${esc(v.notes)}</textarea></div>
    <label class="row small" style="color:inherit"><input type="checkbox" name="addFu" style="width:auto;flex:none"> Add a follow-up reminder after saving</label>
    <p id="formMsg" class="small" role="status"></p>
    <button class="primary big" type="submit">Save visit ✨</button>
    <button type="button" data-act="clearDraft">Clear form</button>
  </form>`;
}
function readForm(f) {
  const fd = new FormData(f), v = {};
  ['sid', 'account', 'area', 'date', 'time', 'grade', 'pipeline', 'purpose', 'p1', 'e1', 'people', 'p2', 'e2', 'next', 'nextDate', 'contact', 'notes'].forEach((k) => { v[k] = String(fd.get(k) || '').trim(); });
  v.existing = fd.getAll('existing').join(', '); v.remarks = fd.getAll('remarks').join(', '); v.addFu = !!fd.get('addFu');
  return v;
}
function submitVisit(f) {
  const v = readForm(f), msg = $('#formMsg');
  if (!v.account || !v.date) { msg.textContent = 'Pick a clinic and a date.'; return; }
  const a = accountByName(v.account);
  if (a) { v.account = a.name; v.area = a.area; } else if (!v.area) { $('#newArea').hidden = false; msg.textContent = 'New clinic: choose its area first.'; return; }
  const dup = data.visits.some((x) => norm(x.account) === norm(v.account) && x.date === v.date);
  if (dup && f.dataset.confirm !== v.sid) { f.dataset.confirm = v.sid; msg.textContent = `⚠️ ${v.account} already has a visit on ${dmy(v.date)}. Tap Save again only if this is a second visit.`; return; }
  if (outbox.some((j) => j.id === v.sid)) { msg.textContent = 'Already saved.'; return; }
  const { sid, addFu, ...visit } = v;
  const job = { id: sid, action: 'addVisit', visit, label: v.account, ts: Date.now() };
  outbox.push(job); save(LS.out, outbox); applyLocal(job);
  try { localStorage.removeItem(LS.draft); } catch (e) {}
  ui.saved = { account: v.account, date: v.date, sid: v.sid }; f.remove(); render();
  flush();
  if (addFu) openFollowup({ account: v.account });
}

/* ---------- Calendar ---------- */
function dayItems(d) { return planFor(monthOf(d)).filter((p) => p.date === d); }
function viewCalendar() {
  const sel = ui.calDay, mon = mondayOf(sel);
  const week = [0, 1, 2, 3, 4].map((i) => addDays(mon, i));
  const dots = (d) => dayItems(d).map((p) => `<span class="dot d-${p.status}"></span>`).join('') + followupsOn(d).map(() => '<span class="dot" style="background:#e7c65b"></span>').join('');
  let body;
  if (ui.calMode === 'week') body = `<div class="row"><button data-act="wprev" aria-label="Previous week" style="flex:none">‹</button><b class="small" style="text-align:center">Week of ${nice(mon)}</b><button data-act="wnext" aria-label="Next week" style="flex:none">›</button></div>
    <div class="week">${week.map((d) => `<button class="day" aria-pressed="${d === sel}" data-act="pickDay" data-v="${d}"><span class="tiny muted">${WD[parse(d).getDay()]}</span><b>${parse(d).getDate()}</b><span class="dots">${dots(d)}</span></button>`).join('')}</div>`;
  else {
    const m = monthOf(sel), first = parse(m + '-01'), lead = (first.getDay() + 6) % 7; let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span></span>';
    for (let d = m + '-01'; monthOf(d) === m; d = addDays(d, 1)) cells += `<button aria-pressed="${d === sel}" data-act="pickDay" data-v="${d}" style="${d === sel ? 'background:#e4dcfb;border-color:#a99be6' : ''}${isWork(d) ? '' : ';opacity:.55'}">${parse(d).getDate()}<span class="dots">${dots(d)}</span></button>`;
    body = `<div class="row"><button data-act="cmprev" aria-label="Previous month" style="flex:none">‹</button><b class="small" style="text-align:center">${MN[+m.slice(5) - 1]} ${m.slice(0, 4)}</b><button data-act="cmnext" aria-label="Next month" style="flex:none">›</button></div>
      <div class="mgrid tiny muted">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<span>${x}</span>`).join('')}</div><div class="mgrid">${cells}</div>`;
  }
  const items = dayItems(sel), fu = followupsOn(sel);
  const done = data.visits.filter((v) => v.date === sel && !items.some((p) => norm(p.ACCOUNT) === norm(v.account)));
  return `<div class="head"><h1>Calendar 🗓️</h1><div class="row" style="flex:none;background:#e8e2f4;border-radius:12px;padding:3px">${['week', 'month'].map((x) => `<button class="chip" style="border:0" aria-pressed="${ui.calMode === x}" data-act="calMode" data-v="${x}">${x === 'week' ? 'Week' : 'Month'}</button>`).join('')}</div></div>
  <div class="card" style="display:flex;flex-direction:column;gap:10px">${body}
  <div class="chips tiny"><span><span class="dot d-visited"></span> Done</span><span><span class="dot d-planned"></span> Planned</span><span><span class="dot d-overdue"></span> Overdue</span><span><span class="dot d-postponed"></span> Moved</span><span><span class="dot" style="background:#e7c65b"></span> Follow-up</span></div></div>
  <div class="card"><h2>${nice(sel)}${items[0] ? ' · ' + esc([...new Set(items.map((p) => p.AREA))].join(', ')) : ''}</h2>
  <div class="list">${items.map((p) => `<div class="row" style="flex-wrap:nowrap"><span class="small" style="flex:1"><span class="dot d-${p.status}"></span> ${esc(p.ACCOUNT)}${p.slot ? ' · ' + esc(slotText(p.slot)) : ''}</span>${p.status !== 'visited' ? `<button style="flex:none;min-height:36px" data-act="ppOpen" data-pid="${esc(p.ID)}">Move</button>` : ''}</div>${ui.postpone === p.ID ? postponePanel(p.ID, 'plan') : ''}`).join('') || '<div class="small muted">No planned visits.</div>'}
  ${done.map((v) => `<div class="small"><span class="dot d-visited"></span> ${esc(v.account)} (not in plan)</div>`).join('')}</div></div>
  ${fu.length ? `<div class="card"><h2>📌 Follow-ups</h2><div class="list">${fu.map(fuRow).join('')}</div></div>` : ''}`;
}

/* ---------- Clinics ---------- */
function viewClinics() {
  if (ui.clinic) return viewClinic(ui.clinic);
  const q = norm(ui.q), list = accounts().filter((a) => !q || norm(a.name).includes(q) || norm(a.area).includes(q));
  let lastArea = '';
  return `<div class="head"><h1>Clinics 🏥</h1><a class="btn" href="#plan" style="flex:none">🎯 Plan</a></div>
  <input id="q" type="search" placeholder="Search name or area" value="${esc(ui.q)}" aria-label="Search clinics">
  <div class="card list">${list.map((a) => { const h = a.area !== lastArea ? `<div class="tiny muted" style="font-weight:600">${esc(a.area || 'No area')}</div>` : ''; lastArea = a.area; return h + `<button data-act="openClinic" data-v="${esc(a.name)}" style="width:100%;justify-content:space-between;border:0;padding:0;min-height:44px;text-align:left"><span class="small"><b>${esc(a.name)}</b><br><span class="muted tiny">${a.visits.length} visits · ${a.last ? 'last ' + dmy(a.last.date) : 'never visited'}</span></span><span class="muted">›</span></button>`; }).join('') || '<p class="muted small">No match.</p>'}</div>`;
}
function viewClinic(name) {
  const a = accountByName(name); if (!a) { ui.clinic = null; return viewClinics(); }
  const i = a.info || {}, fu = data.followups.filter((f) => norm(f.ACCOUNT) === norm(a.name) && f.STATUS === 'open');
  const m = today().slice(0, 7), inPlan = planFor(m).find((p) => norm(p.ACCOUNT) === norm(a.name));
  return `<div class="head"><button data-act="backClinics" style="flex:none">‹ Clinics</button><a class="btn primary" style="flex:none" href="#add?acc=${encodeURIComponent(a.name)}">＋ Visit</a></div>
  <div class="card" style="display:flex;flex-direction:column;gap:8px"><div><h1 style="font-size:21px">${esc(a.name)}</h1><div class="tiny muted">${esc([a.area, a.grade, a.pipeline && 'Pipeline ' + a.pipeline].filter(Boolean).join(' · '))}</div></div>
    <div class="grid3"><div class="stat" style="background:#f7f3fb"><b>${a.visits.length}</b><span>visits</span></div><div class="stat" style="background:#f7f3fb"><b style="font-size:15px">${a.last ? dmy(a.last.date) : '—'}</b><span>last visit</span></div><div class="stat" style="background:#f7f3fb"><b style="font-size:15px">${inPlan ? nice(inPlan.date).slice(0, 10) : '—'}</b><span>this month</span></div></div>
    ${a.existing ? `<div class="small">Existing products: ${esc(a.existing)}</div>` : ''}
    <div class="small">${i.ADDRESS ? '📍 ' + esc(i.ADDRESS) + '<br>' : ''}${i.CONTACT ? '👩‍⚕️ ' + esc(i.CONTACT) + '<br>' : ''}${i.PHONE ? '📞 ' + esc(i.PHONE) + '<br>' : ''}${i.NOTES ? '📝 ' + esc(i.NOTES) : ''}${!i.ADDRESS && !i.CONTACT && !i.PHONE ? '<span class="muted">No address, contact or phone yet.</span>' : ''}</div>
    <button data-act="editInfo" data-v="${esc(a.name)}">✏️ Edit details</button>
    ${a.last && a.last.next ? `<div class="small"><b>Next:</b> ${esc(a.last.next)}${a.last.nextDate ? ' · ' + esc(a.last.nextDate) : ''}</div>` : ''}</div>
  <div class="card"><div class="head"><h2>📌 Follow-ups</h2><button style="flex:none;min-height:36px" data-act="newFu" data-v="${esc(a.name)}">＋ Add</button></div><div class="list">${fu.map(fuRow).join('') || '<div class="small muted">None.</div>'}</div></div>
  <div class="card"><h2>Visit history</h2><div class="list">${a.visits.map((v) => `<div class="row" style="flex-wrap:nowrap;align-items:flex-start"><b class="small" style="flex:none;width:64px">${dmy(v.date)}</b><span class="tiny" style="flex:1">${esc([v.purpose, [v.p1, v.e1].filter(Boolean).join(' '), [v.p2, v.e2].filter(Boolean).join(' '), v.people, v.remarks, v.next, v.notes].filter(Boolean).join(' · ') || 'Only the date was logged')}${v.pendingId ? ' · <i>sending…</i>' : ''}</span></div>`).join('') || '<div class="small muted">No visits yet.</div>'}</div></div>`;
}

/* ---------- Monthly plan ---------- */
function viewPlan() {
  const m = ui.month, [y, mo] = m.split('-').map(Number);
  const has = hasPlan(m);
  const items = planFor(m), n = items.length;
  let lastArea = '';
  const head = `<div class="head"><div><div class="muted small">${MN[mo - 1]} ${y}</div><h1>Monthly plan 🎯</h1></div><div style="text-align:right;flex:none"><b style="font-size:22px;color:#2f5d9e">${n}/${TARGET}</b><div class="tiny muted">accounts</div></div></div>
    <div class="row"><button data-act="mprev" style="flex:none">‹</button><span></span><button data-act="mnext" style="flex:none">›</button></div>`;
  if (!has) return head + `<div class="card"><p class="small">No plan for this month yet.</p><button class="primary big" data-act="initPlan" data-m="${m}">Make the plan</button></div>`;
  return head + `<div class="chips"><button class="chip" data-act="newAcc">＋ New account</button></div>
  ${ui.swap ? swapPanel(ui.swap) : ''}
  <div class="card list">${items.map((p) => { const h = p.AREA !== lastArea ? `<div class="tiny muted" style="font-weight:600">${esc(p.AREA || 'No area')} · ${nice(p.date)}</div>` : ''; lastArea = p.AREA; const a = accountByName(p.ACCOUNT); return h + `<div class="row" style="flex-wrap:nowrap"><span style="flex:1" class="small"><b>${esc(p.ACCOUNT)}</b><br><span class="tiny muted">${esc([a && a.grade, a && a.last ? 'last ' + dmy(a.last.date) : 'never visited'].filter(Boolean).join(' · '))}</span></span><span class="pill s-${p.status}" style="flex:none">${p.status}</span>${p.status !== 'visited' ? `<button style="flex:none;min-height:36px" data-act="swap" data-pid="${esc(p.ID)}">Swap</button><button style="flex:none;min-height:36px;width:40px;padding:0" aria-label="Remove from this month" data-act="remove" data-pid="${esc(p.ID)}">×</button>` : ''}</div>`; }).join('')}</div>`;
}
function swapPanel(pid) {
  const p = data.plan.find((x) => x.ID === pid); if (!p) return '';
  const inPlan = new Set(planFor(p.MONTH).map((x) => norm(x.ACCOUNT)));
  const removed = new Set(data.plan.filter((x) => x.MONTH === p.MONTH && x.STATUS === 'removed').map((x) => norm(x.ACCOUNT)));
  const never = accounts().filter((a) => !a.visits.length && !inPlan.has(norm(a.name)) && !removed.has(norm(a.name)));
  return `<div class="card" style="border:1px solid var(--lavBd);display:flex;flex-direction:column;gap:6px"><b>Swap ${esc(p.ACCOUNT)} for…</b><span class="tiny muted">Accounts you have never visited</span>
    ${never.map((a) => `<button data-act="swapTo" data-v="${esc(a.name)}" data-area="${esc(a.area)}" style="justify-content:flex-start;text-align:left" class="small">${esc(a.name)} · <span class="muted">${esc(a.area)}</span></button>`).join('') || '<span class="small muted">None left.</span>'}
    <button data-act="newAcc" data-swap="1" style="border-style:dashed;background:#f4f0fd">➕ Add a new account instead</button><button data-act="swapClose">Cancel</button></div>`;
}

/* ---------- Settings ---------- */
function viewSettings() {
  return `<h1>Settings ⚙️</h1><form id="cfgForm" class="card" style="display:flex;flex-direction:column;gap:10px">
  <div><label for="c-url">Apps Script web app URL</label><input id="c-url" name="url" type="url" required value="${esc(cfg ? cfg.url : '')}" placeholder="https://script.google.com/macros/s/…/exec"></div>
  <div><label for="c-key">Access key</label><input id="c-key" name="key" required value="${esc(cfg ? cfg.key : '')}" autocomplete="off"></div>
  <p class="tiny muted">Both are kept only on this phone. The key comes from running setup() in Apps Script.</p>
  <button class="primary big" type="submit">Save and connect</button></form>
  ${outbox.length ? `<div class="card small">${outbox.length} change(s) waiting to send: ${esc(outbox.map((j) => j.label).join(', '))}<div class="row" style="margin-top:8px"><button data-act="retry">Retry now</button></div></div>` : ''}`;
}

/* ---------- bottom sheets ---------- */
function openSheet(html, bind) { $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; if (bind) bind($('#sheetBody')); }
function closeSheet() { $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
function pickAccount(title, onPick) {
  const list = accounts();
  openSheet(`<h2>${esc(title)}</h2><input id="pk" type="search" placeholder="Search" aria-label="Search accounts"><div id="pkList" class="card list" style="max-height:50vh;overflow:auto"></div><button data-x="new">➕ New account</button><button data-x="close">Close</button>`, (el) => {
    const draw = () => { const q = norm($('#pk', el).value); $('#pkList', el).innerHTML = list.filter((a) => !q || norm(a.name).includes(q)).slice(0, 60).map((a) => `<button data-pick="${esc(a.name)}" data-area="${esc(a.area)}" style="width:100%;justify-content:flex-start;border:0;text-align:left" class="small"><b>${esc(a.name)}</b>&nbsp;<span class="muted">${esc(a.area)}</span></button>`).join(''); };
    draw(); $('#pk', el).addEventListener('input', draw);
    el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.pick) { closeSheet(); onPick(b.dataset.pick, b.dataset.area); } if (b.dataset.x === 'close') closeSheet(); if (b.dataset.x === 'new') newAccount(onPick); });
  });
}
function newAccount(onDone) {
  openSheet(`<h2>➕ New account</h2><form id="na" style="display:flex;flex-direction:column;gap:10px"><div><label for="na-n">Clinic name</label><input id="na-n" name="n" required></div>
    <div><label for="na-a">Area (it is grouped there in the sheet)</label><select id="na-a" name="a" required>${areas().map((x) => `<option>${esc(x)}</option>`).join('')}</select></div>
    <button class="primary big">Add</button><button type="button" data-x="close">Cancel</button></form>`, (el) => {
    el.addEventListener('click', (e) => { if (e.target.dataset.x === 'close') closeSheet(); });
    $('#na', el).addEventListener('submit', (e) => { e.preventDefault(); const n = $('#na-n', el).value.trim().toUpperCase(), a = $('#na-a', el).value; if (!n) return; closeSheet(); onDone(n, a); });
  });
}
function openFollowup(pre, fid) {
  const f = fid ? data.followups.find((x) => x.ID === fid) : null;
  const v = f ? { account: f.ACCOUNT, date: f.DATE, repeat: f.REPEAT, weekday: f.WEEKDAY, slot: f['TIME SLOT'], time: f.TIME, reason: f.REASON, priority: f.PRIORITY, remarks: f.REMARKS } : Object.assign({ date: nextWork(today()), repeat: 'none', weekday: 'Tue', slot: 'Morning', priority: 'Medium' }, pre);
  const sel = (n, list, cur) => `<select name="${n}" id="fu-${n}">${list.map((x) => `<option value="${x[0]}" ${x[0] === cur ? 'selected' : ''}>${x[1]}</option>`).join('')}</select>`;
  openSheet(`<h2>📌 ${f ? 'Edit' : 'New'} follow-up</h2><form id="fuF" style="display:flex;flex-direction:column;gap:10px">
    <div><label for="fu-account">Clinic</label><input id="fu-account" name="account" list="fuAcc" value="${esc(v.account || '')}" required><datalist id="fuAcc">${accounts().map((a) => `<option value="${esc(a.name)}">`).join('')}</datalist></div>
    <div class="row"><div><label for="fu-repeat">Repeat</label>${sel('repeat', [['none', 'One time'], ['weekly', 'Every week']], v.repeat)}</div><div><label for="fu-weekday">Day (weekly)</label>${sel('weekday', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => [d, d]), v.weekday)}</div></div>
    <div><label for="fu-date">Date (one time) or start date</label><input id="fu-date" type="date" name="date" value="${esc(v.date || '')}"></div>
    <div class="row"><div><label for="fu-slot">Time</label>${sel('slot', [['Morning', '🌅 Morning'], ['Afternoon', '🌇 Afternoon'], ['', 'Specific time']], v.slot)}</div><div><label for="fu-time">Specific time</label><input id="fu-time" type="time" name="time" value="${esc(v.time || '')}"></div></div>
    <div><label for="fu-reason">Reason</label><input id="fu-reason" name="reason" value="${esc(v.reason || '')}" placeholder="e.g. discuss GM700SB pricing"></div>
    <div><label for="fu-priority">Priority</label>${sel('priority', [['High', '🔴 High'], ['Medium', '🟡 Medium'], ['Low', '🟢 Low']], v.priority)}</div>
    <div><label for="fu-remarks">Remarks</label><input id="fu-remarks" name="remarks" value="${esc(v.remarks || '')}"></div>
    <button class="primary big">Save follow-up</button><button type="button" data-x="close">Cancel</button></form>`, (el) => {
    el.addEventListener('click', (e) => { if (e.target.dataset.x === 'close') closeSheet(); });
    $('#fuF', el).addEventListener('submit', (e) => {
      e.preventDefault(); const fd = new FormData(e.target), n = {}; ['account', 'date', 'repeat', 'weekday', 'slot', 'time', 'reason', 'priority', 'remarks'].forEach((k) => { n[k] = String(fd.get(k) || '').trim(); });
      if (n.repeat === 'none' && !n.date) { alertIn(el, 'Pick a date.'); return; }
      const a = accountByName(n.account); if (a) n.account = a.name;
      closeSheet(); queue('followupOp', { op: f ? { type: 'edit', fid, f: n } : { type: 'create', f: n } }, 'follow-up ' + n.account);
    });
  });
}
function alertIn(el, t) { let p = $('.err', el); if (!p) { p = document.createElement('p'); p.className = 'err small warn'; el.prepend(p); } p.textContent = t; }
function editInfo(name) {
  const a = accountByName(name), i = a.info || {};
  openSheet(`<h2>✏️ ${esc(a.name)}</h2><form id="ci" style="display:flex;flex-direction:column;gap:10px">
    <div><label for="ci-a">Address</label><textarea id="ci-a" name="address">${esc(i.ADDRESS || '')}</textarea></div>
    <div><label for="ci-c">Contact person / doctor</label><input id="ci-c" name="contact" value="${esc(i.CONTACT || '')}"></div>
    <div><label for="ci-p">Phone</label><input id="ci-p" name="phone" type="tel" value="${esc(i.PHONE || '')}"></div>
    <div><label for="ci-n">Notes</label><textarea id="ci-n" name="notes">${esc(i.NOTES || '')}</textarea></div>
    <button class="primary big">Save</button><button type="button" data-x="close">Cancel</button></form>`, (el) => {
    el.addEventListener('click', (e) => { if (e.target.dataset.x === 'close') closeSheet(); });
    $('#ci', el).addEventListener('submit', (e) => { e.preventDefault(); const fd = new FormData(e.target); closeSheet(); queue('saveClinicInfo', { info: { account: a.name, area: a.area, address: fd.get('address'), contact: fd.get('contact'), phone: fd.get('phone'), notes: fd.get('notes') } }, 'details ' + a.name); });
  });
}

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act],[data-clinic]'); if (!b || b.closest('#sheet')) return;
  if (b.dataset.clinic) { ui.clinic = b.dataset.clinic; return; }
  const a = b.dataset.act, pid = b.dataset.pid, v = b.dataset.v;
  const m = today().slice(0, 7);
  const acts = {
    mprev: () => { ui.month = shiftMonth(ui.month, -1); }, mnext: () => { ui.month = shiftMonth(ui.month, 1); },
    visited: () => { location.hash = 'add?acc=' + encodeURIComponent(b.dataset.acc); return true; },
    ppOpen: () => { ui.postpone = pid; ui.pp = null; }, ppClose: () => { ui.postpone = null; },
    ppDate: () => { ui.pp.date = v; ui.pp.wd = null; }, ppWd: () => { ui.pp.wd = v; ui.pp.date = nextWeekday(today(), WD.indexOf(v)); },
    ppSlot: () => { ui.pp.slot = v; },
    ppSave: () => {
      const t = $('#ppTime'); if (t && t.value) ui.pp.slot = t.value;
      const { date, slot } = ui.pp, id = b.dataset.id; ui.postpone = null;
      if (b.dataset.kind === 'fu') queue('followupOp', { op: { type: 'postpone', fid: id, date, slot } }, 'follow-up moved');
      else { const p = data.plan.find((x) => x.ID === id); if (p && monthOf(date) !== p.MONTH) { queue('planOp', { op: { type: 'cancel', pid: id } }, p.ACCOUNT); queue('planOp', { op: { type: 'add', month: monthOf(date), account: p.ACCOUNT, area: p.AREA, date, slot, how: 'postponed' } }, p.ACCOUNT); } else queue('planOp', { op: { type: 'postpone', pid: id, date, slot } }, 'moved ' + (p ? p.ACCOUNT : '')); }
      return true;
    },
    cancel: () => { const p = data.plan.find((x) => x.ID === pid); queue('planOp', { op: { type: 'cancel', pid } }, 'cancel ' + (p ? p.ACCOUNT : '')); return true; },
    remove: () => { const p = data.plan.find((x) => x.ID === pid); queue('planOp', { op: { type: 'remove', pid } }, 'remove ' + (p ? p.ACCOUNT : '')); return true; },
    swap: () => { ui.swap = pid; window.scrollTo(0, 0); }, swapClose: () => { ui.swap = null; },
    swapTo: () => { const p = data.plan.find((x) => x.ID === ui.swap); queue('planOp', { op: { type: 'swap', pid: ui.swap, account: v, area: b.dataset.area } }, 'swap ' + (p ? p.ACCOUNT : '')); ui.swap = null; return true; },
    newAcc: () => { const swapPid = b.dataset.swap ? ui.swap : null; newAccount((n, ar) => { if (swapPid) queue('planOp', { op: { type: 'swap', pid: swapPid, account: n, area: ar } }, 'swap to ' + n); else queue('planOp', { op: { type: 'add', month: ui.month, account: n, area: ar, date: firstFree(ui.month, ar), how: 'new account' } }, 'add ' + n); ui.swap = null; }); return true; },
    addToday: () => { pickAccount('Add to today', (n, ar) => queue('planOp', { op: { type: 'add', month: m, account: n, area: ar, date: today(), how: 'added today' } }, 'add ' + n)); return true; },
    initPlan: () => { b.disabled = true; b.textContent = 'Making plan…'; api('initPlan', { id: uid(), month: b.dataset.m, perDay: PER_DAY, size: TARGET }).then(refresh).catch((err) => banner('Could not make the plan: ' + err.message)); return true; },
    pickDay: () => { ui.calDay = v; ui.postpone = null; }, calMode: () => { ui.calMode = v; },
    wprev: () => { ui.calDay = addDays(mondayOf(ui.calDay), -7); }, wnext: () => { ui.calDay = addDays(mondayOf(ui.calDay), 7); },
    cmprev: () => { ui.calDay = shiftMonth(monthOf(ui.calDay), -1) + '-01'; }, cmnext: () => { ui.calDay = shiftMonth(monthOf(ui.calDay), 1) + '-01'; },
    openClinic: () => { ui.clinic = v; }, backClinics: () => { ui.clinic = null; },
    editInfo: () => { editInfo(v); return true; }, newFu: () => { openFollowup({ account: v }); return true; },
    fuDone: () => { queue('followupOp', { op: { type: 'complete', fid: b.dataset.fid, date: today() } }, 'follow-up done'); return true; },
    fuEdit: () => { openFollowup(null, b.dataset.fid); return true; },
    fuDel: () => { if (b.dataset.sure) { queue('followupOp', { op: { type: 'delete', fid: b.dataset.fid } }, 'follow-up deleted'); return true; } b.dataset.sure = 1; b.textContent = 'Delete?'; b.classList.add('warn'); return true; },
    clearDraft: () => { try { localStorage.removeItem(LS.draft); } catch (er) {} const f = $('#visitForm'); if (f) f.remove(); },
    another: () => { ui.saved = null; if (location.hash !== '#add') { location.hash = 'add'; return true; } },
    retry: () => { outbox.forEach((j) => delete j.error); flush(); return true; }
  };
  if (acts[a]) { e.preventDefault(); if (!acts[a]()) render(); }
});
function firstFree(m, area) { const p = planFor(m).filter((x) => x.AREA === area && x.date >= today()); return p.length ? p[0].date : (isWork(today()) ? today() : nextWork(today())); }

function bindAfter(r) {
  if (r === 'clinics') { const q = $('#q'); if (q) q.addEventListener('input', () => { ui.q = q.value; const pos = q.selectionStart; render(); const q2 = $('#q'); q2.focus(); q2.setSelectionRange(pos, pos); }); }
  const pd = $('#ppDate'); if (pd) pd.addEventListener('change', () => { if (pd.value) { ui.pp.date = pd.value; ui.pp.wd = null; render(); } });
  const pt = $('#ppTime'); if (pt) pt.addEventListener('change', () => { if (pt.value) ui.pp.slot = pt.value; });
  if (r === 'add') {
    const f = $('#visitForm'); if (!f) return;
    const draft = () => save(LS.draft, Object.assign(readForm(f), { sid: f.sid.value }));
    f.addEventListener('input', draft); f.addEventListener('change', draft);
    f.querySelectorAll('[data-chips]').forEach((g) => g.addEventListener('click', (e) => {
      const c = e.target.closest('.chip'); if (!c) return; const hid = g.nextElementSibling;
      if (g.dataset.multi) c.setAttribute('aria-pressed', c.getAttribute('aria-pressed') !== 'true');
      else g.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', x === c && c.getAttribute('aria-pressed') !== 'true'));
      hid.value = [...g.querySelectorAll('.chip[aria-pressed=true]')].map((x) => x.dataset.v).join(', '); draft();
    }));
    $('#f-acc').addEventListener('change', () => { const a = accountByName($('#f-acc').value); $('#newArea').hidden = !!a || !$('#f-acc').value; if (a) { draft(); const d = load(LS.draft, {}); d.account = a.name; save(LS.draft, { account: a.name, sid: f.sid.value, date: d.date, time: d.time }); f.remove(); location.hash = 'add?acc=' + encodeURIComponent(a.name); render(); } });
    f.addEventListener('submit', (e) => { e.preventDefault(); const btn = f.querySelector('[type=submit]'); btn.disabled = true; try { submitVisit(f); } finally { if (document.body.contains(btn)) btn.disabled = false; } });
  }
  if (r === 'settings') {
    $('#cfgForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const fd = new FormData(e.target); cfg = { url: String(fd.get('url')).trim(), key: String(fd.get('key')).trim() };
      try { const j = await api('getData'); save(LS.cfg, cfg); data = j.data; data.fetched = Date.now(); save(LS.data, data); banner('Connected to your sheet ✅', true); location.hash = 'home'; render(); }
      catch (err) { banner('Could not connect: ' + err.message); cfg = load(LS.cfg, null); }
    });
  }
}

/* ---------- start ---------- */
document.querySelector('.tabs').addEventListener('click', (e) => { const a = e.target.closest('a'); if (a && a.getAttribute('href') === location.hash) { ui.saved = null; ui.clinic = null; ui.postpone = null; render(); } });
window.addEventListener('online', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
setInterval(() => { if (document.visibilityState === 'visible' && $('#sheet').hidden && !$('#visitForm')) flush(); }, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
flush();
})();
