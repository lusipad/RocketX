import { listen, type Event, type UnlistenFn } from '@tauri-apps/api/event';
import type { BotVetoReadyEvent, BotWakeupPendingEvent } from '../lib/botTrustLadder';

export type { BotVetoReadyEvent, BotWakeupPendingEvent };

export interface BotLookAroundTickEvent {
  tickAt: number;
  intervalMs: number;
}

export interface ButlerPtyOutputPayload {
  terminalId: string;
  data: string;
  seq: number;
}

export interface ButlerPtyExitPayload {
  terminalId: string;
  exitCode: number | null;
}

export interface AgentHookEventPayload {
  source: 'hook' | 'osc7501' | string;
  provider: string;
  sessionId: string | null;
  terminalId: string | null;
  workspaceRoot: string | null;
  eventName: string;
  state: 'working' | 'blocked' | 'waiting' | 'done' | 'idle' | string;
  toolName: string | null;
  message: string | null;
  requestId: string | null;
  holdPermission: boolean;
  activeSubagents?: number | null;
  workingMode?: string | null;
  timestampMs: number;
}

function hasTauriEventRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const internals = (window as unknown as {
    __TAURI_EVENT_PLUGIN_INTERNALS__?: { unregisterListener?: unknown };
  }).__TAURI_EVENT_PLUGIN_INTERNALS__;
  return typeof internals?.unregisterListener === 'function';
}

async function safeListen<T>(
  event: string,
  handler: (event: Event<T>) => void,
): Promise<UnlistenFn> {
  if (!hasTauriEventRuntime()) {
    return () => {};
  }
  const unlisten = await listen<T>(event, handler);
  return () => {
    try {
      unlisten();
    } catch {
      // ignore teardown errors when event plugin internals are torn down
    }
  };
}

export function listenDesktopEvent<T>(
  event: string,
  handler: (event: Event<T>) => void,
): Promise<UnlistenFn> {
  return safeListen<T>(event, handler);
}

export function listenButlerPtyOutput(
  handler: (payload: ButlerPtyOutputPayload) => void,
): Promise<UnlistenFn> {
  return safeListen<ButlerPtyOutputPayload>('butler-pty-output', (event) => handler(event.payload));
}

export function listenButlerPtyExit(
  handler: (payload: ButlerPtyExitPayload) => void,
): Promise<UnlistenFn> {
  return safeListen<ButlerPtyExitPayload>('butler-pty-exit', (event) => handler(event.payload));
}

export function listenAgentHookEvent(
  handler: (payload: AgentHookEventPayload) => void,
): Promise<UnlistenFn> {
  return safeListen<AgentHookEventPayload>('butler-agent-hook-event', (event) => handler(event.payload));
}

export function listenDesktopAppExitRequested(
  handler: () => void | Promise<void>,
): Promise<UnlistenFn> {
  return safeListen<unknown>('butler-app-exit-requested', () => {
    void Promise.resolve(handler()).catch(() => undefined);
  });
}

export function listenBotWakeupPending(
  handler: (payload: BotWakeupPendingEvent) => void,
): Promise<UnlistenFn> {
  return safeListen<BotWakeupPendingEvent>('butler-bot-wakeup-pending', (event) =>
    handler(event.payload),
  );
}

export function listenBotVetoReady(
  handler: (payload: BotVetoReadyEvent) => void,
): Promise<UnlistenFn> {
  return safeListen<BotVetoReadyEvent>('butler-bot-veto-ready', (event) =>
    handler(event.payload),
  );
}

export function listenBotLookAroundTick(
  handler: (event: BotLookAroundTickEvent) => void,
): Promise<() => void> {
  return safeListen<BotLookAroundTickEvent>('butler-bot-lookaround-tick', (event) =>
    handler(event.payload),
  );
}
