import path from 'node:path';
import { app } from 'electron';
import { APP_NAME } from '../shared/brand';

/** 各运行环境共用业务数据；Electron userData 可独立存放运行缓存和单实例锁。 */
export function getAppDataPath(): string {
  return path.join(app.getPath('appData'), APP_NAME);
}
