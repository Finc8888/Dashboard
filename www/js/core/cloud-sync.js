'use strict';

// ── Cloud Sync состояния виджетов (вариант 1 — ручной) ──────────────────
// Сервер хранит снапшот всех prod_* ключей localStorage: /api/state.
// Юзер сам решает, что перекрывает что: «Отправить» = сервер := локально,
// «Загрузить» = локально := сервер (с подтверждением). Потеря данных невозможна.

const SYNC_STATE_URL = '/api/state';

function collectProdKeys() {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.indexOf('prod_') === 0) data[k] = localStorage.getItem(k);
  }
  return data;
}

function formatSyncTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function csSetStatus(html) {
  const el = document.getElementById('cs-status');
  if (el) el.innerHTML = html;
}

function csSetBusy(busy) {
  const up = document.getElementById('cs-upload');
  const down = document.getElementById('cs-download');
  if (up) up.disabled = busy;
  if (down) down.disabled = busy;
}

// Сессия истекла: сообщить и перезагрузить страницу — initAuth покажет форму входа
function csSessionExpired() {
  csSetStatus('🔒 Сессия истекла — перезагружаю страницу входа…');
  setTimeout(() => { window.location.href = '/?redirect=/'; }, 1200);
}

async function refreshServerMeta() {
  try {
    const r = await fetch(SYNC_STATE_URL + '?meta=1', { credentials: 'include' });
    if (r.status === 401) { csSessionExpired(); return; }
    if (r.status === 404) { csSetStatus('На сервере: <b>пусто</b>'); return; }
    if (!r.ok) { csSetStatus('Сервер недоступен'); return; }
    const j = await r.json();
    csSetStatus('На сервере: <b>' + (j.updated_at ? formatSyncTime(j.updated_at) : 'пусто') + '</b>');
  } catch {
    csSetStatus('Сервер недоступен');
  }
}

async function cloudSyncUpload() {
  const data = collectProdKeys();
  const n = Object.keys(data).length;
  if (!n) { csSetStatus('Нет данных для отправки'); return; }
  if (!confirm('Отправить текущее состояние на сервер (' + n + ' ключей)?\n\nПредыдущая серверная копия будет перезаписана.')) return;
  csSetBusy(true);
  csSetStatus('Отправка…');
  try {
    const r = await fetch(SYNC_STATE_URL, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
    });
    if (r.status === 413) { csSetStatus('❌ Слишком большой снапшот (>1 МБ)'); csSetBusy(false); return; }
    if (r.status === 401) { csSetBusy(false); csSessionExpired(); return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    csSetStatus('✅ Сохранено: ' + formatSyncTime(j.updated_at) + ' · ключей: ' + j.keys);
  } catch (e) {
    csSetStatus('❌ Ошибка отправки: ' + e.message);
  }
  csSetBusy(false);
}

async function cloudSyncDownload() {
  csSetBusy(true);
  csSetStatus('Загрузка…');
  try {
    const r = await fetch(SYNC_STATE_URL, { credentials: 'include' });
    if (r.status === 401) { csSetBusy(false); csSessionExpired(); return; }
    if (r.status === 404) { csSetStatus('На сервере пока нет сохранённого состояния'); csSetBusy(false); return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const keys = Object.keys(j.data || {});
    if (!keys.length) { csSetStatus('На сервере пустой снапшот'); csSetBusy(false); return; }
    if (!confirm('Применить состояние с сервера (от ' + formatSyncTime(j.updated_at) + ')?\n\nТекущие данные этого устройства будут перезаписаны (' + keys.length + ' ключей).')) {
      csSetBusy(false);
      return;
    }
    keys.forEach(k => {
      if (typeof j.data[k] === 'string') localStorage.setItem(k, j.data[k]);
    });
    // Перезагрузка: приложение перечитает localStorage при старте
    location.reload();
  } catch (e) {
    csSetStatus('❌ Ошибка загрузки: ' + e.message);
    csSetBusy(false);
  }
}
