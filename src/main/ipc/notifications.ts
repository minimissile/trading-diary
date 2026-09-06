import { Notification, type BrowserWindow } from 'electron';
import { ipcChannels } from '../../shared/ipc-channels';
import type { AlertEvent } from '../../shared/alerts/event-types';
import type { LofArbitrageAlertEvent } from '../../shared/lof-arbitrage/types';
import type { FundSipOccurrenceView } from '../../shared/sip/types';

type ReminderNotificationKind = 'trade-alert' | 'sip-due' | 'lof-arbitrage';

function notifyRenderer(window: BrowserWindow, kind: ReminderNotificationKind, count: number): void {
  if (window.isDestroyed()) return;
  window.webContents.send(ipcChannels.reminderTriggered, { kind, count });
  window.webContents.send(ipcChannels.workspaceChanged);
}

export function notifyTriggeredAlerts(window: BrowserWindow, events: readonly AlertEvent[]): void {
  if (events.length === 0) return;

  if (Notification.isSupported()) {
    for (const event of events) {
      const notification = new Notification({
        title: `${event.symbol} · 提醒已触发`,
        body: `${event.title}｜触发价 ${event.triggerPrice}，${event.movingAverage ? '均线价' : '目标价'} ${event.targetPrice}`,
        silent: true,
      });
      notification.on('click', () => {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      notification.show();
    }
  }

  notifyRenderer(window, 'trade-alert', events.length);
}

export function notifyDueSipOccurrences(window: BrowserWindow, occurrences: readonly FundSipOccurrenceView[]): void {
  if (occurrences.length === 0) return;

  if (Notification.isSupported()) {
    for (const occurrence of occurrences) {
      const notification = new Notification({
        title: `${occurrence.symbol} · 定投待确认`,
        body: `${occurrence.planName}｜计划扣款 ¥${occurrence.plannedAmount.toFixed(2)} · ${occurrence.scheduledDate}`,
        silent: true,
      });
      notification.on('click', () => {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      notification.show();
    }
  }

  notifyRenderer(window, 'sip-due', occurrences.length);
}

export function notifyLofArbitrageAlerts(window: BrowserWindow, events: readonly LofArbitrageAlertEvent[]): void {
  if (events.length === 0) return;

  if (Notification.isSupported()) {
    for (const event of events) {
      const premiumText = `${(event.premiumRate * 100).toFixed(2)}%`;
      const notification = new Notification({
        title: `${event.symbol} · LOF 套利提醒`,
        body: `${event.title}｜溢价率 ${premiumText}${event.recommendedPathLabel ? ` · ${event.recommendedPathLabel}` : ''}`,
        silent: true,
      });
      notification.on('click', () => {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      notification.show();
    }
  }

  notifyRenderer(window, 'lof-arbitrage', events.length);
}
