/**
 * M4 Architectural Port Abstraction (`WorkRuntimePort`):
 * Decouples Work Ledger, Run Execution, Wakeups, Worktrees, and Webhooks from Tauri IPC,
 * enabling a future standalone headless `rcx-daemon` (7x24 / multi-machine compute pool)
 * to plug in with zero UI layer changes.
 */

import {
  listNativeBotWebhookDeliveries,
  listNativeWorkDependencies,
  listNativeWorkDocs,
  listNativeWorkLabels,
  listNativeWorkNotifications,
  listNativeWorkProjects,
  listNativeWorkViews,
  listNativeWorkWakeups,
  readNativeWorkLedgerSnapshot,
  reconcileNativeOrphanWorkRuns,
  type NativeBotWebhookDeliveryRecord,
  type NativeWorkDependencyRecord,
  type NativeWorkDocRecord,
  type NativeWorkLabelRecord,
  type NativeWorkLedgerSnapshot,
  type NativeWorkNotificationRecord,
  type NativeWorkProjectRecord,
  type NativeWorkRunRecord,
  type NativeWorkViewRecord,
  type NativeWorkWakeupRecord,
} from './desktopCommands';

export interface WorkRuntimePort {
  readonly transport: 'tauri_ipc' | 'http_daemon';
  readLedgerSnapshot(): Promise<NativeWorkLedgerSnapshot>;
  reconcileOrphanRuns(maxStaleMs?: number | null): Promise<NativeWorkRunRecord[]>;
  listWakeups(todoId?: string | null): Promise<NativeWorkWakeupRecord[]>;
  listDependencies(): Promise<NativeWorkDependencyRecord[]>;
  listProjects(): Promise<NativeWorkProjectRecord[]>;
  listViews(): Promise<NativeWorkViewRecord[]>;
  listDocs(): Promise<NativeWorkDocRecord[]>;
  listLabels(): Promise<NativeWorkLabelRecord[]>;
  listNotifications(limit?: number): Promise<NativeWorkNotificationRecord[]>;
  listWebhookDeliveries(accountScope: string, webhookId?: string | null): Promise<NativeBotWebhookDeliveryRecord[]>;
}

export const tauriWorkRuntimePort: WorkRuntimePort = {
  transport: 'tauri_ipc',
  readLedgerSnapshot: readNativeWorkLedgerSnapshot,
  reconcileOrphanRuns: reconcileNativeOrphanWorkRuns,
  listWakeups: listNativeWorkWakeups,
  listDependencies: listNativeWorkDependencies,
  listProjects: listNativeWorkProjects,
  listViews: listNativeWorkViews,
  listDocs: listNativeWorkDocs,
  listLabels: listNativeWorkLabels,
  listNotifications: listNativeWorkNotifications,
  listWebhookDeliveries: listNativeBotWebhookDeliveries,
};

let activeRuntimePort: WorkRuntimePort = tauriWorkRuntimePort;

export function getWorkRuntimePort(): WorkRuntimePort {
  return activeRuntimePort;
}

export function setWorkRuntimePort(port: WorkRuntimePort): void {
  activeRuntimePort = port;
}
