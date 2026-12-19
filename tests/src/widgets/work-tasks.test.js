/**
 * Unit tests for the Work Tasks widget (Assembla / Linear).
 * Formerly "Assembla Tickets" (assembla.js) — renamed to work-tasks.js
 * with platform choice in settings.
 */
const { loadCore, loadWidget, applyWidgetConfigSync } = require('../helpers');

beforeAll(() => {
  global.getCurrentUser = jest.fn(() => ({
    username: 'test', role: 'admin',
    permissions: ['dashboard', 'widget_settings'],
  }));
  global.dayOff = false;
  global.showToast = jest.fn();
  loadCore();
  loadWidget('work-tasks.js');
  applyWidgetConfigSync();
});

// ── Config load / save / migration ───────────────────────────────────────
describe('Work tasks — config load / save', () => {
  beforeEach(() => { localStorage.clear(); });

  test('load returns default config with platform=assembla when empty', () => {
    expect(_aCfg()).toEqual({ platform: 'assembla' });
  });

  test('save / load roundtrip', () => {
    _aSaveCfg({ platform: 'linear', linearToken: 'lin_api_x', teamId: 'team-1' });
    expect(_aCfg()).toEqual({ platform: 'linear', linearToken: 'lin_api_x', teamId: 'team-1' });
  });

  test('migrates old prod_assembla_config_v1 key on first read', () => {
    localStorage.setItem('prod_assembla_config_v1', JSON.stringify({
      apiKey: 'k', apiSecret: 's', spaceId: 'sp',
    }));
    const cfg = _aCfg();
    expect(cfg.spaceId).toBe('sp');
    expect(cfg.platform).toBe('assembla');
    expect(JSON.parse(localStorage.getItem('prod_worktasks_config_v1')).spaceId).toBe('sp');
  });

  test('old key is not overwritten by new key presence', () => {
    localStorage.setItem('prod_assembla_config_v1', JSON.stringify({ apiKey: 'k', spaceId: 'sp' }));
    localStorage.setItem('prod_worktasks_config_v1', JSON.stringify({ platform: 'linear', linearToken: 't', teamId: 'tt' }));
    expect(_aCfg().teamId).toBe('tt'); // new key wins
  });
});

// ── Helpers ──────────────────────────────────────────────────────────────
describe('Work tasks — status class mapping', () => {
  test('linear state types map to badge classes', () => {
    expect(_aStatusClass('Todo', 'started')).toBe('a-s-prog');
    expect(_aStatusClass('Done', 'completed')).toBe('a-s-done');
    expect(_aStatusClass('Canceled', 'canceled')).toBe('a-s-closed');
    expect(_aStatusClass('Backlog', 'backlog')).toBe('a-s-new');
    expect(_aStatusClass('Todo', 'unstarted')).toBe('a-s-new');
  });

  test('assembla string statuses still work without type', () => {
    expect(_aStatusClass('In Progress')).toBe('a-s-prog');
    expect(_aStatusClass('New')).toBe('a-s-new');
    expect(_aStatusClass('Test')).toBe('a-s-test');
    expect(_aStatusClass('Fixed')).toBe('a-s-done');
    expect(_aStatusClass('Closed')).toBe('a-s-closed');
    expect(_aStatusClass('SomethingElse')).toBe('a-s-default');
  });
});

describe('Work tasks — priority helpers', () => {
  test('linear priority maps none(0) to lowest slot 5', () => {
    expect(_lPriority(0)).toBe(5);
    expect(_lPriority(null)).toBe(5);
    expect(_lPriority(1)).toBe(1);
    expect(_lPriority(4)).toBe(4);
  });

  test('linear priority text', () => {
    expect(_lPriorityText(0)).toBe('Нет');
    expect(_lPriorityText(1)).toBe('Срочный');
    expect(_lPriorityText(3)).toBe('Средний');
  });

  test('priority label dots', () => {
    expect(_aPriorityLabel(1)).toBe('🔴');
    expect(_aPriorityLabel(5)).toBe('⚪');
  });
});

// ── Widget settings id migration ─────────────────────────────────────────
describe('Work tasks — widget id migration (assembla → work-tasks)', () => {
  test('order and visibility are migrated, assembla entries removed', () => {
    localStorage.setItem('prod_widgets_test', JSON.stringify({
      order: ['a', 'assembla', 'b'],
      visible: { assembla: true },
    }));
    _aMigrateWidgetId();
    const cfg = JSON.parse(localStorage.getItem('prod_widgets_test'));
    expect(cfg.order).toEqual(['a', 'work-tasks', 'b']);
    expect(cfg.visible['work-tasks']).toBe(true);
    expect(cfg.visible.assembla).toBeUndefined();
  });

  test('idempotent — second run changes nothing', () => {
    localStorage.setItem('prod_widgets_test', JSON.stringify({
      order: ['work-tasks'],
      visible: { 'work-tasks': true },
    }));
    _aMigrateWidgetId();
    const cfg = JSON.parse(localStorage.getItem('prod_widgets_test'));
    expect(cfg.order).toEqual(['work-tasks']);
  });
});

// ── Registration ─────────────────────────────────────────────────────────
describe('Work tasks — registration', () => {
  test('widget registered with correct id / label / zone', () => {
    const def = window.WidgetRegistry.find(w => w.id === 'work-tasks');
    expect(def).toBeDefined();
    expect(def.label).toBe('Work tasks');
    expect(def.zone).toBe('full-width');
    expect(typeof def.render).toBe('function');
    expect(typeof def.init).toBe('function');
  });
});

// ── Empty state render ───────────────────────────────────────────────────
describe('Work tasks — render (unconfigured)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<div id="a-ticket-list"></div>';
  });

  test('assembla unconfigured shows settings prompt', () => {
    _aSaveCfg({ platform: 'assembla' });
    renderWorkTasks();
    expect(document.getElementById('a-ticket-list').innerHTML).toContain('Настройте подключение (Assembla)');
  });

  test('linear unconfigured shows settings prompt', () => {
    _aSaveCfg({ platform: 'linear' });
    renderWorkTasks();
    expect(document.getElementById('a-ticket-list').innerHTML).toContain('Настройте подключение (Linear)');
  });
});
