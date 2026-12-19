// Private Room AI threads live in the Butler workspace but belong to one room.
// They must never become a Bot's default chat thread or the main conversation.
export const ROOM_AI_THREAD_STORAGE_KEY = 'rcx-room-codex-threads-v1';

function roomThreadKey(scope: string, rid: string): string {
  return `${scope}:${rid}`;
}

function readRoomThreadMap(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const value = JSON.parse(localStorage.getItem(ROOM_AI_THREAD_STORAGE_KEY) ?? '{}') as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1])),
    );
  } catch {
    return {};
  }
}

export function roomAiThreadId(scope: string, rid: string): string | undefined {
  return readRoomThreadMap()[roomThreadKey(scope, rid)];
}

export function setRoomAiThreadId(scope: string, rid: string, threadId?: string): void {
  if (typeof localStorage === 'undefined') return;
  const value = readRoomThreadMap();
  const key = roomThreadKey(scope, rid);
  if (threadId) value[key] = threadId;
  else delete value[key];
  localStorage.setItem(ROOM_AI_THREAD_STORAGE_KEY, JSON.stringify(value));
}

export function roomAiThreadIds(): ReadonlySet<string> {
  return new Set(Object.values(readRoomThreadMap()));
}

export function isRoomAiThreadId(threadId: string | null | undefined): boolean {
  if (!threadId) return false;
  return Object.values(readRoomThreadMap()).includes(threadId);
}
