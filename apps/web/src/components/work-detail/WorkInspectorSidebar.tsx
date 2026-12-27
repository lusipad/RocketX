import { useEffect, useState } from 'react';
import type { SquadDefinition } from '../../lib/squads';
import type { TriggerCandidateAgent } from '../../lib/workTriggers';
import type {
  NativeWorkCard,
  NativeWorkSessionRecord,
  WorkCardAssigneeType,
  WorkCardAutonomyMode,
  WorkCardStage,
} from '../../platform/desktopCommands';
import type { LegacyPortalTab } from './WorkDetailHeader';
import WorkWakeupsPanel from './WorkWakeupsPanel';

export const WORK_STAGE_LABELS: Record<WorkCardStage, string> = {
  triage: '待分拣',
  ready: '待开始',
  in_progress: '进行中',
  verifying: '待验收',
  done: '已完成',
};

const AUTONOMY_LABELS: Record<WorkCardAutonomyMode, string> = {
  readonly: '只读',
  confirm: '需确认',
  autonomous: '自主推进',
};

const PRIORITY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: 'P1 紧急' },
  { value: 2, label: 'P2 高' },
  { value: 3, label: 'P3 中' },
  { value: 4, label: 'P4 低' },
];

export interface WorkInspectorSidebarProps {
  card: NativeWorkCard;
  userName: string;
  gitBranch?: string | null;
  squads: SquadDefinition[];
  candidateAgents: TriggerCandidateAgent[];
  sessions: NativeWorkSessionRecord[];
  onStageChange: (nextStage: WorkCardStage) => Promise<void>;
  onAssigneeChange: (assigneeType: WorkCardAssigneeType, assigneeId: string | null) => Promise<void>;
  onUpdateCardFields: (patch: {
    priority?: number;
    due?: string | null;
    projectKey?: string | null;
    autonomyMode?: WorkCardAutonomyMode;
    maxAutoTurns?: number;
  }) => Promise<void>;
  onOpenSession?: (session: NativeWorkSessionRecord) => void;
  onOpenLegacyTab?: (tab: LegacyPortalTab) => void;
}

export function encodeCardAssigneeValue(
  card: NativeWorkCard,
  squads: SquadDefinition[],
  candidateAgents: TriggerCandidateAgent[],
): string {
  const { assigneeType, assigneeId, ownerKind } = card.state;
  if (assigneeType === 'human') return 'human';
  if (assigneeType === 'squad' && assigneeId && squads.some((sq) => sq.id === assigneeId)) {
    return `squad:${assigneeId}`;
  }
  if (assigneeType === 'agent' && assigneeId) {
    return `agent:${assigneeId}`;
  }
  if (ownerKind === 'human') return 'human';
  const fallbackAgent = candidateAgents[0]?.id;
  return fallbackAgent ? `agent:${fallbackAgent}` : 'human';
}

export default function WorkInspectorSidebar({
  card,
  userName,
  gitBranch,
  squads,
  candidateAgents,
  sessions,
  onStageChange,
  onAssigneeChange,
  onUpdateCardFields,
  onOpenSession,
  onOpenLegacyTab,
}: WorkInspectorSidebarProps) {
  const [projectDraft, setProjectDraft] = useState(card.state.projectKey || card.adoProject || '');

  useEffect(() => {
    setProjectDraft(card.state.projectKey || card.adoProject || '');
  }, [card.id, card.state.projectKey, card.adoProject]);

  const assigneeSelectValue = encodeCardAssigneeValue(card, squads, candidateAgents);

  const handleSelectAssignee = (encoded: string) => {
    if (encoded === 'human') {
      void onAssigneeChange('human', null);
      return;
    }
    if (encoded.startsWith('squad:')) {
      void onAssigneeChange('squad', encoded.slice('squad:'.length));
      return;
    }
    if (encoded.startsWith('agent:')) {
      void onAssigneeChange('agent', encoded.slice('agent:'.length));
    }
  };

  const commitProject = () => {
    const trimmed = projectDraft.trim();
    const current = (card.state.projectKey || card.adoProject || '').trim();
    if (trimmed === current) return;
    void onUpdateCardFields({ projectKey: trimmed || null });
  };

  const priorityVal = PRIORITY_OPTIONS.some((p) => p.value === card.priority) ? card.priority : 3;

  return (
    <aside className="hidden w-[244px] shrink-0 overflow-y-auto border-l border-line-soft px-5 py-6 text-xs lg:block">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">状态</span>
          <select
            value={card.state.stage}
            onChange={(e) => void onStageChange(e.target.value as WorkCardStage)}
            className="cursor-pointer bg-transparent text-right font-medium text-ink outline-none"
          >
            {(Object.keys(WORK_STAGE_LABELS) as WorkCardStage[]).map((stage) => (
              <option key={stage} value={stage}>{WORK_STAGE_LABELS[stage]}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">负责人</span>
          <select
            value={assigneeSelectValue}
            onChange={(e) => handleSelectAssignee(e.target.value)}
            className="max-w-[146px] cursor-pointer truncate bg-transparent text-right font-medium text-ink outline-none"
          >
            <option value="human">{userName}（人类）</option>
            {squads.map((sq) => (
              <option key={sq.id} value={`squad:${sq.id}`}>{sq.name}（小队）</option>
            ))}
            {candidateAgents.map((ag) => (
              <option key={ag.id} value={`agent:${ag.id}`}>{ag.name}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">优先级</span>
          <select
            value={priorityVal}
            onChange={(e) => void onUpdateCardFields({ priority: Number(e.target.value) })}
            className="cursor-pointer bg-transparent text-right font-medium text-ink outline-none"
          >
            {PRIORITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">截止</span>
          <input
            type="date"
            value={card.due ? card.due.slice(0, 10) : ''}
            onChange={(e) => void onUpdateCardFields({ due: e.target.value || null })}
            className="max-w-[132px] cursor-pointer bg-transparent text-right font-mono text-xs text-ink outline-none"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">项目</span>
          <input
            type="text"
            value={projectDraft}
            placeholder="未分类"
            onChange={(e) => setProjectDraft(e.target.value)}
            onBlur={commitProject}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="max-w-[136px] truncate bg-transparent text-right text-ink outline-none placeholder:text-ink-4 focus:rounded focus:bg-surface-3 focus:px-1.5"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">来源</span>
          <span className="truncate text-ink-2">
            {card.roomName ? `#${card.roomName}` : card.adoWorkItemId ? `ADO #${card.adoWorkItemId}` : card.source}
          </span>
        </div>
      </div>

      <div className="mt-5 space-y-3 border-t border-line-soft pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">分支</span>
          <span className="max-w-[136px] truncate font-mono text-xs text-ink-3">
            {gitBranch || '未绑定'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">护栏</span>
          <select
            value={card.state.autonomyMode}
            onChange={(e) => void onUpdateCardFields({ autonomyMode: e.target.value as WorkCardAutonomyMode })}
            className="cursor-pointer bg-transparent text-right text-ink outline-none"
          >
            {(Object.keys(AUTONOMY_LABELS) as WorkCardAutonomyMode[]).map((mode) => (
              <option key={mode} value={mode}>{AUTONOMY_LABELS[mode]}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-3">自动轮次</span>
          <select
            value={card.state.maxAutoTurns || 5}
            onChange={(e) => void onUpdateCardFields({ maxAutoTurns: Number(e.target.value) })}
            className="cursor-pointer bg-transparent text-right font-mono text-ink outline-none"
          >
            {[3, 5, 10, 20].map((n) => (
              <option key={n} value={n}>{card.state.autoTurnsUsed}/{n}</option>
            ))}
          </select>
        </div>
      </div>

      {card.state.acceptance.length > 0 && (
        <div className="mt-5 space-y-1.5 border-t border-line-soft pt-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-ink-3">验收标准（{card.state.acceptance.length}）</span>
            {onOpenLegacyTab && (
              <button
                type="button"
                onClick={() => onOpenLegacyTab('settings')}
                className="text-xs text-ink-3 hover:text-ink"
              >
                编辑
              </button>
            )}
          </div>
          <ul className="space-y-1 text-xs text-ink-2">
            {card.state.acceptance.slice(0, 4).map((item, idx) => (
              <li key={idx} className="truncate">• {item}</li>
            ))}
          </ul>
        </div>
      )}

      <WorkWakeupsPanel
        todoId={card.id}
        agents={candidateAgents.map((a) => ({ id: a.id, name: a.name }))}
      />

      {sessions.length > 0 && onOpenSession && (
        <div className="mt-5 space-y-2 border-t border-line-soft pt-4">
          <div className="text-xs text-ink-3">关联会话（{sessions.length}）</div>
          {sessions.slice(0, 4).map((sess) => (
            <button
              key={sess.id}
              type="button"
              onClick={() => onOpenSession(sess)}
              className="flex w-full items-center justify-between rounded-md py-1 text-left text-ink-2 transition-colors hover:text-ink"
            >
              <span className="truncate">{sess.title || sess.runtime}</span>
              <span className="shrink-0 text-xs text-ink-4">{sess.runtimeStatus}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
