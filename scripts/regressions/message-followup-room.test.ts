import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { RcApiError, RcRestClient, type RcMessage } from '../../packages/rc-client/src/index';
import {
  MessageFollowupSourceGone,
  publishMessageFollowupReply,
  readMessageFollowupRoom,
} from '../../apps/web/src/agent/messageFollowupRoom';
import { rest } from '../../apps/web/src/lib/client';
import { useAuth } from '../../apps/web/src/stores/auth';
import { resolveButlerAccountScope } from '../../apps/web/src/stores/butlerMemory';
import { useChat } from '../../apps/web/src/stores/chat';

const rid = 'group1';
const user = { _id: 'u1', username: 'alice' };
const makeMessage = (_id: string, tmid?: string): RcMessage => ({ _id, rid, tmid, ts: '2026-12-02T00:00:00Z', msg: _id, u: user });
const root = makeMessage('root');
const selected = makeMessage('selected', root._id);
const target = (source = root) => ({
  rid, rootId: root._id, sourceId: source._id, accountScope: resolveButlerAccountScope(),
});

beforeEach(() => {
  mock.restoreAll();
  useAuth.setState({ status: 'authed', user, localMode: false, needsReauth: false });
  useChat.setState({ subscriptions: {}, rooms: { [rid]: { _id: rid, t: 'p', name: 'bugs' } } });
});
test.after(() => mock.restoreAll());

test('read selects the original reply and filters unrelated and removed thread records', async () => {
  mock.method(rest, 'getMessage', async (id: string) => id === root._id ? root : selected);
  mock.method(rest, 'getThreadMessages', async () => [
    selected, { ...selected, rid: 'elsewhere' }, { ...selected, tmid: 'other-root' },
    { ...selected, t: 'rm' }, root,
  ]);
  const room = await readMessageFollowupRoom(target(selected));
  assert.equal(room.root, root);
  assert.equal(room.source, selected);
  assert.deepEqual(room.replies, [selected]);
});

test('room metadata is returned even before room subscriptions hydrate', async () => {
  useChat.setState({ rooms: {} });
  mock.method(rest, 'getMessage', async () => root);
  mock.method(rest, 'getRoomInfo', async () => ({ _id: rid, t: 'p', name: 'bugs' }));
  mock.method(rest, 'getThreadMessages', async () => []);
  const thread = await readMessageFollowupRoom(target());
  assert.equal(thread.room.name, 'bugs');
  assert.equal(thread.room.t, 'p');
});

test('a real Rocket.Chat 8.6 empty getMessage failure allows first delivery; other HTTP failures block it', async () => {
  let absent = () => Response.json({ success: false }, { status: 400 });
  const client = new RcRestClient({
    baseUrl: 'https://rc.example',
    fetchImpl: async (url) => new URL(String(url)).searchParams.get('msgId') === root._id
      ? Response.json({ success: true, message: root }) : absent(),
  });
  mock.method(rest, 'getMessage', (id: string) => client.getMessage(id));
  const send = mock.method(rest, 'sendMessageRaw', async (input: RcMessage) => ({ ...input, u: user, ts: root.ts }));
  const result = await publishMessageFollowupReply(target(), 'stable', 'Done');
  assert.equal(result._id, 'stable');
  for (const failure of [
    () => new Response(null, { status: 400 }),
    () => Response.json({ success: false, error: 'invalid request' }, { status: 400 }),
    () => Response.json({ success: false }, { status: 401 }),
    () => Response.json({ success: false }, { status: 429 }),
  ]) {
    absent = failure;
    await assert.rejects(publishMessageFollowupReply(target(), 'another', 'Done'));
  }
  assert.equal(send.mock.callCount(), 1);
});

test('reply to a nested source preserves the quote and reconciles a lost send receipt by server id', async () => {
  mock.method(globalThis, 'fetch', async () => Response.json({ settings: [{ _id: 'Site_Url', value: 'https://rc.example' }] }));
  const messages = new Map([root, selected].map(message => [message._id, message]));
  mock.method(rest, 'getMessage', async (id: string) => {
    const found = messages.get(id);
    if (!found) throw new RcApiError('missing', 404);
    return found;
  });
  const send = mock.method(rest, 'sendMessageRaw', async (input: RcMessage) => {
    messages.set(input._id, { ...input, u: user, ts: root.ts });
    throw new Error('lost receipt');
  });
  const source = target(selected);
  const delivered = await publishMessageFollowupReply(source, 'stable', 'Done');
  assert.equal(delivered.tmid, root._id);
  assert.match(delivered.msg, /^\[ \]\(.*\/group\/bugs\?msg=selected\) Done$/);
  useChat.setState({ rooms: { [rid]: { _id: rid, t: 'p', name: 'renamed' } } });
  assert.deepEqual(await publishMessageFollowupReply(source, 'stable', 'Done'), delivered);
  for (const invalidLink of ['https://foreign.example/group/bugs?msg=selected', 'https://rc.example/group/bugs?msg=other']) {
    messages.set('stable', { ...delivered, msg: `[ ](${invalidLink}) Done` });
    await assert.rejects(publishMessageFollowupReply(source, 'stable', 'Done'));
  }
  assert.equal(send.mock.callCount(), 1);
});

test('a stable id held by a different thread, author, or body never counts as delivery', async () => {
  let existing = { ...makeMessage('stable', 'wrong-thread'), msg: 'Done' };
  mock.method(rest, 'getMessage', async (id: string) => id === root._id ? root : existing);
  const send = mock.method(rest, 'sendMessageRaw');
  for (const conflicting of [
    existing, { ...existing, tmid: root._id, u: { _id: 'other', username: 'other' } },
    { ...existing, tmid: root._id, msg: 'something else' },
  ]) {
    existing = conflicting;
    await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'));
  }
  assert.equal(send.mock.callCount(), 0);
});

test('a missing, moved or deleted source stops publication but a temporary lookup failure can retry', async () => {
  const getter = mock.method(rest, 'getMessage');
  const send = mock.method(rest, 'sendMessageRaw');
  for (const failure of [new RcApiError('missing', 404), new RcApiError('forbidden', 403),
    new RcApiError('Not allowed', 400, 'error-not-allowed'), new RcApiError('invalid', 400, 'error-invalid-message')]) {
    getter.mock.mockImplementation(async () => { throw failure; });
    await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'), MessageFollowupSourceGone);
  }
  for (const moved of [{ ...root, rid: 'other' }, { ...root, tmid: 'other' }, { ...root, t: 'rm' }]) {
    getter.mock.mockImplementation(async () => moved);
    await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'), MessageFollowupSourceGone);
  }
  const offline = new Error('offline');
  getter.mock.mockImplementation(async () => { throw offline; });
  await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'), (err) => err === offline);
  assert.equal(send.mock.callCount(), 0);
});

test('switching account during preflight prevents sending into the next account', async () => {
  mock.method(rest, 'getMessage', async () => {
    useAuth.setState({ user: { _id: 'u2', username: 'bob' } });
    return root;
  });
  const send = mock.method(rest, 'sendMessageRaw');
  await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'));
  assert.equal(send.mock.callCount(), 0);
});

test('a cached session awaiting reauthentication cannot read or publish a followup', async () => {
  useAuth.setState({ needsReauth: true });
  const read = mock.method(rest, 'getMessage');
  const send = mock.method(rest, 'sendMessageRaw');
  await assert.rejects(readMessageFollowupRoom(target()));
  await assert.rejects(publishMessageFollowupReply(target(), 'stable', 'Done'));
  assert.equal(read.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
});

test('a failed thread history request leaves an accessible source eligible for another check', async () => {
  mock.method(rest, 'getMessage', async () => root);
  const error = new RcApiError('temporary history lookup failure', 404);
  mock.method(rest, 'getThreadMessages', async () => { throw error; });
  await assert.rejects(readMessageFollowupRoom(target()), (failure) => failure === error);
});
