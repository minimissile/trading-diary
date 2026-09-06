import { randomUUID } from 'node:crypto';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import serviceModulePath from '../service/index?modulePath';
import type { WatchlistQuoteSnapshot } from '../shared/market/quote-stream';
import type {
  MainToServiceMessage,
  ServiceContract,
  ServiceMethod,
  ServiceResponse,
  ServiceStreamEvent,
  ServiceStreamMethod,
  ServiceStreamParams,
  ServiceStreamResult,
  ServiceToMainMessage,
  ServicePushEvent,
} from '../shared/service.types';

const START_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const BACKUP_REQUEST_TIMEOUT_MS = 120_000;
/** 单次 AI 识图（LLM vision 默认 60s + 解析缓冲）。 */
const AI_VISION_REQUEST_TIMEOUT_MS = 120_000;
/** 持仓多图识图：按序调用 vision，最多 20 张。 */
const LEDGER_AI_RECOGNIZE_TIMEOUT_MS = 600_000;

const REQUEST_TIMEOUT_BY_METHOD: Partial<Record<ServiceMethod, number>> = {
  'tradingSystem.analyzeAutomation': 180_000,
  'tradingSystem.draft': 180_000,
  'tradingSystem.evaluate': 180_000,
  'tradingSystem.suggestAssignments': 180_000,
  'quantResearch.scan': 180_000,
  'quantResearch.toolRun': 360_000,
  'stockStrategy.screen': 180_000,
  'stockStrategy.backtest': 180_000,
  'backup.export': BACKUP_REQUEST_TIMEOUT_MS,
  'backup.import': BACKUP_REQUEST_TIMEOUT_MS,
  'portfolio.recognizeLedgerImportScreenshots': LEDGER_AI_RECOGNIZE_TIMEOUT_MS,
  'portfolio.previewLedgerAiImport': AI_VISION_REQUEST_TIMEOUT_MS,
  'portfolio.commitLedgerAiImport': AI_VISION_REQUEST_TIMEOUT_MS,
  'sip.recognizeImportScreenshot': AI_VISION_REQUEST_TIMEOUT_MS,
};

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

interface ActiveStream {
  method: ServiceStreamMethod;
  emit: (event: ServiceStreamEvent) => void;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class ServiceHost {
  private child: UtilityProcess | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly activeStreams = new Map<string, ActiveStream>();
  private ready = false;
  private readonly pushListeners = new Set<(event: ServicePushEvent) => void>();
  private pendingPushes: ServicePushEvent[] = [];
  private latestQuotes?: WatchlistQuoteSnapshot;

  subscribe(listener: (event: ServicePushEvent) => void): () => void {
    this.pushListeners.add(listener);
    for (const event of this.pendingPushes) listener(event);
    this.pendingPushes = [];
    return () => {
      this.pushListeners.delete(listener);
    };
  }

  async start(dataDir: string): Promise<void> {
    if (this.child) return;

    const child = utilityProcess.fork(serviceModulePath, [], {
      serviceName: '交易日记后台服务',
      stdio: 'pipe',
      allowLoadingUnsignedLibraries: process.platform === 'darwin',
    });

    this.child = child;
    const verboseServiceLogs = process.env.TRADING_DIARY_VERBOSE === '1';
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!verboseServiceLogs) return;
      console.info('[service]', chunk.toString().trimEnd());
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trimEnd();
      if (!text) return;
      if (!verboseServiceLogs && text.includes('ExperimentalWarning: SQLite')) return;
      console.error('[service]', text);
    });
    child.on('message', (message: ServiceToMainMessage) => this.handleMessage(message));
    child.on('exit', (code) => this.handleExit(code));

    await new Promise<void>((resolve, reject) => {
      const finish = (callback: () => void): void => {
        clearTimeout(timeout);
        child.off('message', onMessage);
        child.off('exit', onExit);
        child.off('error', onError);
        callback();
      };

      const timeout = setTimeout(() => finish(() => reject(new Error('后台服务启动超时'))), START_TIMEOUT_MS);

      const onMessage = (message: ServiceToMainMessage): void => {
        if (message.type === 'service:ready') {
          finish(resolve);
        }
        if (message.type === 'service:fatal') {
          finish(() => reject(new Error(message.message)));
        }
      };

      const onExit = (code: number): void => {
        finish(() => reject(new Error(`后台服务在启动期间退出，退出码：${code}`)));
      };

      const onError = (type: 'FatalError', location: string, report: string): void => {
        finish(() => reject(new Error(`${location} 发生 ${type}：${report}`)));
      };

      child.on('message', onMessage);
      child.on('exit', onExit);
      child.on('error', onError);
      this.post({ type: 'service:init', dataDir, appVersion: app.getVersion() });
    });
  }

  async request<M extends ServiceMethod>(method: M, params: ServiceContract[M]['params']): Promise<ServiceContract[M]['result']> {
    if (!this.child || !this.ready) throw new Error('后台服务尚未就绪');

    const id = randomUUID();
    const timeoutMs = REQUEST_TIMEOUT_BY_METHOD[method] ?? REQUEST_TIMEOUT_MS;
    const result = new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`后台服务请求超时：${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
    });

    this.post({
      type: 'service:request',
      request: { id, method, params } as never,
    });

    return (await result) as ServiceContract[M]['result'];
  }

  startStream<M extends ServiceStreamMethod>(
    method: M,
    params: ServiceStreamParams[M],
    streamId: string,
    handlers: {
      onChunk: (delta: string) => void;
      onDone: (result: ServiceStreamResult[M]) => void;
      onError: (error: { code: string; message: string }) => void;
    },
  ): { streamId: string; cancel: () => void } {
    if (!this.child || !this.ready) throw new Error('后台服务尚未就绪');

    const cancel = (): void => {
      this.activeStreams.delete(streamId);
      this.post({ type: 'service:stream-cancel', streamId });
    };

    const promise = new Promise<ServiceStreamResult[M]>((resolve, reject) => {
      this.activeStreams.set(streamId, {
        method,
        emit: (event) => {
          if (event.type === 'chunk') handlers.onChunk(event.delta);
          if (event.type === 'done') {
            this.activeStreams.delete(streamId);
            handlers.onDone(event.result as ServiceStreamResult[M]);
            resolve(event.result as ServiceStreamResult[M]);
          }
          if (event.type === 'error') {
            this.activeStreams.delete(streamId);
            const error = { code: event.code, message: event.message };
            handlers.onError(error);
            reject(new Error(`${event.code}: ${event.message}`));
          }
        },
        resolve: (value) => resolve(value as ServiceStreamResult[M]),
        reject,
      });
    });

    void promise.catch(() => undefined);

    this.post({
      type: 'service:stream-request',
      streamId,
      method,
      params,
    });

    return { streamId, cancel };
  }

  stop(): void {
    if (!this.child) return;
    this.post({ type: 'service:shutdown' });
    this.child = null;
    this.ready = false;
  }

  private post(message: MainToServiceMessage): void {
    this.child?.postMessage(message);
  }

  private handleMessage(message: ServiceToMainMessage): void {
    if (message.type === 'service:ready') {
      this.ready = true;
      return;
    }

    if (message.type === 'service:fatal') {
      this.markQuotesUnavailable(message.message);
      this.rejectAll(new Error(message.message));
      return;
    }

    if (message.type === 'service:stream-event') {
      this.activeStreams.get(message.streamId)?.emit(message.event);
      return;
    }

    if (message.type === 'service:push') {
      if (message.event.type === 'quotes') this.latestQuotes = message.event.snapshot;
      if (!this.pushListeners.size && message.event.type === 'alerts-triggered') this.pendingPushes.push(message.event);
      for (const listener of this.pushListeners) listener(message.event);
      return;
    }

    this.settleResponse(message.response);
  }

  private settleResponse(response: ServiceResponse): void {
    const request = this.pending.get(response.id);
    if (!request) return;

    clearTimeout(request.timeout);
    this.pending.delete(response.id);

    if (response.ok) request.resolve(response.data);
    else request.reject(new Error(`${response.error.code}: ${response.error.message}`));
  }

  private handleExit(code: number): void {
    this.child = null;
    this.ready = false;
    this.markQuotesUnavailable('后台服务已退出，请重启应用恢复行情监听');
    this.rejectAll(new Error(`后台服务已退出，退出码：${code}`));
  }

  private markQuotesUnavailable(message: string): void {
    if (!this.latestQuotes) return;
    this.latestQuotes = {
      revision: this.latestQuotes.revision + 1,
      quotes: this.latestQuotes.quotes.map((quote) => ({ ...quote, streamState: 'reconnecting' })),
      subscriptions: this.latestQuotes.subscriptions.map((entry) => ({ ...entry, state: 'reconnecting', message })),
    };
    for (const listener of this.pushListeners) listener({ type: 'quotes', snapshot: this.latestQuotes });
  }

  private rejectAll(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(error);
    }
    this.pending.clear();

    for (const stream of this.activeStreams.values()) {
      stream.reject(error);
    }
    this.activeStreams.clear();
  }
}
