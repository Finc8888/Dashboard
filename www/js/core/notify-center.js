'use strict';

// ── Notification center: cron/relay → колокольчик ─────────────────────────
// Периодически опрашивает GET /api/notifications (сессионная cookie),
// рисует бейдж непрочитанных на кнопке-колокольчике, открывает панель
// с лентой отчётов. Новые уведомления дублируются браузерным push через
// sendNotification() из clock-notif.js (срабатывает только когда вкладка
// открыта и разрешение выдано) — остальное ждёт в панели до визита.

const NC_POLL_MS = 60000;
const NC_FIRED_KEY = 'prod_notif_last_fired_id';
const NC_MAX_POPUPS = 3;

let ncPanelOpen = false;
let ncData = null;
// При первом визите не будем засыпать пользователя всей историей:
// запоминаем максимум, ничего не всплывает.
let ncLastFired = (() => {
  const v = localStorage.getItem(NC_FIRED_KEY);
  return v === null ? null : (parseInt(v, 10) || 0);
})();

function ncUpdateBadge(count) {
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  if (count > 0) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.style.display = '';
  } else {
    badge.style.display = 'none';
  }
}

function ncFireBrowserPush(items) {
  if (ncLastFired === null) {
    // Первая загрузка: просто зафиксировать позицию, без всплывашек.
    ncLastFired = items.reduce((m, n) => Math.max(m, n.id), 0);
    localStorage.setItem(NC_FIRED_KEY, String(ncLastFired));
    return;
  }
  const fresh = items.filter(n => n.id > ncLastFired);
  if (!fresh.length) return;
  ncLastFired = fresh.reduce((m, n) => Math.max(m, n.id), ncLastFired);
  localStorage.setItem(NC_FIRED_KEY, String(ncLastFired));
  fresh.slice(-NC_MAX_POPUPS).forEach(n => {
    sendNotification(n.title || 'Gladys Dashboard', (n.body || '').slice(0, 300));
  });
}

async function ncFetch() {
  try {
    const r = await fetch('/api/notifications', { headers: { 'Accept': 'application/json' } });
    if (r.status === 401) { ncData = null; ncUpdateBadge(0); return; }
    if (!r.ok) return;
    ncData = await r.json();
    ncUpdateBadge(ncData.unread || 0);
    ncFireBrowserPush(ncData.notifications || []);
    if (ncPanelOpen) ncRenderList();
  } catch (e) {
    /* сеть/шлюз недоступны — тихо ждём следующего опроса */
  }
}

function ncRelTime(ts) {
  const then = new Date(ts).getTime();
  if (!then) return '';
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'только что';
  if (mins < 60) return mins + ' мин назад';
  const h = Math.floor(mins / 60);
  if (h < 24) return h + ' ч назад';
  const d = Math.floor(h / 24);
  if (d < 7) return d + ' дн назад';
  return new Date(then).toLocaleDateString('ru-RU');
}

function ncRenderList() {
  const list = document.getElementById('notif-panel-list');
  if (!list) return;
  const items = (ncData && ncData.notifications ? ncData.notifications : []).slice().reverse();
  if (!items.length) {
    list.innerHTML = '<div class="notif-empty">Пока пусто. Отчёты крон-джоб будут появляться здесь — дубликатом того, что приходит в Mattermost.</div>';
    return;
  }
  list.innerHTML = items.map(n => {
    const icon = n.source === 'cron' ? '🕐' : '📢';
    return '<div class="notif-item">' +
      '<div class="notif-item-head">' +
        '<span class="notif-item-title">' + icon + ' ' + escHtml(n.title || '') + '</span>' +
        '<span class="notif-item-time">' + ncRelTime(n.ts) + '</span>' +
      '</div>' +
      (n.body ? '<div class="notif-item-body">' + escHtml(n.body) + '</div>' : '') +
    '</div>';
  }).join('');
}

async function ncMarkRead() {
  const items = (ncData && ncData.notifications) || [];
  const lastId = items.reduce((m, n) => Math.max(m, n.id), 0);
  try {
    await fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last_read: lastId }),
    });
  } catch (e) { /* повторим при следующем открытии */ }
  ncUpdateBadge(0);
}

function toggleNotifPanel() {
  ncPanelOpen = !ncPanelOpen;
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  panel.style.display = ncPanelOpen ? 'flex' : 'none';
  if (ncPanelOpen) {
    ncRenderList();
    ncMarkRead();
    ncFetch();
  }
}

document.addEventListener('click', (e) => {
  if (!ncPanelOpen) return;
  const panel = document.getElementById('notif-panel');
  const btn = document.getElementById('notif-btn');
  if (panel && !panel.contains(e.target) && !(btn && btn.contains(e.target))) {
    toggleNotifPanel();
  }
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) ncFetch(); });

ncFetch();
setInterval(ncFetch, NC_POLL_MS);
