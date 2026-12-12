import assert from 'node:assert/strict';
import test from 'node:test';
import { countWorkAttention, workCardSignals } from '../../apps/web/src/lib/workCardDigest';
import type {
  NativeDispatchActionRecord, NativeWorkCard, NativeWorkEvidence, NativeWorkSessionRecord,
} from '../../apps/web/src/platform/desktopCommands';

const card = { id: 'work', done: false, state: {
  stage: 'in_progress', waitState: 'none', requirementsVersion: 2, contentVersion: 3,
} } as NativeWorkCard;
const failed = { todoId: card.id, accountScope: 'alice', runtimeStatus: 'error', updatedAt: 1 } as NativeWorkSessionRecord;
const idle: NativeWorkSessionRecord = { ...failed, runtimeStatus: 'idle', updatedAt: 2 };
const verified = { todoId: card.id, kind: 'test_run', passed: true, verifiedAt: 3, requirementsVersion: 2, contentVersion: 3 } as NativeWorkEvidence;
const baseline = { cards: [card], sessions: [failed, idle], evidences: [verified], actions: [] };

test('navigation omits running work, canceled or completed cards, other accounts and recovered historical failures', () => {
  assert.equal(countWorkAttention({ ...baseline, sessions: [{ ...idle, runtimeStatus: 'running' }] }, 'alice'), 0);
  assert.equal(countWorkAttention({ ...baseline, cards: [
    { ...card, done: true }, { ...card, state: { ...card.state, waitState: 'canceled' } },
  ], sessions: [failed] }, 'alice'), 0);
  assert.equal(countWorkAttention({ ...baseline, sessions: [failed] }, 'bob'), 0);
  assert.equal(countWorkAttention(baseline, 'alice'), 0);
  assert.equal(workCardSignals(card, baseline.sessions, baseline.evidences).observedIssue, undefined);
});

test('an error clears only when a newer healthy session and valid current verification agree', () => {
  assert.equal(countWorkAttention({ ...baseline, sessions: [failed] }, 'alice'), 1);
  for (const change of [
    { stale: true }, { passed: false }, { requirementsVersion: 1 }, { contentVersion: 1 },
    { verifiedAt: 0 }, { kind: 'agent_report' as const },
  ]) {
    assert.equal(countWorkAttention({ ...baseline, evidences: [{ ...verified, ...change }] }, 'alice'), 1);
  }
  assert.equal(countWorkAttention({ ...baseline, sessions: [], evidences: [{ ...verified, passed: false }] }, 'alice'), 1);
});

test('a separate question remains actionable after recovery and multiple signals count once per card', () => {
  const question: NativeWorkSessionRecord = { ...idle, runtimeStatus: 'waiting_input' };
  const sessions = [failed, idle, question];
  assert.equal(workCardSignals(card, sessions, [verified]).observedIssue, question);
  assert.equal(countWorkAttention({ ...baseline, sessions }, 'alice'), 1);
  const approval = { todoId: card.id, state: 'awaiting_approval' } as NativeDispatchActionRecord;
  assert.equal(countWorkAttention({ ...baseline, sessions, actions: [approval, approval] }, 'alice'), 1);
  assert.equal(countWorkAttention({ ...baseline, actions: [approval] }, 'alice'), 1);
  assert.equal(countWorkAttention({ ...baseline, cards: [card, {
    ...card, id: 'second', state: { ...card.state, waitState: 'blocked' },
  }], sessions }, 'alice'), 2);
});
