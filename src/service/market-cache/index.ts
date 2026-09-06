import type { CacheWorkerRequest, CacheWorkerResponse } from '../../shared/market-cache/protocol';
import { MarketCacheService } from './cache-service';

// A separate Electron utility process: this entry never opens AppService or app.sqlite.
const port = (
  process as unknown as {
    parentPort: {
      on(event: 'message', listener: (event: { data: CacheWorkerRequest }) => void): void;
      postMessage(message: CacheWorkerResponse): void;
    };
  }
).parentPort;
let service: MarketCacheService | undefined;
port.on('message', ({ data }) => {
  if (data.type === 'init') {
    try {
      if (service) throw new Error('行情服务已经初始化');
      service = new MarketCacheService(data.dataDir);
      port.postMessage({ type: 'ready' });
    } catch (error) {
      port.postMessage({ type: 'fatal', error: error instanceof Error ? error.message : '行情服务启动失败' });
    }
    return;
  }
  try {
    if (!service) throw new Error('行情服务尚未就绪');
    port.postMessage({ type: 'response', id: data.id, state: service.execute(data.command) });
  } catch (error) {
    port.postMessage({ type: 'error', id: data.id, error: error instanceof Error ? error.message : '行情请求失败' });
  }
});
