import type { MarketCacheCommand } from './contracts';
import type { MarketCacheState } from './types';

export type CacheWorkerRequest = { type: 'init'; dataDir: string } | { type: 'request'; id: string; command: MarketCacheCommand };
export type CacheWorkerResponse =
  | { type: 'ready' }
  | { type: 'fatal'; error: string }
  | { type: 'response'; id: string; state: MarketCacheState }
  | { type: 'error'; id: string; error: string };
