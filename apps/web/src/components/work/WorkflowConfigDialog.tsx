import { GitBranch, RotateCcw, X } from 'lucide-react';
import { useBotProfiles } from '../../stores/botProfiles';
import { toast } from '../../stores/toast';
import { useWorkLedger } from '../../stores/workLedger';
import { useWorkWorkflows } from '../../stores/workWorkflows';

export default function WorkflowConfigDialog({ onClose }: { onClose: () => void }) {
  const workflow = useWorkWorkflows((s) => s.workflow);
  const updateRule = useWorkWorkflows((s) => s.updateRule);
  const resetDefault = useWorkWorkflows((s) => s.resetDefault);
  const bots = useBotProfiles((s) => s.bots);
  const squads = useWorkLedger((s) => s.squads);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="工作流与列交棒规则"
      className="rx-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface-4 shadow-pop">
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <GitBranch size={13} />
            工作流与看板列交棒规则
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetDefault();
                toast.info('已恢复默认工作流配置');
              }}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              <RotateCcw size={11} />
              恢复默认
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
            >
              <X size={14} />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 divide-y divide-line-soft overflow-y-auto p-4 text-xs">
          {workflow.rules.map((rule) => {
            const handlerValue =
              rule.handlerType === 'agent' && rule.handlerId
                ? `agent:${rule.handlerId}`
                : rule.handlerType === 'squad' && rule.handlerId
                  ? `squad:${rule.handlerId}`
                  : 'none';
            return (
              <div key={rule.stage} className="space-y-2 py-3 first:pt-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">{rule.label}</span>
                    <span className="font-mono text-xs text-ink-4">{rule.stage}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
                      <input
                        type="checkbox"
                        checked={rule.parksAgent}
                        onChange={(e) => updateRule(rule.stage, { parksAgent: e.target.checked })}
                        className="accent-primary"
                      />
                      <span>静默停泊（0 Token）</span>
                    </label>
                    <select
                      aria-label={`${rule.label} 交棒处理人`}
                      disabled={rule.parksAgent}
                      value={handlerValue}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'none') updateRule(rule.stage, { handlerType: 'none', handlerId: null });
                        else if (v.startsWith('agent:')) updateRule(rule.stage, { handlerType: 'agent', handlerId: v.slice(6) });
                        else if (v.startsWith('squad:')) updateRule(rule.stage, { handlerType: 'squad', handlerId: v.slice(6) });
                      }}
                      className="rounded border border-line bg-surface-3 px-2 py-1 text-xs text-ink outline-none disabled:opacity-45"
                    >
                      <option value="none">不绑定列交棒（跟随卡片负责人）</option>
                      {squads.map((sq) => (
                        <option key={sq.id} value={`squad:${sq.id}`}>交棒给小队：{sq.name}</option>
                      ))}
                      {bots.map((b) => (
                        <option key={b.id} value={`agent:${b.id}`}>交棒给员工：{b.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {!rule.parksAgent && (
                  <input
                    type="text"
                    value={rule.instructions}
                    onChange={(e) => updateRule(rule.stage, { instructions: e.target.value })}
                    placeholder="进入该列时注入给 Agent 的阶段指令…"
                    className="w-full rounded-md border border-line-soft bg-surface-3 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-primary/60"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
