import type { NativeWorkCard, NativeWorkRunRecord } from '../platform/desktopCommands';

export interface WorkRunDispatchRequest {
  card: NativeWorkCard;
  agentId: string;
  agentName: string;
  instruction?: string;
  reason?: string;
  initiatorName?: string;
}

export interface WorkRunDispatchResult {
  run: NativeWorkRunRecord;
  status: string;
}

export interface WorkRunDispatchAdapter {
  dispatch: (input: WorkRunDispatchRequest) => Promise<WorkRunDispatchResult>;
}

let adapter: WorkRunDispatchAdapter | undefined;

export function registerWorkRunDispatchAdapter(next: WorkRunDispatchAdapter): () => void {
  adapter = next;
  return () => {
    if (adapter === next) adapter = undefined;
  };
}

export function requireWorkRunDispatchAdapter(): WorkRunDispatchAdapter {
  if (!adapter) {
    throw new Error('WorkRun dispatch executor is not initialized yet');
  }
  return adapter;
}
