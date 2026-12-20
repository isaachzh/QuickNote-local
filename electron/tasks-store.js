// Task HUD data layer. The desktop caller must supply an OS-encrypted storage codec.

import fs from 'fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_HISTORY = 120;

const DEFAULT_SETTINGS = {
  intervalMinutes: 60,   // hourly pop
  rolloverHour: 4,       // "today" flips at 4am, so working past midnight doesn't wipe the list
  snoozeMinutes: 15,
  autoCollapseSeconds: 60,
  opacity: 0.9,          // window-level opacity (see-through, but still readable)
  dndHours: 3,           // how long a DND press silences the hourly pop
  rulesOpen: true,       // rules pane docked beside the main column (widens the panel)
  mainOpen: true,        // the today/backlog/routines column (can be closed for rules-only)
};

// A new profile starts with empty routines and rules.
const SEED_ROUTINES = [];
const SEED_RULES = [];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// The calendar date shifted back by rolloverHour: at 2am with rollover=4 it is still "yesterday".
export function logicalDate(now, rolloverHour) {
  const d = new Date(now.getTime());
  d.setHours(d.getHours() - rolloverHour);
  return ymd(d);
}

function prevDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  return ymd(dt);
}

let idCounter = 0;
function newId(prefix) {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}`;
}

function seededState() {
  return {
    version: 1,
    routines: SEED_ROUTINES.map((title, i) => ({ id: newId('r'), title, order: i })),
    rules: SEED_RULES.map((title, i) => ({ id: newId('x'), title, order: i })),
    backlog: [],
    today: { date: '', checked: [], pulled: [], missed: [], adhoc: [] },
    history: [],
    streak: { current: 0, best: 0, lastCompleteDate: '' },
    settings: { ...DEFAULT_SETTINGS },
    windowPos: null,
    latchEdge: 'right',  // which screen edge the latch is docked to
    dndUntil: 0,         // epoch ms; while in the future the hourly pop stays quiet
    tracker: { name: 'Discipline', days: {} }, // self-named daily consistency streak
  };
}

// Fill in anything missing WITHOUT re-seeding routines (an empty routine list is a
// legitimate user choice, not a broken file).
function ensureShape(s) {
  if (!s || typeof s !== 'object') return seededState();
  if (!Array.isArray(s.routines)) s.routines = [];
  // Seed rules when migrating a file that predates the feature. Once the key
  // exists (even as an empty list) that's the user's choice — leave it alone.
  if (!Array.isArray(s.rules)) s.rules = SEED_RULES.map((title, i) => ({ id: newId('x'), title, order: i }));
  if (!Array.isArray(s.backlog)) s.backlog = [];
  if (!Array.isArray(s.history)) s.history = [];
  if (!s.today || typeof s.today !== 'object') s.today = { date: '', checked: [], pulled: [], missed: [] };
  if (!Array.isArray(s.today.checked)) s.today.checked = [];
  if (!Array.isArray(s.today.pulled)) s.today.pulled = [];
  if (!Array.isArray(s.today.missed)) s.today.missed = [];
  if (!Array.isArray(s.today.adhoc)) s.today.adhoc = []; // one-off tasks added straight to Today
  if (!s.streak || typeof s.streak !== 'object') s.streak = { current: 0, best: 0, lastCompleteDate: '' };
  s.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
  if (!['left', 'right', 'top', 'bottom'].includes(s.latchEdge)) s.latchEdge = 'right';
  if (typeof s.dndUntil !== 'number') s.dndUntil = 0;
  if (!s.tracker || typeof s.tracker !== 'object') s.tracker = { name: 'Discipline', days: {} };
  if (typeof s.tracker.name !== 'string' || !s.tracker.name) s.tracker.name = 'Discipline';
  if (!s.tracker.days || typeof s.tracker.days !== 'object') s.tracker.days = {};
  if (typeof s.version !== 'number') s.version = 1;
  return s;
}

// Write encrypted bytes to an exclusive local temp file, sync, then rename.
export function save(filePath, state, codec) {
  if (!codec || typeof codec.encode !== 'function') throw new Error('Encrypted task storage required');
  const tmp = path.join(path.dirname(filePath), `.${randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, codec.encode(state));
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(tmp, filePath);
    return true;
  } catch (e) {
    console.error('Encrypted task save failed.');
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* best effort */ } }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ }
    return false;
  }
}

// Roll the day over if the logical date changed. Returns true if anything changed.
// Scores the finished day into history + streak, and flags missed routines.
export function applyRollover(state, now = new Date()) {
  const today = logicalDate(now, state.settings.rolloverHour);
  if (state.today.date === today) return false;
  // The day may only ever ADVANCE. A backwards clock or a westward timezone jump would
  // otherwise reset today's ticks and write a bogus history entry. 'YYYY-MM-DD' sorts
  // lexicographically, so a plain string compare is correct here.
  if (state.today.date && today < state.today.date) return false;

  let missed = [];
  let stillPulled = [];
  let carriedAdhoc = [];

  if (state.today.date) {
    const checked = new Set(state.today.checked);
    const routineIds = state.routines.map((r) => r.id);
    const adhoc = state.today.adhoc || [];
    const ids = [...routineIds, ...state.today.pulled, ...adhoc.map((a) => a.id)];
    const total = ids.length;
    const done = ids.filter((id) => checked.has(id)).length;

    state.history.push({ date: state.today.date, done, total });
    if (state.history.length > MAX_HISTORY) {
      state.history = state.history.slice(-MAX_HISTORY);
    }

    // A day counts only if EVERYTHING on it was ticked. An empty day never counts.
    if (total > 0 && done === total) {
      state.streak.current = state.streak.lastCompleteDate === prevDate(state.today.date)
        ? state.streak.current + 1
        : 1;
      state.streak.lastCompleteDate = state.today.date;
      if (state.streak.current > state.streak.best) state.streak.best = state.streak.current;
    } else {
      state.streak.current = 0;
    }

    // Missed = routines left unticked. Stored as ids (a flag on today's routine row),
    // NOT as duplicate entries — otherwise the same title would appear twice.
    missed = routineIds.filter((id) => !checked.has(id));
    // A pulled backlog item that wasn't finished carries into the new day.
    stillPulled = state.today.pulled.filter((id) => {
      const b = state.backlog.find((x) => x.id === id);
      return b && !b.done;
    });
    // Unfinished one-off "today" tasks carry into the new day — you still need to do them.
    carriedAdhoc = adhoc.filter((a) => !checked.has(a.id));
  }

  state.today = { date: today, checked: [], pulled: stillPulled, missed, adhoc: carriedAdhoc };
  return true;
}

// Load + roll over. Writes back only when the rollover (or first-run seed) changed something.
export function load(filePath, now = new Date(), codec) {
  if (!codec || typeof codec.decode !== 'function') throw new Error('Encrypted task storage required');
  let state;
  let dirty = false;

  if (!fs.existsSync(filePath)) {
    state = seededState();
    dirty = true;
  } else {
    try {
      const raw = codec.decode(fs.readFileSync(filePath));
      // Seeding rules mints new ids. If we don't persist them immediately, every
      // load would generate DIFFERENT ids and the UI's ids would never match the
      // store's — delete/rename would silently no-op.
      const seededRules = !Array.isArray(raw.rules);
      state = ensureShape(raw);
      if (seededRules) dirty = true;
    } catch (e) {
      // Keep the encrypted file intact; never silently replace unreadable data.
      throw new Error('Task backup could not be decrypted');
    }
  }

  if (applyRollover(state, now)) dirty = true;
  if (dirty && !save(filePath, state, codec)) throw new Error('Could not save encrypted tasks');
  return state;
}

// ── mutations (each returns the mutated state; caller persists) ──────────────

export function toggle(state, id) {
  const i = state.today.checked.indexOf(id);
  if (i === -1) state.today.checked.push(id);
  else state.today.checked.splice(i, 1);

  // Ticking a pulled backlog item retires it from the pool.
  const b = state.backlog.find((x) => x.id === id);
  if (b) {
    b.done = i === -1;
    b.doneAt = i === -1 ? new Date().toISOString() : null;
  }
  return state;
}

// order = one past the current MAX, not the array length. After a delete the length no
// longer equals max+1, so length-based ordering collides and the new item lands mid-list.
const nextOrder = (arr) => arr.reduce((m, x) => Math.max(m, x.order ?? 0), -1) + 1;

export function addRoutine(state, title) {
  const t = String(title || '').trim();
  if (!t) return state;
  state.routines.push({ id: newId('r'), title: t, order: nextOrder(state.routines) });
  return state;
}

export function removeRoutine(state, id) {
  state.routines = state.routines.filter((r) => r.id !== id);
  state.today.checked = state.today.checked.filter((x) => x !== id);
  state.today.missed = state.today.missed.filter((x) => x !== id);
  return state;
}

export function renameItem(state, id, title) {
  const t = String(title || '').trim();
  if (!t) return state;
  const r = state.routines.find((x) => x.id === id)
    || state.backlog.find((x) => x.id === id)
    || state.rules.find((x) => x.id === id)
    || (state.today.adhoc || []).find((x) => x.id === id);
  if (r) r.title = t;
  return state;
}

// ── Rules: things to re-read, not things to tick off ─────────────────────────

export function addRule(state, title) {
  const t = String(title || '').trim();
  if (!t) return state;
  state.rules.push({ id: newId('x'), title: t, order: nextOrder(state.rules) });
  return state;
}

export function removeRule(state, id) {
  state.rules = state.rules.filter((r) => r.id !== id);
  return state;
}

export function reorderRules(state, ids) {
  const byId = new Map(state.rules.map((r) => [r.id, r]));
  const next = [];
  ids.forEach((id) => { if (byId.has(id)) { next.push(byId.get(id)); byId.delete(id); } });
  byId.forEach((r) => next.push(r));
  state.rules = next.map((r, i) => ({ ...r, order: i }));
  return state;
}

// One rule surfaced per day — same rule all day, rotates tomorrow.
export function ruleOfDay(state) {
  if (!state.rules.length) return null;
  const [y, m, d] = (state.today.date || '1970-01-01').split('-').map(Number);
  const days = Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
  const i = ((days % state.rules.length) + state.rules.length) % state.rules.length;
  return state.rules[i];
}

export function reorderRoutines(state, ids) {
  const byId = new Map(state.routines.map((r) => [r.id, r]));
  const next = [];
  ids.forEach((id) => { if (byId.has(id)) { next.push(byId.get(id)); byId.delete(id); } });
  byId.forEach((r) => next.push(r)); // anything not listed keeps its place at the end
  state.routines = next.map((r, i) => ({ ...r, order: i }));
  return state;
}

export function addBacklog(state, title) {
  const t = String(title || '').trim();
  if (!t) return state;
  state.backlog.push({ id: newId('b'), title: t, createdAt: new Date().toISOString(), done: false, doneAt: null });
  return state;
}

export function removeBacklog(state, id) {
  state.backlog = state.backlog.filter((b) => b.id !== id);
  state.today.pulled = state.today.pulled.filter((x) => x !== id);
  state.today.checked = state.today.checked.filter((x) => x !== id);
  return state;
}

export function reorderBacklog(state, ids) {
  const byId = new Map(state.backlog.map((b) => [b.id, b]));
  const next = [];
  ids.forEach((id) => { if (byId.has(id)) { next.push(byId.get(id)); byId.delete(id); } });
  byId.forEach((b) => next.push(b)); // completed/hidden items keep their tail position
  state.backlog = next;
  return state;
}

// Backlog items are manually pulled to Today.
export function pullToToday(state, id) {
  const b = state.backlog.find((x) => x.id === id);
  if (b && !b.done && !state.today.pulled.includes(id)) state.today.pulled.push(id);
  return state;
}

export function unpull(state, id) {
  state.today.pulled = state.today.pulled.filter((x) => x !== id);
  state.today.checked = state.today.checked.filter((x) => x !== id);
  return state;
}

// One-off tasks added straight to Today (not a routine, not a backlog goal). Unfinished
// ones carry to the next day; finished ones are scored then dropped at rollover.
export function addAdhoc(state, title) {
  const t = String(title || '').trim();
  if (!t) return state;
  if (!Array.isArray(state.today.adhoc)) state.today.adhoc = [];
  state.today.adhoc.push({ id: newId('a'), title: t });
  return state;
}

export function removeAdhoc(state, id) {
  state.today.adhoc = (state.today.adhoc || []).filter((a) => a.id !== id);
  state.today.checked = state.today.checked.filter((x) => x !== id);
  return state;
}

export function updateSettings(state, partial) {
  state.settings = { ...state.settings, ...(partial || {}) };
  return state;
}

export function setWindowPos(state, pos) {
  state.windowPos = pos;
  return state;
}

export function setLatchEdge(state, edge) {
  if (['left', 'right', 'top', 'bottom'].includes(edge)) state.latchEdge = edge;
  return state;
}

// Toggle Do-Not-Disturb. On => silence the hourly pop for settings.dndHours.
// Off => clear immediately. Manual Alt+W always still works.
export function toggleDnd(state, now = Date.now()) {
  state.dndUntil = isDndActive(state, now) ? 0 : now + (state.settings.dndHours || 3) * 3600000;
  return state;
}

export function isDndActive(state, now = Date.now()) {
  return typeof state.dndUntil === 'number' && state.dndUntil > now;
}

// ── Consistency tracker: a self-named daily "was I disciplined?" streak ───────
// Current streak = consecutive marked days ending at TODAY or YESTERDAY. If neither
// is marked the streak is broken (0). Miss a day and it resets — that's the point.
function trackerStreak(daysSet, now) {
  const todayStr = ymd(now);
  const yStr = prevDate(todayStr);
  let anchor = daysSet.has(todayStr) ? todayStr : (daysSet.has(yStr) ? yStr : null);
  if (!anchor) return 0;
  let streak = 0;
  let d = anchor;
  while (daysSet.has(d)) { streak += 1; d = prevDate(d); }
  return streak;
}

// Longest consecutive run ever recorded.
function trackerBest(daysSet) {
  const sorted = [...daysSet].sort();
  let best = 0, run = 0, prev = null;
  for (const d of sorted) {
    run = (prev && prevDate(d) === prev) ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  }
  return best;
}

export function setTrackerName(state, name) {
  if (!state.tracker) state.tracker = { name: 'Discipline', days: {} };
  const n = String(name || '').trim().slice(0, 40);
  if (n) state.tracker.name = n;
  return state;
}

// Toggle one day's consistency. The UI passes the exact 'YYYY-MM-DD' from the grid so
// there's no client/server timezone drift.
export function toggleTrackerDay(state, date) {
  if (!state.tracker) state.tracker = { name: 'Discipline', days: {} };
  if (!state.tracker.days) state.tracker.days = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return state;
  if (state.tracker.days[date]) delete state.tracker.days[date];
  else state.tracker.days[date] = true;
  return state;
}

// Everything the tracker UI needs: name, current + best streak, this-month count, and a
// 35-day grid (5 weeks, oldest first) with today/yesterday flagged.
export function trackerView(state, now = new Date()) {
  const t = state.tracker || { name: 'Discipline', days: {} };
  const daysSet = new Set(Object.keys(t.days || {}).filter((k) => t.days[k]));
  const todayStr = ymd(now);
  const yStr = prevDate(todayStr);

  const monthPrefix = todayStr.slice(0, 7);
  let thisMonth = 0;
  daysSet.forEach((date) => { if (date.startsWith(monthPrefix)) thisMonth += 1; });

  return {
    name: t.name || 'Discipline',
    current: trackerStreak(daysSet, now),
    best: trackerBest(daysSet),
    total: daysSet.size,
    thisMonth,
    today: todayStr,
    yesterday: yStr,
    yesterdayOn: daysSet.has(yStr),
    todayOn: daysSet.has(todayStr),
    days: [...daysSet], // all consistent dates — the HUD renders any month (calendar + prev/next) from these
  };
}

// ── Morning nudge: remind once/day if yesterday isn't marked yet ──────────────
// Only nudges once the tracker is actually in use, after the given hour, and never
// twice on the same day. If yesterday is already marked there's nothing to remind.
export function nudgeDue(state, now, hour) {
  const t = state.tracker;
  if (!t || !t.days || Object.keys(t.days).length === 0) return false;
  if (now.getHours() < hour) return false;
  const todayStr = ymd(now);
  if (t.lastNudge === todayStr) return false;
  return !t.days[prevDate(todayStr)];
}

export function markNudged(state, now) {
  if (state.tracker) state.tracker.lastNudge = ymd(now);
  return state;
}

// What the UI renders: today's rows + progress + streak.
export function view(state, now = new Date()) {
  const checked = new Set(state.today.checked);
  const missed = new Set(state.today.missed);

  const routines = [...state.routines]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((r) => ({ id: r.id, title: r.title, kind: 'routine', done: checked.has(r.id), missed: missed.has(r.id) }));

  const pulled = state.today.pulled
    .map((id) => state.backlog.find((b) => b.id === id))
    .filter(Boolean)
    .map((b) => ({ id: b.id, title: b.title, kind: 'backlog', done: checked.has(b.id), missed: false }));

  const adhoc = (state.today.adhoc || [])
    .map((a) => ({ id: a.id, title: a.title, kind: 'adhoc', done: checked.has(a.id), missed: false }));

  const items = [...adhoc, ...routines, ...pulled];
  const done = items.filter((i) => i.done).length;

  return {
    date: state.today.date,
    items,
    done,
    total: items.length,
    backlog: state.backlog.filter((b) => !b.done).map((b) => ({
      id: b.id, title: b.title, pulled: state.today.pulled.includes(b.id),
    })),
    routines: routines.map((r) => ({ id: r.id, title: r.title })),
    rules: [...state.rules].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((r) => ({ id: r.id, title: r.title })),
    ruleOfDay: ruleOfDay(state),
    streak: state.streak,
    history: state.history.slice(-7),
    settings: state.settings,
    latchEdge: state.latchEdge,
    dndUntil: state.dndUntil || 0,
    tracker: trackerView(state, now),
  };
}
