/**
 * 桌面通知：桌面端(Tauri)走 tauri-plugin-notification,浏览器走 Web Notification。
 *
 * 为什么要分叉:Tauri 的 WebView2 里 Web Notification API 常年被判 denied
 * （issue #4「系统通知显示已拒绝」），必须改走系统通知插件才弹得出来。
 */
import { t } from '../i18n';
import { containsAnySecret } from './botLookAround';
import { isTauri } from './http';
import { stripMarkdownToPlain } from './workCardDigest';

/** Keep the complete result in the task. The OS notification is a plain-text preview. */
export function butlerNotificationBody(text: string, failed = false): string {
  if (failed) return t('agent.routines.notificationFailed');
  const plain = stripMarkdownToPlain(text.replace(/^#{1,6}[ \t]+/gm, ''));
  if (!plain || /^(?:\{|\[\s*[{"])/.test(plain) || containsAnySecret(text) || /<(?:rocketx_|untrusted_)/i.test(text)) {
    return t('agent.cognition.openForDetails');
  }
  return plain.length <= 160 ? plain : plain.slice(0, 159).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

export interface DesktopNotifyOptions {
  title: string;
  body: string;
  /** 浏览器端用于去重(同一条消息不重复弹);桌面端插件不支持,忽略 */
  tag?: string;
  /** 浏览器端点击回调；Windows 桌面端通过 rid 走原生导航事件 */
  onClick?: () => void;
  /** Windows 桌面端点击通知后打开的 Rocket.Chat 房间 */
  rid?: string;
  /** Windows 桌面端点击通知后定位的消息 */
  mid?: string;
}

export type NotifyPermissionStatus = 'granted' | 'denied' | 'unavailable';

const NOTIFY_PERMISSION_CACHE_KEY = 'rcx-notification-permission';

function readCachedNotifyPermission(): boolean | null {
  try {
    const value = localStorage.getItem(NOTIFY_PERMISSION_CACHE_KEY);
    return value === 'granted' ? true : value === 'denied' ? false : null;
  } catch {
    return null;
  }
}

function cacheNotifyPermission(granted: boolean): void {
  try {
    localStorage.setItem(NOTIFY_PERMISSION_CACHE_KEY, granted ? 'granted' : 'denied');
  } catch {
    // 无痕模式或存储不可用时仍以本次原生查询结果为准。
  }
}

/** WebView2 的 Notification.permission 可能恒为 denied，桌面端状态必须问原生插件。 */
async function tauriPermissionGranted(): Promise<boolean> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    const result = await invoke<boolean | null>('plugin:notification|is_permission_granted');
    if (result === true || result === false) {
      cacheNotifyPermission(result);
      return result;
    }
    // Prompt 状态代表系统还未授权，不能被旧缓存误判成已开启。
    return false;
  } catch {
    // 旧版插件或启动早期 IPC 暂不可用时，用上次确认过的状态恢复 UI。
    return readCachedNotifyPermission() === true;
  }
}

/** 申请通知权限并保留 denied/unavailable 等真实结果，供首次设置逐项展示。 */
export async function requestNotifyPermissionStatus(): Promise<NotifyPermissionStatus> {
  if (isTauri) {
    const { requestPermission } = await import(
      '@tauri-apps/plugin-notification'
    );
    if (await tauriPermissionGranted()) return 'granted';
    const status = (await requestPermission()) === 'granted' ? 'granted' : 'denied';
    cacheNotifyPermission(status === 'granted');
    return status;
  }
  if (typeof Notification === 'undefined') return 'unavailable';
  if (Notification.permission !== 'default') return Notification.permission;
  return (await Notification.requestPermission()) === 'granted' ? 'granted' : 'denied';
}

/** 申请通知权限,返回是否已授权。桌面端和浏览器端各走各的通道 */
export async function requestNotifyPermission(): Promise<boolean> {
  return (await requestNotifyPermissionStatus()) === 'granted';
}

/** 当前是否已授权(设置页展示用) */
export async function notifyPermissionGranted(): Promise<boolean> {
  if (isTauri) {
    return tauriPermissionGranted();
  }
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

/** 弹一条桌面通知(已在调用方做完免打扰/仅@我等过滤) */
export async function desktopNotify(opts: DesktopNotifyOptions): Promise<boolean> {
  if (isTauri) {
    const { sendNotification } = await import(
      '@tauri-apps/plugin-notification'
    );
    if (!(await tauriPermissionGranted())) return false;
    if (opts.rid && opts.mid && typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('show_message_notification', {
        title: opts.title,
        body: opts.body,
        rid: opts.rid,
        mid: opts.mid,
      });
      return true;
    }
    sendNotification({ title: opts.title, body: opts.body });
    return true;
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const n = new Notification(opts.title, { body: opts.body, tag: opts.tag });
  if (opts.onClick) {
    n.onclick = () => {
      opts.onClick!();
      n.close();
    };
  }
  return true;
}
