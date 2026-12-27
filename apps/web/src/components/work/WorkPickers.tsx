import type {
  NativeWorkCard,
  NativeWorkSquadRecord,
  WorkCardAssigneeType,
  WorkCardStage,
} from '../../platform/desktopCommands';

export interface BotOption {
  id: string;
  name: string;
}

const PRIORITY_STYLES: Record<number, { label: string; cls: string }> = {
  1: { label: 'P1', cls: 'text-danger font-semibold' },
  2: { label: 'P2', cls: 'text-warning font-medium' },
  3: { label: 'P3', cls: 'text-ink-3' },
  4: { label: 'P4', cls: 'text-ink-4' },
};

export function InlinePriorityPicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (priority: number) => void;
}) {
  const norm = value >= 1 && value <= 4 ? value : 3;
  const meta = PRIORITY_STYLES[norm] ?? PRIORITY_STYLES[3];
  return (
    <select
      aria-label="修改优先级"
      value={norm}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.stopPropagation();
        onChange(Number(e.target.value));
      }}
      className={`cursor-pointer rounded bg-transparent px-1 py-0.5 font-mono text-xs outline-none hover:bg-fill-active ${meta.cls}`}
    >
      <option value={1}>P1</option>
      <option value={2}>P2</option>
      <option value={3}>P3</option>
      <option value={4}>P4</option>
    </select>
  );
}

export function InlineStagePicker({
  value,
  onChange,
}: {
  value: WorkCardStage;
  onChange: (stage: WorkCardStage) => void;
}) {
  return (
    <select
      aria-label="修改状态"
      value={value}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.stopPropagation();
        onChange(e.target.value as WorkCardStage);
      }}
      className="cursor-pointer rounded bg-transparent px-1 py-0.5 text-xs text-ink-3 outline-none hover:bg-fill-active hover:text-ink"
    >
      <option value="ready">待开始</option>
      <option value="triage">待分拣</option>
      <option value="in_progress">进行中</option>
      <option value="verifying">待验收</option>
      <option value="done">已完成</option>
    </select>
  );
}

export function InlineAssigneePicker({
  card,
  userName,
  bots,
  squads,
  onChange,
}: {
  card: NativeWorkCard;
  userName: string;
  bots: readonly BotOption[];
  squads: readonly NativeWorkSquadRecord[];
  onChange: (type: WorkCardAssigneeType, id: string | null) => void;
}) {
  const current =
    card.state.assigneeType === 'human'
      ? 'human'
      : card.state.assigneeType === 'squad' && card.state.assigneeId
        ? `squad:${card.state.assigneeId}`
        : card.state.assigneeType === 'agent' && card.state.assigneeId
          ? `agent:${card.state.assigneeId}`
          : card.state.ownerKind === 'human'
            ? 'human'
            : 'unassigned';

  return (
    <select
      aria-label="修改负责人"
      value={current}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.stopPropagation();
        const val = e.target.value;
        if (val === 'unassigned' || val === 'human') onChange('human', null);
        else if (val.startsWith('squad:')) onChange('squad', val.slice('squad:'.length));
        else if (val.startsWith('agent:')) onChange('agent', val.slice('agent:'.length));
      }}
      className="max-w-[92px] cursor-pointer truncate rounded bg-transparent px-1 py-0.5 text-right text-xs text-ink-2 outline-none hover:bg-fill-active hover:text-ink"
    >
      <option value="unassigned">未指派</option>
      <option value="human">{userName}</option>
      {squads.map((sq) => (
        <option key={sq.id} value={`squad:${sq.id}`}>{sq.name}</option>
      ))}
      {bots.map((b) => (
        <option key={b.id} value={`agent:${b.id}`}>{b.name}</option>
      ))}
    </select>
  );
}
