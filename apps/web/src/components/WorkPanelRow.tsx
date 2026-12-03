import { useState, type DragEvent } from 'react';
import { ArrowRight, Check, GitBranch, GitPullRequest, History, Pencil, Sparkles, X } from 'lucide-react';
import { parseWorkSessionProviderMeta } from '../agent/superAgentBridge';
import { useI18n, type ResolvedLocale } from '../i18n';
import { formatDate, formatDateTime } from '../i18n/format';
import type {
  WorkPanelViewMode,
  WorkQuickStatusKey,
  WorkspaceGitBrief,
} from '../lib/workCardDigest';
import type {
  CardEntityFootprint,
  PreparedWorkBrief,
} from '../lib/workIntelligence';
import type { NativeWorkCard, NativeWorkSessionRecord } from '../platform/desktopCommands';
import type { NativeWorkSnapshot } from '../platform/nativeWorkRuntime';
import { useWorkPanelView } from '../stores/workPanelView';
import NativeWorkCardControls from './NativeWorkCardControls';
import WorkStatusMenu from './WorkStatusMenu';

function formatSessionRelativeTime(ts: number, locale: ResolvedLocale, t: ReturnType<typeof useI18n>['t']): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 2) return t('agent.kanban.time.justNow');
  if (mins < 60) return t('agent.kanban.time.minsAgo', { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('agent.kanban.time.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t('agent.kanban.time.daysAgo', { count: days });
  return formatDate(ts, undefined, locale);
}

export interface WorkPanelRowProps {
  card: NativeWorkCard;
  session?: NativeWorkSessionRecord;
  nativeProfile: string | null;
  observationKey?: string;
  group: string;
  project: string;
  source: string;
  hasDisplaySource: boolean;
  digest: string;
  customSummary?: string;
  provenance: string | false | null | undefined;
  statusBadgeText: string | null;
  updatedAt: number;
  roots: string[];
  gitBrief?: WorkspaceGitBrief | null;
  entityFootprint?: CardEntityFootprint;
  preparedBrief?: PreparedWorkBrief | null;
  quickStatus: WorkQuickStatusKey;
  hasAttention: boolean;
  isLiveRunning: boolean;
  isManualLocked: boolean;
  selected: boolean;
  multiSelected?: boolean;
  onToggleMultiSelect?: () => void;
  viewMode: WorkPanelViewMode;
  actingSessionId: string | null;
  onSelect: () => void;
  onViewResult?: () => void;
  onOpenSession: (session: NativeWorkSessionRecord) => void;
  onSnapshot: (snapshot: NativeWorkSnapshot | null, observed?: string) => void;
}

export default function WorkPanelRow({
  card,
  session,
  nativeProfile,
  observationKey,
  group,
  project,
  source,
  hasDisplaySource,
  digest,
  customSummary,
  provenance,
  statusBadgeText,
  updatedAt,
  roots,
  gitBrief,
  entityFootprint,
  preparedBrief,
  quickStatus,
  hasAttention,
  isLiveRunning,
  isManualLocked,
  selected,
  multiSelected = false,
  onToggleMultiSelect,
  viewMode,
  actingSessionId,
  onSelect,
  onViewResult,
  onOpenSession,
  onSnapshot,
}: WorkPanelRowProps) {
  const { t, locale } = useI18n();
  const setCustomSummary = useWorkPanelView((state) => state.setCustomSummary);
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');

  const isCodexNative = Boolean(
    session && nativeProfile && parseWorkSessionProviderMeta(session).provider === 'codex',
  );
  const actionLabel =
    group === 'attention'
      ? t('agent.kanban.action.reviewAndHandle')
      : group === 'results'
        ? t('agent.kanban.action.viewResult')
        : t('agent.kanban.action.openWork');

  const onDragStart = (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.setData('application/x-rcx-work-card-id', card.id);
    event.dataTransfer.effectAllowed = 'move';
  };

  const startEditSummary = () => {
    setSummaryDraft(customSummary ?? digest);
    setEditingSummary(true);
  };

  const saveSummary = () => {
    setCustomSummary(card.id, summaryDraft.trim() || null);
    setEditingSummary(false);
  };

  return (
    <article
      data-card-id={card.id}
      data-view-mode={viewMode}
      draggable={viewMode === 'kanban'}
      onDragStart={viewMode === 'kanban' ? onDragStart : undefined}
      className="work-first-row group"
      data-selected={selected}
      data-tone={
        group === 'attention'
          ? 'attention'
          : group === 'active'
            ? 'active'
            : group === 'results'
              ? 'results'
              : 'default'
      }
    >
      <div className="work-first-row-status flex items-center gap-1">
        {onToggleMultiSelect && !card.done && (
          <label
            onClick={(e) => e.stopPropagation()}
            onDragStart={(e) => e.stopPropagation()}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded transition hover:bg-fill-hover"
          >
            <input
              type="checkbox"
              checked={multiSelected}
              onChange={onToggleMultiSelect}
              aria-label={t('agent.workPanel.delegateBar.selectCardAria', { title: card.title })}
              className="h-3.5 w-3.5 cursor-pointer rounded border-line accent-primary opacity-55 transition group-hover:opacity-100 checked:opacity-100"
            />
          </label>
        )}
        <WorkStatusMenu
          card={card}
          currentStatus={quickStatus}
          hasAttention={hasAttention}
          isLiveRunning={isLiveRunning}
          isManualLocked={isManualLocked}
          compact={viewMode === 'kanban'}
        />
      </div>

      <button
        type="button"
        data-work-id={card.id}
        aria-label={card.title}
        aria-pressed={selected}
        onClick={() => (group === 'results' && onViewResult ? onViewResult() : onSelect())}
        className="work-first-row-main text-left"
      >
        <span className="work-first-row-title">
          {card.priority <= 2 && !card.done && (
            <span
              className={`mr-1.5 inline-flex items-center rounded px-1.5 py-0.5 align-middle text-xs font-medium leading-none ${
                card.priority === 1
                  ? 'bg-danger/12 text-danger'
                  : 'bg-warning/12 text-warning'
              }`}
            >
              {card.priority === 1 ? t('agent.kanban.priority.urgent') : t('agent.kanban.priority.high')}
            </span>
          )}
          <span className={`align-middle ${card.done ? 'line-through opacity-70' : ''}`}>{card.title}</span>
          {preparedBrief &&
            !preparedBrief.dismissedAt &&
            !card.done &&
            !(
              card.state.stage === 'verifying' &&
              (preparedBrief.dispatchedAt || preparedBrief.anomaly === 'kickoff')
            ) && (
              <span
                data-testid="prepared-draft-pill"
                className={`ml-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 align-middle text-2xs font-medium ${
                  preparedBrief.dispatchedAt
                    ? 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                    : 'bg-primary/12 text-primary'
                }`}
                title={preparedBrief.headline}
              >
                <Sparkles size={10} aria-hidden="true" />
                <span>
                  {preparedBrief.dispatchedAt
                    ? t('agent.workPanel.draft.dispatchedPill')
                    : preparedBrief.anomaly === 'kickoff'
                      ? t('agent.workPanel.draft.kickoffPill')
                      : t('agent.workPanel.draft.rowPill')}
                </span>
              </span>
            )}
        </span>
        {digest && (
          <span
            className={`work-first-row-summary ${
              group === 'attention' ? 'text-ink' : ''
            }`}
          >
            {digest}
          </span>
        )}
        <span className="work-first-row-meta">
          <span className="font-medium text-ink-2" title={roots.join('\n')}>
            {project}
            {card.adoWorkItemId ? ` · #${card.adoWorkItemId}` : ''}
          </span>
          {entityFootprint && entityFootprint.sessionCount > 1 && (
            <span className="rounded-full bg-fill-2 px-1.5 py-0.5 text-2xs font-medium text-ink-2">
              {t('agent.workPanel.footprint.sessionsCount', {
                count: entityFootprint.sessionCount,
              })}
            </span>
          )}
          {entityFootprint &&
            entityFootprint.prRefs.map((pr) => (
              <span
                key={pr.label}
                className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
              >
                <GitPullRequest size={10} aria-hidden="true" />
                <span>{pr.label}</span>
              </span>
            ))}
          {gitBrief?.branch && (
            <span
              className="inline-flex max-w-[180px] items-center gap-0.5"
              title={gitBrief.branch}
            >
              <GitBranch size={11} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{gitBrief.branch}</span>
            </span>
          )}
          {gitBrief && gitBrief.dirtyCount > 0 && (
            <span className="rounded bg-warning/10 px-1.5 py-0.5 font-medium text-warning">
              {t('agent.workPanel.dirtyFilesChip', { count: gitBrief.dirtyCount })}
            </span>
          )}
          {hasDisplaySource && <span>{source}</span>}
          {provenance && (
            <span className={group === 'results' ? 'font-medium text-emerald-600 dark:text-emerald-400' : ''}>
              {provenance}
            </span>
          )}
          {statusBadgeText && <span>{statusBadgeText}</span>}
          <time
            title={t('agent.kanban.meta.updatedAtTitle', {
              time: formatDateTime(updatedAt, undefined, locale),
            })}
          >
            {formatSessionRelativeTime(updatedAt, locale, t)}
          </time>
        </span>
        {!isCodexNative && viewMode === 'kanban' && (
          <span className="work-first-row-action">
            {actionLabel}
            <ArrowRight size={13} aria-hidden="true" />
          </span>
        )}
      </button>

      {editingSummary ? (
        <form
          className="work-first-row-summary-editor"
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            saveSummary();
          }}
        >
          <input
            autoFocus
            value={summaryDraft}
            onChange={(e) => setSummaryDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setEditingSummary(false);
              }
            }}
            aria-label={t('agent.workPanel.editSummaryAria', { title: card.title })}
            placeholder={t('agent.workPanel.editSummaryPlaceholder')}
            className="min-w-0 flex-1 rounded-md border border-primary bg-surface-3 px-2.5 py-1 text-xs text-ink outline-none"
          />
          <button
            type="submit"
            aria-label={t('common.save')}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-primary text-white hover:bg-primary-hover"
          >
            <Check size={12} />
          </button>
          <button
            type="button"
            aria-label={t('common.cancel')}
            onClick={() => setEditingSummary(false)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-3 hover:bg-fill-hover hover:text-ink"
          >
            <X size={12} />
          </button>
        </form>
      ) : (
        <div className="work-first-row-quick" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={startEditSummary}
            aria-label={t('agent.workPanel.editSummaryBtnAria', { title: card.title })}
            title={t('agent.workPanel.editSummaryBtnTitle')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 opacity-0 transition group-hover:opacity-100 focus:opacity-100 hover:bg-fill-hover hover:text-ink"
          >
            <Pencil size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      {isCodexNative && session && (
        <NativeWorkCardControls
          card={card}
          session={session}
          observationKey={observationKey}
          allowStart={group === 'saved' || group === 'stopped'}
          onViewResult={group === 'results' ? onViewResult : undefined}
          onOpen={onSelect}
          onSnapshot={onSnapshot}
        />
      )}

      {session && !isCodexNative && (
        <button
          type="button"
          disabled={actingSessionId === session.id}
          className="work-first-row-source"
          onClick={() => onOpenSession(session)}
          title={session.workspaceRoot}
        >
          <History size={13} aria-hidden="true" />
          {t('agent.kanban.sessionSourceBtn', {
            action:
              session.controlMode === 'readonly'
                ? t('agent.kanban.sessionActionView')
                : t('agent.kanban.sessionActionOpen'),
            label: parseWorkSessionProviderMeta(session).label,
          })}
        </button>
      )}
    </article>
  );
}
