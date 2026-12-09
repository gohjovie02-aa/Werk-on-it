/**
 * Sales visit app backend (Google Apps Script, bound to the spreadsheet).
 * Deploy: Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone.
 * Run setup() once first. It adds the app tabs and columns Q-S, and prints the access key.
 * Never edits or deletes existing visit rows. New visits are inserted under the clinic's rows.
 */
var LOG_SHEET = 'AREAS (NEW)';
var TZ = 'Asia/Kuala_Lumpur';
var COLS = 19; // A..S
var TABS = {
  APP_PLAN: ['MONTH', 'ORDER', 'ACCOUNT', 'AREA', 'PLANNED DATE', 'TIME SLOT', 'STATUS', 'ADDED HOW', 'NOTE', 'UPDATED', 'ID'],
  APP_FOLLOWUPS: ['ID', 'ACCOUNT', 'DATE', 'REPEAT', 'WEEKDAY', 'TIME SLOT', 'TIME', 'REASON', 'PRIORITY', 'REMARKS', 'STATUS', 'LAST DONE', 'CREATED', 'UPDATED'],
  CLINIC_INFO: ['ACCOUNT', 'AREA', 'ADDRESS', 'CONTACT', 'PHONE', 'NOTES', 'UPDATED'],
  APP_LOG: ['SUBMISSION ID', 'TIME', 'ACTION', 'ACCOUNT', 'ROW', 'DETAIL']
};
var DITTO = ['"', '“', '”', "''"];

/* ---------- setup ---------- */
function setup() {
  var ss = SpreadsheetApp.getActive();
  var log = ss.getSheetByName(LOG_SHEET);
  if (!log) throw new Error('Tab "' + LOG_SHEET + '" not found');
  if (log.getMaxColumns() < COLS) log.insertColumnsAfter(log.getMaxColumns(), COLS - log.getMaxColumns());
  var hdr = log.getRange(1, 17, 1, 3);
  var cur = hdr.getValues()[0];
  if (!cur[0] && !cur[1] && !cur[2]) {
    hdr.setValues([['VISIT TIME', 'CONTACT NAME', 'NOTES']]);
    log.getRange(1, 16).copyTo(hdr, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name, ss.getSheets().length); // at the end
      sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  });
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('APP_KEY');
  if (!key) { key = Utilities.getUuid().replace(/-/g, '').slice(0, 20); props.setProperty('APP_KEY', key); }
  Logger.log('Access key for the app: ' + key);
  return key;
}

/* ---------- web entry ---------- */
function doGet() { return json_({ ok: true, app: 'sales-visit', time: new Date().toISOString() }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Bad request' }); }
  var key = PropertiesService.getScriptProperties().getProperty('APP_KEY');
  if (!key || req.key !== key) return json_({ ok: false, error: 'Wrong access key' });
  try {
    var fn = ACTIONS[req.action];
    if (!fn) return json_({ ok: false, error: 'Unknown action' });
    return json_(fn(req));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

var ACTIONS = {
  getData: function (req) { return { ok: true, data: readAll_(req.month) }; },
  addVisit: function (req) { return withLock_(req, addVisit_); },
  initPlan: function (req) { return withLock_(req, initPlan_); },
  planOp: function (req) { return withLock_(req, planOp_); },
  followupOp: function (req) { return withLock_(req, followupOp_); },
  saveClinicInfo: function (req) { return withLock_(req, saveClinicInfo_); }
};

/* ---------- helpers ---------- */
function sheet_(n) { return SpreadsheetApp.getActive().getSheetByName(n); }
function norm_(s) { return String(s || '').replace(/\s+/g, ' ').trim().toUpperCase(); }
function ymd_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }
function parseYmd_(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2], 12); }
function now_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm:ss"); }

function withLock_(req, fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    if (req.id) {
      var done = findLog_(req.id);
      if (done) return { ok: true, duplicate: true, row: done.row };
    }
    var res = fn(req);
    if (req.id) sheet_('APP_LOG').appendRow([req.id, now_(), req.action, res.account || '', res.row || '', res.detail || '']);
    SpreadsheetApp.flush();
    res.ok = true;
    return res;
  } finally { lock.releaseLock(); }
}

function findLog_(id) {
  var sh = sheet_('APP_LOG');
  if (sh.getLastRow() < 2) return null;
  var f = sh.getRange(2, 1, sh.getLastRow() - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!f) return null;
  return { row: sh.getRange(f.getRow(), 5).getValue() };
}

/* Reads the visit log into clean records. Each record keeps its sheet row. */
function readLog_() {
  var sh = sheet_(LOG_SHEET);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(2, 1, last - 1, COLS).getValues();
  var out = [], area = '', clinic = '';
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (String(r[0]).trim()) area = String(r[0]).trim();
    var name = String(r[4]).trim();
    if (DITTO.indexOf(name) >= 0) name = clinic; else if (name) clinic = name;
    if (!name) continue;
    var d = r[1] instanceof Date ? ymd_(r[1]) : '';
    out.push({
      row: i + 2, area: area, account: name, date: d, pipeline: String(r[2]), no: r[3],
      grade: String(r[5]), existing: String(r[6]), purpose: String(r[7]), p1: String(r[8]), e1: String(r[9]),
      people: String(r[10]), p2: String(r[11]), e2: String(r[12]), remarks: String(r[13]), next: String(r[14]),
      nextDate: String(r[15]), time: r[16] instanceof Date ? Utilities.formatDate(r[16], TZ, 'HH:mm') : String(r[16]),
      contact: String(r[17]), notes: String(r[18]), rawDate: r[1] && !(r[1] instanceof Date) ? String(r[1]) : ''
    });
  }
  return out;
}

function readTab_(name) {
  var sh = sheet_(name);
  if (!sh || sh.getLastRow() < 2) return [];
  var h = TABS[name];
  return sh.getRange(2, 1, sh.getLastRow() - 1, h.length).getValues().map(function (r, i) {
    var o = { _row: i + 2 };
    h.forEach(function (k, j) { o[k] = r[j] instanceof Date ? ymd_(r[j]) : r[j]; });
    return o;
  });
}

function readAll_() {
  var sh = sheet_(LOG_SHEET);
  var dv = {};
  var row2 = sh.getRange(2, 1, 1, 16).getDataValidations()[0];
  ['grade', 'existing', 'purpose', 'p1', 'e1', 'people', 'p2', 'e2', 'remarks', 'next', 'nextDate'].forEach(function (k, j) {
    var rule = row2[5 + j];
    dv[k] = rule && rule.getCriteriaType() == SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST ? rule.getCriteriaValues()[0] : [];
  });
  return {
    visits: readLog_(), plan: readTab_('APP_PLAN'), followups: readTab_('APP_FOLLOWUPS'),
    clinicInfo: readTab_('CLINIC_INFO'), options: dv, serverTime: now_()
  };
}

/* ---------- visits ---------- */
function addVisit_(req) {
  var v = req.visit;
  if (!v || !v.account || !v.date) throw new Error('Clinic and date are required');
  var sh = sheet_(LOG_SHEET);
  var recs = readLog_();
  var key = norm_(v.account), after = 0, areaRow = 0, area = v.area || '';
  recs.forEach(function (r) {
    if (norm_(r.account) === key) after = r.row;
    if (area && norm_(r.area) === norm_(area)) areaRow = r.row;
  });
  var isNew = !after;
  if (isNew) {
    if (!areaRow) throw new Error('Choose an existing area for a new clinic');
    after = areaRow; // end of that area's rows
  }
  sh.insertRowAfter(after);
  var row = after + 1;
  // keep the NO. formula pattern from the row above, if it has one
  var dSrc = sh.getRange(after, 4);
  if (dSrc.getFormula()) dSrc.copyTo(sh.getRange(row, 4), SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
  var d = parseYmd_(v.date);
  var vals = [['', d, v.pipeline || '']];
  sh.getRange(row, 1, 1, 3).setValues(vals);
  sh.getRange(row, 5, 1, 15).setValues([[v.account, v.grade || '', v.existing || '', v.purpose || '', v.p1 || '', v.e1 || '',
    v.people || '', v.p2 || '', v.e2 || '', v.remarks || '', v.next || '', v.nextDate || '', v.time || '', v.contact || '', v.notes || '']]);
  sh.getRange(row, 2).setNumberFormat('d"/"m"/"yy');
  return { row: row, account: v.account, detail: (isNew ? 'new clinic ' : '') + v.date };
}

/* ---------- plan ---------- */
function workdays_(month) {
  var p = month.split('-'), y = +p[0], m = +p[1] - 1, out = [];
  for (var d = new Date(y, m, 1, 12); d.getMonth() === m; d.setDate(d.getDate() + 1)) {
    var w = d.getDay(); if (w > 0 && w < 6) out.push(ymd_(d));
  }
  return out;
}

function accountsInOrder_(recs) {
  var seen = {}, out = [];
  recs.forEach(function (r) { var k = norm_(r.account); if (!seen[k]) { seen[k] = 1; out.push({ account: r.account, area: r.area }); } });
  return out;
}

/* Spreads accounts over working days, about perDay a day, keeping each day in one area
   and filling up with the next area in sheet order when an area runs out. */
function assignDays_(items, days, perDay) {
  var di = 0, n = 0, curArea = null;
  items.forEach(function (it) {
    if (n >= perDay || (curArea !== null && it.area !== curArea && n >= perDay - 1)) { di++; n = 0; }
    if (di >= days.length) di = days.length - 1;
    it.date = days[di]; curArea = it.area; n++;
  });
}

function initPlan_(req) {
  var month = req.month, sh = sheet_('APP_PLAN');
  var existing = readTab_('APP_PLAN').filter(function (p) { return p.MONTH === month && p['ADDED HOW'] === 'auto'; });
  if (existing.length) return { detail: 'exists', account: '' };
  var recs = readLog_(), order = accountsInOrder_(recs);
  var p = month.split('-'), prev = Utilities.formatDate(new Date(+p[0], +p[1] - 2, 15), TZ, 'yyyy-MM');
  var prevPlan = readTab_('APP_PLAN').filter(function (r) { return r.MONTH === prev && r.STATUS !== 'removed'; });
  var pick;
  if (prevPlan.length) {
    var keep = {}; prevPlan.forEach(function (r) { keep[norm_(r.ACCOUNT)] = r.AREA; });
    pick = order.filter(function (a) { return keep[norm_(a.account)] !== undefined; });
    prevPlan.forEach(function (r) { if (!pick.some(function (a) { return norm_(a.account) === norm_(r.ACCOUNT); })) pick.push({ account: r.ACCOUNT, area: r.AREA }); });
  } else pick = order.slice(0, req.size || 90);
  assignDays_(pick, workdays_(month), req.perDay || 5);
  var rows = pick.map(function (a, i) { return [month, i + 1, a.account, a.area, parseYmd_(a.date), '', 'planned', 'auto', '', now_(), Utilities.getUuid()]; });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  return { detail: 'created ' + rows.length, account: '' };
}

/* op: postpone {pid,date,slot} | cancel {pid} | remove {pid} | swap {pid, account, area}
       add {month, account, area, date, how} | restore {pid} */
function planOp_(req) {
  var sh = sheet_('APP_PLAN'), plan = readTab_('APP_PLAN');
  var find = function (pid) { var r = plan.filter(function (p) { return p.ID === pid; })[0]; if (!r) throw new Error('Plan item not found'); return r; };
  var set = function (r, col, val) { sh.getRange(r._row, TABS.APP_PLAN.indexOf(col) + 1).setValue(val); };
  var touch = function (r) { set(r, 'UPDATED', now_()); };
  var o = req.op;
  if (o.type === 'postpone') { var r = find(o.pid); set(r, 'PLANNED DATE', parseYmd_(o.date)); set(r, 'TIME SLOT', o.slot || ''); set(r, 'STATUS', 'postponed'); touch(r); return { account: r.ACCOUNT, detail: 'postpone ' + o.date }; }
  if (o.type === 'cancel' || o.type === 'remove' || o.type === 'restore') { var r2 = find(o.pid); set(r2, 'STATUS', o.type === 'cancel' ? 'cancelled' : o.type === 'remove' ? 'removed' : 'planned'); touch(r2); return { account: r2.ACCOUNT, detail: o.type }; }
  if (o.type === 'swap') {
    var r3 = find(o.pid); set(r3, 'STATUS', 'removed'); touch(r3);
    sh.appendRow([r3.MONTH, r3.ORDER, o.account, o.area || '', r3['PLANNED DATE'] ? parseYmd_(r3['PLANNED DATE']) : '', r3['TIME SLOT'], 'planned', 'swap', 'replaces ' + r3.ACCOUNT, now_(), Utilities.getUuid()]);
    return { account: o.account, detail: 'swap for ' + r3.ACCOUNT };
  }
  if (o.type === 'add') {
    var max = 0; plan.forEach(function (p) { if (p.MONTH === o.month && +p.ORDER > max) max = +p.ORDER; });
    sh.appendRow([o.month, max + 1, o.account, o.area || '', parseYmd_(o.date), o.slot || '', 'planned', o.how || 'added', '', now_(), Utilities.getUuid()]);
    return { account: o.account, detail: 'add ' + o.date };
  }
  throw new Error('Unknown plan change');
}

/* ---------- follow-ups ---------- */
function followupOp_(req) {
  var sh = sheet_('APP_FOLLOWUPS'), H = TABS.APP_FOLLOWUPS, o = req.op, f = o.f || {};
  if (o.type === 'create') {
    sh.appendRow([Utilities.getUuid(), f.account, f.date ? parseYmd_(f.date) : '', f.repeat || 'none', f.weekday || '', f.slot || '', f.time || '',
      f.reason || '', f.priority || 'Medium', f.remarks || '', 'open', '', now_(), now_()]);
    return { account: f.account, detail: 'follow-up' };
  }
  var all = readTab_('APP_FOLLOWUPS'), r = all.filter(function (x) { return x.ID === o.fid; })[0];
  if (!r) throw new Error('Follow-up not found');
  var set = function (col, val) { sh.getRange(r._row, H.indexOf(col) + 1).setValue(val); };
  if (o.type === 'edit') {
    ['ACCOUNT:account', 'DATE:date', 'REPEAT:repeat', 'WEEKDAY:weekday', 'TIME SLOT:slot', 'TIME:time', 'REASON:reason', 'PRIORITY:priority', 'REMARKS:remarks'].forEach(function (m) {
      var p = m.split(':'); if (f[p[1]] !== undefined) set(p[0], p[0] === 'DATE' && f.date ? parseYmd_(f.date) : f[p[1]]);
    });
  } else if (o.type === 'complete') {
    if (r.REPEAT === 'weekly') set('LAST DONE', parseYmd_(o.date)); else set('STATUS', 'done');
  } else if (o.type === 'postpone') { set('DATE', parseYmd_(o.date)); if (o.slot) set('TIME SLOT', o.slot); }
  else if (o.type === 'delete') set('STATUS', 'deleted');
  else throw new Error('Unknown follow-up change');
  set('UPDATED', now_());
  return { account: r.ACCOUNT, detail: 'follow-up ' + o.type };
}

/* ---------- clinic details ---------- */
function saveClinicInfo_(req) {
  var c = req.info, sh = sheet_('CLINIC_INFO');
  var all = readTab_('CLINIC_INFO'), r = all.filter(function (x) { return norm_(x.ACCOUNT) === norm_(c.account); })[0];
  var row = [c.account, c.area || '', c.address || '', c.contact || '', c.phone || '', c.notes || '', now_()];
  if (r) sh.getRange(r._row, 1, 1, row.length).setValues([row]); else sh.appendRow(row);
  return { account: c.account, detail: 'clinic info' };
}
