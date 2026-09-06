import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storageKey = 'trading-diary:chart-sessions:v1';
let saved: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  saved = new Map();
  const persistent = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => persistent.get(key) ?? null,
    setItem: (key: string, value: string) => persistent.set(key, value),
  });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('chart browsing sessions', () => {
  it('keeps source annotations in a detached snapshot after reload without leaking them into other entries', async () => {
    const store = await import('../src/renderer/lib/chart/chart-session');
    const events = [{ id: 'lhb:1', date: '2026-09-04', label: '榜', title: '龙虎榜上榜', details: ['单日榜 · 换手率'] }];
    const input = {
      title: '龙虎榜',
      returnTo: '/longhubang',
      items: [{ symbol: '600310', name: '广西能源', events }],
      selectedSymbol: '600310',
    };
    const session = store.createChartSession(input)!;
    store.updateChartSession(session.id, { settings: { ...session.settings, showEvents: false } });
    events[0]!.details.push('later mutation');
    expect(session.items[0]?.events?.[0]?.details).toEqual(['单日榜 · 换手率']);
    vi.resetModules();
    const restored = await import('../src/renderer/lib/chart/chart-session');
    expect(restored.getChartSession(session.id)?.items[0]?.events).toEqual(session.items[0]?.events);
    expect(restored.readChartSettings().showEvents).toBe(false);
    const other = restored.createChartSession({ ...input, title: '持仓', items: [{ symbol: '600310', name: '广西能源' }] });
    expect(other?.items[0]?.events).toBeUndefined();
  });

  it('reuses selected indicators and MA/EMA placement for new collections and after restart', async () => {
    const store = await import('../src/renderer/lib/chart/chart-session');
    store.saveChartSettings({
      ...store.defaultChartSettings,
      mainIndicators: ['MA', 'EMA'],
      subIndicators: [],
      movingAveragePlacement: { MA: 'sub', EMA: 'main' },
      showTradeMarkers: false,
      paneHeights: { chart_indicator_VOL: 128, chart_indicator_MACD: 164 },
    });
    const input = {
      title: '选股',
      returnTo: '/stock-strategy',
      items: [{ symbol: '600519', name: '贵州茅台' }],
      selectedSymbol: '600519',
    };
    expect(store.createChartSession(input)?.settings).toMatchObject({
      mainIndicators: ['MA', 'EMA'],
      subIndicators: [],
      movingAveragePlacement: { MA: 'sub' },
    });
    vi.resetModules();
    const restored = await import('../src/renderer/lib/chart/chart-session');
    expect(restored.readChartSettings()).toMatchObject({
      mainIndicators: ['MA', 'EMA'],
      subIndicators: [],
      showTradeMarkers: false,
      paneHeights: { chart_indicator_VOL: 128, chart_indicator_MACD: 164 },
    });
    expect(restored.createChartSession(input)?.settings.movingAveragePlacement).toEqual({ MA: 'sub', EMA: 'main' });
  });

  it('migrates saved settings without placement to main-chart overlays', async () => {
    localStorage.setItem(
      'trading-diary:chart-preferences:v1',
      JSON.stringify({ period: '1d', adjust: 'forward', mainIndicators: ['EMA'], subIndicators: [], showTradeMarkers: true }),
    );
    const store = await import('../src/renderer/lib/chart/chart-session');
    expect(store.readChartSettings()).toMatchObject({
      mainIndicators: ['EMA'],
      movingAveragePlacement: { MA: 'main', EMA: 'main' },
      paneHeights: {},
    });
  });

  it('keeps the source order and clicked stock while removing duplicates and blank symbols', async () => {
    const { createChartSession } = await import('../src/renderer/lib/chart/chart-session');
    const items = [
      { symbol: ' aapl ', name: 'Apple' },
      { symbol: '600519', name: '贵州茅台' },
      { symbol: 'AAPL', name: 'duplicate' },
      { symbol: ' ', name: 'empty' },
    ];
    const session = createChartSession({ title: '筛选结果', returnTo: '/positions?symbol=6', items, selectedSymbol: '600519' });
    expect(session?.items.map((item) => item.symbol)).toEqual(['AAPL', '600519']);
    expect(session?.selectedSymbol).toBe('600519');
    items.reverse();
    expect(session?.items[0]?.symbol).toBe('AAPL');
    expect(createChartSession({ title: '', returnTo: '/', items: [], selectedSymbol: '' })).toBeNull();
    const single = createChartSession({ title: '', returnTo: '/', items: [items[1]!, items[1]!], selectedSymbol: 'missing' });
    expect(single?.items).toHaveLength(1);
    expect(single?.selectedSymbol).toBe('AAPL');
  });

  it('restores independent collections, active stocks and chart settings after a renderer reload', async () => {
    const store = await import('../src/renderer/lib/chart/chart-session');
    const input = {
      title: '持仓中心',
      returnTo: '/positions',
      items: [
        { symbol: 'A', name: 'A' },
        { symbol: 'B', name: 'B' },
      ],
      selectedSymbol: 'A',
    };
    const first = store.createChartSession(input)!;
    const second = store.createChartSession({ ...input, title: '策略选股', returnTo: '/stock-strategy' })!;
    store.updateChartSession(first.id, {
      selectedSymbol: 'B',
      settings: { ...first.settings, period: '1w', mainIndicators: ['EMA'] },
    });
    vi.resetModules();
    const restored = await import('../src/renderer/lib/chart/chart-session');
    expect(restored.getChartSession(first.id)).toMatchObject({
      selectedSymbol: 'B',
      returnTo: '/positions',
      settings: { period: '1w', mainIndicators: ['EMA'] },
    });
    expect(restored.getChartSession(second.id)).toMatchObject({
      selectedSymbol: 'A',
      returnTo: '/stock-strategy',
      settings: { period: '1d' },
    });
    restored.updateChartSession(first.id, { selectedSymbol: 'outside-list' });
    expect(restored.getChartSession(first.id)?.selectedSymbol).toBe('B');
  });

  it('ignores invalid stored sessions and allows single-stock fallback by returning no context', async () => {
    saved.set(storageKey, JSON.stringify([{ id: 'broken', items: null }]));
    const store = await import('../src/renderer/lib/chart/chart-session');
    expect(store.getChartSession('broken')).toBeUndefined();
    expect(store.getChartSession('expired')).toBeUndefined();
    const session = store.createChartSession({
      title: '单股',
      returnTo: '/positions',
      items: [{ symbol: '600519', name: '贵州茅台' }],
      selectedSymbol: '600519',
    });
    expect(session?.items).toHaveLength(1);
  });

  it('still supports navigation when session storage cannot be written', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('unavailable');
      },
      setItem: () => {
        throw new Error('full');
      },
    });
    const store = await import('../src/renderer/lib/chart/chart-session');
    const session = store.createChartSession({
      title: '持仓中心',
      returnTo: '//external.example',
      items: [{ symbol: '600519', name: '贵州茅台' }],
      selectedSymbol: '600519',
    })!;
    expect(store.getChartSession(session.id)?.returnTo).toBe('/positions');
  });
});
