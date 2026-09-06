import { getAppDataPath } from './app-data';
import { randomUUID } from 'node:crypto';
import { utilityProcess, type UtilityProcess } from 'electron';
import modulePath from '../service/market-cache/index?modulePath';
import type { MarketCacheCommand } from '../shared/market-cache/contracts';
import type { CacheWorkerResponse } from '../shared/market-cache/protocol';
import type { MarketCacheState } from '../shared/market-cache/types';

export class MarketCacheHost {
  private child: UtilityProcess | null = null;
  private starting: Promise<void> | null = null;
  private disposed = false;
  private readonly pending = new Map<
    string,
    {
      resolve: (state: MarketCacheState) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  private start(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('行情服务已关闭'));
    if (this.starting) return this.starting;
    if (this.child) return Promise.resolve();
    const child = utilityProcess.fork(modulePath, [], {
      serviceName: '独立日线行情缓存',
      stdio: 'ignore',
      allowLoadingUnsignedLibraries: process.platform === 'darwin',
    });
    this.child = child;
    const ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          reject(error);
          child.kill();
        } else resolve();
      };
      const timer = setTimeout(() => finish(new Error('独立行情服务启动超时')), 15_000);
      child.on('message', (message: CacheWorkerResponse) => {
        if (message.type === 'ready') {
          finish();
          return;
        }
        if (message.type === 'fatal') {
          finish(new Error(message.error));
          return;
        }
        const pending = this.pending.get(message.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if (message.type === 'error') pending.reject(new Error(message.error));
        else pending.resolve(message.state);
      });
      child.on('exit', (code) => {
        const error = new Error(`独立行情服务退出（${code}），可重试；已提交日线会保留`);
        finish(error);
        if (this.child === child) this.child = null;
        this.rejectPending(error);
      });
      child.on('error', (_type, location, report) => {
        const error = new Error(`行情进程错误：${location} ${report}`);
        finish(error);
        this.rejectPending(error);
        child.kill();
      });
      child.postMessage({ type: 'init', dataDir: getAppDataPath() });
    });
    this.starting = ready.finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async request(command: MarketCacheCommand): Promise<MarketCacheState> {
    await this.start();
    if (!this.child || this.disposed) throw new Error('独立行情服务不可用，请重试');
    const child = this.child;
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('行情请求超时，请刷新状态后再操作'));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.postMessage({ type: 'request', id, command });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error('行情请求发送失败'));
      }
    });
  }
  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
  dispose(): void {
    this.disposed = true;
    this.rejectPending(new Error('行情服务已关闭'));
    this.child?.kill();
    this.child = null;
  }
}
