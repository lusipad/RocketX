const ROOM_STREAMS = [
  ['stream-room-messages', (rid: string) => rid],
  ['stream-notify-room', (rid: string) => `${rid}/deleteMessage`],
  ['stream-notify-room', (rid: string) => `${rid}/user-activity`],
] as const;

export interface ActiveRoomStreams {
  (rid: string): void;
  reset: () => void;
}

export function createActiveRoomStreams(
  subscribe: (stream: string, key: string) => void,
  unsubscribe: (stream: string, key: string) => void,
): ActiveRoomStreams {
  let activeRid: string | null = null;
  const switchRoom = ((rid: string) => {
    if (rid === activeRid) return;
    if (activeRid) {
      for (const [stream, keyOf] of ROOM_STREAMS) unsubscribe(stream, keyOf(activeRid));
    }
    activeRid = rid;
    for (const [stream, keyOf] of ROOM_STREAMS) subscribe(stream, keyOf(rid));
  }) as ActiveRoomStreams;
  switchRoom.reset = () => {
    activeRid = null;
  };
  return switchRoom;
}
