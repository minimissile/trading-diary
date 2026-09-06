import { app, BrowserWindow, protocol } from 'electron';
import { mkdirSync } from 'node:fs';
import { getAppDataPath } from './app-data';
import { applyAppBranding, applyDockBranding } from './app-branding';
import { registerIpcHandlers } from './ipc';
import { registerProtocolHandlers } from './protocols';
import { ServiceHost } from './service-host';
import { UpdateManager } from './updater/update-manager';
import { createMainWindow } from './window';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
  {
    scheme: 'app-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

applyAppBranding();

// 仅隔离 Electron 运行目录和单实例锁，业务数据库始终共用。
if (!app.isPackaged) {
  const developmentDataPath = `${getAppDataPath()}-dev`;
  mkdirSync(developmentDataPath, { recursive: true });
  app.setPath('userData', developmentDataPath);
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

const service = new ServiceHost();
const updater = new UpdateManager();
let mainWindow: BrowserWindow | null = null;
let disposeIpc: (() => void) | null = null;
let disposeProtocols: (() => void) | null = null;

async function bootstrap(): Promise<void> {
  await app.whenReady();
  app.setAppUserModelId('com.tradingdiary.desktop');
  applyDockBranding();

  await service.start(getAppDataPath());
  disposeProtocols = registerProtocolHandlers(service);

  mainWindow = createMainWindow();
  disposeIpc = registerIpcHandlers(mainWindow, service, updater);
  updater.start();
}

function reregisterIpcHandlers(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  disposeIpc?.();
  disposeIpc = registerIpcHandlers(mainWindow, service, updater);
}

if (import.meta.hot) {
  import.meta.hot.accept('./ipc', () => {
    reregisterIpcHandlers();
  });
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    reregisterIpcHandlers();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createMainWindow();
    reregisterIpcHandlers();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  disposeIpc?.();
  disposeProtocols?.();
  updater.stop();
  service.stop();
});

if (singleInstance) {
  void bootstrap().catch((error: unknown) => {
    console.error('应用启动失败', error);
    app.exit(1);
  });
}
