import { ipcMain } from 'electron';
import { ipcChannels } from '../../../shared/ipc-channels';
import type { SystemApi } from '../../../shared/trading-system/types';
import { assertTrustedSender } from '../shared';
import type { IpcHandlerContext } from '../types';
export function registerTradingSystemHandlers({ window, service }: IpcHandlerContext): void {
  ipcMain.handle(ipcChannels.tradingSystemAnalyzeAutomation, (event, input: Parameters<SystemApi['analyzeAutomation']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.analyzeAutomation', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemSnapshot, (event) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.snapshot', {});
  });
  ipcMain.handle(ipcChannels.tradingSystemSave, (event, input: Parameters<SystemApi['save']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.save', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemConfigure, (event, input: Parameters<SystemApi['configure']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.configure', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemAssign, (event, input: Parameters<SystemApi['assign']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.assign', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemDraft, (event, input: Parameters<SystemApi['draft']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.draft', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemEvaluate, (event, input: Parameters<SystemApi['evaluate']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.evaluate', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemSuggestAssignments, (event, input: Parameters<SystemApi['suggestAssignments']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.suggestAssignments', input);
  });
  ipcMain.handle(ipcChannels.tradingSystemResolveDuplicate, (event, input: Parameters<SystemApi['resolveDuplicate']>[0]) => {
    assertTrustedSender(event, window);
    return service.request('tradingSystem.resolveDuplicate', input);
  });
}
