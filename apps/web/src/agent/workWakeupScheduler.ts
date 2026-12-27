/**
 * Continuous-Work Wakeup Scheduler & Zero-Token Project Check-in Runner.
 * Bridges `workWakeups` / `workDependencies` / `workProjects` to `workRunExecutor`
 * and `workInbox`, respecting RocketX's zero-background-token discipline.
 */

import { dispatchWorkCardRun } from './workRunExecutor';
import { evaluateProjectCheckin } from '../lib/projectCheckin';
import { evaluateDueWakeups, joinWaitingWakeups } from '../lib/workWakeups';
import { useBotProfiles } from '../stores/botProfiles';
import { useWorkInbox } from '../stores/workInbox';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkProjects } from '../stores/workProjects';
import { useWorkWakeups } from '../stores/workWakeups';

export async function fireWakeupNow(wakeupId: string): Promise<boolean> {
  const wakeupStore = useWorkWakeups.getState();
  const wakeup = wakeupStore.wakeups.find((w) => w.id === wakeupId);
  if (!wakeup) return false;
  const card = useWorkLedger.getState().cards.find((c) => c.id === wakeup.todoId);
  if (!card) return false;

  const bots = useBotProfiles.getState().bots;
  const targetBot =
    (wakeup.targetAgentId ? bots.find((b) => b.id === wakeup.targetAgentId) : undefined)
    ?? (card.state.assigneeType === 'agent' && card.state.assigneeId
      ? bots.find((b) => b.id === card.state.assigneeId)
      : undefined)
    ?? bots[0];

  if (!targetBot) return false;

  const now = Date.now();
  await wakeupStore.upsertWakeup({
    ...wakeup,
    fireCount: wakeup.fireCount + 1,
    lastFiredAt: now,
    lastOutcome: 'fired_manual',
    ...(wakeup.maxFires > 0 && wakeup.fireCount + 1 >= wakeup.maxFires ? { enabled: false } : {}),
  });

  await dispatchWorkCardRun({
    card,
    agentId: targetBot.id,
    agentName: targetBot.name,
    runtimeLabel: targetBot.engineKind === 'acp' ? `ACP · ${targetBot.engineAgentId || 'auto'}` : 'Pi 内置',
    triggerSource: 'workflow',
    instruction: wakeup.instruction.trim() || `触发唤醒规则（${wakeup.kind}），请检查最新状态并继续推进。`,
    reason: `自唤醒规则触发：${wakeup.kind}`,
  });
  return true;
}

export async function evaluateAndDispatchDueWakeups(nowMs: number = Date.now()): Promise<number> {
  const wakeupStore = useWorkWakeups.getState();
  const ledger = useWorkLedger.getState();
  const bots = useBotProfiles.getState().bots;

  const due = evaluateDueWakeups(wakeupStore.wakeups, {
    nowMs,
    cards: ledger.cards,
    dependencies: wakeupStore.dependencies,
  });
  if (due.length === 0) return 0;

  const batches = joinWaitingWakeups(due);
  let dispatched = 0;

  for (const batch of batches) {
    const card = ledger.cards.find((c) => c.id === batch.todoId);
    if (!card) continue;
    const targetBot =
      (batch.targetAgentId ? bots.find((b) => b.id === batch.targetAgentId) : undefined)
      ?? (card.state.assigneeType === 'agent' && card.state.assigneeId
        ? bots.find((b) => b.id === card.state.assigneeId)
        : undefined)
      ?? bots[0];
    if (!targetBot || targetBot.paused) continue;

    for (const wid of batch.wakeupIds) {
      const w = wakeupStore.wakeups.find((item) => item.id === wid);
      if (!w) continue;
      const nextCount = w.fireCount + 1;
      const oneShot = w.kind !== 'schedule' || !w.cronExpr;
      const exhausted = oneShot || (w.maxFires > 0 && nextCount >= w.maxFires);
      await wakeupStore.upsertWakeup({
        ...w,
        fireCount: nextCount,
        lastFiredAt: nowMs,
        lastOutcome: batch.reasons.join('；'),
        enabled: exhausted ? false : w.enabled,
      });
    }

    await useWorkInbox.getState().upsertNotification({
      id: `notif:wk:${batch.todoId}:${nowMs}`,
      todoId: batch.todoId,
      kind: 'change',
      title: `自动唤醒：${card.title}`,
      body: batch.reasons.join('；'),
      actorName: targetBot.name,
      createdAt: nowMs,
    });

    void dispatchWorkCardRun({
      card,
      agentId: targetBot.id,
      agentName: targetBot.name,
      runtimeLabel: targetBot.engineKind === 'acp' ? `ACP · ${targetBot.engineAgentId || 'auto'}` : 'Pi 内置',
      triggerSource: 'workflow',
      instruction: batch.mergedInstruction,
      reason: `自动唤醒合流：${batch.reasons.join('；')}`,
    }).catch(() => undefined);
    dispatched += 1;
  }

  return dispatched;
}

export async function runProjectCheckinSweep(
  nowMs: number = Date.now(),
  onlyProjectId?: string,
): Promise<{ checked: number; skippedZeroToken: number; pausedIdle: number; triggered: number }> {
  const projectStore = useWorkProjects.getState();
  const cards = useWorkLedger.getState().cards;
  const targets = onlyProjectId
    ? projectStore.projects.filter((p) => p.id === onlyProjectId)
    : projectStore.projects;

  let checked = 0;
  let skippedZeroToken = 0;
  let pausedIdle = 0;
  let triggered = 0;

  for (const proj of targets) {
    const projCards = cards.filter(
      (c) => (c.state.projectKey || c.adoProject || '').trim().toLowerCase() === proj.projectKey.trim().toLowerCase(),
    );
    const decision = evaluateProjectCheckin(proj, projCards, nowMs);
    checked += 1;

    if (decision.action === 'skip_disabled' || decision.action === 'skip_not_due') {
      continue;
    }
    if (decision.action === 'pause_idle') {
      pausedIdle += 1;
      await projectStore.upsertProject({
        ...proj,
        checkinEnabled: false,
        checkinIdlePaused: true,
        checkinLastAt: nowMs,
        checkinLastHash: decision.fingerprint,
      });
      continue;
    }
    if (decision.action === 'skip_unchanged') {
      skippedZeroToken += 1;
      await projectStore.upsertProject({
        ...proj,
        checkinLastAt: nowMs,
      });
      continue;
    }

    triggered += 1;
    await projectStore.upsertProject({
      ...proj,
      checkinIdlePaused: false,
      checkinLastAt: nowMs,
      checkinLastHash: decision.fingerprint,
    });

    if (decision.staleCards.length > 0) {
      const lead = decision.staleCards[0];
      await useWorkInbox.getState().upsertNotification({
        id: `notif:projcheckin:${proj.id}:${decision.fingerprint}`,
        todoId: lead.id,
        kind: 'change',
        title: `项目巡检「${proj.title}」：${decision.staleCards.length} 项待推进`,
        body: decision.staleCards.slice(0, 3).map((c) => c.title).join(' / '),
        actorName: proj.title,
        createdAt: nowMs,
      });
    }
  }

  return { checked, skippedZeroToken, pausedIdle, triggered };
}
