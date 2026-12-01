import { abilityAccessCtrl, bundleManager, common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { reminderAgentManager } from '@kit.BackgroundTasksKit';
import { OkResult, PluginError, requireId } from './Shared';

interface StoredNotification {
  id: string;
  title: string;
  body: string;
  at: number;
  data: string;
  reminderId: number;
}

export class NotificationPermission {
  status: string = 'unsupported';
}

export class NotificationId {
  id: string = '';
}

export class NotificationEntry {
  id: string = '';
  title: string = '';
  body: string = '';
  at: number = 0;
  data: Object | null = null;
}

export class NotificationList {
  notifications: NotificationEntry[] = [];
}

const STORE = 'appshell-local-notifications';
const STORE_KEY = 'items';
const MAX_PENDING = 64;

function notificationIdFor(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index++) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 2147483647 + 1;
}

export class LocalNotificationsPlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private granted(): boolean {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      return abilityAccessCtrl.createAtManager().checkAccessTokenSync(info.appInfo.accessTokenId,
        'ohos.permission.PUBLISH_AGENT_REMINDER') === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    } catch {
      return false;
    }
  }

  private store(): preferences.Preferences {
    return preferences.getPreferencesSync(this.context, { name: STORE });
  }

  private read(): StoredNotification[] {
    try {
      const raw = this.store().getSync(STORE_KEY, '[]') as string;
      return JSON.parse(raw) as StoredNotification[];
    } catch {
      return [];
    }
  }

  private async write(items: StoredNotification[]): Promise<void> {
    const store = this.store();
    store.putSync(STORE_KEY, JSON.stringify(items));
    await store.flush();
  }

  async request(): Promise<Object> {
    const result = new NotificationPermission();
    result.status = this.granted() ? 'granted' : 'denied';
    return result;
  }

  async schedule(id: string, title: string, body: string, at: number, data: Object | null): Promise<Object> {
    requireId(id, 'id');
    if (typeof title !== 'string' || title.length === 0) throw new PluginError('INVALID_ARGUMENT', 'Invalid title');
    if (typeof body !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Invalid body');
    if (!Number.isSafeInteger(at) || at <= Date.now()) {
      throw new PluginError('INVALID_ARGUMENT', 'at must be a timestamp in the future');
    }
    if (!this.granted()) throw new PluginError('PERMISSION_DENIED', 'Notification permission is not granted');
    const items = this.read();
    if (items.length >= MAX_PENDING) throw new PluginError('INVALID_ARGUMENT', 'Too many scheduled notifications');
    const existing = items.find(item => item.id === id);
    if (existing) throw new PluginError('INVALID_ARGUMENT', 'Notification id already scheduled');
    const request: reminderAgentManager.ReminderRequestTimer = {
      reminderType: reminderAgentManager.ReminderType.REMINDER_TYPE_TIMER,
      triggerTimeInSeconds: Math.max(1, Math.ceil((at - Date.now()) / 1000)),
      title: title,
      content: body,
      notificationId: notificationIdFor(id),
    };
    let reminderId = -1;
    try {
      reminderId = await reminderAgentManager.publishReminder(request);
    } catch {
      throw new PluginError('FAILED', 'Unable to schedule notification');
    }
    const stored: StoredNotification = {
      id: id, title: title, body: body, at: at, data: JSON.stringify(data), reminderId: reminderId,
    };
    items.push(stored);
    await this.write(items);
    const result = new NotificationId();
    result.id = id;
    return result;
  }

  async cancel(id: string): Promise<Object> {
    requireId(id, 'id');
    const items = this.read();
    const kept: StoredNotification[] = [];
    for (const item of items) {
      if (item.id === id) {
        try { await reminderAgentManager.cancelReminder(item.reminderId); } catch { /* Already delivered or gone. */ }
      } else {
        kept.push(item);
      }
    }
    await this.write(kept);
    return new OkResult();
  }

  async cancelAll(): Promise<Object> {
    for (const item of this.read()) {
      try { await reminderAgentManager.cancelReminder(item.reminderId); } catch { /* Already delivered or gone. */ }
    }
    await this.write([]);
    return new OkResult();
  }

  async list(): Promise<Object> {
    const result = new NotificationList();
    for (const item of this.read()) {
      const entry = new NotificationEntry();
      entry.id = item.id;
      entry.title = item.title;
      entry.body = item.body;
      entry.at = item.at;
      try { entry.data = JSON.parse(item.data) as Object; } catch { entry.data = null; }
      result.notifications.push(entry);
    }
    return result;
  }
}
