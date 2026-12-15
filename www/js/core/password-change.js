'use strict';

// ── Смена собственного пароля (панель профиля) ───────────────────────────
// POST /api/auth/password {current_password, new_password}.
// После успешной смены сервер инвалидирует ВСЕ сессии, включая текущую —
// делаем logout, чтобы пользователь перелогинился с новым паролем.

function pwSetStatus(html) {
  const el = document.getElementById('pw-status');
  if (el) el.innerHTML = html;
}

function pwSetBusy(busy) {
  const btn = document.getElementById('pw-submit');
  if (btn) btn.disabled = busy;
}

async function changeOwnPassword() {
  const cur = document.getElementById('pw-current');
  const n1 = document.getElementById('pw-new');
  const n2 = document.getElementById('pw-new2');
  if (!cur || !n1 || !n2) return;

  const currentPassword = cur.value;
  const newPassword = n1.value;

  if (!currentPassword) { pwSetStatus('❌ Введите текущий пароль'); return; }
  if (newPassword.length < 6) { pwSetStatus('❌ Новый пароль — минимум 6 символов'); return; }
  if (newPassword !== n2.value) { pwSetStatus('❌ Новые пароли не совпадают'); return; }

  pwSetBusy(true);
  pwSetStatus('Сохранение…');
  try {
    const r = await fetch('/api/auth/password', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    if (r.status === 403) { pwSetStatus('❌ Текущий пароль неверен'); pwSetBusy(false); return; }
    if (r.status === 401) { pwSetStatus('❌ Сессия истекла — перезайдите'); pwSetBusy(false); return; }
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      pwSetStatus('❌ ' + (j.error || ('Ошибка ' + r.status)));
      pwSetBusy(false);
      return;
    }
    pwSetStatus('✅ Пароль изменён. Перезаход…');
    // Сессии на сервере уже мертвы — чистим UI и показываем форму входа.
    if (typeof doLogout === 'function') {
      await doLogout();
    } else {
      location.reload();
    }
  } catch (e) {
    pwSetStatus('❌ Ошибка сети: ' + e.message);
    pwSetBusy(false);
  }
}
