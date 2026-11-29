import { useState, type RefObject } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  ListChecks,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { WorkflowExecutionReport } from '../agent/workflowReport';
import { useT } from '../i18n';
import type { NativeWorkCard } from '../platform/desktopCommands';
import type { AcpManagedSessionState } from '../stores/acpAgents';
import WorkflowReportCard from './WorkflowReportCard';

type InspectorTab = 'plan' | 'tools' | 'report' | 'logs';

export interface AcpTaskDetailsDrawerProps {
  panelRef: RefObject<HTMLElement>;
  activeSession: AcpManagedSessionState;
  linkedCard: NativeWorkCard | null;
  workflowReport: WorkflowExecutionReport | null;
  onSetMode: (sessionKey: string, modeId: string) => Promise<void>;
  onClose: () => void;
}

export default function AcpTaskDetailsDrawer({
  panelRef,
  activeSession,
  linkedCard,
  workflowReport,
  onSetMode,
  onClose,
}: AcpTaskDetailsDrawerProps) {
  const t = useT();
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('plan');
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});

  const completedPlanCount = activeSession.plan.filter((item) => item.status === 'completed').length;

  return (
    <>
      <div className="rcx-acp-panel-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        ref={panelRef}
        id="acp-task-details"
        role="dialog"
        aria-modal="true"
        aria-labelledby="acp-task-details-title"
        className="rcx-acp-panel rcx-acp-inspector flex min-h-0 flex-col border-l border-line bg-surface-2 shadow-card"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
          <h2 id="acp-task-details-title" className="text-sm font-semibold text-ink">{t('agent.acpSurface.details.title')}</h2>
          <button type="button" data-panel-close aria-label={t('agent.acpSurface.details.closeAria')} onClick={onClose} className="rounded-lg p-1.5 text-ink-3 hover:bg-fill-hover hover:text-ink"><X size={16} /></button>
        </div>
        {activeSession.modes && activeSession.modes.availableModes.length > 0 ? (
          <div className="shrink-0 border-b border-line px-4 py-3">
            <h3 className="mb-2 text-xs font-medium text-ink-2">{t('agent.acpSurface.details.executionPermissions')}</h3>
            <div className="flex flex-wrap gap-1.5">
              {activeSession.modes.availableModes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  title={mode.description || mode.name}
                  aria-pressed={mode.id === activeSession.modes?.currentModeId}
                  onClick={() => void onSetMode(activeSession.sessionKey, mode.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${mode.id === activeSession.modes?.currentModeId ? 'border-primary/35 bg-primary/10 font-medium text-primary' : 'border-line bg-surface-4 text-ink-3 hover:text-ink'}`}
                >
                  {mode.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="grid shrink-0 grid-cols-4 border-b border-line bg-surface-4/60 text-xs">
          <button
            type="button"
            onClick={() => setInspectorTab('plan')}
            className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
              inspectorTab === 'plan'
                ? 'border-b-2 border-primary bg-surface-4 text-primary'
                : 'text-ink-3 hover:text-ink'
            }`}
          >
            <ListChecks size={12} />
            <span>{t('agent.acpSurface.details.tabPlan')}</span>
            {activeSession.plan.length > 0 ? (
              <span className="rounded-full bg-fill-2 px-1.5 text-2xs">
                {completedPlanCount}/{activeSession.plan.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('tools')}
            className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
              inspectorTab === 'tools'
                ? 'border-b-2 border-primary bg-surface-4 text-primary'
                : 'text-ink-3 hover:text-ink'
            }`}
          >
            <Wrench size={12} />
            <span>{t('agent.acpSurface.details.tabTools')}</span>
            {activeSession.toolCalls.length > 0 ? (
              <span className="rounded-full bg-fill-2 px-1.5 text-2xs">
                {activeSession.toolCalls.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('report')}
            className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
              inspectorTab === 'report'
                ? 'border-b-2 border-primary bg-surface-4 text-primary'
                : 'text-ink-3 hover:text-ink'
            }`}
          >
            <FileText size={12} />
            <span>{t('agent.acpSurface.details.tabReport')}</span>
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('logs')}
            className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
              inspectorTab === 'logs'
                ? 'border-b-2 border-primary bg-surface-4 text-primary'
                : 'text-ink-3 hover:text-ink'
            }`}
          >
            <Terminal size={12} />
            <span>{t('agent.acpSurface.details.tabLogs')}</span>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
          {linkedCard ? <p className="mb-3 break-words text-xs text-ink-3">{t('agent.acpSurface.details.linkedWorkLine', { title: linkedCard.title })}</p> : null}
          {inspectorTab === 'plan' ? (
            activeSession.plan.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-4/60 p-4 text-xs text-ink-3">
                {t('agent.acpSurface.details.noPlan')}
              </div>
            ) : (
              <div className="space-y-2">
                {activeSession.plan.map((entry, idx) => (
                  <div
                    key={`${idx}-${entry.content.slice(0, 24)}`}
                    className="rounded-xl border border-line bg-surface-4 p-3 text-xs shadow-raise"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-ink">{entry.content}</span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-2xs ${
                          entry.status === 'completed'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : entry.status === 'in_progress'
                              ? 'border-primary/30 bg-primary/10 text-primary'
                              : 'border-line bg-surface-2 text-ink-3'
                        }`}
                      >
                        {entry.status === 'completed'
                          ? t('agent.acpSurface.details.planCompleted')
                          : entry.status === 'in_progress'
                            ? t('agent.acpSurface.details.planInProgress')
                            : t('agent.acpSurface.details.planPending')}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-ink-3">
                      {t('agent.acpSurface.details.planPriority', { priority: entry.priority })}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : null}

          {inspectorTab === 'tools' ? (
            activeSession.toolCalls.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-4/60 p-4 text-xs text-ink-3">
                {t('agent.acpSurface.details.noTools')}
              </div>
            ) : (
              <div className="space-y-2">
                {activeSession.toolCalls.map((tool) => {
                  const open = Boolean(expandedToolIds[tool.toolCallId]);
                  return (
                    <div
                      key={tool.toolCallId}
                      className="rounded-xl border border-line bg-surface-4 p-3 text-xs shadow-raise"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedToolIds((prev) => ({
                            ...prev,
                            [tool.toolCallId]: !open,
                          }))
                        }
                        className="flex w-full items-center justify-between gap-2 text-left"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-ink">
                            {tool.title || tool.toolCallId}
                          </div>
                          <div className="mt-0.5 text-xs text-ink-3">
                            {tool.kind || 'other'} · {tool.status || 'pending'}
                          </div>
                        </div>
                        {open ? (
                          <ChevronDown size={14} className="shrink-0 text-ink-3" />
                        ) : (
                          <ChevronRight size={14} className="shrink-0 text-ink-3" />
                        )}
                      </button>

                      {open ? (
                        <div className="mt-2 space-y-2 border-t border-line-soft pt-2">
                          {tool.locations && tool.locations.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {tool.locations.map((loc, idx) => (
                                <span
                                  key={`${loc.path}-${idx}`}
                                  className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-ink-3"
                                >
                                  {loc.path}
                                  {loc.line ? `:${loc.line}` : ''}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {tool.content && tool.content.length > 0 ? (
                            <div className="space-y-1.5">
                              {tool.content.map((block, idx) => {
                                if (block.type === 'diff') {
                                  return (
                                    <div
                                      key={idx}
                                      className="rounded-lg border border-line bg-surface-2 p-2 font-mono text-xs"
                                    >
                                      <div className="mb-1 text-ink-2">
                                        Diff: {block.path}
                                      </div>
                                      {block.oldText ? (
                                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap text-rose-700 dark:text-rose-300">
                                          {block.oldText}
                                        </pre>
                                      ) : null}
                                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-emerald-700 dark:text-emerald-300">
                                        {block.newText}
                                      </pre>
                                    </div>
                                  );
                                }
                                if (block.type === 'terminal') {
                                  return (
                                    <div
                                      key={idx}
                                      className="rounded border border-line bg-surface-2 px-2 py-1 font-mono text-xs text-ink-2"
                                    >
                                      {t('agent.acpSurface.details.terminalOutputId', { id: block.terminalId })}
                                    </div>
                                  );
                                }
                                return (
                                  <pre
                                    key={idx}
                                    className="max-h-32 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface-2 p-2 font-mono text-xs text-ink-2"
                                  >
                                    {block.content.type === 'text'
                                      ? block.content.text
                                      : JSON.stringify(block.content)}
                                  </pre>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )
          ) : null}

          {inspectorTab === 'report' ? (
            workflowReport ? (
              <WorkflowReportCard report={workflowReport} compact />
            ) : (
              <div className="rounded-xl border border-dashed border-line bg-surface-4/60 p-4 text-xs text-ink-3">
                {t('agent.acpSurface.details.noReport')}
              </div>
            )
          ) : null}

          {inspectorTab === 'logs' ? (
            activeSession.stderrLogs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-4/60 p-4 text-xs text-ink-3">
                {t('agent.acpSurface.details.noLogs')}
              </div>
            ) : (
              <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-4 p-3 font-mono text-xs text-ink-3">
                {activeSession.stderrLogs.join('\n')}
              </pre>
            )
          ) : null}
        </div>
      </aside>
    </>
  );
}
