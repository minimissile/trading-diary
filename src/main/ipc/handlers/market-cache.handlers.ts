import { ipcMain, type BrowserWindow } from 'electron';
import { ipcChannels } from '../../../shared/ipc-channels';
import { marketCacheCommandSchema } from '../../../shared/market-cache/contracts';
import { MarketCacheHost } from '../../market-cache-host';
import { assertTrustedSender } from '../shared';

export function registerMarketCacheHandlers(window: BrowserWindow): () => void {
  const host = new MarketCacheHost();
  ipcMain.handle(ipcChannels.marketCache, (event, input: unknown) => {
    assertTrustedSender(event, window);
    return host.request(marketCacheCommandSchema.parse(input));
  });
  return () => host.dispose();
}
