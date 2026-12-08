import assert from 'node:assert/strict';
import test from 'node:test';
import { RcRealtimeClient, type RcMessage, type RcRoom, type RcSubscription } from '@rcx/rc-client';
import { createActiveRoomStreams } from '../../apps/web/src/lib/roomStreams';
import { realtime, rest, saveAuth } from '../../apps/web/src/lib/client';
import { useAuth } from '../../apps/web/src/stores/auth';
import { useChat } from '../../apps/web/src/stores/chat';

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  sent: any[] = [];
  closed = false;
  onopen: ((ev?: any) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: any) => void) | null = null;
  onerror: ((ev?: any) => void) | null = null;

  constructor(
    public readonly url: string,
    private readonly options: { stallClose?: boolean } = {},
  ) {}

  send(raw: string): void {
    this.sent.push(JSON.parse(raw));
  }

  close(): void {
    this.closed = true;
    if (this.options.stallClose) {
      // 模拟半开 TCP：浏览器停在 CLOSING，长时间不触发 onclose
      this.readyState = FakeWebSocket.CLOSING;
      return;
    }
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitClose(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_500, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function makeMessage(overrides: Partial<RcMessage> & { _id: string; rid: string }): RcMessage {
  return {
    msg: 'hello',
    ts: new Date().toISOString(),
    u: { _id: 'u-bob', username: 'bob', name: 'Bob' },
    ...overrides,
  };
}

function makeSub(rid: string, overrides: Partial<RcSubscription> = {}): RcSubscription {
  return {
    _id: `sub-${rid}`,
    rid,
    name: `room-${rid}`,
    t: 'd',
    open: true,
    unread: 0,
    ...overrides,
  };
}

function makeRoom(rid: string, overrides: Partial<RcRoom> = {}): RcRoom {
  return {
    _id: rid,
    t: 'd',
    name: `room-${rid}`,
    ...overrides,
  };
}

test('RcRealtimeClient: 建连前注册的订阅在 login 成功后才下发且先于 connected 对外暴露', async () => {
  const sockets: FakeWebSocket[] = [];
  const statuses: string[] = [];
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });
  client.onStatus = (s) => statuses.push(s);

  try {
    client.subscribe('stream-room-messages', '__my_messages__');
    client.subscribe('stream-notify-user', 'u1/rooms-changed');
    const connectPromise = client.connect('tok-1');

    assert.equal(sockets.length, 1);
    const ws = sockets[0];
    ws.emitOpen();
    assert.deepEqual(
      ws.sent.map((frame) => frame.msg),
      ['connect'],
    );

    ws.emitMessage({ msg: 'connected', session: 's1' });
    await waitFor(() => ws.sent.some((frame) => frame.msg === 'method' && frame.method === 'login'), 500, 'login call');

    // login 尚未返回前：既不能置为 connected，也不能提前发 sub
    assert.notEqual(client.status, 'connected');
    assert.equal(ws.sent.some((frame) => frame.msg === 'sub'), false);

    const loginCall = ws.sent.find((frame) => frame.msg === 'method' && frame.method === 'login');
    assert.deepEqual(loginCall.params, [{ resume: 'tok-1' }]);

    ws.emitMessage({ msg: 'result', id: loginCall.id, result: { id: 'u1' } });
    await connectPromise;

    assert.equal(client.status, 'connected');
    assert.equal(statuses.at(-1), 'connected');
    const subs = ws.sent.filter((frame) => frame.msg === 'sub');
    assert.deepEqual(
      subs.map((frame) => [frame.name, frame.params[0]]),
      [
        ['stream-room-messages', '__my_messages__'],
        ['stream-notify-user', 'u1/rooms-changed'],
      ],
    );
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: 重连期间瞬时 login 失败只退避重连，不误触发 onAuthFailure', async () => {
  const sockets: FakeWebSocket[] = [];
  let authFailureCount = 0;
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    maxBackoffMs: 20,
    callTimeoutMs: 200,
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });
  client.onAuthFailure = () => {
    authFailureCount += 1;
  };

  try {
    client.subscribe('stream-room-messages', '__my_messages__');
    const p1 = client.connect('tok-live');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'first login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await p1;

    // 模拟网络断开
    sockets[0].emitClose();
    await waitFor(() => sockets.length === 2, 1_500, 'second socket');

    // 第二条连接在 login 阶段遇到瞬时 500
    sockets[1].emitOpen();
    sockets[1].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[1].sent.some((f) => f.method === 'login'), 500, 'second login');
    sockets[1].emitMessage({
      msg: 'result',
      id: sockets[1].sent.find((f) => f.method === 'login').id,
      error: { error: 500, reason: 'Temporary database error' },
    });

    await waitFor(() => sockets.length === 3, 1_500, 'third socket after transient login error');
    assert.equal(authFailureCount, 0);
    assert.equal(client.status, 'reconnecting');

    // 第三条连接 login 成功，重新恢复 connected 与订阅
    sockets[2].emitOpen();
    sockets[2].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[2].sent.some((f) => f.method === 'login'), 500, 'third login');
    sockets[2].emitMessage({
      msg: 'result',
      id: sockets[2].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await waitFor(() => client.status === 'connected', 500, 'reconnected status');
    assert.equal(authFailureCount, 0);
    assert.equal(
      sockets[2].sent.some((f) => f.msg === 'sub' && f.name === 'stream-room-messages' && f.params[0] === '__my_messages__'),
      true,
    );
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: login 明确返回 403 token 失效时停止重连并触发 onAuthFailure', async () => {
  const sockets: FakeWebSocket[] = [];
  let authFailureCount = 0;
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    maxBackoffMs: 20,
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });
  client.onAuthFailure = () => {
    authFailureCount += 1;
  };

  try {
    const connectPromise = client.connect('tok-expired');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'expired login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      error: { error: 403, reason: "You've been logged out by the server" },
    });

    await assert.rejects(connectPromise, /token 已失效/);
    assert.equal(authFailureCount, 1);
    assert.equal(client.status, 'closed');

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(sockets.length, 1);
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: close() 清空旧 token 与订阅，重新登录不会复用过期 token', async () => {
  const sockets: FakeWebSocket[] = [];
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });

  try {
    client.subscribe('stream-room-messages', 'room-old');
    const p1 = client.connect('tok-old');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'old login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await p1;

    client.close();

    client.subscribe('stream-room-messages', 'room-new');
    const p2 = client.connect('tok-new');
    sockets[1].emitOpen();
    sockets[1].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[1].sent.some((f) => f.method === 'login'), 500, 'new login');
    const login2 = sockets[1].sent.find((f) => f.method === 'login');
    assert.deepEqual(login2.params, [{ resume: 'tok-new' }]);

    sockets[1].emitMessage({ msg: 'result', id: login2.id, result: { id: 'u1' } });
    await p2;

    const subKeys = sockets[1].sent.filter((f) => f.msg === 'sub').map((f) => f.params[0]);
    assert.deepEqual(subKeys, ['room-new']);
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: 心跳超时先主动发 DDP ping，无响应时直接摘除半开 socket 重连而不等待 onclose', async () => {
  const sockets: FakeWebSocket[] = [];
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    heartbeatCheckMs: 15,
    heartbeatPingAfterMs: 25,
    heartbeatTimeoutMs: 65,
    maxBackoffMs: 20,
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url, { stallClose: true });
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });

  try {
    const p1 = client.connect('tok-hb');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'hb login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await p1;

    await waitFor(() => sockets[0].sent.some((f) => f.msg === 'ping'), 500, 'client active ping');
    await waitFor(() => sockets.length === 2, 1_500, 'reconnect without old onclose');
    assert.equal(sockets[0].closed, true);
    assert.equal(sockets[0].readyState, FakeWebSocket.CLOSING);
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: probeLiveness 可唤醒退避重连并在半开连接上通过 ping 超时快速重连', async () => {
  const sockets: FakeWebSocket[] = [];
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    maxBackoffMs: 60_000,
    probeIdleMs: 10,
    probeTimeoutMs: 35,
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url, { stallClose: true });
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });

  try {
    const p1 = client.connect('tok-probe');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'probe login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await p1;

    // 场景 1：connected 状态下触发 immediatePing，服务端静默无 pong，probeTimeoutMs 后立即摘除重连
    client.probeLiveness({ immediatePing: true });
    assert.equal(sockets[0].sent.some((f) => f.msg === 'ping'), true);
    await waitFor(() => sockets.length === 2, 500, 'probe timeout reconnect');

    // 场景 2：第二条连接断开进入长退避，probeLiveness 应立即发起第三条连接
    sockets[1].emitClose();
    assert.equal(client.status, 'reconnecting');
    client.probeLiveness();
    assert.equal(sockets.length, 3);
  } finally {
    client.close();
  }
});

test('RcRealtimeClient: 核心流收到 nosub 时按鉴权失效重连或瞬时退订自动重订', async () => {
  const sockets: FakeWebSocket[] = [];
  const client = new RcRealtimeClient('wss://chat.example.com/websocket', {
    maxBackoffMs: 20,
    nosubRetryDelaysMs: [20, 40],
    webSocketFactory: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
  });

  try {
    client.subscribe('stream-room-messages', '__my_messages__');
    client.subscribe('stream-notify-user', 'u1/rooms-changed');
    const p1 = client.connect('tok-nosub');
    sockets[0].emitOpen();
    sockets[0].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[0].sent.some((f) => f.method === 'login'), 500, 'nosub login');
    sockets[0].emitMessage({
      msg: 'result',
      id: sockets[0].sent.find((f) => f.method === 'login').id,
      result: { id: 'u1' },
    });
    await p1;

    // 瞬时无错误 nosub → 自动重发 sub
    const roomsSub = sockets[0].sent.find((f) => f.msg === 'sub' && f.params[0] === 'u1/rooms-changed');
    sockets[0].emitMessage({ msg: 'nosub', id: roomsSub.id });
    await waitFor(
      () => sockets[0].sent.filter((f) => f.msg === 'sub' && f.params[0] === 'u1/rooms-changed').length === 2,
      500,
      'transient nosub retry',
    );

    // 鉴权错误 nosub → 强制重连重新 login
    const myMsgSub = sockets[0].sent.find((f) => f.msg === 'sub' && f.params[0] === '__my_messages__');
    sockets[0].emitMessage({ msg: 'nosub', id: myMsgSub.id, error: { error: 403, reason: 'not-authorized' } });
    await waitFor(() => sockets.length === 2, 1_500, 'reconnect after auth nosub');
  } finally {
    client.close();
  }
});

test('createActiveRoomStreams.reset(): 重置后允许重新订阅相同房间流', () => {
  const calls: string[] = [];
  const switchRoom = createActiveRoomStreams(
    (stream, key) => calls.push(`sub:${stream}:${key}`),
    (stream, key) => calls.push(`unsub:${stream}:${key}`),
  );
  switchRoom('room-a');
  switchRoom('room-a');
  assert.equal(calls.length, 3);

  switchRoom.reset();
  switchRoom('room-a');
  assert.equal(calls.length, 6);
});

test('useChat: 离线启动先注册订阅并在网络恢复后自动补拉会话、接收实时消息、刷新非活动房间与 rooms-changed 兜底', async () => {
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;

  const storage = new MemoryStorage();
  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<() => void>>();
  const fakeWindow = {
    addEventListener: (type: string, fn: () => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (type: string) => {
      for (const fn of winListeners.get(type) ?? []) fn();
    },
  };
  const fakeDocument = {
    cookie: '',
    visibilityState: 'visible',
    hasFocus: () => false,
    addEventListener: (type: string, fn: () => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      docListeners.get(type)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });

  const sockets: FakeWebSocket[] = [];
  class GlobalFakeWebSocket extends FakeWebSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: GlobalFakeWebSocket });

  const origRest = {
    getSubscriptions: rest.getSubscriptions,
    getRooms: rest.getRooms,
    getHistory: rest.getHistory,
    getPresences: rest.getPresences,
    listCommands: rest.listCommands,
    getMembers: rest.getMembers,
    markRead: rest.markRead,
    getSubscription: rest.getSubscription,
    getMessage: rest.getMessage,
    me: rest.me,
  };

  let online = false;
  const histories = new Map<string, RcMessage[]>();
  const historyCalls: string[] = [];
  let serverSubs: RcSubscription[] = [];
  let serverRooms: RcRoom[] = [];

  try {
    realtime.setUrl('wss://mock-chat.local/websocket');
    saveAuth({ authToken: 'tok-chat-1', userId: 'u-me' });
    useAuth.setState({
      status: 'authed',
      localMode: false,
      needsReauth: false,
      user: { _id: 'u-me', username: 'me', name: 'Me', status: 'offline' },
      error: null,
    });
    useChat.setState({
      ready: false,
      connection: 'idle',
      subscriptions: {},
      rooms: {},
      messages: {},
      historyLoaded: {},
      hasMore: {},
      activeRid: null,
    });

    rest.getSubscriptions = async () => {
      if (!online) throw new Error('offline');
      return serverSubs;
    };
    rest.getRooms = async () => {
      if (!online) throw new Error('offline');
      return serverRooms;
    };
    rest.getHistory = async (rid: string) => {
      historyCalls.push(rid);
      return histories.get(rid) ?? [];
    };
    rest.getPresences = async () => [];
    rest.listCommands = async () => [];
    rest.getMembers = async () => [];
    rest.markRead = async () => {};
    rest.getSubscription = async (rid: string) => serverSubs.find((s) => s.rid === rid) ?? null;
    rest.getMessage = async (mid: string) => {
      for (const list of histories.values()) {
        const hit = list.find((m) => m._id === mid);
        if (hit) return hit;
      }
      throw new Error('not found');
    };
    rest.me = async () => ({ _id: 'u-me', username: 'me', name: 'Me', status: 'online' });

    // 1. 离线启动：init 快速完成，状态为 ready=true + reconnecting
    await useChat.getState().init();
    assert.equal(useChat.getState().ready, true);
    assert.equal(useChat.getState().connection, 'reconnecting');
    assert.equal(sockets.length, 1);

    // 首次 WS 离线断开
    sockets[0].emitClose();

    // 2. 网络恢复：服务端已有 room-a / room-b，触发 online 事件立刻探活建连
    online = true;
    const mA1 = makeMessage({ _id: 'm-a1', rid: 'room-a', msg: 'hello A1', ts: '2026-12-09T01:00:00.000Z' });
    const mB1 = makeMessage({ _id: 'm-b1', rid: 'room-b', msg: 'hello B1', ts: '2026-12-09T01:00:00.000Z' });
    histories.set('room-a', [mA1]);
    histories.set('room-b', [mB1]);
    serverSubs = [makeSub('room-a'), makeSub('room-b')];
    serverRooms = [
      makeRoom('room-a', { lastMessage: mA1, lm: mA1.ts }),
      makeRoom('room-b', { lastMessage: mB1, lm: mB1.ts }),
    ];

    fakeWindow.dispatchEvent('online');
    await waitFor(() => sockets.length === 2, 1_000, 'online wake socket');
    sockets[1].emitOpen();
    sockets[1].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[1].sent.some((f) => f.method === 'login'), 500, 'recovered login');
    sockets[1].emitMessage({
      msg: 'result',
      id: sockets[1].sent.find((f) => f.method === 'login').id,
      result: { id: 'u-me' },
    });

    // 自动补拉会话列表与房间，并收到 __my_messages__ 订阅
    await waitFor(() => Boolean(useChat.getState().subscriptions['room-a']), 1_000, 'backfill after offline boot');
    assert.equal(useChat.getState().connection, 'connected');
    assert.equal(
      sockets[1].sent.some((f) => f.msg === 'sub' && f.name === 'stream-room-messages' && f.params[0] === '__my_messages__'),
      true,
    );

    // 3. 实时消息推送可正常落入 store
    const mA2 = makeMessage({ _id: 'm-a2', rid: 'room-a', msg: 'live A2', ts: '2026-12-09T01:05:00.000Z' });
    sockets[1].emitMessage({
      msg: 'changed',
      collection: 'stream-room-messages',
      fields: { eventName: '__my_messages__', args: [mA2] },
    });
    assert.equal(useChat.getState().messages['room-a']?.some((m) => m._id === 'm-a2'), true);

    // 4. 先打开 room-b 再打开 room-a，使两个房间都处于 historyLoaded=true
    await useChat.getState().openRoom('room-b');
    await useChat.getState().openRoom('room-a');
    assert.equal(useChat.getState().historyLoaded['room-a'], true);
    assert.equal(useChat.getState().historyLoaded['room-b'], true);

    // 5. 断线重连期间 room-a 和 room-b 都产生了新消息
    const mA3 = makeMessage({ _id: 'm-a3', rid: 'room-a', msg: 'missed A3', ts: '2026-12-09T01:10:00.000Z' });
    const mB2 = makeMessage({ _id: 'm-b2', rid: 'room-b', msg: 'missed B2', ts: '2026-12-09T01:10:00.000Z' });
    histories.set('room-a', [mA1, mA2, mA3]);
    histories.set('room-b', [mB1, mB2]);
    serverSubs = [makeSub('room-a'), makeSub('room-b', { unread: 1, alert: true })];
    serverRooms = [
      makeRoom('room-a', { lastMessage: mA3, lm: mA3.ts }),
      makeRoom('room-b', { lastMessage: mB2, lm: mB2.ts }),
    ];

    sockets[1].emitClose();
    fakeWindow.dispatchEvent('online');
    await waitFor(() => sockets.length === 3, 1_000, 'reconnect socket');
    sockets[2].emitOpen();
    sockets[2].emitMessage({ msg: 'connected' });
    await waitFor(() => sockets[2].sent.some((f) => f.method === 'login'), 500, 'reconnect login');
    sockets[2].emitMessage({
      msg: 'result',
      id: sockets[2].sent.find((f) => f.method === 'login').id,
      result: { id: 'u-me' },
    });

    // 当前房间 room-a 立即补齐 mA3；非活动房间 room-b 的 historyLoaded 被置为失效
    await waitFor(() => Boolean(useChat.getState().messages['room-a']?.some((m) => m._id === 'm-a3')), 1_000, 'active room backfill');
    assert.equal(Boolean(useChat.getState().historyLoaded['room-b']), false);

    // 切回 room-b 后自动拉取最新历史并看到断线期间的 mB2
    await useChat.getState().openRoom('room-b');
    assert.equal(useChat.getState().messages['room-b']?.some((m) => m._id === 'm-b2'), true);

    // 6. 即使 __my_messages__ 漏推，rooms-changed 的新 lastMessage 也会兜底落入本地消息列表
    const mA4 = makeMessage({
      _id: 'm-a4',
      rid: 'room-a',
      msg: 'rooms-changed fallback A4',
      ts: new Date(Date.now() + 1_000).toISOString(),
    });
    sockets[2].emitMessage({
      msg: 'changed',
      collection: 'stream-notify-user',
      fields: {
        eventName: 'u-me/rooms-changed',
        args: ['updated', makeRoom('room-a', { lastMessage: mA4, lm: mA4.ts })],
      },
    });
    assert.equal(useChat.getState().messages['room-a']?.some((m) => m._id === 'm-a4'), true);

    // 7. 即使 room-a 保持 historyLoaded=true，只要订阅出现未读或有未加载的新消息，再次 openRoom 会强制补拉
    const mA5 = makeMessage({
      _id: 'm-a5',
      rid: 'room-a',
      msg: 'unread refresh A5',
      ts: new Date(Date.now() + 2_000).toISOString(),
    });
    histories.set('room-a', [mA1, mA2, mA3, mA4, mA5]);
    useChat.setState((state) => ({
      subscriptions: {
        ...state.subscriptions,
        'room-a': makeSub('room-a', { unread: 1, alert: true }),
      },
      historyLoaded: { ...state.historyLoaded, 'room-a': true },
    }));
    const callsBefore = historyCalls.filter((rid) => rid === 'room-a').length;
    await useChat.getState().openRoom('room-a');
    const callsAfter = historyCalls.filter((rid) => rid === 'room-a').length;
    assert.equal(callsAfter, callsBefore + 1);
    assert.equal(useChat.getState().messages['room-a']?.some((m) => m._id === 'm-a5'), true);
  } finally {
    realtime.clearStreamHandlers();
    realtime.close();
    realtime.setUrl('');
    Object.assign(rest, origRest);
    useAuth.setState({ status: 'guest', localMode: false, needsReauth: false, user: null, error: null });
    useChat.setState({
      ready: false,
      connection: 'idle',
      subscriptions: {},
      rooms: {},
      messages: {},
      historyLoaded: {},
      hasMore: {},
      activeRid: null,
    });
    if (prevWebSocket === undefined) Reflect.deleteProperty(globalThis, 'WebSocket');
    else Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: prevWebSocket });
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWin });
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
    if (prevStorage === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
  }
});
