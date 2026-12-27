const { loadCore, loadWidget, applyWidgetConfigSync } = require('../helpers');

const INCOME_FIXTURE = {
  month: '2026-12',
  rows: [
    { key: 'advance', icon: '💵', name: 'Аванс (25-е число)', type: 'monthly', status: 'received', amount: '30 000.00р', date: '25.12.2026', estimated: false },
    { key: 'salary', icon: '💰', name: 'Зарплата (10-е число)', type: 'monthly', status: 'pending', amount: '100 000.00р', date: '', estimated: false },
  ],
  oneoff_rows: [
    { key: 'payout_village', icon: '🌾', name: 'Пай (деревня)', type: 'yearly', status: 'received', amount: '12 000.00р', date: '15.12.2026' },
  ],
  summary_lines: [
    '**Разовые поступления:** 🌾 Пай (деревня) 12 000.00р',
    '**Поступило:** 42 000.00р из ≈130 000.00р · ожидается ≈100 000.00р',
  ],
  ratio_lines: [
    '⚖️ **Доход** ≈130 000.00р · **Расход** ≈68 147.14р · **Сальдо** +61 852.86р',
    '   📊 от дохода: обязательные 52% · проживание 23% · отложено 25%',
    '   (предварительно — месяц не закрыт)',
  ],
  income_split: { mandatory_pct: 52, living_pct: 23, saved_pct: 25 },
  closed: false,
  history_lines: [
    'Ноябрь 2026: 130 000.00р − 78 495.21р = +51 504.79р',
  ],
};

const PAYMENTS_FIXTURE = {
  generated_at: '2026-12-25T09:15:45+03:00',
  month: '2026-12',
  month_label: 'Декабрь 2026',
  rows: [
    { key: 'credit', icon: '🏦', name: 'Ипотека (квартира)', type: 'monthly', status: 'paid', amount: '14625.24р', estimated: false, unknown: false, overdue: false, due: '', until: '' },
  ],
  summary_lines: ['**Ежемесячные:** оплачено 14625.24р из ≈68147.14р · осталось ≈600.00р'],
};

beforeAll(() => {
  global.getCurrentUser = jest.fn(() => ({ username: 'test', role: 'admin', permissions: ['dashboard', 'widget_settings'] }));
  global.dayOff = false;
  loadCore();
  loadWidget('monthly-payments.js');
  applyWidgetConfigSync();
});

describe('Monthly Payments — registration', () => {
  test('widget is registered with zone full-width', () => {
    const widget = window.WidgetRegistry.find(w => w.id === 'monthly-payments');
    expect(widget).toBeTruthy();
    expect(widget.id).toBe('monthly-payments');
    expect(widget.label).toBeTruthy();
    expect(widget.zone).toBe('full-width');
  });
});

describe('Monthly Payments — render', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div class="card" data-widget="monthly-payments"><div id="mp-body"></div></div>';
  });

  test('renders payments table without income section when d.income is absent', () => {
    _mpS.data = JSON.parse(JSON.stringify(PAYMENTS_FIXTURE));
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('Декабрь 2026');
    expect(html).toContain('Ипотека (квартира)');
    expect(html).not.toContain('💰 Доходы');
  });

  test('renders income section with rows, summary and ratio', () => {
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: INCOME_FIXTURE });
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('💰 Доходы');
    expect(html).toContain('Аванс (25-е число)');
    expect(html).toContain('25.12.2026');
    expect(html).toContain('Пай (деревня)');
    expect(html).toContain('Поступило: 42 000.00р из ≈130 000.00р');
    expect(html).toContain('от дохода: обязательные 52%');
    expect(html).toContain('mp-ratio'); // блок соотношения отрисован
  });

  test('renders savings line when living costs present in ratio_lines', () => {
    const inc = JSON.parse(JSON.stringify(INCOME_FIXTURE));
    inc.ratio_lines = [
      '⚖️ **Доход** ≈130 500.00р · **Расход** ≈68 047.14р · **Сальдо** +62 452.86р',
      '   📥 −проживание ≈29 494.00р → можно отложить 32 958.86р',
    ];
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: inc });
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('можно отложить 32 958.86р');
    expect(html).toContain('mp-sub'); // строка с отступом рисуется как саб-строка
  });

  test('ratio block is green (mp-ratio-ok) when month is closed', () => {
    const inc = JSON.parse(JSON.stringify(INCOME_FIXTURE));
    inc.closed = true;
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: inc });
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('mp-ratio-ok');
  });

  test('renders history block when history_lines present', () => {
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: INCOME_FIXTURE });
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('📈 История месяцев (факт)');
    expect(html).toContain('Ноябрь 2026');
  });

  test('no history block when history_lines empty', () => {
    const inc = JSON.parse(JSON.stringify(INCOME_FIXTURE));
    inc.history_lines = [];
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: inc });
    renderMonthlyPayments();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).not.toContain('📈 История месяцев (факт)');
  });

  test('income error is shown without crashing render', () => {
    _mpS.data = Object.assign(JSON.parse(JSON.stringify(PAYMENTS_FIXTURE)), { income: { error: 'boom' } });
    expect(() => renderMonthlyPayments()).not.toThrow();
    const html = document.getElementById('mp-body').innerHTML;
    expect(html).toContain('⚠️ boom');
  });
});

describe('Monthly Payments — mpIncomeRowHtml', () => {
  test('received row has ✅ and mp-inc-received class', () => {
    const html = mpIncomeRowHtml(INCOME_FIXTURE.rows[0]);
    expect(html).toContain('mp-inc-received');
    expect(html).toContain('✅');
    expect(html).toContain('30 000.00р');
  });

  test('pending row has ⬜ and no received class', () => {
    const html = mpIncomeRowHtml(INCOME_FIXTURE.rows[1]);
    expect(html).not.toContain('mp-inc-received');
    expect(html).toContain('⬜');
    expect(html).toContain('100 000.00р');
  });
});
