import {
  Check,
  ChevronDown,
  CircleAlert,
  GitFork,
  Loader2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ParsedDelegationEvent } from '../agent/chiefOfStaff';
import type { CodexHostInput } from '../agent/codexHostInput';
import { useT, type MessageKey } from '../i18n';
import {
  useCodexWorkspace,
  type CodexPendingRequest,
  type CodexWorkspaceEvent,
} from '../stores/codexWorkspace';
import { toast } from '../stores/toast';
import { useUI } from '../stores/ui';
import ButlerErrandInputCard from './ButlerErrandInputCard';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function approvalSummary(request: CodexPendingRequest): string {
  const params = request.params;
  if (typeof params.command === 'string') return params.command;
  if (Array.isArray(params.command)) return params.command.filter((part) => typeof part === 'string').join(' ');
  const changes = record(params.fileChanges);
  if (Object.keys(changes).length > 0) return Object.keys(changes).join('\n');
  const permissions = record(params.permissions ?? params.additionalPermissions);
  if (Object.keys(permissions).length > 0) return JSON.stringify(permissions, null, 2);
  if (typeof params.reason === 'string') return params.reason;
  return request.method;
}

export function ApprovalCard({ request }: { request: CodexPendingRequest }) {
  const t = useT();
  const resolve = useCodexWorkspace((state) => state.resolveRequest);
  const decide = (action: 'accept' | 'accept-session' | 'decline'): void => {
    try {
      resolve(request.id, { action });
    } catch (reason) {
      toast.error(reason, t('butler.conversation.approvalSubmitFailed'));
    }
  };
  return (
    <section className="codex-native-request" aria-label={t('butler.conversation.approvalAria')}>
      <header>
        <CircleAlert size={15} aria-hidden="true" />
        <strong>{t('butler.conversation.approvalTitle')}</strong>
      </header>
      <pre>{approvalSummary(request)}</pre>
      <footer>
        <button type="button" onClick={() => decide('decline')}>{t('butler.conversation.approvalDecline')}</button>
        <button type="button" onClick={() => decide('accept-session')}>{t('butler.conversation.approvalAcceptSession')}</button>
        <button type="button" className="is-primary" onClick={() => decide('accept')}>{t('butler.conversation.approvalAcceptOnce')}</button>
      </footer>
    </section>
  );
}

export function InputCard({ request }: { request: CodexPendingRequest }) {
  const resolve = useCodexWorkspace((state) => state.resolveRequest);
  const input: CodexHostInput = {
    id: request.id,
    method: request.method as CodexHostInput['method'],
    policy: 'host-input',
    params: request.params,
    at: Date.now(),
  };
  return (
    <ButlerErrandInputCard
      input={input}
      onResolve={(response) => {
        if ('answers' in response) {
          const values = Object.fromEntries(Object.entries(response.answers).map(([key, answer]) => [
            key,
            answer?.answers ?? [],
          ]));
          resolve(request.id, { action: 'accept', values });
          return;
        }
        resolve(request.id, {
          action: response.action,
          values: record(response.content),
        });
      }}
    />
  );
}

export interface ComposerChoice {
  id: string;
  label: string;
  description?: string;
}

export function ComposerMenu({
  ariaLabel,
  label,
  value,
  choices,
  disabled,
  onChange,
  footerAction,
}: {
  ariaLabel: string;
  label: string;
  value: string;
  choices: readonly ComposerChoice[];
  disabled?: boolean;
  onChange: (value: string) => void;
  footerAction?: { label: string; icon?: React.ReactNode; onClick: () => void };
}) {
  const t = useT();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!detailsRef.current?.contains(event.target as Node)) detailsRef.current?.removeAttribute('open');
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') detailsRef.current?.removeAttribute('open');
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  return (
    <details ref={detailsRef} className="codex-native-menu">
      <summary
        aria-label={ariaLabel}
        aria-disabled={disabled}
        onClick={(event) => {
          if (disabled) event.preventDefault();
        }}
      >
        <span>{label}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </summary>
      <div role="menu" aria-label={t('butler.conversation.menuOptionsAria', { label: ariaLabel })}>
        {choices.map((choice) => (
          <button
            key={choice.id}
            type="button"
            role="menuitemradio"
            aria-checked={choice.id === value}
            onClick={() => {
              detailsRef.current?.removeAttribute('open');
              onChange(choice.id);
            }}
          >
            <span>{choice.label}{choice.id === value ? <Check size={13} aria-hidden="true" /> : null}</span>
            {choice.description ? <small>{choice.description}</small> : null}
          </button>
        ))}
        {footerAction ? (
          <div className="border-t border-line/50 mt-1 pt-1">
            <button
              type="button"
              role="menuitem"
              className="text-primary hover:text-primary-hover font-medium flex items-center gap-1.5 w-full text-left py-1.5 px-2 rounded hover:bg-fill-hover text-xs transition-colors"
              onClick={() => {
                detailsRef.current?.removeAttribute('open');
                footerAction.onClick();
              }}
            >
              {footerAction.icon}
              <span>{footerAction.label}</span>
            </button>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function Activity({ event }: { event: CodexWorkspaceEvent }) {
  const statusIcon = event.status === 'running'
    ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
    : event.status === 'failed'
      ? <X size={13} aria-hidden="true" />
      : <Check size={13} aria-hidden="true" />;
  const heading = (
    <>
      {statusIcon}
      <span>
        <strong>{event.title}</strong>
        {event.summary ? <small>{event.summary}</small> : null}
      </span>
      {event.detail ? <ChevronDown size={13} aria-hidden="true" /> : null}
    </>
  );
  return event.detail ? (
    <details className="codex-native-activity" data-status={event.status}>
      <summary>{heading}</summary>
      <pre>{event.detail}</pre>
    </details>
  ) : (
    <div className="codex-native-activity" data-status={event.status}>{heading}</div>
  );
}

export function DelegationTreeCard({ delegation }: { delegation: ParsedDelegationEvent }) {
  const t = useT();
  const setButlerView = useUI((state) => state.setButlerView);
  const [expanded, setExpanded] = useState(true);

  return (
    <section
      aria-label={t('butler.cos.delegationAria')}
      className="my-2 rounded-xl border border-primary/25 bg-surface-3 p-3 shadow-raise"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex items-center gap-1.5 text-left text-xs font-semibold text-ink hover:text-primary"
        >
          <GitFork size={13} className="text-primary" aria-hidden="true" />
          <span>{t('butler.cos.delegationTitle')}</span>
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary">
            {delegation.nodes.length}
          </span>
          <ChevronDown
            size={12}
            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setButlerView('kanban')}
            className="rounded-lg border border-line bg-surface-4 px-2 py-0.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
          >
            {t('butler.assistant.viewBoard')}
          </button>
          <button
            type="button"
            onClick={() => setButlerView('acp-hub')}
            className="rounded-lg border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary transition hover:bg-primary/20"
          >
            {t('butler.cos.openAcpHub')}
          </button>
        </div>
      </div>

      {expanded && (
        <ul className="mt-2 space-y-1.5 border-l-2 border-primary/30 pl-3">
          {delegation.nodes.map((node) => {
            const roleLabel = node.role === 'researcher' || node.role === 'coder' || node.role === 'reviewer' || node.role === 'ops'
              ? t(`butler.cos.role.${node.role}` as MessageKey)
              : node.role === 'coordinator'
                ? t('butler.cos.role.coordinator')
                : node.role === 'specialist'
                  ? t('butler.cos.role.specialist')
                  : node.role;
            const autonomyLabel = node.autonomyMode === 'readonly' || node.autonomyMode === 'confirm' || node.autonomyMode === 'autonomous'
              ? t(`butler.policy.autonomy.${node.autonomyMode}` as MessageKey)
              : node.autonomyMode;
            const stateLabel = node.state === 'completed' || node.state === 'failed' || node.state === 'awaiting_approval' || node.state === 'queued' || node.state === 'running'
              ? t(`butler.cos.state.${node.state}` as MessageKey)
              : node.state;
            return (
              <li
                key={`${delegation.eventId}-${node.index}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface-4 px-2.5 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                    {roleLabel}
                  </span>
                  <span className="truncate font-medium text-ink">{node.title}</span>
                  {node.agentName ? (
                    <span className="truncate text-xs text-ink-3">· {node.agentName}</span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {node.isolateWorktree ? (
                    <span className="rounded-full bg-fill-1 px-2 py-0.5 text-2xs text-ink-3">
                      {t('butler.cos.worktreeBadge')}
                    </span>
                  ) : null}
                  {autonomyLabel ? (
                    <span className="rounded-full bg-fill-1 px-2 py-0.5 text-2xs text-ink-2">
                      {autonomyLabel}
                    </span>
                  ) : null}
                  <span
                    className={`rounded-full px-2 py-0.5 text-2xs font-medium ${
                      node.state === 'completed'
                        ? 'bg-success/15 text-success'
                        : node.state === 'failed'
                          ? 'bg-danger/15 text-danger'
                          : node.state === 'awaiting_approval'
                            ? 'bg-warning/15 text-warning'
                            : 'bg-primary/10 text-primary'
                    }`}
                  >
                    {stateLabel}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
