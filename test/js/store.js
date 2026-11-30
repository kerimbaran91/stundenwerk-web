// Speicher im Browser (IndexedDB). Alle Daten liegen nur auf dem Gerät – Sicherung über Dropbox / Dateien.
import { Months, Calc, TimeMath, normalizeExportConfig, defaultExportConfig, ymd, epochDay, daysInMonth, emptyPayments, normalizePayments, ymKey, Payments, todayDay } from './core.js';
import { NS } from './config.js';

// Test-Version (…/test/) hat einen eigenen Speicher und berührt die echten Daten nie
const DB_NAME = NS;
const STORE = 'kv';
let dbPromise = null;
const EMERGENCY_KEY = NS + '-notkopie';

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => {
        const d = req.result;
        // Verbindung wurde vom iPhone geschlossen -> beim nächsten Zugriff neu öffnen
        d.onclose = () => { if (dbPromise) dbPromise = null; };
        d.onversionchange = () => { d.close(); dbPromise = null; };
        resolve(d);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
      req.onblocked = () => { dbPromise = null; reject(new Error('Speicher blockiert')); };
    });
  }
  return dbPromise;
}

/** Führt einen Speicherzugriff aus; schlägt er fehl, wird die Verbindung neu geöffnet und einmal wiederholt. */
async function withDb(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        try { fn(d, resolve, reject); } catch (e) { reject(e); }
      });
    } catch (e) {
      try { (await dbPromise)?.close(); } catch {}
      dbPromise = null;
      if (attempt >= 1) throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

export function kvGet(key) {
  return withDb((d, resolve, reject) => {
    const r = d.transaction(STORE).objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export function kvSet(key, value) {
  return withDb((d, resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen'));
  });
}

// ---- Notkopie: zweiter, unabhängiger Speicher für den Fall, dass der Hauptspeicher ausfällt
function writeEmergency(payload) {
  try {
    localStorage.setItem(EMERGENCY_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
function readEmergency() {
  try {
    const o = JSON.parse(localStorage.getItem(EMERGENCY_KEY) || 'null');
    return o && o.data && o.settings ? o : null;
  } catch {
    return null;
  }
}
function clearEmergency() {
  try { localStorage.removeItem(EMERGENCY_KEY); } catch {}
}

/** Speicherfehler melden (zeigt die App als roten Hinweis an). */
const errorListeners = new Set();
export function onSaveError(fn) { errorListeners.add(fn); }
export let saveProblem = null; // null | 'emergency' (Notkopie angelegt) | 'lost' (gar kein Speicher)

export function defaultSettings() {
  return {
    rosterNames: '',
    decimalHours: true,
    newestFirst: true,
    theme: 'SYSTEM',
    monthColumns: 1,
    backupReminderDays: 14,
    lastFileBackupAt: 0,
    lastChangeAt: 0,
  };
}

export function defaultProfile() {
  return {
    id: 1, name: 'Standard', hourlyRate: 0, targetMinutes: 0, defaultStart: 8 * 60, defaultEnd: 16 * 60,
    defaultBreak: 0, defaultActivity: '', defaultAllowance: 0, workDays: 0b0011111,
  };
}

/** Der ganze App-Zustand im Speicher. */
export const state = {
  loaded: false,
  profiles: [],
  months: [],
  entries: [],
  exportConfig: defaultExportConfig(),
  settings: defaultSettings(),
  /** Zahlungen – eigener Speicherplatz (Schlüssel "payments"), die übrigen Daten bleiben unverändert */
  payments: emptyPayments(),
};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }

export async function load() {
  let data, settings, payments;
  const em = readEmergency();
  try {
    data = await kvGet('data');
    settings = await kvGet('settings');
    payments = await kvGet('payments');
  } catch (e) {
    // Hauptspeicher geht gar nicht – mit der Notkopie weiterarbeiten (falls vorhanden)
    if (!em) throw e;
    applyLoaded(em.data, em.settings, em.payments);
    saveProblem = 'emergency';
    return;
  }
  // Gibt es eine neuere Notkopie (Hauptspeicher war ausgefallen)? Dann diese nehmen und zurückschreiben.
  if (em && (em.settings.lastChangeAt || 0) >= (settings?.lastChangeAt || 0)) {
    data = em.data;
    settings = em.settings;
    if (em.payments) payments = em.payments;
    try {
      await kvSet('data', data);
      await kvSet('settings', settings);
      if (em.payments) await kvSet('payments', em.payments);
      clearEmergency();
    } catch {}
  } else if (em) clearEmergency();
  applyLoaded(data, settings, payments);
  // Bittet iOS/Browser, die Daten nicht automatisch zu löschen
  try { await navigator.storage?.persist?.(); } catch {}
}

function applyLoaded(data, settings, payments) {
  state.payments = normalizePayments(payments);
  if (data) {
    state.profiles = data.profiles || [];
    state.months = data.months || [];
    state.entries = data.entries || [];
    state.exportConfig = normalizeExportConfig(data.exportConfig);
  }
  state.settings = Object.assign(defaultSettings(), settings || {});
  if (!state.profiles.length) state.profiles = [defaultProfile()];
  state.loaded = true;
}

/** Speichert Daten. dataChanged=false bei reinen Anzeige-Einstellungen (kein neues Backup nötig). */
export async function save(dataChanged = true) {
  if (dataChanged) {
    state.settings.lastChangeAt = Date.now();
    if (!state.settings.firstChangeAt) state.settings.firstChangeAt = Date.now();
  }
  const data = { profiles: state.profiles, months: state.months, entries: state.entries, exportConfig: state.exportConfig };
  try {
    await kvSet('data', data);
    await kvSet('settings', state.settings);
    await kvSet('payments', state.payments);
    if (saveProblem === 'emergency') clearEmergency();
    saveProblem = null;
  } catch (e) {
    // Hauptspeicher ausgefallen (bekanntes iPhone-Problem): Notkopie anlegen, Dropbox sichert trotzdem
    saveProblem = writeEmergency({ data, settings: state.settings, payments: state.payments, at: Date.now() }) ? 'emergency' : 'lost';
    for (const fn of errorListeners) fn(saveProblem);
  }
  for (const fn of listeners) fn(dataChanged);
}

export async function saveSettings(patch, dataChanged = false) {
  Object.assign(state.settings, patch);
  await save(dataChanged);
}

// ------------------------------------------------------------------ Abfragen

export const Q = {
  profile() {
    return state.profiles[0];
  },
  profileOf(month) {
    return state.profiles.find((p) => p.id === month?.profileId) || state.profiles[0] || null;
  },
  month(id) {
    return state.months.find((m) => m.id === id) || null;
  },
  entriesOf(monthId) {
    return state.entries.filter((e) => e.monthId === monthId);
  },
  years(newestFirst) {
    const ys = [...new Set(state.months.map((m) => m.year))].sort((a, b) => a - b);
    return newestFirst ? ys.reverse() : ys;
  },
  monthsOf(year, newestFirst) {
    const ms = state.months.filter((m) => m.year === year).sort((a, b) => Months.key(a) - Months.key(b) || a.id - b.id);
    return newestFirst ? ms.reverse() : ms;
  },
  latestMonth() {
    return [...state.months].sort((a, b) => Months.key(b) - Months.key(a))[0] || null;
  },
  /** Häufigste Werte für Vorschläge, z. B. Tätigkeit */
  suggestions(field, limit = 6) {
    const count = new Map();
    for (const e of state.entries) {
      const v = (e[field] || '').trim();
      if (v) count.set(v, (count.get(v) || 0) + 1);
    }
    return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map((x) => x[0]);
  },
};

function nextId(list) {
  return list.reduce((a, x) => Math.max(a, x.id), 0) + 1;
}

// ------------------------------------------------------------------ Ändern

export async function saveMonth(m) {
  if (!m.id) {
    m.id = nextId(state.months);
    state.months.push(m);
  } else {
    const i = state.months.findIndex((x) => x.id === m.id);
    if (i >= 0) state.months[i] = m;
    else state.months.push(m);
  }
  await save();
  return m;
}

export async function deleteMonth(id) {
  state.months = state.months.filter((m) => m.id !== id);
  state.entries = state.entries.filter((e) => e.monthId !== id);
  await save();
}

export async function saveEntry(e) {
  if (!e.id) {
    e.id = nextId(state.entries);
    state.entries.push(e);
  } else {
    const i = state.entries.findIndex((x) => x.id === e.id);
    if (i >= 0) state.entries[i] = e;
    else state.entries.push(e); // wurde inzwischen gelöscht -> wieder anlegen statt verlieren
  }
  await save();
  return e;
}

export async function deleteEntry(id) {
  state.entries = state.entries.filter((e) => e.id !== id);
  await save();
}

export async function saveProfile(p) {
  state.profiles[0] = p;
  await save();
}

export async function saveExportConfig(cfg) {
  // Gehört ins Backup (Name, Personalnummer, Spalten) – deshalb als Datenänderung sichern
  state.exportConfig = normalizeExportConfig(cfg);
  await save(true);
}

/** Schichten aus dem Dienstplan eintragen; fehlende Monate werden angelegt. */
/** Tag um n Monate verschieben (31. -> letzter Tag, wenn der Monat kürzer ist). */
function addMonths(day, n) {
  const { y, m, d } = ymd(day);
  const k = y * 12 + (m - 1) + n;
  const ny = Math.floor(k / 12), nm = (k % 12) + 1;
  return epochDay(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/**
 * Monat für eine neue Schicht. Nutzt der nächstgelegene Monat einen eigenen Abrechnungszeitraum (z. B. 26.10.–25.11.),
 * bekommt der neue Monat denselben Rhythmus (26.11.–25.12. = Dezember) – sonst gäbe es einen zweiten „November“.
 */
function periodFor(date) {
  const { y, m } = ymd(date);
  const custom = state.months.filter((x) => Months.hasCustomPeriod(x));
  const plain = { y, m, start: null, end: null };
  if (!custom.length) return plain;
  const key = (yy, mm) => yy * 12 + mm;
  const ref = custom.sort((a, b) => Math.abs(key(a.year, a.month) - key(y, m)) - Math.abs(key(b.year, b.month) - key(y, m)))[0];
  for (let k = key(y, m) - 1; k <= key(y, m) + 1; k++) {
    const yy = Math.floor((k - 1) / 12), mm = ((k - 1) % 12) + 1;
    const shift = k - key(ref.year, ref.month);
    const start = addMonths(ref.periodStart, shift);
    const end = addMonths(ref.periodEnd + 1, shift) - 1;
    if (date >= start && date <= end && !state.months.some((x) => x.year === yy && x.month === mm)) return { y: yy, m: mm, start, end };
  }
  return plain;
}

export async function importShifts(shifts) {
  const latest = Q.latestMonth();
  const profile = Q.profile();
  let created = 0;
  for (const s of [...shifts].sort((a, b) => a.date - b.date)) {
    let month = state.months
      .filter((m) => Months.contains(m, s.date))
      .sort((a, b) => Number(Months.hasCustomPeriod(b)) - Number(Months.hasCustomPeriod(a)))[0];
    if (!month) {
      const { y, m, start, end } = periodFor(s.date);
      month = {
        id: nextId(state.months), year: y, month: m,
        hourlyRate: profile?.hourlyRate > 0 ? profile.hourlyRate : latest?.hourlyRate ?? 0,
        profileId: latest?.profileId ?? profile?.id ?? null, periodStart: start, periodEnd: end,
      };
      state.months.push(month);
      created++;
    }
    state.entries.push({
      id: nextId(state.entries), monthId: month.id, date: s.date,
      activity: s.activity || profile?.defaultActivity || '', startMinutes: s.startMinutes, endMinutes: s.endMinutes,
      breakMinutes: profile?.defaultBreak || 0, note: '', workplace: '', auk: '', allowance: s.allowance || 0, hourlyRate: null,
    });
  }
  await save();
  const n = shifts.length;
  return `${n} Schicht${n === 1 ? '' : 'en'} eingetragen` + (created ? `, ${created} Monat${created === 1 ? '' : 'e'} neu angelegt` : '');
}

/** Backup wiederherstellen: ersetzt alle Daten. */
export async function replaceAll(b) {
  state.profiles = b.profiles.length ? b.profiles : [defaultProfile()];
  state.months = b.months;
  state.entries = b.entries;
  if (b.exportConfig) state.exportConfig = normalizeExportConfig(b.exportConfig);
  if (b.androidSettings) state.settings.androidSettings = b.androidSettings;
  // Zahlungen nur ersetzen, wenn das Backup welche enthält (ältere Backups haben keine – dann bleiben sie)
  if (b.payments) state.payments = normalizePayments(b.payments);
  if (b.settings) {
    for (const k of ['rosterNames', 'decimalHours', 'newestFirst', 'theme', 'monthColumns']) {
      if (k in b.settings) state.settings[k] = b.settings[k];
    }
  }
  await save();
}

// ------------------------------------------------------------------ Zahlungen

/** Soll je Monat (Lohn + Sprit) – nur gelesen aus Monaten und Tagen. Map "YYYY-MM" -> { cents, lastDay } */
export function dueMap() {
  const due = new Map();
  for (const m of state.months) {
    const k = ymKey(m.year, m.month);
    const st = Calc.monthStats(m, state.entries.filter((e) => e.monthId === m.id), state.profiles.find((p) => p.id === m.profileId) || state.profiles[0]);
    const cur = due.get(k) || { cents: 0, lastDay: 0 };
    due.set(k, { cents: cur.cents + st.totalCents, lastDay: Math.max(cur.lastDay, Months.lastDay(m)) });
  }
  return due;
}

export function payResult(exclude = null) {
  return Payments.compute(dueMap(), state.payments, todayDay(), exclude);
}

async function savePayments(next) {
  state.payments = normalizePayments(next);
  await save();
}

export async function savePayment(p) {
  const d = state.payments;
  const items = d.items.some((x) => x.id === p.id)
    ? d.items.map((x) => (x.id === p.id ? p : x))
    : [...d.items, { ...p, id: d.items.reduce((a, x) => Math.max(a, x.id), 0) + 1 }];
  await savePayments({ ...d, items });
}
export async function deletePayment(id) {
  await savePayments({ ...state.payments, items: state.payments.items.filter((x) => x.id !== id) });
}
export async function setPaidUntil(k) {
  await savePayments({ ...state.payments, paidUntil: k, asked: true });
}
export async function setMarked(k, paid) {
  const set = new Set(state.payments.marked);
  if (paid) set.add(k); else set.delete(k);
  await savePayments({ ...state.payments, marked: [...set] });
}

/** Voraussichtlicher Lohn (ohne Sprit) der ausgewählten Dienstplan-Schichten – mit dem Stundenlohn wie beim Eintragen. */
export function previewWageCents(shifts) {
  const latest = Q.latestMonth();
  const profile = Q.profile();
  let sum = 0;
  for (const s of shifts) {
    const month = state.months.filter((m) => Months.contains(m, s.date)).sort((a, b) => Months.hasCustomPeriod(b) - Months.hasCustomPeriod(a))[0];
    const rate = month ? month.hourlyRate : profile?.hourlyRate > 0 ? profile.hourlyRate : latest?.hourlyRate ?? 0;
    const minutes = Math.max(0, TimeMath.spanMinutes(s.startMinutes, s.endMinutes) - (profile?.defaultBreak || 0));
    sum += Calc.wageCents(minutes, rate);
  }
  return sum;
}
