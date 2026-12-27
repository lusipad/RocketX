import {
  AppServerController,
  type AppServerControllerOptions,
  type CodexCatalog,
  type CodexPermissionPreset,
  type CodexRuntimeSelection,
} from './AppServerController';
import './codexHostTools';
import { t } from '../i18n';
import { registerUserRuntimeShutdownHook } from '../lib/runtimeLifecycle';
import type { ServerRequestContext } from './protocol';
import type { Turn } from './protocol/generated/v2/Turn';
import { runExistingThreadAutomation, useCodexWorkspace } from '../stores/codexWorkspace';

export interface CodexAutomationUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface CodexAutomationStreamEvent {
  eventType: 'status' | 'thinking' | 'tool_call' | 'tool_result' | 'assistant_delta' | 'usage' | 'error';
  toolName?: string;
  title?: string;
  inputJson?: string;
  outputText?: string;
  usage?: CodexAutomationUsage;
}

export interface CodexAutomationOptions {
  workspaceRoot: string;
  text: string;
  name: string;
  model?: string;
  effort?: string | null;
  permissionPreset?: CodexPermissionPreset;
  /** Optional strict dynamic-tool allowlist; forces an isolated controller so it never leaks to normal turns. */
  allowedDynamicTools?: readonly string[];
  skillName?: string;
  targetThreadId?: string;
  /** Self-contained prompt sent when resuming `targetThreadId` fails and a fresh thread is started. */
  freshFallbackText?: string;
  /** Idle watchdog window (ms). Defaults to 5 minutes; pass 0 to disable. */
  idleTimeoutMs?: number;
  onEvent?: (event: CodexAutomationStreamEvent) => void;
  signal?: AbortSignal;
  onAdmitted?: () => void;
}

type ControllerFactory = (options: AppServerControllerOptions) => AppServerController;

interface SharedTurnSubscriber {
  onNotification: (method: string, value: unknown) => void;
  onServerRequest: (request: ServerRequestContext) => Promise<unknown>;
  onInterrupted: (error: Error) => void;
}

let controllerFactory: ControllerFactory = (options) => new AppServerController(options);
let customControllerFactoryDepth = 0;

let sharedController: AppServerController | undefined;
let sharedConnectPromise: Promise<CodexCatalog> | undefined;
let sharedTransportFactory: AppServerControllerOptions['transportFactory'] | undefined;
const sharedSubscribers = new Map<string, SharedTurnSubscriber>();
const sharedActiveTurns = new Map<string, { controller: AppServerController; turnId: string }>();

/**
 * Injects a live Steer instruction directly into an active automation turn running
 * on `sharedController`. Returns `true` if delivered, `false` if no active turn exists.
 */
export async function steerAutomationTurn(threadId: string, text: string): Promise<boolean> {
  const active = sharedActiveTurns.get(threadId);
  if (!active || !text.trim()) return false;
  await active.controller.steerTurn(threadId, active.turnId, [{ type: 'text', text, text_elements: [] }]);
  return true;
}

function parseUsageFromNotification(params: Record<string, unknown>): CodexAutomationUsage | null {
  const tokenUsage = record(params.tokenUsage);
  const raw = Object.keys(tokenUsage).length > 0 ? tokenUsage : record(params.usage);
  const last = record(raw.last);
  const src = Object.keys(last).length > 0 ? last : Object.keys(record(raw.total)).length > 0 ? record(raw.total) : raw;
  const num = (k1: string, k2?: string): number => {
    const v = src[k1] ?? (k2 ? src[k2] : undefined);
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  };
  const inputTokens = num('inputTokens', 'input_tokens');
  const outputTokens = num('outputTokens', 'output_tokens');
  const cacheReadTokens = num('cachedInputTokens', 'cache_read_input_tokens') || num('cacheReadTokens', 'cache_read_tokens');
  const cacheWriteTokens = num('cacheCreationInputTokens', 'cache_creation_input_tokens') || num('cacheWriteTokens', 'cache_write_tokens');
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) return null;
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
}

function mapNotificationToStreamEvent(
  method: string,
  params: Record<string, unknown>,
): CodexAutomationStreamEvent | null {
  if (method === 'thread/tokenUsage/updated' || method === 'turn/usage/updated') {
    const usage = parseUsageFromNotification(params);
    if (!usage) return null;
    return { eventType: 'usage', title: 'Token 用量更新', usage };
  }
  if (method === 'item/started' || method === 'item/completed') {
    const item = record(params.item);
    const itemType = String(item.type ?? '');
    if (itemType === 'commandExecution' || itemType === 'mcpToolCall' || itemType === 'dynamicToolCall' || itemType === 'fileChange') {
      const toolName = String(item.tool ?? item.command ?? itemType);
      const title = method === 'item/started'
        ? `调用 ${toolName}`
        : `完成 ${toolName}`;
      const outputText = typeof item.aggregatedOutput === 'string'
        ? item.aggregatedOutput.slice(0, 600)
        : typeof item.output === 'string'
          ? item.output.slice(0, 600)
          : undefined;
      return {
        eventType: method === 'item/started' ? 'tool_call' : 'tool_result',
        toolName: toolName.slice(0, 80),
        title: title.slice(0, 140),
        ...(outputText ? { outputText } : {}),
      };
    }
    if (itemType === 'reasoning') {
      const summary = Array.isArray(item.summary) ? item.summary.map(String).join(' ') : '';
      return {
        eventType: 'thinking',
        title: summary ? summary.slice(0, 140) : '模型推理中',
      };
    }
  }
  return null;
}

export function setSharedCodexAutomationTransportFactoryForTests(
  factory: AppServerControllerOptions['transportFactory'] | undefined,
): void {
  sharedTransportFactory = factory;
}

export function hasCustomAutomationControllerFactory(): boolean {
  return customControllerFactoryDepth > 0;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function finalText(turns: readonly Turn[]): string {
  for (const turn of [...turns].reverse()) {
    for (const item of [...turn.items].reverse()) {
      if (item.type === 'agentMessage' && item.text.trim()) return item.text.trim();
    }
  }
  return '';
}

function selection(
  models: Awaited<ReturnType<AppServerController['connect']>>['models'],
  requestedModel?: string,
  requestedEffort?: string | null,
  permissionPreset: CodexPermissionPreset = 'auto',
): CodexRuntimeSelection {
  const model = models.find((item) => item.model === requestedModel || item.id === requestedModel)
    ?? models.find((item) => item.isDefault)
    ?? models[0];
  if (!model) throw new Error(t('agent.codexAutomation.noModels'));
  const effort = requestedEffort
    && model.supportedReasoningEfforts.some((item) => item.reasoningEffort === requestedEffort)
    ? requestedEffort
    : model.defaultReasoningEffort;
  return { model: model.model, effort, permissionPreset };
}

function isRecoverableControllerError(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /尚未连接|not connected|not active|进程未运行|已退出|exited|stopped|请求超时|timed out/iu.test(detail);
}

function detachSharedController(): AppServerController | undefined {
  const prev = sharedController;
  sharedController = undefined;
  sharedConnectPromise = undefined;
  return prev;
}

export async function shutdownSharedCodexAutomation(): Promise<void> {
  const prev = detachSharedController();
  const subs = [...sharedSubscribers.values()];
  sharedSubscribers.clear();
  for (const sub of subs) {
    sub.onInterrupted(new Error(t('agent.codexAutomation.canceled')));
  }
  if (prev) {
    await prev.stop().catch(() => undefined);
  }
}

async function ensureSharedAutomationController(
  workspaceRoot: string,
  requireFreshSkills: boolean,
): Promise<{ controller: AppServerController; catalog: CodexCatalog }> {
  const existingCatalog = sharedController?.currentCatalog;
  if (sharedController && existingCatalog && !sharedConnectPromise) {
    const active = sharedController;
    let catalog: CodexCatalog = existingCatalog;
    if (requireFreshSkills && active.currentWorkspaceRoot !== workspaceRoot) {
      active.switchWorkspaceRoot(workspaceRoot);
      catalog = await active.refreshCatalog();
    }
    return { controller: active, catalog };
  }

  if (!sharedConnectPromise) {
    const instance = new AppServerController({
      ...(sharedTransportFactory ? { transportFactory: sharedTransportFactory } : {}),
      onNotification: (method, value) => {
        const tid = String(record(value).threadId ?? '');
        if (tid) sharedSubscribers.get(tid)?.onNotification(method, value);
      },
      onServerRequest: async (request) => {
        const tid = String(record(request.params).threadId ?? '');
        const sub = tid ? sharedSubscribers.get(tid) : undefined;
        if (!sub) {
          throw new Error(t('agent.codexAutomation.unattendedUnsupported', { method: request.method }));
        }
        return sub.onServerRequest(request);
      },
      onInterrupted: (error) => {
        if (sharedController === instance) {
          detachSharedController();
        }
        const subs = [...sharedSubscribers.values()];
        sharedSubscribers.clear();
        for (const sub of subs) sub.onInterrupted(error);
      },
    });
    sharedController = instance;
    sharedConnectPromise = instance.connect('automation-shared', workspaceRoot).then(
      (catalog) => {
        sharedConnectPromise = undefined;
        return catalog;
      },
      (error) => {
        if (sharedController === instance) {
          detachSharedController();
        }
        void instance.stop().catch(() => undefined);
        throw error;
      },
    );
  }

  const catalog = await sharedConnectPromise;
  const active = sharedController;
  if (!active) {
    return ensureSharedAutomationController(workspaceRoot, requireFreshSkills);
  }
  if (requireFreshSkills && active.currentWorkspaceRoot !== workspaceRoot) {
    active.switchWorkspaceRoot(workspaceRoot);
    return { controller: active, catalog: await active.refreshCatalog() };
  }
  return { controller: active, catalog };
}

function buildUnattendedServerRequestHandler(permissionPreset?: CodexPermissionPreset) {
  return async ({ method, policy }: ServerRequestContext): Promise<unknown> => {
    if (policy === 'host-input') throw new Error(t('agent.codexAutomation.needsUserInput'));
    if (method === 'item/permissions/requestApproval') {
      if (permissionPreset === 'ask') {
        throw new Error(t('agent.codexAutomation.needsApproval'));
      }
      return { permissions: {}, scope: 'turn', strictAutoReview: true };
    }
    if (policy === 'host-approval') {
      if (permissionPreset === 'ask') {
        throw new Error(t('agent.codexAutomation.needsApproval'));
      }
      return { decision: 'decline' };
    }
    throw new Error(t('agent.codexAutomation.unattendedUnsupported', { method }));
  };
}

/** 已安排任务与手动任务共享同一 App Server 协议；无人值守时不代答用户输入。 */
export async function runCodexAutomation(
  options: CodexAutomationOptions,
): Promise<{ text: string; threadId: string; usage?: CodexAutomationUsage; sessionReset?: boolean }> {
  const workspaceRoot = options.workspaceRoot.trim();
  const text = options.text.trim();
  if (!workspaceRoot) throw new Error(t('agent.codexAutomation.noWorkspace'));
  if (!text) throw new Error(t('agent.codexAutomation.emptyPrompt'));
  if (options.signal?.aborted) throw options.signal.reason ?? new Error(t('agent.codexAutomation.canceled'));
  if (options.targetThreadId && options.allowedDynamicTools === undefined) {
    const wsState = useCodexWorkspace.getState();
    const ownsLiveGuiThread =
      wsState.workspaceRoot.trim() === workspaceRoot
      && (wsState.status === 'ready' || wsState.status === 'running' || wsState.status === 'waiting-input')
      && (
        wsState.activeThreadId === options.targetThreadId
        || wsState.threads.some((th) => th.id === options.targetThreadId)
      );
    if (ownsLiveGuiThread) {
      return runExistingThreadAutomation({
        threadId: options.targetThreadId,
        workspaceRoot,
        text,
        model: options.model,
        effort: options.effort,
        permissionPreset: options.permissionPreset,
        signal: options.signal,
      });
    }
  }

  let threadId = '';
  let turnId = '';
  let latestUsage: CodexAutomationUsage | undefined;
  let sessionReset = false;
  let complete: ((turn: Record<string, unknown>) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  const completed = new Promise<Record<string, unknown>>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });

  const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdleWatchdog = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };
  const armIdleWatchdog = (onTimeout: () => void) => {
    clearIdleWatchdog();
    if (idleTimeoutMs <= 0) return;
    idleTimer = setTimeout(() => {
      onTimeout();
      fail?.(new Error(`执行空闲超时（>${Math.round(idleTimeoutMs / 1000)}s 无进展），已自动中止`));
    }, idleTimeoutMs);
  };

  const forwardNotification = (method: string, params: Record<string, unknown>, onTimeout: () => void) => {
    armIdleWatchdog(onTimeout);
    const ev = mapNotificationToStreamEvent(method, params);
    if (ev) {
      if (ev.usage) latestUsage = ev.usage;
      options.onEvent?.(ev);
    }
    if (method === 'turn/completed') {
      const turn = record(params.turn);
      const usage = parseUsageFromNotification(turn) ?? parseUsageFromNotification(params);
      if (usage) latestUsage = usage;
      complete?.(turn);
    }
  };

  const handleServerRequest = buildUnattendedServerRequestHandler(options.permissionPreset);
  const useIsolatedController =
    hasCustomAutomationControllerFactory() || options.allowedDynamicTools !== undefined;

  if (useIsolatedController) {
    const controller = controllerFactory({
      ...(sharedTransportFactory && !hasCustomAutomationControllerFactory()
        ? { transportFactory: sharedTransportFactory }
        : {}),
      ...(options.allowedDynamicTools !== undefined
        ? { allowedDynamicTools: options.allowedDynamicTools }
        : {}),
      onNotification: (method, value) => {
        const params = record(value);
        if (threadId && params.threadId !== threadId) return;
        forwardNotification(method, params, () => {
          if (threadId && turnId) void controller.interruptTurn(threadId, turnId).catch(() => undefined);
        });
      },
      onServerRequest: handleServerRequest,
      onInterrupted: (error) => fail?.(error),
    });

    const interrupt = (): void => {
      clearIdleWatchdog();
      if (threadId && turnId) void controller.interruptTurn(threadId, turnId).catch(() => undefined);
      fail?.(options.signal?.reason instanceof Error ? options.signal.reason : new Error(t('agent.codexAutomation.canceled')));
    };
    options.signal?.addEventListener('abort', interrupt, { once: true });

    try {
      const catalog = await controller.connect(`automation-${crypto.randomUUID()}`, workspaceRoot);
      if (options.skillName) {
        const skill = catalog.skills.find((item) => item.name === options.skillName);
        if (!skill) throw new Error(t('agent.codexAutomation.skillNotFound', { name: options.skillName }));
        if (!skill.enabled) throw new Error(t('agent.codexAutomation.skillDisabled', { name: options.skillName }));
      }
      const runtimeSelection = selection(
        catalog.models,
        options.model,
        options.effort,
        options.permissionPreset,
      );
      let effectiveText = text;
      let thread;
      if (options.targetThreadId) {
        try {
          thread = await controller.resumeThread(options.targetThreadId, runtimeSelection, workspaceRoot);
        } catch {
          sessionReset = true;
          effectiveText = options.freshFallbackText?.trim() || text;
          thread = await controller.startThread(runtimeSelection, options.name, workspaceRoot);
        }
      } else {
        thread = await controller.startThread(runtimeSelection, options.name, workspaceRoot);
      }
      threadId = thread.id;
      options.onAdmitted?.();
      armIdleWatchdog(() => {
        if (threadId && turnId) void controller.interruptTurn(threadId, turnId).catch(() => undefined);
      });
      turnId = await controller.startTurn(
        threadId,
        [{ type: 'text', text: effectiveText, text_elements: [] }],
        runtimeSelection,
        { workspaceRoot },
      );
      const result = await completed;
      clearIdleWatchdog();
      const status = result.status;
      if (status === 'failed') {
        throw new Error(typeof record(result.error).message === 'string'
          ? String(record(result.error).message)
          : t('agent.codexAutomation.failed'));
      }
      if (status === 'interrupted') throw new Error(t('agent.codexAutomation.interrupted'));
      const loaded = await controller.readThread(threadId);
      const output = finalText(loaded.turns);
      if (!output) throw new Error(t('agent.codexAutomation.noOutput'));
      return { text: output, threadId, ...(latestUsage ? { usage: latestUsage } : {}), ...(sessionReset ? { sessionReset: true } : {}) };
    } finally {
      clearIdleWatchdog();
      options.signal?.removeEventListener('abort', interrupt);
      await controller.stop();
    }
  }

  let activeController: AppServerController | undefined;
  const interrupt = (): void => {
    clearIdleWatchdog();
    if (activeController && threadId && turnId) {
      void activeController.interruptTurn(threadId, turnId).catch(() => undefined);
    }
    fail?.(options.signal?.reason instanceof Error ? options.signal.reason : new Error(t('agent.codexAutomation.canceled')));
  };
  options.signal?.addEventListener('abort', interrupt, { once: true });

  try {
    const prepareSession = async () => {
      const connected = await ensureSharedAutomationController(workspaceRoot, Boolean(options.skillName));
      if (options.signal?.aborted) {
        throw options.signal.reason instanceof Error ? options.signal.reason : new Error(t('agent.codexAutomation.canceled'));
      }
      if (options.skillName) {
        const skill = connected.catalog.skills.find((item) => item.name === options.skillName);
        if (!skill) throw new Error(t('agent.codexAutomation.skillNotFound', { name: options.skillName }));
        if (!skill.enabled) throw new Error(t('agent.codexAutomation.skillDisabled', { name: options.skillName }));
      }
      const runtimeSelection = selection(
        connected.catalog.models,
        options.model,
        options.effort,
        options.permissionPreset,
      );
      let effectiveText = text;
      let thread;
      if (options.targetThreadId) {
        try {
          thread = await connected.controller.resumeThread(options.targetThreadId, runtimeSelection, workspaceRoot);
        } catch (resumeErr) {
          if (isRecoverableControllerError(resumeErr)) throw resumeErr;
          sessionReset = true;
          effectiveText = options.freshFallbackText?.trim() || text;
          thread = await connected.controller.startThread(runtimeSelection, options.name, workspaceRoot);
        }
      } else {
        thread = await connected.controller.startThread(runtimeSelection, options.name, workspaceRoot);
      }
      return { controller: connected.controller, runtimeSelection, thread, effectiveText };
    };

    let prepared: Awaited<ReturnType<typeof prepareSession>>;
    try {
      prepared = await prepareSession();
    } catch (error) {
      if (!isRecoverableControllerError(error) || options.signal?.aborted) throw error;
      const stale = detachSharedController();
      if (stale) void stale.stop().catch(() => undefined);
      prepared = await prepareSession();
    }

    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error ? options.signal.reason : new Error(t('agent.codexAutomation.canceled'));
    }

    activeController = prepared.controller;
    threadId = prepared.thread.id;
    const onSharedTimeout = () => {
      if (activeController && threadId && turnId) {
        void activeController.interruptTurn(threadId, turnId).catch(() => undefined);
      }
    };
    sharedSubscribers.set(threadId, {
      onNotification: (method, value) => {
        const params = record(value);
        if (params.threadId !== threadId) return;
        forwardNotification(method, params, onSharedTimeout);
      },
      onServerRequest: handleServerRequest,
      onInterrupted: (error) => fail?.(error),
    });

    options.onAdmitted?.();
    armIdleWatchdog(onSharedTimeout);
    turnId = await activeController.startTurn(
      threadId,
      [{ type: 'text', text: prepared.effectiveText, text_elements: [] }],
      prepared.runtimeSelection,
      { workspaceRoot },
    );
    sharedActiveTurns.set(threadId, { controller: activeController, turnId });
    const result = await completed;
    clearIdleWatchdog();
    const status = result.status;
    if (status === 'failed') {
      throw new Error(typeof record(result.error).message === 'string'
        ? String(record(result.error).message)
        : t('agent.codexAutomation.failed'));
    }
    if (status === 'interrupted') throw new Error(t('agent.codexAutomation.interrupted'));
    const loaded = await activeController.readThread(threadId);
    const output = finalText(loaded.turns);
    if (!output) throw new Error(t('agent.codexAutomation.noOutput'));
    return { text: output, threadId, ...(latestUsage ? { usage: latestUsage } : {}), ...(sessionReset ? { sessionReset: true } : {}) };
  } finally {
    clearIdleWatchdog();
    options.signal?.removeEventListener('abort', interrupt);
    if (threadId) {
      sharedActiveTurns.delete(threadId);
      sharedSubscribers.delete(threadId);
    }
  }
}

export function setCodexAutomationControllerFactory(factory: ControllerFactory): () => void {
  const previous = controllerFactory;
  let restored = false;
  controllerFactory = factory;
  customControllerFactoryDepth += 1;
  void shutdownSharedCodexAutomation().catch(() => undefined);
  return () => {
    if (restored) return;
    restored = true;
    controllerFactory = previous;
    customControllerFactoryDepth = Math.max(0, customControllerFactoryDepth - 1);
  };
}

registerUserRuntimeShutdownHook('codexAutomation', () => shutdownSharedCodexAutomation());
