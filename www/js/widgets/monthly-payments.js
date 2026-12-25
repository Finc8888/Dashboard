'use strict';

// ── Monthly Payments Widget ─────────────────────────────────────────────
// Данные: /data/monthly_payments.json — генерируется payments_dashboard.py
// (TARS, skill monthly-payments; авто после payments.py pay + daily cron).
// Секция «Доходы» (d.income) — income.py/income_dashboard.py (TARS,
// skill monthly-income; авто после income.py add + тот же daily cron).
// Виджет read-only: источники истины — payments.json и income.json, правки через TARS.

const MP_DATA_URL = '/data/monthly_payments.json';
const _mpS = { data: null, loading: false, error: null };

async function mpLoad() {
  _mpS.loading = true;
  _mpS.error = null;
  renderMonthlyPayments();
  try {
    const r = await fetch(MP_DATA_URL, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    _mpS.data = await r.json();
  } catch (e) {
    _mpS.data = null;
    _mpS.error = e.message;
  }
  _mpS.loading = false;
  renderMonthlyPayments();
}

function mpRowHtml(r) {
  const cls = ['mp-row'];
  if (r.status === 'paid') cls.push('mp-paid');
  if (r.type !== 'monthly') cls.push('mp-yearly');
  if (r.overdue) cls.push('mp-overdue');
  const warn = r.overdue ? ' <span class="mp-warn" title="Срок оплаты истёл">⚠️</span>' : '';
  const amount = r.unknown
    ? '<span class="mp-unknown">уточнить сумму</span>'
    : escHtml(r.amount || '—');
  const icon = r.status === 'paid' ? '✅' : '⬜';
  const due = r.due ? '<div class="mp-due">' + escHtml(r.due) + '</div>' : '';
  const until = r.until ? '<div class="mp-until">' + escHtml(r.until) + '</div>' : '';
  return '<tr class="' + cls.join(' ') + '">' +
    '<td class="mp-icon">' + escHtml(r.icon || '📌') + '</td>' +
    '<td class="mp-name">' + escHtml(r.name) + warn + '</td>' +
    '<td class="mp-amount">' + amount + due + until + '</td>' +
    '<td class="mp-status">' + icon + '</td>' +
    '</tr>';
}

function mpIncomeRowHtml(r) {
  const received = r.status === 'received';
  const cls = ['mp-row', 'mp-inc-row'];
  if (received) cls.push('mp-inc-received');
  const icon = received ? '✅' : '⬜';
  const amount = r.amount || '—';
  const date = r.date ? '<span class="mp-inc-date">' + escHtml(r.date) + '</span>' : '';
  return '<tr class="' + cls.join(' ') + '">' +
    '<td class="mp-icon">' + escHtml(r.icon || '📌') + '</td>' +
    '<td class="mp-name">' + escHtml(r.name) + '</td>' +
    '<td class="mp-amount">' + escHtml(amount) + date + '</td>' +
    '<td class="mp-status">' + icon + '</td>' +
    '</tr>';
}

function mpSummaryHtml(lines) {
  if (!lines || !lines.length) return '';
  return '<div class="mp-summary">' + lines.map(function (l) {
    const isSub = /^\s/.test(l);
    const clean = l.replace(/\*\*/g, '').trim();
    const cls = isSub ? 'mp-sub' : 'mp-main';
    return '<div class="' + cls + '">' + escHtml(clean) + '</div>';
  }).join('') + '</div>';
}

function mpIncomeHtml(inc) {
  if (!inc) return '';
  if (inc.error) {
    return '<div class="mp-section-title">💰 Доходы</div>' +
      '<div class="mp-note mp-err">⚠️ ' + escHtml(inc.error) + '</div>';
  }
  let h = '<div class="mp-section-title">💰 Доходы</div>';
  const rows = (Array.isArray(inc.rows) ? inc.rows : [])
    .concat(Array.isArray(inc.oneoff_rows) ? inc.oneoff_rows : [])
    .map(mpIncomeRowHtml).join('');
  if (rows) h += '<table class="mp-table"><tbody>' + rows + '</tbody></table>';
  h += mpSummaryHtml(inc.summary_lines);
  if (Array.isArray(inc.history_lines) && inc.history_lines.length) {
    h += '<div class="mp-section-title mp-hist-title">📈 История месяцев (факт)</div>' +
      '<div class="mp-history">' +
      inc.history_lines.map(function (l) {
        return '<div class="mp-hist-line">' + escHtml(l) + '</div>';
      }).join('') +
      '</div>';
  }
  if (Array.isArray(inc.ratio_lines) && inc.ratio_lines.length) {
    const ratioCls = (inc.closed === true) ? 'mp-ratio mp-ratio-ok' : 'mp-ratio';
    h += '<div class="' + ratioCls + '">' + mpSummaryHtml(inc.ratio_lines) + '</div>';
  }
  return h;
}

function renderMonthlyPayments() {
  const box = document.getElementById('mp-body');
  if (!box) return;
  if (_mpS.loading) { box.innerHTML = '<div class="mp-note">Загрузка…</div>'; return; }
  if (_mpS.error) {
    box.innerHTML = '<div class="mp-note mp-err">Не удалось загрузить: ' + escHtml(_mpS.error) +
      ' <button class="mp-refresh-btn" onclick="mpLoad()">↻ Повторить</button></div>';
    return;
  }
  const d = _mpS.data;
  if (!d || !Array.isArray(d.rows)) { box.innerHTML = '<div class="mp-note">Нет данных</div>'; return; }

  const rows = d.rows.map(mpRowHtml).join('');
  const monthHtml = '<div class="mp-month">' + escHtml(d.month_label || d.month || '') + '</div>';
  const updated = typeof formatSyncTime === 'function'
    ? formatSyncTime(d.generated_at)
    : (d.generated_at || '');
  box.innerHTML = monthHtml +
    '<table class="mp-table"><tbody>' + rows + '</tbody></table>' +
    mpSummaryHtml(d.summary_lines) +
    mpIncomeHtml(d.income) +
    '<div class="mp-updated">обновлено ' + escHtml(updated) + '</div>';
}

function mpInit() { mpLoad(); }

// ── Registration ──────────────────────────────────────────────────────────
registerWidget({
  id: 'monthly-payments',
  render: renderMonthlyPayments,
  init: mpInit,
});
