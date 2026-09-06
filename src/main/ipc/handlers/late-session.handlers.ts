import { getAppDataPath } from '../../app-data';
import { ipcMain } from 'electron';
import { LateSessionService } from '../../../service/strategy/late-session-service';
import { ipcChannels } from '../../../shared/ipc-channels';
import type { LateSessionSettings } from '../../../shared/strategy/late-session';
import { assertTrustedSender } from '../shared';
import type { IpcHandlerContext } from '../types';

export function registerLateSessionHandlers({ window }: IpcHandlerContext): void {
  let store: LateSessionService | undefined;
  const getStore = (): LateSessionService => (store ??= new LateSessionService(getAppDataPath()));
  ipcMain.handle(ipcChannels.lateSessionState, (event) => {
    assertTrustedSender(event, window);
    return getStore().getState();
  });
  ipcMain.handle(ipcChannels.lateSessionSave, (event, input: LateSessionSettings) => {
    assertTrustedSender(event, window);
    return getStore().saveSettings(input);
  });
  ipcMain.handle(ipcChannels.lateSessionScan, (event, input: { symbols: string[] }) => {
    assertTrustedSender(event, window);
    return getStore().scan(input);
  });
  ipcMain.handle(ipcChannels.lateSessionImport, (event, input: unknown) => {
    assertTrustedSender(event, window);
    return getStore().importData(input);
  });
  ipcMain.handle(ipcChannels.lateSessionBacktest, (event) => {
    assertTrustedSender(event, window);
    return getStore().backtest();
  });
}
