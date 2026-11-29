import type {
  NativeDispatchActionRecord,
  NativeWorkCard,
  NativeWorkSessionRecord,
} from '../platform/desktopCommands';
import type { NativeWorkSnapshot } from '../platform/nativeWorkRuntime';

export function encodeCompositeKeyPart(value: string | number | null | undefined): string {
  if (value === null) return 'n';
  if (value === undefined) return 'u';
  if (typeof value === 'number') return `#${value}`;
  return `s${value.length}:${value}`;
}

export function encodeCompositeKey(parts: ReadonlyArray<string | number | null | undefined>): string {
  return parts.map(encodeCompositeKeyPart).join('|');
}

export function nativeObservationKey(
  card: NativeWorkCard,
  session: NativeWorkSessionRecord,
  eventVersion: number,
): string {
  return encodeCompositeKey([
    card.id,
    card.state.requirementsVersion ?? 0,
    card.state.contentVersion ?? 0,
    session.id,
    session.nativeSessionId,
    session.accountScope,
    session.sourceScope,
    session.workspaceRoot,
    session.updatedAt,
    session.runtimeStatus,
    session.controlMode,
    session.configSnapshotJson,
    eventVersion,
  ]);
}

function areJsonValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > 16 || a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areJsonValuesEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!areJsonValuesEqual(objA[key], objB[key], depth + 1)) return false;
  }
  return true;
}

function areDispatchActionsEqual(a: NativeDispatchActionRecord[], b: NativeDispatchActionRecord[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id
      || x.idempotencyKey !== y.idempotencyKey
      || x.todoId !== y.todoId
      || x.eventId !== y.eventId
      || x.sessionId !== y.sessionId
      || x.actionKind !== y.actionKind
      || x.specJson !== y.specJson
      || x.baselineMarker !== y.baselineMarker
      || x.state !== y.state
      || x.receiptRef !== y.receiptRef
      || x.errorMessage !== y.errorMessage
      || x.createdAt !== y.createdAt
      || x.updatedAt !== y.updatedAt
    ) return false;
  }
  return true;
}

export function areNativeWorkSnapshotsEqual(a: NativeWorkSnapshot, b: NativeWorkSnapshot): boolean {
  if (a === b) return true;
  if (
    a.protocolVersion !== b.protocolVersion
    || a.todoId !== b.todoId
    || a.sessionId !== b.sessionId
    || a.nativeThreadId !== b.nativeThreadId
    || a.sourceScope !== b.sourceScope
    || a.executionProfileId !== b.executionProfileId
    || a.bindingVersion !== b.bindingVersion
    || a.connectionId !== b.connectionId
    || a.connectionStatus !== b.connectionStatus
    || a.runtimeStatus !== b.runtimeStatus
    || a.activeTurnId !== b.activeTurnId
    || a.historyTruncated !== b.historyTruncated
    || a.cursor !== b.cursor
    || a.lastEventAt !== b.lastEventAt
    || a.error !== b.error
    || a.runtimeVersion !== b.runtimeVersion
  ) return false;
  if (a.capabilities !== b.capabilities) {
    const ca = a.capabilities;
    const cb = b.capabilities;
    if (
      ca.resume !== cb.resume
      || ca.prompt !== cb.prompt
      || ca.steer !== cb.steer
      || ca.interrupt !== cb.interrupt
      || ca.answer !== cb.answer
      || ca.externalLiveAttach !== cb.externalLiveAttach
    ) return false;
  }
  if (a.admissionWait !== b.admissionWait) {
    if (
      !a.admissionWait
      || !b.admissionWait
      || a.admissionWait.reason !== b.admissionWait.reason
      || a.admissionWait.message !== b.admissionWait.message
    ) return false;
  }
  if (a.messages !== b.messages) {
    if (a.messages.length !== b.messages.length) return false;
    for (let i = a.messages.length - 1; i >= 0; i -= 1) {
      const ma = a.messages[i];
      const mb = b.messages[i];
      if (ma === mb) continue;
      if (
        ma.id !== mb.id
        || ma.role !== mb.role
        || ma.text !== mb.text
        || ma.turnId !== mb.turnId
        || ma.streaming !== mb.streaming
      ) return false;
    }
  }
  if (!areDispatchActionsEqual(a.commands, b.commands)) return false;
  if (a.decisions !== b.decisions) {
    if (a.decisions.length !== b.decisions.length) return false;
    for (let i = a.decisions.length - 1; i >= 0; i -= 1) {
      const da = a.decisions[i];
      const db = b.decisions[i];
      if (da === db) continue;
      if (
        da.id !== db.id
        || da.nativeRequestId !== db.nativeRequestId
        || da.method !== db.method
        || da.nativeThreadId !== db.nativeThreadId
        || da.nativeTurnId !== db.nativeTurnId
        || da.requirementsVersion !== db.requirementsVersion
        || da.bindingVersion !== db.bindingVersion
        || da.state !== db.state
        || da.createdAt !== db.createdAt
        || !areJsonValuesEqual(da.params, db.params)
      ) return false;
    }
  }
  return true;
}
