'use strict';

// ── Work Tasks Widget (Assembla / Linear) ──────────────────────────────────
// Бывший «Assembla Tickets»: теперь поддерживает две платформы, выбор —
// в настройках виджета. Внутренние префиксы a*/_a и id DOM-элементов
// сохранены исторически (index.html, css). Assembla ходит через локальный
// прокси assembla-viewer (localhost:3131), Linear — напрямую в GraphQL API
// (api.linear.app, CORS разрешён).

const WT_CFG_KEY     = 'prod_worktasks_config_v1';
const WT_OLD_KEY     = 'prod_assembla_config_v1'; // мигрируется при первом чтении
const ASSEMBLA_PROXY = 'http://localhost:3131';
const LINEAR_API     = '/api/linear/graphql'; // same-origin прокси в Caddyfile → api.linear.app

const _aS = {
  tickets: [],
  currentTicket: null,
  currentUser: null,   // assembla only
  members: {},         // assembla: user id → имя (кэш)
  statuses: [],        // [{name, id?, type?}] — фильтр статусов + select в деталях
  linearStatesLoaded: false,
  teams: [],           // linear: кэш команд для настроек
};

// ── Config ────────────────────────────────────────────────────────────────
// Формат: { platform: 'assembla'|'linear', apiKey, apiSecret, spaceId,
//           linearToken, teamId }
function _aCfg() {
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem(WT_CFG_KEY) || 'null'); } catch { cfg = null; }
  if (!cfg) {
    try {
      const old = JSON.parse(localStorage.getItem(WT_OLD_KEY) || 'null');
      if (old && typeof old === 'object') {
        cfg = old;
        localStorage.setItem(WT_CFG_KEY, JSON.stringify(cfg));
      }
    } catch { /* ignore */ }
  }
  if (!cfg) cfg = {};
  if (!cfg.platform) cfg.platform = 'assembla';
  return cfg;
}
function _aSaveCfg(v) { localStorage.setItem(WT_CFG_KEY, JSON.stringify(v)); }

// ── Normalized ticket shape ───────────────────────────────────────────────
// { id, num, label, title, status, statusType, priority (1..5, 1 — высший),
//   priorityText, assignee, reporter, milestone, createdAt, updatedAt, url,
//   description, comments: [{author, date, body, changesHtml}], extraActions }

// ── Status / priority helpers ─────────────────────────────────────────────
function _aStatusClass(status, statusType) {
  if (statusType) {
    if (statusType === 'started')   return 'a-s-prog';
    if (statusType === 'completed') return 'a-s-done';
    if (statusType === 'canceled')  return 'a-s-closed';
    if (statusType === 'backlog' || statusType === 'unstarted') return 'a-s-new';
  }
  const sl = (status || '').toLowerCase();
  if (sl.includes('progress') || sl.includes('in '))  return 'a-s-prog';
  if (sl.includes('new'))                              return 'a-s-new';
  if (sl.includes('test') || sl.includes('review'))   return 'a-s-test';
  if (sl.includes('fixed') || sl.includes('done'))    return 'a-s-done';
  if (sl.includes('closed') || sl.includes('invalid')) return 'a-s-closed';
  return 'a-s-default';
}

function _aPriorityLabel(p) {
  return (['', '🔴', '🟠', '🟡', '🟢', '⚪'])[p || 3] || '⚪';
}

// Linear priority (0 none, 1 urgent, 2 high, 3 medium, 4 low) → общая шкала 1..5
function _lPriority(p) {
  return (p === null || p === undefined || p <= 0) ? 5 : p;
}
const L_PRIORITY_TEXT = ['Нет', 'Срочный', 'Высокий', 'Средний', 'Низкий'];
function _lPriorityText(p) {
  return L_PRIORITY_TEXT[p] || 'Нет';
}

// ── Assembla adapter (REST через локальный прокси) ────────────────────────
async function _aApi(path, opts = {}) {
  const cfg = _aCfg();
  const res = await fetch(ASSEMBLA_PROXY + '/api' + path, {
    method: opts.method || 'GET',
    headers: {
      'X-Api-Key':    cfg.apiKey    || '',
      'X-Api-Secret': cfg.apiSecret || '',
      'Content-Type': 'application/json',
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`HTTP ${res.status}: ${txt}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function _aFetchUser(id) {
  if (!id) return '—';
  if (_aS.members[id]) return _aS.members[id];
  try {
    const u = await _aApi(`/users/${id}`);
    const name = u.name || u.login || id;
    _aS.members[id] = name;
    return name;
  } catch {
    _aS.members[id] = id;
    return id;
  }
}

function _aMemberName(id) { return _aS.members[id] || id || '—'; }

async function _aLoadCurrentUser() {
  if (_aS.currentUser) return;
  try {
    _aS.currentUser = await _aApi('/user');
    if (_aS.currentUser?.id) {
      _aS.members[_aS.currentUser.id] = _aS.currentUser.name || _aS.currentUser.login;
    }
  } catch { _aS.currentUser = null; }
}

// Разбор ticket_changes (YAML-строка Assembla) → HTML-пилюли изменений
function _aParseChanges(raw) {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed === '--- []' || trimmed === '---') return [];
  const labels = {
    status: 'Статус', assigned_to_id: 'Назначен', priority: 'Приоритет',
    milestone_id: 'Milestone', summary: 'Заголовок',
  };
  const result = [];
  let current = null;
  for (const line of trimmed.split('\n').map(l => l.trimEnd())) {
    if (line === '---' || !line.trim()) continue;
    if (line.startsWith('- - ')) { current = { field: line.slice(4).trim(), values: [] }; result.push(current); }
    else if (/^  - /.test(line) && current) current.values.push(line.slice(4).trim());
  }
  return result.map(({ field, values }) => {
    const label = labels[field] || field;
    const [from, to] = values;
    if (from != null && to != null) return `<span class="a-change-pill"><b>${escHtml(label)}:</b> ${escHtml(from)} → ${escHtml(to)}</span>`;
    if (to   != null) return `<span class="a-change-pill"><b>${escHtml(label)}:</b> ${escHtml(to)}</span>`;
    return '';
  }).filter(Boolean);
}

const WT_ASSEMBLA = {
  name: 'assembla',
  reports: ['all', 'mine', 'followed'],
  isConfigured(cfg) { return !!(cfg.apiKey && cfg.spaceId); },

  async loadTickets(cfg, opts) {
    if (opts.report === 'mine' || opts.report === 'followed') await _aLoadCurrentUser();

    const params = new URLSearchParams({
      per_page: 100, page: 1, report: '0',
      sort_by: 'updated_at', sort_order: 'desc',
    });
    if (opts.search) params.set('term', opts.search);

    const arr = await _aApi(`/spaces/${cfg.spaceId}/tickets?${params}`);
    let raw = Array.isArray(arr) ? arr : [];
    const uid = _aS.currentUser?.id;

    if (opts.report === 'mine') {
      raw = raw.filter(t => String(t.assigned_to_id) === String(uid));
    } else if (opts.report === 'followed') {
      raw = raw.filter(t => {
        const nl = t.notification_list;
        if (Array.isArray(nl)) return nl.includes(uid);
        if (typeof nl === 'string') return nl.split(',').map(x => x.trim()).includes(uid);
        return false;
      });
    }

    return raw.map(t => ({
      id: String(t.number),
      num: t.number,
      label: `#${t.number}`,
      title: t.summary || '',
      status: t.status || '?',
      statusType: null,
      priority: t.priority || 5,
      priorityText: String(t.priority || '?'),
      assignee: null, // резолвится при открытии деталей
      reporter: null,
      milestone: null,
      createdAt: t.created_on || null,
      updatedAt: t.updated_on || null,
      url: `https://app.assembla.com/spaces/${cfg.spaceId}/tickets/${t.number}`,
      description: '',
      comments: [],
      extraActions: `<a class="a-btn-sec" href="${ASSEMBLA_PROXY}" target="_blank" rel="noopener" title="Открыть Assembla Viewer">⧉ Viewer</a>`,
    }));
  },

  async openTicket(cfg, stub) {
    const [ticketRaw, commentsRaw] = await Promise.all([
      _aApi(`/spaces/${cfg.spaceId}/tickets/${stub.num}`),
      _aApi(`/spaces/${cfg.spaceId}/tickets/${stub.num}/ticket_comments?per_page=100`).catch(() => []),
    ]);
    await Promise.all([_aFetchUser(ticketRaw.assigned_to_id), _aFetchUser(ticketRaw.reporter_id)]);
    if (ticketRaw.status && !_aS.statuses.length) {
      _aS.statuses = [{ name: ticketRaw.status }];
    }
    const ticket = {
      ...stub,
      title: ticketRaw.summary || stub.title,
      status: ticketRaw.status || stub.status,
      priority: ticketRaw.priority || stub.priority,
      priorityText: String(ticketRaw.priority || '?'),
      description: ticketRaw.description || '',
      assignee: _aMemberName(ticketRaw.assigned_to_id),
      reporter: _aMemberName(ticketRaw.reporter_id),
      milestone: ticketRaw.milestone_name || null,
    };
    const comments = (Array.isArray(commentsRaw) ? commentsRaw : [])
      .filter(c => (c.comment && c.comment.trim()) || c.ticket_changes)
      .sort((a, b) => new Date(a.created_on) - new Date(b.created_on))
      .map(c => ({
        author: c.user_name || c.author || '?',
        date: c.created_on || null,
        body: c.comment && c.comment.trim() ? c.comment : '',
        changesHtml: _aParseChanges(c.ticket_changes),
      }));
    return { ticket, comments };
  },

  async changeStatus(cfg, ticket, statusValue) {
    await _aApi(`/spaces/${cfg.spaceId}/tickets/${ticket.num}`, {
      method: 'PUT',
      body: { ticket: { status: statusValue } },
    });
  },

  async addComment(cfg, ticket, text) {
    await _aApi(`/spaces/${cfg.spaceId}/tickets/${ticket.num}/ticket_comments`, {
      method: 'POST',
      body: { ticket_comment: { comment: text } },
    });
  },
};

// ── Linear adapter (GraphQL через same-origin прокси /api/linear) ────────
async function _lGql(query, variables) {
  const cfg = _aCfg();
  // персональный ключ ходит как Authorization: lin_api_…; прощаем вставку с "Bearer "
  const token = (cfg.linearToken || '').replace(/^Bearer\s+/i, '');
  const res = await fetch(LINEAR_API, {
    method: 'POST',
    headers: {
      'Authorization': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables: variables || {} }),
  });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  if (!json) throw new Error(`HTTP ${res.status}`);
  if (json.errors && json.errors.length) {
    const ext = (json.errors[0] && json.errors[0].extensions) || {};
    const kind = String(ext.type || ext.code || '').toLowerCase();
    const status = ext.statusCode || res.status;
    if (kind.includes('authentication') || status === 401) {
      throw new Error('Токен Linear недействителен (HTTP 401)');
    }
    if (kind.includes('authorization') || status === 403) {
      throw new Error('Недостаточно прав у API-ключа Linear для этого действия');
    }
    throw new Error(json.errors.map(e => e.message).join('; '));
  }
  if (!json.data) throw new Error(`HTTP ${res.status}`);
  return json.data;
}

const L_Q_TEAMS  = 'query { teams(first: 100) { nodes { id name key } } }';

const L_Q_STATES = 'query($teamId: String!) { team(id: $teamId) { id name '
  + 'states(first: 50) { nodes { id name type position } } } }';

const L_Q_LIST = 'query($filter: IssueFilter) { issues(filter: $filter, first: 100, '
  + 'orderBy: updatedAt) { nodes { id number identifier title priority createdAt '
  + 'updatedAt url state { id name type } assignee { name displayName } '
  + 'creator { name displayName } } } }';

const L_Q_DETAIL = 'query($id: String!) { issue(id: $id) { id number identifier title '
  + 'description priority createdAt updatedAt url state { id name type } '
  + 'assignee { name displayName } creator { name displayName } team { name } '
  + 'comments(first: 100) { nodes { id body createdAt user { name displayName } } } } }';

const L_M_STATUS  = 'mutation($id: String!, $stateId: String!) { '
  + 'issueUpdate(id: $id, input: { stateId: $stateId }) { success } }';

const L_M_COMMENT = 'mutation($issueId: String!, $body: String!) { '
  + 'commentCreate(input: { issueId: $issueId, body: $body }) { success } }';

function _lLinearFilter(cfg, opts) {
  const f = { team: { id: { eq: cfg.teamId } } };
  if (opts.search) f.title = { containsIgnoreCase: opts.search };
  if (opts.report === 'mine') f.assignee = { isMe: { eq: true } };
  return f;
}

async function _aEnsureLinearStates(cfg) {
  if (_aS.linearStatesLoaded && _aS.statuses.length) return;
  const data = await _lGql(L_Q_STATES, { teamId: cfg.teamId });
  const nodes = (data && data.team && data.team.states && data.team.states.nodes) || [];
  nodes.sort((a, b) => (a.position || 0) - (b.position || 0));
  _aS.statuses = nodes.map(s => ({ name: s.name, id: s.id, type: s.type }));
  _aS.linearStatesLoaded = true;
}

const WT_LINEAR = {
  name: 'linear',
  reports: ['all', 'mine'],
  isConfigured(cfg) { return !!(cfg.linearToken && cfg.teamId); },

  async loadTickets(cfg, opts) {
    await _aEnsureLinearStates(cfg);
    const data = await _lGql(L_Q_LIST, { filter: _lLinearFilter(cfg, opts) });
    const nodes = (data && data.issues && data.issues.nodes) || [];
    return nodes.map(i => ({
      id: i.id,
      num: i.number,
      label: i.identifier || `#${i.number}`,
      title: i.title || '',
      status: (i.state && i.state.name) || '?',
      statusType: (i.state && i.state.type) || null,
      priority: _lPriority(i.priority),
      priorityText: _lPriorityText(i.priority),
      assignee: i.assignee ? (i.assignee.displayName || i.assignee.name) : null,
      reporter: i.creator ? (i.creator.displayName || i.creator.name) : null,
      milestone: null,
      createdAt: i.createdAt || null,
      updatedAt: i.updatedAt || null,
      url: i.url || 'https://linear.app',
      description: '',
      comments: [],
      extraActions: '',
    }));
  },

  async openTicket(cfg, stub) {
    await _aEnsureLinearStates(cfg);
    const data = await _lGql(L_Q_DETAIL, { id: stub.id });
    const i = data && data.issue;
    if (!i) throw new Error('Задача не найдена');
    const ticket = {
      ...stub,
      title: i.title || stub.title,
      status: (i.state && i.state.name) || stub.status,
      statusType: (i.state && i.state.type) || null,
      priority: _lPriority(i.priority),
      priorityText: _lPriorityText(i.priority),
      description: i.description || '',
      assignee: i.assignee ? (i.assignee.displayName || i.assignee.name) : '—',
      reporter: i.creator ? (i.creator.displayName || i.creator.name) : '—',
      milestone: null,
      url: i.url || stub.url,
    };
    const comments = ((i.comments && i.comments.nodes) || [])
      .slice()
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
      .map(c => ({
        author: c.user ? (c.user.displayName || c.user.name) : '?',
        date: c.createdAt || null,
        body: c.body || '',
        changesHtml: [],
      }));
    return { ticket, comments };
  },

  async changeStatus(cfg, ticket, stateId) {
    await _lGql(L_M_STATUS, { id: ticket.id, stateId });
  },

  async addComment(cfg, ticket, text) {
    await _lGql(L_M_COMMENT, { issueId: ticket.id, body: text });
  },
};

const WT_ADAPTERS = { assembla: WT_ASSEMBLA, linear: WT_LINEAR };
function _aAdapter() {
  const cfg = _aCfg();
  return WT_ADAPTERS[cfg.platform] || WT_ASSEMBLA;
}

// ── Status filter helpers ─────────────────────────────────────────────────
function _aCollectStatuses(list) {
  const seen = new Set(_aS.statuses.filter(s => !s.id).map(s => s.name));
  list.forEach(t => { if (t.status) seen.add(t.status); });
  _aS.statuses = [...seen].sort().map(name => ({ name }));
}

function _aUpdateStatusFilter() {
  const el = document.getElementById('a-filter-status');
  if (!el) return;
  const cur = el.value;
  const options = _aS.statuses.map(s => `<option value="${escHtml(s.name)}" ${s.name === cur ? 'selected' : ''}>${escHtml(s.name)}</option>`).join('');
  el.innerHTML = `<option value="">Все статусы</option>${options}`;
}

// ── Load tickets (общий флоу) ─────────────────────────────────────────────
async function aLoadTickets() {
  const cfg = _aCfg();
  const adapter = _aAdapter();
  if (!adapter.isConfigured(cfg)) { renderWorkTasks(); return; }

  const container = document.getElementById('a-ticket-list');
  if (container) container.innerHTML = '<div class="a-loading"><span class="a-spinner"></span> Загрузка...</div>';

  const reportEl = document.getElementById('a-filter-report');
  const statusEl = document.getElementById('a-filter-status');
  const searchEl = document.getElementById('a-search');
  const sortEl   = document.getElementById('a-filter-sort');

  let   report = reportEl ? reportEl.value : 'all';
  const status = statusEl ? statusEl.value : '';
  const search = searchEl ? searchEl.value.trim() : '';
  const sort   = sortEl   ? sortEl.value   : 'updated';

  // Скрываем отчёты, которые платформа не поддерживает (Linear: без «Слежу»)
  if (reportEl) {
    reportEl.querySelectorAll('option').forEach(o => {
      if (adapter.reports.includes(o.value)) o.style.display = '';
      else o.style.display = 'none';
    });
    if (!adapter.reports.includes(report)) { reportEl.value = 'all'; report = 'all'; }
  }

  try {
    let list = await adapter.loadTickets(cfg, { report, search });
    if (adapter.name !== 'linear') _aCollectStatuses(list);

    if (status) list = list.filter(t => (t.status || '').toLowerCase() === status.toLowerCase());
    if (sort === 'priority') list.sort((a, b) => (a.priority || 5) - (b.priority || 5));
    else if (sort === 'number') list.sort((a, b) => b.num - a.num);
    else list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));

    _aS.tickets = list;
    _aUpdateStatusFilter();
    _aRenderTicketList();
  } catch (e) {
    if (container) container.innerHTML = `<div class="a-error">${escHtml(e.message)}</div>`;
  }
}

// ── Render ticket list ────────────────────────────────────────────────────
function _aRenderTicketList() {
  const container = document.getElementById('a-ticket-list');
  if (!container) return;

  const tickets = _aS.tickets;
  if (!tickets.length) {
    container.innerHTML = '<div class="a-empty">Задач не найдено</div>';
    return;
  }

  container.innerHTML = tickets.map(t => {
    const sc = _aStatusClass(t.status, t.statusType);
    const updated = t.updatedAt ? new Date(t.updatedAt).toLocaleDateString('ru') : '';
    return `
      <div class="a-ticket-row" data-tid="${escHtml(t.id)}" onclick="aOpenTicket('${escHtml(t.id)}', this)">
        <span class="a-prio-dot a-p${t.priority || 3}" title="Приоритет ${escHtml(t.priorityText)}"></span>
        <div class="a-ticket-info">
          <div class="a-ticket-title">${escHtml(t.title || '')}</div>
          <div class="a-ticket-meta">
            <span class="a-num">${escHtml(t.label)}</span>
            <span class="a-badge ${sc}">${escHtml(t.status || '?')}</span>
            ${updated ? `<span class="a-date">${updated}</span>` : ''}
          </div>
        </div>
      </div>`;
  }).join('');
}

// ── Open ticket detail (modal) ────────────────────────────────────────────
async function aOpenTicket(id, el) {
  document.querySelectorAll('.a-ticket-row').forEach(r => r.classList.remove('a-active'));
  if (el) el.classList.add('a-active');

  const overlay = document.getElementById('a-detail-overlay');
  const panel   = document.getElementById('a-detail-panel');
  if (!overlay || !panel) return;

  overlay.style.display = 'flex';
  panel.innerHTML = '<div class="a-loading" style="padding:32px"><span class="a-spinner"></span> Загрузка…</div>';
  document.body.style.overflow = 'hidden';

  const cfg = _aCfg();
  try {
    const stub = _aS.tickets.find(t => t.id === id) || {
      id, num: null, label: '', title: '', status: '', statusType: null,
      priority: 5, priorityText: '', assignee: null, reporter: null,
      milestone: null, createdAt: null, updatedAt: null, url: '#',
      description: '', comments: [], extraActions: '',
    };
    const { ticket, comments } = await _aAdapter().openTicket(cfg, stub);
    ticket.comments = comments;
    _aS.currentTicket = ticket;
    _aRenderDetail(ticket);
  } catch (e) {
    panel.innerHTML = `<div class="a-error" style="margin:16px">${escHtml(e.message)}</div>`;
  }
}

function aCloseDetail() {
  const overlay = document.getElementById('a-detail-overlay');
  if (overlay) overlay.style.display = 'none';
  document.body.style.overflow = '';
  document.querySelectorAll('.a-ticket-row').forEach(r => r.classList.remove('a-active'));
  _aS.currentTicket = null;
}

// ── Status change ─────────────────────────────────────────────────────────
async function aChangeStatus(newVal) {
  const t = _aS.currentTicket;
  if (!t) return;
  const sel = document.getElementById('a-status-select');
  if (sel) sel.disabled = true;
  const cfg = _aCfg();
  try {
    await _aAdapter().changeStatus(cfg, t, newVal);
    await aOpenTicket(t.id, null);
    await aLoadTickets();
  } catch (e) {
    if (sel) sel.disabled = false;
    showToast('Ошибка: ' + e.message);
  }
}

// ── Render detail ─────────────────────────────────────────────────────────
function _aRenderStatusSelect(t) {
  const sc = _aStatusClass(t.status, t.statusType);
  if (!_aS.statuses.length) {
    return `<span class="a-badge ${sc}">${escHtml(t.status || '?')}</span>`;
  }
  const cur = _aS.statuses.find(s => s.name === t.status);
  const curVal = cur ? (cur.id || cur.name) : (t.status || '');
  const options = _aS.statuses.map(s => {
    const v = s.id || s.name;
    return `<option value="${escHtml(v)}" ${v === curVal ? 'selected' : ''}>${escHtml(s.name)}</option>`;
  }).join('');
  return `<select id="a-status-select" class="a-status-sel ${sc}" onchange="aChangeStatus(this.value)">${options}</select>`;
}

function _aRenderDetail(t) {
  const panel = document.getElementById('a-detail-panel');
  if (!panel) return;
  const updated = t.updatedAt ? new Date(t.updatedAt).toLocaleString('ru') : '—';
  const created = t.createdAt ? new Date(t.createdAt).toLocaleString('ru') : '—';
  const platformName = _aAdapter().name === 'linear' ? 'Linear' : 'Assembla';

  const commentsHtml = t.comments.length ? t.comments.map(c => {
    const changes = Array.isArray(c.changesHtml) ? c.changesHtml : [];
    const hasText = c.body && c.body.trim();
    const isChangeOnly = !hasText && changes.length;
    return `<div class="a-comment${isChangeOnly ? ' a-change-only' : ''}">
      <div class="a-cmt-header">
        <span class="a-cmt-author">${escHtml(c.author || '?')}</span>
        <span class="a-cmt-date">${c.date ? new Date(c.date).toLocaleString('ru') : ''}</span>
      </div>
      ${hasText ? `<div class="a-cmt-body">${escHtml(c.body)}</div>` : ''}
      ${changes.length ? `<div class="a-cmt-changes">${changes.join('')}</div>` : ''}
    </div>`;
  }).join('') : '<div class="a-empty" style="font-size:12px;padding:8px 0">Комментариев нет</div>';

  panel.innerHTML = `
    <div class="a-detail-topbar">
      <div class="a-detail-num">${escHtml(t.label || '')} ${_aRenderStatusSelect(t)}</div>
      <div class="a-detail-actions">
        ${t.extraActions || ''}
        <a class="a-btn-sec" href="${escHtml(t.url || '#')}" target="_blank" rel="noopener" title="Открыть в ${platformName}">↗</a>
        <button class="a-btn-sec" onclick="aCloseDetail()" title="Закрыть (Esc)">✕</button>
      </div>
    </div>

    <div class="a-detail-cols">
      <!-- Left: info + description -->
      <div class="a-detail-left">
        <div class="a-detail-title">${escHtml(t.title || '')}</div>
        <div class="a-detail-meta">
          <div class="a-meta-row"><span class="a-meta-label">Приоритет</span><span>${_aPriorityLabel(t.priority)} ${escHtml(t.priorityText)}</span></div>
          <div class="a-meta-row"><span class="a-meta-label">Назначен</span><span>${escHtml(t.assignee || '—')}</span></div>
          <div class="a-meta-row"><span class="a-meta-label">Автор</span><span>${escHtml(t.reporter || '—')}</span></div>
          ${t.milestone ? `<div class="a-meta-row"><span class="a-meta-label">Milestone</span><span>${escHtml(t.milestone)}</span></div>` : ''}
          <div class="a-meta-row"><span class="a-meta-label">Создан</span><span>${created}</span></div>
          <div class="a-meta-row"><span class="a-meta-label">Обновлён</span><span>${updated}</span></div>
        </div>
        ${t.description ? `
          <div class="a-section-title">Описание</div>
          <div class="a-detail-desc">${escHtml(t.description)}</div>
        ` : ''}
      </div>

      <!-- Right: comments -->
      <div class="a-detail-right">
        <div class="a-section-title">Комментарии (${t.comments.length})</div>
        <div class="a-comments-list">${commentsHtml}</div>
        <div class="a-comment-form">
          <textarea class="a-cmt-input" id="a-new-comment" placeholder="Добавить комментарий…" rows="3"></textarea>
          <button class="a-btn-primary" onclick="aSubmitComment()">Отправить</button>
        </div>
      </div>
    </div>
  `;
}

// ── Submit comment ────────────────────────────────────────────────────────
async function aSubmitComment() {
  const t = _aS.currentTicket;
  if (!t) return;
  const el = document.getElementById('a-new-comment');
  if (!el) return;
  const text = el.value.trim();
  if (!text) return;
  const cfg = _aCfg();
  el.disabled = true;
  try {
    await _aAdapter().addComment(cfg, t, text);
    await aOpenTicket(t.id, null);
  } catch (e) {
    showToast('Ошибка: ' + e.message);
    el.disabled = false;
  }
}

// ── Settings modal ────────────────────────────────────────────────────────
function _aTogglePlatformFields() {
  const p = document.getElementById('a-cfg-platform').value;
  const assemblaBox = document.getElementById('a-fields-assembla');
  const linearBox   = document.getElementById('a-fields-linear');
  if (assemblaBox) assemblaBox.style.display = p === 'assembla' ? '' : 'none';
  if (linearBox)   linearBox.style.display   = p === 'linear'   ? '' : 'none';
}

function aOnPlatformChange() { _aTogglePlatformFields(); }

async function aLoadTeams() {
  const sel = document.getElementById('a-cfg-team');
  if (sel) sel.innerHTML = '<option value="">Загрузка…</option>';
  try {
    const data = await _lGql(L_Q_TEAMS);
    _aS.teams = (data && data.teams && data.teams.nodes) || [];
  } catch (e) {
    if (sel) sel.innerHTML = `<option value="">Ошибка: ${escHtml(e.message)}</option>`;
    return;
  }
  _aFillTeamSelect();
}

function _aFillTeamSelect() {
  const sel = document.getElementById('a-cfg-team');
  if (!sel) return;
  const cfg = _aCfg();
  const opts = _aS.teams.map(t =>
    `<option value="${escHtml(t.id)}" ${t.id === cfg.teamId ? 'selected' : ''}>${escHtml(t.name)}${t.key ? ` (${escHtml(t.key)})` : ''}</option>`
  );
  sel.innerHTML = opts.length ? opts.join('') : '<option value="">Команд не найдено</option>';
}

function aOpenSettings() {
  const modal = document.getElementById('a-settings-modal');
  if (!modal) return;
  const cfg = _aCfg();
  document.getElementById('a-cfg-platform').value = cfg.platform || 'assembla';
  document.getElementById('a-cfg-key').value    = cfg.apiKey    || '';
  document.getElementById('a-cfg-secret').value = cfg.apiSecret || '';
  document.getElementById('a-cfg-space').value  = cfg.spaceId   || '';
  document.getElementById('a-cfg-ltoken').value = cfg.linearToken || '';
  _aTogglePlatformFields();

  const teamSel = document.getElementById('a-cfg-team');
  if (_aS.teams.length) {
    _aFillTeamSelect();
  } else if (cfg.platform === 'linear' && cfg.linearToken) {
    aLoadTeams().catch(() => {});
  } else if (teamSel) {
    teamSel.innerHTML = '<option value="">— введите токен и обновите список —</option>';
  }
  modal.style.display = 'flex';
}

function aCloseSettings() {
  const modal = document.getElementById('a-settings-modal');
  if (modal) modal.style.display = 'none';
}

function aSaveSettings() {
  const cfg = _aCfg();
  cfg.platform    = document.getElementById('a-cfg-platform').value;
  cfg.apiKey      = document.getElementById('a-cfg-key').value.trim();
  cfg.apiSecret   = document.getElementById('a-cfg-secret').value.trim();
  cfg.spaceId     = document.getElementById('a-cfg-space').value.trim();
  cfg.linearToken = document.getElementById('a-cfg-ltoken').value.trim();
  const teamSelVal = document.getElementById('a-cfg-team').value.trim();
  if (teamSelVal) cfg.teamId = teamSelVal;
  _aSaveCfg(cfg);
  aCloseSettings();
  _aS.currentUser = null;
  _aS.members = {};
  _aS.statuses = [];
  _aS.teams = [];
  _aS.linearStatesLoaded = false;
  aLoadTickets();
}

// ── Main render ───────────────────────────────────────────────────────────
function renderWorkTasks() {
  const cfg = _aCfg();
  const container = document.getElementById('a-ticket-list');
  if (!container) return;

  const adapter = _aAdapter();
  if (!adapter.isConfigured(cfg)) {
    const name = adapter.name === 'linear' ? 'Linear' : 'Assembla';
    container.innerHTML = `<div class="a-empty">Настройте подключение (${name}).<br><button class="a-btn-primary" style="margin-top:10px" onclick="aOpenSettings()">⚙ Настройки</button></div>`;
  }
}

// ── Widget id migration (assembla → work-tasks) ───────────────────────────
// Сохраняет положение и видимость виджета в настройках пользователя.
function _aMigrateWidgetId() {
  try {
    const key = widgetSettingsKey();
    const raw = localStorage.getItem(key);
    if (raw) {
      const cfg = JSON.parse(raw);
      let changed = false;
      if (Array.isArray(cfg.order) && cfg.order.includes('assembla')) {
        cfg.order = cfg.order.map(id => (id === 'assembla' ? 'work-tasks' : id));
        changed = true;
      }
      if (cfg.visible && Object.prototype.hasOwnProperty.call(cfg.visible, 'assembla')) {
        if (!('work-tasks' in cfg.visible)) cfg.visible['work-tasks'] = cfg.visible.assembla;
        delete cfg.visible.assembla;
        changed = true;
      }
      if (changed) {
        localStorage.setItem(key, JSON.stringify(cfg));
        if (typeof applyWidgetVisibility === 'function') applyWidgetVisibility();
      }
    }
  } catch { /* ignore */ }
  try {
    const ao = loadAdminOnlyWidgets();
    if (Array.isArray(ao) && ao.includes('assembla')) {
      saveAdminOnlyWidgets(ao.map(id => (id === 'assembla' ? 'work-tasks' : id)));
    }
  } catch { /* ignore */ }
}

// ── Init ──────────────────────────────────────────────────────────────────
function _aInit() {
  _aMigrateWidgetId();
  const cfg = _aCfg();
  if (_aAdapter().isConfigured(cfg)) aLoadTickets();
  else renderWorkTasks();

  // close detail modal on Escape
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.getElementById('a-detail-overlay')?.style.display === 'flex') {
      aCloseDetail();
    }
  });

  // debounced search
  const searchEl = document.getElementById('a-search');
  if (searchEl) {
    let _t;
    searchEl.addEventListener('input', () => {
      clearTimeout(_t);
      _t = setTimeout(aLoadTickets, 400);
    });
    searchEl.addEventListener('keydown', e => { if (e.key === 'Enter') aLoadTickets(); });
  }
}

// ── Registration ──────────────────────────────────────────────────────────
registerWidget({
  id: 'work-tasks',
  render: renderWorkTasks,
  init: _aInit,
});
