// Zahlungen: was schon überwiesen wurde und was noch offen ist (gleiche Rechnung wie in der Android-App)
import { Fmt, Calc, Payments, ymKey, ymParts, todayDay, ymd } from './core.js';
import { state, payResult, savePayment, deletePayment, setPaidUntil, setMarked } from './store.js';
import { esc, icon, topbar, confirmDialog, toast, actionSheet, dialog } from './ui.js';
import { back, go, refresh } from './nav.js';
import { emptyState, fab } from './components.js';

export const ymTitle = (k) => { const { y, m } = ymParts(k); return `${Fmt.monthName(m)} ${y}`; };
const isoToday = () => { const { y, m, d } = ymd(todayDay()); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
const fmtIso = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };

const STATUS_CLASS = { PAID: 'paid', PARTIAL: 'partial', OPEN: 'open', RUNNING: 'running', SETTLED: 'settled', NOTHING: '' };

function statusText(p) {
  switch (p.status) {
    case 'SETTLED': return p.byHand ? 'Als bezahlt markiert' : 'Bezahlt (Startpunkt)';
    case 'PAID': return 'Bezahlt';
    case 'PARTIAL': return 'Teilweise · offen ' + Fmt.money(p.openCents);
    case 'OPEN': return 'Offen ' + Fmt.money(p.openCents);
    case 'RUNNING': return p.receivedCents > 0 ? 'Läuft noch · erhalten ' + Fmt.money(p.receivedCents) : 'Läuft noch';
    default: return '';
  }
}

/** Kleine Zeile: Punkt grün/orange/rot bzw. graues Häkchen + Text */
export function payStatusLine(p) {
  if (!p || p.status === 'NOTHING') return '';
  return `<div class="pay-line ${STATUS_CLASS[p.status]}">${p.status === 'SETTLED' ? icon('check', 'tiny') : '<span class="pay-dot"></span>'}<span>${esc(statusText(p))}</span></div>`;
}

/** Oben in der Übersicht, solange der Startpunkt fehlt: Karte bleibt sichtbar und fragt beim Antippen nach */
export function openTotalSetupCard() {
  return `<div class="card pay-total" data-act="paysetup">
    <div class="pay-line open big"><span class="pay-dot"></span><b>Offene Beträge</b></div>
    <div class="card-sub">Startpunkt festlegen – antippen</div>
  </div>`;
}

/** Oben in der Übersicht: „Insgesamt offen: X €“ */
export function openTotalCard(r) {
  const open = r.totalOpenCents;
  const n = Payments.openMonths(r).length;
  return `<div class="card pay-total" data-act="payopen">
    <div class="pay-line ${open > 0 ? 'open' : 'paid'} big"><span class="pay-dot"></span><b>${open > 0 ? 'Insgesamt offen: ' + Fmt.money(open) : 'Alles bezahlt'}</b></div>
    ${n ? `<div class="card-sub">${n === 1 ? '1 Monat' : n + ' Monate'} – antippen für Details</div>` : ''}
    ${r.overpaidCents > 0 ? `<div class="card-sub warn">Zu viel erhalten: ${Fmt.money(r.overpaidCents)}</div>` : ''}
  </div>`;
}

export async function openMonthsDialog() {
  const r = payResult();
  const list = Payments.openMonths(r);
  const v = await dialog({
    title: r.totalOpenCents > 0 ? 'Offen: ' + Fmt.money(r.totalOpenCents) : 'Alles bezahlt',
    body: `${list.length ? list.map((m) => `<div class="pay-row"><span class="pay-line ${STATUS_CLASS[m.status]}"><span class="pay-dot"></span>${esc(ymTitle(m.key))}</span><b>${Fmt.money(m.openCents)}</b></div>`).join('') : '<p>Keine offenen Monate.</p>'}
      ${r.overpaidCents > 0 ? `<p class="warn">Zu viel erhalten: ${Fmt.money(r.overpaidCents)}</p>` : ''}`,
    buttons: [{ label: 'Schließen', value: false }, { label: 'Zahlungen', value: true, kind: 'primary' }],
  });
  if (v) go('payments');
}

export function startPointText() {
  const p = state.payments;
  if (!p.asked) return 'Startpunkt noch nicht festgelegt.';
  return p.paidUntil ? `Alles bezahlt bis ${ymTitle(p.paidUntil)} – diese Monate zählen nicht zum offenen Betrag.` : 'Startpunkt: noch nichts bezahlt.';
}

/** „Bis zu welchem Monat ist alles bezahlt?“ – true, wenn etwas gewählt wurde */
export async function startPointSheet({ later = false } = {}) {
  const keys = [...new Set(state.months.map((m) => ymKey(m.year, m.month)))].sort().reverse();
  const v = await actionSheet('Bis zu welchem Monat ist alles bezahlt? (zählt dann nicht zum offenen Betrag)', [
    ...keys.map((k) => ({ label: ymTitle(k) + (state.payments.paidUntil === k ? ' ✓' : ''), value: k })),
    { label: 'Noch nichts bezahlt', value: '__none' },
    ...(later ? [{ label: 'Später fragen', value: '__later' }] : []),
  ]);
  if (!v || v === '__later') return false;
  await setPaidUntil(v === '__none' ? null : v);
  toast(v === '__none' ? 'Startpunkt: noch nichts bezahlt' : 'Alles bezahlt bis ' + ymTitle(v));
  return true;
}

/** Monatsmenü: „Als bezahlt markieren“ */
export function markMenuItem(month) {
  const p = state.payments;
  if (!p.asked) return null;
  const k = ymKey(month.year, month.month);
  if (p.paidUntil && k <= p.paidUntil) return null;
  return p.marked.includes(k) ? { label: 'Markierung „bezahlt“ aufheben', value: 'unmark' } : { label: 'Als bezahlt markieren', value: 'mark' };
}
export async function applyMark(month, v) {
  const k = ymKey(month.year, month.month);
  if (v === 'mark') { await setMarked(k, true); toast(ymTitle(k) + ' als bezahlt markiert'); }
  if (v === 'unmark') { await setMarked(k, false); toast('Markierung aufgehoben'); }
}

/** Liste „Erhaltene Zahlungen“ */
export function paymentsScreen(root) {
  const r = payResult();
  const items = [...state.payments.items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
  root.innerHTML = `
    ${topbar({ title: 'Zahlungen', back: true })}
    <main class="content">
      ${openTotalCard(r)}
      <button class="btn outline wide" data-act="paystart">${esc(state.payments.asked ? (state.payments.paidUntil ? 'Alles bezahlt bis ' + ymTitle(state.payments.paidUntil) + ' – ändern' : 'Startpunkt: noch nichts bezahlt – ändern') : 'Startpunkt festlegen')}</button>
      ${!items.length ? emptyState('Noch keine Zahlungen', 'Tippe auf +, um eine erhaltene Zahlung einzutragen.') : ''}
      ${items.map((p) => {
        const sh = r.shares.get(p.id) || [];
        return `<div class="card pay-item" data-act="payedit:${p.id}">
          <div class="row"><div class="grow card-title">${fmtIso(p.date)}</div><b>${Fmt.money(p.amountCents)}</b></div>
          ${p.note ? `<div>${esc(p.note)}</div>` : ''}
          <div class="card-sub">${p.target ? 'Für ' + esc(ymTitle(p.target)) + ' · ' : 'Automatisch · '}${sh.length ? sh.map((x) => esc(ymTitle(x.key)) + ' ' + Fmt.money(x.cents)).join(', ') : 'keinem Monat zugeordnet'}</div>
        </div>`;
      }).join('')}
      <div class="spacer"></div>
    </main>
    ${fab('paynew', 'Zahlung eintragen')}`;
  return {
    back: () => back(''),
    payopen: () => openMonthsDialog(),
    async paystart() { if (await startPointSheet()) refresh(); },
    paynew: () => go('payment/new'),
    payedit: (el, act) => go('payment/' + act.split(':')[1]),
  };
}

/** Zahlung eintragen / bearbeiten */
export function paymentEditScreen(root, id) {
  const existing = id ? state.payments.items.find((p) => p.id === id) : null;
  if (id && !existing) { back('payments'); return {}; }
  const without = payResult(existing?.id ?? null); // Rechnung ohne die Zahlung, die gerade bearbeitet wird
  let maxCents = 0;
  for (const m of without.months.values()) maxCents += m.openCents;
  const months = [...without.months.values()].filter((m) => m.dueCents > 0).sort((a, b) => (a.key < b.key ? 1 : -1));
  const manual0 = !!existing?.target;

  root.innerHTML = `
    ${topbar({ title: existing ? 'Zahlung bearbeiten' : 'Zahlung eintragen', back: true })}
    <main class="content form">
      <section class="card">
        <label class="field"><span>Datum</span><input type="date" id="pay-date" value="${esc(existing?.date || isoToday())}"></label>
        <label class="field"><span>Betrag in €</span><input id="pay-amount" inputmode="decimal" value="${existing ? Fmt.plainNumber(existing.amountCents / 100) : ''}" placeholder="z. B. 1.250,00"></label>
        <div class="help" id="pay-max">Offen insgesamt: ${Fmt.money(maxCents)}</div>
        <label class="field"><span>Notiz (optional)</span><input id="pay-note" value="${esc(existing?.note || '')}" autocomplete="off"></label>
      </section>
      <section class="card">
        <h3>Zuordnung</h3>
        <label class="radio"><input type="radio" name="pay-mode" value="auto" ${!manual0 ? 'checked' : ''}><span>Automatisch (ältester offener Monat zuerst)</span></label>
        <label class="radio"><input type="radio" name="pay-mode" value="manual" ${manual0 ? 'checked' : ''}><span>Monat wählen</span></label>
        <label class="field" id="pay-month-wrap" ${manual0 ? '' : 'hidden'}><span>Monat</span><select id="pay-month">
          <option value="">Monat auswählen</option>
          ${months.map((m) => {
            const ok = m.status !== 'SETTLED' && m.openCents > 0; // vor dem Startpunkt / markiert / schon bezahlt: ausgegraut
            return `<option value="${m.key}" ${ok ? '' : 'disabled'} ${existing?.target === m.key ? 'selected' : ''}>${esc(ymTitle(m.key))}${ok ? ' · offen ' + Fmt.money(m.openCents) : m.status === 'SETTLED' ? (m.byHand ? ' · als bezahlt markiert' : ' · bezahlt (Startpunkt)') : ' · bezahlt'}</option>`;
          }).join('')}
        </select></label>
        <div class="help" id="pay-rest"></div>
      </section>
      <div class="err" id="pay-err"></div>
      <div class="btn-list">
        <button class="btn primary" data-act="paysave">Speichern</button>
        ${existing ? '<button class="btn text danger" data-act="paydelete">Zahlung löschen</button>' : ''}
      </div>
      <div class="spacer"></div>
    </main>`;
  const $ = (x) => root.querySelector('#' + x);
  const mode = () => root.querySelector('input[name=pay-mode]:checked').value;
  const amount = () => { const v = Fmt.parseMoney($('pay-amount').value); return v == null ? null : Calc.cents(v); };
  const update = () => {
    $('pay-month-wrap').hidden = mode() !== 'manual';
    const a = amount();
    $('pay-max').textContent = a != null && a > maxCents ? `Höchstens ${Fmt.money(maxCents)} – mehr ist nicht offen` : `Offen insgesamt: ${Fmt.money(maxCents)}`;
    $('pay-max').classList.toggle('warn', a != null && a > maxCents);
    const k = $('pay-month').value;
    const open = k ? without.months.get(k)?.openCents || 0 : 0;
    $('pay-rest').textContent = mode() === 'manual' && k && a != null && a > open ? `Der Rest (${Fmt.money(a - open)}) geht an den ältesten anderen offenen Monat.` : '';
  };
  root.querySelectorAll('input[name=pay-mode]').forEach((x) => x.addEventListener('change', update));
  $('pay-amount').addEventListener('input', update);
  $('pay-month').addEventListener('change', update);
  update();

  return {
    back: () => back('payments'),
    async paysave() {
      const a = amount();
      const date = $('pay-date').value;
      const manual = mode() === 'manual';
      const target = manual ? $('pay-month').value : '';
      let err = '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) err = 'Bitte ein Datum wählen.';
      else if (a == null || a <= 0) err = 'Bitte einen Betrag eintragen.';
      else if (a > maxCents) err = `Höchstens ${Fmt.money(maxCents)} – mehr ist nicht offen.`;
      else if (manual && !target) err = 'Bitte einen Monat wählen.';
      $('pay-err').textContent = err;
      if (err) return;
      await savePayment({ id: existing?.id || 0, date, amountCents: a, note: $('pay-note').value.trim(), target: manual ? target : null });
      toast('Zahlung gespeichert');
      back('payments');
    },
    async paydelete() {
      if (!(await confirmDialog('Zahlung löschen?', `${fmtIso(existing.date)} · ${Fmt.money(existing.amountCents)} wird gelöscht. Die Monate werden neu berechnet.`, 'Löschen', true))) return;
      await deletePayment(existing.id);
      toast('Zahlung gelöscht');
      back('payments');
    },
  };
}
