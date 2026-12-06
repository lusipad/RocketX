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
export async function runCodexAutomation(options: CodexAutomationOptions): Promise<{ text: string; threadId: string }> {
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
  let complete: ((turn: Record<string, unknown>) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  const completed = new Promise<Record<string, unknown>>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });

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
        if (method === 'turn/completed') complete?.(record(params.turn));
      },
      onServerRequest: handleServerRequest,
      onInterrupted: (error) => fail?.(error),
    });

    const interrupt = (): void => {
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
      const thread = options.targetThreadId
        ? await controller.resumeThread(options.targetThreadId, runtimeSelection, workspaceRoot)
        : await controller.startThread(runtimeSelection, options.name, workspaceRoot);
      threadId = thread.id;
      options.onAdmitted?.();
      turnId = await controller.startTurn(
        threadId,
        [{ type: 'text', text, text_elements: [] }],
        runtimeSelection,
        { workspaceRoot },
      );
      const result = await completed;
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
      return { text: output, threadId };
    } finally {
      options.signal?.removeEventListener('abort', interrupt);
      await controller.stop();
    }
  }

  let activeController: AppServerController | undefined;
  const interrupt = (): void => {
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
      const thread = options.targetThreadId
        ? await connected.controller.resumeThread(options.targetThreadId, runtimeSelection, workspaceRoot)
        : await connected.controller.startThread(runtimeSelection, options.name, workspaceRoot);
      return { controller: connected.controller, runtimeSelection, thread };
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
    sharedSubscribers.set(threadId, {
      onNotification: (method, value) => {
        const params = record(value);
        if (params.threadId !== threadId) return;
        if (method === 'turn/completed') complete?.(record(params.turn));
      },
      onServerRequest: handleServerRequest,
      onInterrupted: (error) => fail?.(error),
    });

    options.onAdmitted?.();
    turnId = await activeController.startTurn(
      threadId,
      [{ type: 'text', text, text_elements: [] }],
      prepared.runtimeSelection,
      { workspaceRoot },
    );
    const result = await completed;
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
    return { text: output, threadId };
  } finally {
    options.signal?.removeEventListener('abort', interrupt);
    if (threadId) sharedSubscribers.delete(threadId);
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
