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
// Последний id, успешно отправленный в mark-read. Сервер в каждом ответе
// эхом возвращает свой last_read — сравнение ловит ответы, посчитанные
// ДО продвижения указателя (гонка open-панели/опроса), и не даёт им
// «воскрешать» бейдж.
let ncReadThrough = null;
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
  // Миграция 23.12.2026: ids переведены с нано- на микросекунды (точность
  // JS-чисел). Старое сохранённое значение нано-масштаба (> 2^53) сделало
  // бы все новые id «не свежими» навсегда — сбрасываем один раз.
  if (ncLastFired !== null && ncLastFired > Number.MAX_SAFE_INTEGER) {
    ncLastFired = null;
    localStorage.removeItem(NC_FIRED_KEY);
  }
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
    const data = await r.json();
    ncData = data;
    // Бейдж считаем локально от max(last_read сервера, наш mark-read):
    // устаревший ответ (обработан сервером до mark-read) не может показать
    // непрочитанными уже прочитанные уведомления, а действительно новые
    // (id > through) честно посчитаются.
    const through = Math.max(data.last_read || 0, ncReadThrough || 0);
    const unread = (data.notifications || []).reduce((c, n) => c + (n.id > through ? 1 : 0), 0);
    ncUpdateBadge(unread);
    ncFireBrowserPush(data.notifications || []);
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
  if (!lastId || (ncReadThrough !== null && lastId <= ncReadThrough)) {
    ncUpdateBadge(0); // уже помечено — только спрятать бейдж
    return;
  }
  try {
    const r = await fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last_read: lastId }),
    });
    if (r.ok) ncReadThrough = lastId;
  } catch (e) { /* повторим при следующем открытии */ }
  ncUpdateBadge(0);
}

async function toggleNotifPanel() {
  ncPanelOpen = !ncPanelOpen;
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  panel.style.display = ncPanelOpen ? 'flex' : 'none';
  if (ncPanelOpen) {
    ncRenderList();
    await ncMarkRead(); // указатель продвигаем ДО следующего GET
    await ncFetch();    // свежая лента уже с учётом mark-read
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
