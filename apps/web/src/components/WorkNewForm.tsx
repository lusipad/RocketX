import { X } from 'lucide-react';
import { useT } from '../i18n';
import { isTauriRuntime } from '../lib/http';
import type { AcpAgentProfile } from '../platform/desktopCommands';
import { shortWorkspaceName } from './workKanbanConstants';
import WorkStartProfile from './WorkStartProfile';

export interface WorkNewFormProps {
  goal: string;
  workspace: string;
  workspaceChoices: string[];
  startProfiles: AcpAgentProfile[];
  startProfileId?: string;
  hasInvestigator: boolean;
  creating: boolean;
  choosingDirectory: boolean;
  createError: string | null;
  onChangeGoal: (goal: string) => void;
  onChangeWorkspace: (workspace: string) => void;
  onChooseDirectory: () => void;
  onChangeProfile: (profileId: string) => void;
  onOpenAcpHub: () => void;
  onCreate: (start: boolean) => void;
  onClose: () => void;
}

export default function WorkNewForm({
  goal,
  workspace,
  workspaceChoices,
  startProfiles,
  startProfileId,
  hasInvestigator,
  creating,
  choosingDirectory,
  createError,
  onChangeGoal,
  onChangeWorkspace,
  onChooseDirectory,
  onChangeProfile,
  onOpenAcpHub,
  onCreate,
  onClose,
}: WorkNewFormProps) {
  const t = useT();
  return (
    <form
      aria-label={t('agent.kanban.newFormAria')}
      className="work-control-new"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.key === 'Enter') event.preventDefault();
          return;
        }
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        onCreate(hasInvestigator);
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-ink">{t('agent.kanban.newWorkBtn')}</h2>
        <button
          type="button"
          aria-label={t('agent.kanban.closeNewFormAria')}
          onClick={onClose}
          className="rounded-lg p-1 text-ink-3 transition hover:bg-fill-hover hover:text-ink"
        >
          <X size={16} />
        </button>
      </div>
      <label className="work-control-field">
        {t('agent.kanban.goalFieldLabel')}
        <textarea
          autoFocus
          required
          value={goal}
          onChange={(event) => onChangeGoal(event.target.value)}
          placeholder={t('agent.kanban.goalFieldPlaceholder')}
        />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="work-control-field min-w-[220px] flex-1">
          {t('agent.kanban.workspaceFieldLabel')}
          <input
            required
            value={workspace}
            onChange={(event) => onChangeWorkspace(event.target.value)}
            placeholder={t('agent.kanban.workspaceFieldPlaceholder')}
          />
        </label>
        {workspaceChoices.length > 0 && (
          <select
            aria-label={t('agent.kanban.existingDirAria')}
            value=""
            onChange={(event) => {
              if (event.target.value) onChangeWorkspace(event.target.value);
            }}
            className="h-[38px] max-w-[240px] shrink-0 rounded-[9px] border border-line bg-surface-2 px-3 text-xs text-ink-2 outline-none transition focus:border-primary"
          >
            <option value="">{t('agent.kanban.existingDirPlaceholder')}</option>
            {workspaceChoices.map((item) => (
              <option key={item} value={item}>
                {shortWorkspaceName(item, t)} · {item}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          disabled={choosingDirectory}
          onClick={onChooseDirectory}
          className="work-first-secondary-button h-[38px] shrink-0 disabled:opacity-50"
        >
          {choosingDirectory ? t('agent.kanban.choosingDir') : t('agent.kanban.chooseFolder')}
        </button>
      </div>
      {isTauriRuntime() &&
        (startProfiles.length ? (
          <WorkStartProfile profiles={startProfiles} value={startProfileId} onChange={onChangeProfile} />
        ) : (
          <p className="text-xs text-ink-2">
            {t('agent.kanban.connectCodexHint')}{' '}
            <button type="button" className="text-primary" onClick={onOpenAcpHub}>
              {t('agent.kanban.configureExecutorBtn')}
            </button>
          </p>
        ))}
      {createError && (
        <p role="alert" className="text-xs text-danger">
          {createError}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type={hasInvestigator ? 'button' : 'submit'}
          onClick={hasInvestigator ? () => onCreate(false) : undefined}
          className={hasInvestigator ? 'work-first-secondary-button' : 'work-first-primary-button'}
          disabled={creating || !goal.trim() || !workspace.trim()}
        >
          {creating ? t('agent.kanban.savingBtn') : t('agent.kanban.saveToReadyBtn')}
        </button>
        {hasInvestigator && (
          <button
            type="submit"
            className="work-first-primary-button"
            disabled={creating || !startProfileId || !goal.trim() || !workspace.trim()}
          >
            {t('agent.kanban.startInvestigationBtn')}
          </button>
        )}
      </div>
    </form>
  );
}
