import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CacheInstrument,
  CacheIssue,
  CacheJob,
  CacheScanReport,
  CacheWindow,
  MarketCacheState,
} from '../../shared/market-cache/types';
import type { StockBacktestResult, StrategyBar, StrategySeries } from '../../shared/strategy/types';

const APPLICATION_ID = 0x54444d43;
const BENCHMARK_KEY = '@000300';
export interface CachedInstrument extends CacheInstrument {
  checkedThrough: string | null;
  fullCheckedAt: string | null;
  firstDate: string | null;
  lastDate: string | null;
  barCount: number;
  error: string | null;
}

export class MarketCacheDatabase {
  readonly filePath: string;
  private readonly db: DatabaseSync;
  constructor(dataDir: string) {
    const directory = path.join(dataDir, 'market-cache', 'v1');
    mkdirSync(directory, { recursive: true });
    this.filePath = path.join(directory, 'daily.sqlite');
    this.db = new DatabaseSync(this.filePath, { timeout: 1000, allowExtension: false, defensive: true });
    try {
      const appId = this.db.prepare('PRAGMA application_id').get()!.application_id;
      const version = this.db.prepare('PRAGMA user_version').get()!.user_version;
      const tables = this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get()!.n;
      if ((tables !== 0 && appId !== APPLICATION_ID) || (version !== 0 && version !== 1))
        throw new Error('行情缓存格式不兼容，未修改数据库');
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS instruments (
          symbol TEXT PRIMARY KEY, name TEXT NOT NULL, board TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
          checkedThrough TEXT, fullCheckedAt TEXT, firstDate TEXT, lastDate TEXT,
          barCount INTEGER NOT NULL DEFAULT 0, error TEXT
        );
        CREATE TABLE IF NOT EXISTS bars (
          symbol TEXT NOT NULL, date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL,
          low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL, rawOpen REAL NOT NULL, rawClose REAL NOT NULL,
          PRIMARY KEY(symbol, date)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        PRAGMA application_id = ${APPLICATION_ID};
        PRAGMA user_version = 1;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  private atomic(work: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  getMeta<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }
  setMeta(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }
  setUniverse(stocks: CacheInstrument[]): void {
    this.atomic(() => {
      this.db.exec('UPDATE instruments SET active = 0');
      const upsert = this.db.prepare(`INSERT INTO instruments(symbol,name,board) VALUES (?,?,?)
        ON CONFLICT(symbol) DO UPDATE SET name=excluded.name,board=excluded.board,active=1`);
      for (const stock of stocks) upsert.run(stock.symbol, stock.name, stock.board);
    });
  }
  listInstruments(): CachedInstrument[] {
    return this.db.prepare('SELECT * FROM instruments WHERE active = 1 ORDER BY symbol').all() as unknown as CachedInstrument[];
  }
  getSeries(symbol: string, benchmark = false): StrategySeries {
    const key = benchmark ? BENCHMARK_KEY : symbol;
    const name = benchmark
      ? '沪深300'
      : ((this.db.prepare('SELECT name FROM instruments WHERE symbol=?').get(symbol)?.name as string) ?? symbol);
    return {
      symbol,
      name,
      bars: this.db
        .prepare('SELECT date,open,high,low,close,volume,rawOpen,rawClose FROM bars WHERE symbol=? ORDER BY date')
        .all(key) as unknown as StrategyBar[],
    };
  }
  saveSeries(series: StrategySeries, window: CacheWindow, replace: boolean, benchmark = false): void {
    const symbol = benchmark ? BENCHMARK_KEY : series.symbol;
    const bars = series.bars.filter((bar) => bar.date >= window.startDate && bar.date <= window.endDate);
    if (!bars.length) throw new Error(`${series.symbol} 在缓存窗口内没有日线`);
    this.atomic(() => {
      if (replace) this.db.prepare('DELETE FROM bars WHERE symbol=?').run(symbol);
      const upsert = this.db.prepare(`INSERT INTO bars VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(symbol,date) DO UPDATE SET
        open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume=excluded.volume,
        rawOpen=excluded.rawOpen,rawClose=excluded.rawClose`);
      for (const bar of bars)
        upsert.run(symbol, bar.date, bar.open, bar.high, bar.low, bar.close, bar.volume, bar.rawOpen, bar.rawClose);
      this.db.prepare('DELETE FROM bars WHERE symbol=? AND (date < ? OR date > ?)').run(symbol, window.startDate, window.endDate);
      if (!benchmark) {
        const summary = this.db
          .prepare('SELECT MIN(date) AS firstDate,MAX(date) AS lastDate,COUNT(*) AS barCount FROM bars WHERE symbol=?')
          .get(symbol)!;
        this.db
          .prepare(
            `UPDATE instruments SET checkedThrough=?,firstDate=?,lastDate=?,barCount=?,error=NULL,
          fullCheckedAt=CASE WHEN ? THEN ? ELSE fullCheckedAt END WHERE symbol=?`,
          )
          .run(window.endDate, summary.firstDate!, summary.lastDate!, summary.barCount!, replace ? 1 : 0, window.endDate, symbol);
      }
    });
  }
  setError(symbol: string, error: string): void {
    this.db.prepare('UPDATE instruments SET error=? WHERE symbol=?').run(error.slice(0, 500), symbol);
  }
  setWindow(window: CacheWindow, benchmark: StrategySeries): void {
    // Complete each stock write separately; never delete another stock's rows while repairing a partial download.
    this.saveSeries(benchmark, window, true, true);
    this.atomic(() => {
      this.db.prepare('DELETE FROM bars WHERE date < ? OR date > ?').run(window.startDate, window.endDate);
      this.db
        .exec(`DELETE FROM bars WHERE symbol != '${BENCHMARK_KEY}' AND symbol IN (SELECT symbol FROM instruments WHERE active=0);
        DELETE FROM instruments WHERE active=0;
        UPDATE instruments SET
          firstDate=(SELECT MIN(date) FROM bars WHERE bars.symbol=instruments.symbol),
          lastDate=(SELECT MAX(date) FROM bars WHERE bars.symbol=instruments.symbol),
          barCount=(SELECT COUNT(*) FROM bars WHERE bars.symbol=instruments.symbol);`);
      this.setMeta('window', window);
    });
  }
  finishSync(at: string): void {
    this.setMeta('lastSyncAt', at);
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  }
  clear(): void {
    this.atomic(() => this.db.exec('DELETE FROM bars; DELETE FROM instruments; DELETE FROM meta;'));
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
  }
  state(job: CacheJob | null): MarketCacheState {
    const window = this.getMeta<CacheWindow>('window');
    const stocks = this.listInstruments();
    const boards = { 'sh-main': 0, 'sz-main': 0, chinext: 0 };
    const issues: CacheIssue[] = [];
    let readyCount = 0;
    for (const stock of stocks) {
      boards[stock.board]++;
      const reason =
        stock.error ??
        (stock.lastDate !== window?.endDate
          ? '缺少信号日行情（可能停牌或尚未更新）'
          : stock.barCount < 61
            ? '不足 61 根日线'
            : null);
      if (reason && issues.length < 100) issues.push({ symbol: stock.symbol, name: stock.name, reason });
      if (!reason) readyCount++;
    }
    let bytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        bytes += statSync(`${this.filePath}${suffix}`).size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return {
      window,
      instrumentCount: stocks.length,
      barCount: stocks.reduce((n, stock) => n + stock.barCount, 0),
      readyCount,
      failedCount: stocks.filter((stock) => stock.error).length,
      bytes,
      boards,
      issues,
      lastSyncAt: this.getMeta<string>('lastSyncAt'),
      job: job ? { ...job } : null,
      lastScan: this.getMeta<CacheScanReport>('lastScan'),
      lastBacktest: this.getMeta<StockBacktestResult>('lastBacktest'),
    };
  }
}
