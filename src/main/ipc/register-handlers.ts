import { ipcMain } from 'electron';
import { registerTradingSystemHandlers } from './handlers/trading-system.handlers';
import type { BrowserWindow } from 'electron';
import { ipcChannels } from '../../shared/ipc-channels';
import type { ServiceHost } from '../service-host';
import type { UpdateManager } from '../updater/update-manager';
import { registerTradeSnapshotHandlers } from './handlers/trade-snapshot.handlers';
import { registerAccountsHandlers } from './handlers/accounts.handlers';
import { registerLofArbitrageHandlers } from './handlers/lof-arbitrage.handlers';
import { registerMarketHandlers } from './handlers/market.handlers';
import { registerLonghubangHandlers } from './handlers/longhubang.handlers';
import { registerStockStrategyHandlers } from './handlers/stock-strategy.handlers';
import { registerMarketCacheHandlers } from './handlers/market-cache.handlers';
import { registerQuantResearchHandlers } from './handlers/quant-research.handlers';
import { registerPortfolioHandlers } from './handlers/portfolio.handlers';
import { registerSettingsHandlers } from './handlers/settings.handlers';
import { registerSipHandlers } from './handlers/sip.handlers';
import { registerUpdaterHandlers } from './handlers/updater.handlers';
import { registerWorkspaceHandlers } from './handlers/workspace.handlers';
import { notifyDueSipOccurrences, notifyLofArbitrageAlerts, notifyTriggeredAlerts } from './notifications';
import { activeStreamCancels, IPC_PUSH_CHANNELS } from './shared';

const SIP_SCAN_INTERVAL_MS = 60_000;
const LOF_POLL_INTERVAL_MS = 180_000;

export function registerIpcHandlers(window: BrowserWindow, service: ServiceHost, updater: UpdateManager): () => void {
  const context = { window, service, updater };

  registerWorkspaceHandlers(context);
  registerTradingSystemHandlers(context);
  registerSettingsHandlers(context);
  registerMarketHandlers(context);
  registerLonghubangHandlers(context);
  registerStockStrategyHandlers(context);
  const disposeMarketCache = registerMarketCacheHandlers(window);
  registerQuantResearchHandlers(context);
  registerPortfolioHandlers(context);
  registerTradeSnapshotHandlers(context);
  registerAccountsHandlers(context);
  registerSipHandlers(context);
  registerLofArbitrageHandlers(context);
  registerUpdaterHandlers(context);

  const unsubscribeQuotes = service.subscribe((event) => {
    if (window.isDestroyed()) return;
    if (event.type === 'quotes') window.webContents.send(ipcChannels.watchlistQuotesChanged, event.snapshot);
    if (event.type === 'alerts-triggered') notifyTriggeredAlerts(window, event.events);
  });

  const pollBackgroundTasks = (): void => {
    if (window.isDestroyed()) return;
    void service.request('tradingSystem.autoReview', {}).catch(() => undefined);
    void service
      .request('sip.scanDue', {})
      .then((result) => notifyDueSipOccurrences(window, result.newlyDueOccurrences))
      .catch(() => undefined);
    void service
      .request('lofArbitrage.pollActive', {})
      .then((result) => notifyLofArbitrageAlerts(window, result.newlyTriggered))
      .catch(() => undefined);
  };

  const sipScanTimer = setInterval(pollBackgroundTasks, SIP_SCAN_INTERVAL_MS);
  const lofPollTimer = setInterval(() => {
    if (window.isDestroyed()) return;
    void service
      .request('lofArbitrage.pollActive', {})
      .then((result) => notifyLofArbitrageAlerts(window, result.newlyTriggered))
      .catch(() => undefined);
  }, LOF_POLL_INTERVAL_MS);
  pollBackgroundTasks();

  const unsubscribeUpdater = updater.subscribe((state) => {
    if (!window.isDestroyed()) window.webContents.send(ipcChannels.updateState, state);
  });

  return () => {
    disposeMarketCache();
    clearInterval(sipScanTimer);
    clearInterval(lofPollTimer);
    unsubscribeUpdater();
    unsubscribeQuotes();
    for (const streamId of [...activeStreamCancels.keys()]) {
      activeStreamCancels.get(streamId)?.();
      activeStreamCancels.delete(streamId);
    }
    for (const channel of Object.values(ipcChannels)) {
      if (IPC_PUSH_CHANNELS.has(channel)) continue;
      ipcMain.removeHandler(channel);
    }
  };
}
