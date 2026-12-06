import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  acceptReflectProposal,
  dismissReflectProposal,
  recordBotDecisionCheckpoint,
  refreshReflectProposals,
  runCrossModelTrailReview,
} from '../agent/botHarnessTrailRuntime';
import { useT, type MessageKey } from '../i18n';
import {
  DECISION_LOG_CELL_LIMITS,
  DECISION_LOG_HEADER,
  formatDecisionLogRow,
  validateDecisionLogInput,
  type BotDecisionLogEntry,
  type BotReflectProposal,
  type BotTrailAttentionSeverity,
  type ReflectProposalSource,
  type ReflectProposalTarget,
} from '../lib/botHarnessTrail';
import { containsAnySecret } from '../lib/botLookAround';
import { isTauri, isTauriRuntime } from '../lib/http';
import { useBotHarnessTrail } from '../stores/botHarnessTrail';
import { toast } from '../stores/toast';

export interface HarnessTrailAndReflectSectionProps {
  accountScope: string;
  botId: string;
  botName: string;
}

const DEFAULT_LOCAL_SCOPE = 'local-user@local';
const DEFAULT_LOAD_LIMIT = 50;
const DEFAULT_VISIBLE_ROWS = 20;
const COPIED_RESET_MS = 1800;
const REDACTED_DISPLAY = '[redacted]';

const EMPTY_ENTRIES: readonly BotDecisionLogEntry[] = [];
const EMPTY_PROPOSALS: readonly BotReflectProposal[] = [];
const VALIDATION_ERROR_CODES: ReadonlySet<string> = new Set([
  'empty_phase',
  'empty_decision',
  'contains_secret',
]);

const SEVERITY_KEY_MAP: Record<BotTrailAttentionSeverity, MessageKey> = {
  high: 'agent.harness.trail.severity.high',
  medium: 'agent.harness.trail.severity.medium',
  info: 'agent.harness.trail.severity.info',
};

const TARGET_KEY_MAP: Record<ReflectProposalTarget, MessageKey> = {
  hard_rule: 'agent.harness.reflect.target.hard_rule',
  memory: 'agent.harness.reflect.target.memory',
  skill: 'agent.harness.reflect.target.skill',
  soul: 'agent.harness.reflect.target.soul',
};

const SOURCE_KEY_MAP: Record<ReflectProposalSource, MessageKey> = {
  veto_cluster: 'agent.harness.reflect.source.veto_cluster',
  dream: 'agent.harness.reflect.source.dream',
  manual_reflect: 'agent.harness.reflect.source.manual_reflect',
};

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function safeDisplayText(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return containsAnySecret(raw) ? REDACTED_DISPLAY : raw;
}

function formatDecisionTimestamp(ts: string): string {
  const safe = safeDisplayText(ts);
  if (!safe || safe === REDACTED_DISPLAY) return safe || '—';
  const parsed = Date.parse(safe);
  if (!Number.isFinite(parsed)) {
    return safe.length > 19 ? safe.slice(0, 19) : safe;
  }
  const d = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatReportTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function resultPillTone(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'bg-fill-2 text-ink-2';
  if (/\b(vetoed|failed|reverted|rejected|error|blocked|not\s+accepted)\b/.test(lower)) {
    return 'bg-rose-500/15 text-rose-600 dark:text-rose-400';
  }
  if (/\b(pending|countdown|waiting|open|queued)\b/.test(lower)) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  if (/\b(tests\s+green|executed|accepted|passed|approved|verified)\b/.test(lower)) {
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
  }
  return 'bg-fill-2 text-ink-2';
}

function severityPillTone(severity: BotTrailAttentionSeverity): string {
  switch (severity) {
    case 'high':
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400';
    case 'medium':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
    case 'info':
      return 'bg-fill-2 text-ink-2';
  }
}

function targetPillTone(target: ReflectProposalTarget): string {
  switch (target) {
    case 'hard_rule':
      return 'bg-primary-light text-primary';
    case 'memory':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
    case 'skill':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'soul':
      return 'bg-fill-2 text-ink-2';
  }
}

function buildCounterpartLineSet(excerpt?: string): Set<string> {
  const safe = safeDisplayText(excerpt);
  if (!safe) return new Set();
  const out = new Set<string>();
  for (const line of safe.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

function formatDiffExcerpt(
  excerpt: string,
  marker: '-' | '+',
  counterpartExcerpt?: string,
): string {
  const safe = safeDisplayText(excerpt);
  if (!safe) return '';
  const lines = safe.split(/\r?\n/);
  const counterpartLines = buildCounterpartLineSet(counterpartExcerpt);
  const hasExplicitMarker = lines.some(
    (line) => line.startsWith(`${marker} `) || line === marker,
  );
  return lines
    .map((line) => {
      if (!line) return '';
      if (line.startsWith('  ')) return line;
      if (line.startsWith(`${marker} `) || line === marker) {
        return line;
      }
      if (line.startsWith('+ ') || line.startsWith('- ') || line === '+' || line === '-') {
        return counterpartLines.has(line.trim()) ? `  ${line}` : line;
      }
      if (hasExplicitMarker || counterpartLines.has(line.trim())) {
        return `  ${line}`;
      }
      if (line.startsWith('+') || line.startsWith('-')) {
        return line;
      }
      return `${marker} ${line}`;
    })
    .join('\n');
}

function mapResolveErrorKey(
  reason: string | undefined,
  fallback: MessageKey,
): MessageKey {
  switch (reason) {
    case 'contains_secret':
      return 'agent.harness.reflect.toastSecretRejected';
    case 'already_resolved':
      return 'agent.harness.reflect.toastAlreadyResolved';
    case 'not_found':
      return 'agent.harness.reflect.toastNotFound';
    case 'account_scope_mismatch':
      return 'agent.harness.trail.toastScopeMismatch';
    default:
      return fallback;
  }
}

export function HarnessTrailAndReflectSection({
  accountScope,
  botId,
  botName,
}: HarnessTrailAndReflectSectionProps) {
  const t = useT();
  const normalizedScope = accountScope.trim() || DEFAULT_LOCAL_SCOPE;
  const normalizedBotId = botId.trim();
  const displayBotName = safeDisplayText(botName.trim());

  const trailScope = useBotHarnessTrail((s) => s.accountScope);
  const trailHydrated = useBotHarnessTrail((s) => s.hydrated);
  const entriesByBotId = useBotHarnessTrail((s) => s.entriesByBotId);
  const reviewReportsByBotId = useBotHarnessTrail((s) => s.reviewReportsByBotId);
  const proposals = useBotHarnessTrail((s) => s.proposals);
  const loadingByBotId = useBotHarnessTrail((s) => s.loadingByBotId);
  const hydrateTrail = useBotHarnessTrail((s) => s.hydrate);
  const loadEntries = useBotHarnessTrail((s) => s.loadEntries);

  const [loadFailed, setLoadFailed] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [phase, setPhase] = useState('');
  const [decision, setDecision] = useState('');
  const [why, setWhy] = useState('');
  const [evidence, setEvidence] = useState('');
  const [result, setResult] = useState('');
  const [recording, setRecording] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [expandedRows, setExpandedRows] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);
  const [proposalFilter, setProposalFilter] = useState<'pending' | 'all'>('pending');

  const mountedRef = useRef(true);
  const scopeRef = useRef(normalizedScope);
  const botIdRef = useRef(normalizedBotId);
  const tRef = useRef(t);
  scopeRef.current = normalizedScope;
  botIdRef.current = normalizedBotId;
  tRef.current = t;

  const loadSeqRef = useRef(0);
  const recordSeqRef = useRef(0);
  const copySeqRef = useRef(0);
  const reviewSeqRef = useRef(0);
  const scanSeqRef = useRef(0);
  const proposalActionSeqRef = useRef(0);

  const loadingEntriesRef = useRef(false);
  const recordingRef = useRef(false);
  const copyingRef = useRef(false);
  const reviewingRef = useRef(false);
  const scanningRef = useRef(false);
  const resolvingProposalRef = useRef(false);

  const reviewAbortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  const isContextCurrent = useCallback(
    (targetScope: string, targetBotId: string): boolean =>
      mountedRef.current &&
      scopeRef.current === targetScope &&
      botIdRef.current === targetBotId,
    [],
  );

  const runLoadEntries = useCallback(
    async (targetScope: string, targetBotId: string) => {
      if (!targetBotId || loadingEntriesRef.current) return;
      loadingEntriesRef.current = true;
      const seq = ++loadSeqRef.current;
      setLoadFailed(false);
      try {
        await loadEntries(targetScope, targetBotId, DEFAULT_LOAD_LIMIT);
        if (!isContextCurrent(targetScope, targetBotId) || loadSeqRef.current !== seq) return;
        const storeState = useBotHarnessTrail.getState();
        const hasRemoteLoadError =
          Boolean(isTauri || isTauriRuntime()) &&
          storeState.accountScope === targetScope &&
          Boolean(storeState.error) &&
          !VALIDATION_ERROR_CODES.has(storeState.error ?? '');
        setLoadFailed(hasRemoteLoadError);
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && loadSeqRef.current === seq) {
          setLoadFailed(true);
        }
      } finally {
        if (loadSeqRef.current === seq) {
          loadingEntriesRef.current = false;
        }
      }
    },
    [isContextCurrent, loadEntries],
  );

  const runScanProposals = useCallback(
    async (targetScope: string, targetBotId: string, notify: boolean) => {
      if (!targetBotId || scanningRef.current) return;
      scanningRef.current = true;
      const seq = ++scanSeqRef.current;
      setScanning(true);
      try {
        const added = await refreshReflectProposals({
          accountScope: targetScope,
          botId: targetBotId,
        });
        if (!isContextCurrent(targetScope, targetBotId) || scanSeqRef.current !== seq) return;
        if (notify) {
          if (added.length > 0) {
            toast.success(
              tRef.current('agent.harness.reflect.toastScannedAdded', { count: added.length }),
            );
          } else {
            toast.info(tRef.current('agent.harness.reflect.toastScannedNone'));
          }
        }
      } catch {
        if (
          notify &&
          isContextCurrent(targetScope, targetBotId) &&
          scanSeqRef.current === seq
        ) {
          toast.error(null, tRef.current('agent.harness.reflect.toastScanFailed'));
        }
      } finally {
        if (scanSeqRef.current === seq) {
          scanningRef.current = false;
          if (mountedRef.current) {
            setScanning(false);
          }
        }
      }
    },
    [isContextCurrent],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      recordSeqRef.current += 1;
      copySeqRef.current += 1;
      reviewSeqRef.current += 1;
      scanSeqRef.current += 1;
      proposalActionSeqRef.current += 1;
      reviewAbortRef.current?.abort();
      reviewAbortRef.current = null;
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  useEffect(() => {
    loadSeqRef.current += 1;
    recordSeqRef.current += 1;
    copySeqRef.current += 1;
    reviewSeqRef.current += 1;
    scanSeqRef.current += 1;
    proposalActionSeqRef.current += 1;

    reviewAbortRef.current?.abort();
    reviewAbortRef.current = null;
    clearCopiedTimer();

    loadingEntriesRef.current = false;
    recordingRef.current = false;
    copyingRef.current = false;
    reviewingRef.current = false;
    scanningRef.current = false;
    resolvingProposalRef.current = false;

    setLoadFailed(false);
    setFormOpen(false);
    setPhase('');
    setDecision('');
    setWhy('');
    setEvidence('');
    setResult('');
    setRecording(false);
    setCopying(false);
    setCopied(false);
    setReviewing(false);
    setExpandedRows(false);
    setScanning(false);
    setResolvingProposalId(null);
    setProposalFilter('pending');

    hydrateTrail(normalizedScope);
    if (normalizedBotId) {
      void runLoadEntries(normalizedScope, normalizedBotId);
      void runScanProposals(normalizedScope, normalizedBotId, false);
    }

    return () => {
      loadSeqRef.current += 1;
      recordSeqRef.current += 1;
      copySeqRef.current += 1;
      reviewSeqRef.current += 1;
      scanSeqRef.current += 1;
      proposalActionSeqRef.current += 1;
      reviewAbortRef.current?.abort();
      reviewAbortRef.current = null;
      clearCopiedTimer();
      loadingEntriesRef.current = false;
      recordingRef.current = false;
      copyingRef.current = false;
      reviewingRef.current = false;
      scanningRef.current = false;
      resolvingProposalRef.current = false;
    };
  }, [
    normalizedScope,
    normalizedBotId,
    hydrateTrail,
    runLoadEntries,
    runScanProposals,
    clearCopiedTimer,
  ]);

  const trailMatchesScope = trailHydrated && trailScope === normalizedScope;

  const rows = useMemo(() => {
    if (!trailMatchesScope || !normalizedBotId) return EMPTY_ENTRIES;
    return hasOwn(entriesByBotId, normalizedBotId)
      ? entriesByBotId[normalizedBotId]
      : EMPTY_ENTRIES;
  }, [trailMatchesScope, normalizedBotId, entriesByBotId]);

  const latestReport = useMemo(() => {
    if (!trailMatchesScope || !normalizedBotId) return undefined;
    const reports = hasOwn(reviewReportsByBotId, normalizedBotId)
      ? reviewReportsByBotId[normalizedBotId]
      : undefined;
    return reports?.[0];
  }, [trailMatchesScope, normalizedBotId, reviewReportsByBotId]);

  const isLoadingEntries =
    trailMatchesScope &&
    Boolean(normalizedBotId) &&
    hasOwn(loadingByBotId, normalizedBotId) &&
    Boolean(loadingByBotId[normalizedBotId]);

  const visibleRows = useMemo(
    () => (expandedRows ? rows : rows.slice(0, DEFAULT_VISIBLE_ROWS)),
    [rows, expandedRows],
  );

  const botProposals = useMemo(() => {
    if (!trailMatchesScope || !normalizedBotId) return EMPTY_PROPOSALS;
    const indexed = proposals
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.botId === normalizedBotId);
    if (indexed.length === 0) return EMPTY_PROPOSALS;
    indexed.sort((a, b) => {
      if (b.item.createdAt !== a.item.createdAt) {
        return b.item.createdAt - a.item.createdAt;
      }
      return b.idx - a.idx;
    });
    return indexed.map(({ item }) => item);
  }, [trailMatchesScope, normalizedBotId, proposals]);

  const pendingProposals = useMemo(
    () => botProposals.filter((item) => item.status === 'pending'),
    [botProposals],
  );

  const displayedProposals =
    proposalFilter === 'all' ? botProposals : pendingProposals;

  const handleSubmitDecision = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!normalizedBotId || recordingRef.current) return;

      const validated = validateDecisionLogInput({
        phase,
        decision,
        why,
        evidence,
        result,
      });
      if (!validated.ok) {
        if (validated.reason === 'contains_secret') {
          toast.error(null, t('agent.harness.trail.toastSecretRejected'));
        } else if (validated.reason === 'empty_phase') {
          toast.error(null, t('agent.harness.trail.toastPhaseRequired'));
        } else {
          toast.error(null, t('agent.harness.trail.toastDecisionRequired'));
        }
        return;
      }

      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      recordingRef.current = true;
      const seq = ++recordSeqRef.current;
      setRecording(true);
      try {
        const entry = await recordBotDecisionCheckpoint({
          accountScope: targetScope,
          botId: targetBotId,
          phase,
          decision,
          why: why.trim() || undefined,
          evidence: evidence.trim() || undefined,
          result: result.trim() || undefined,
        });
        if (!isContextCurrent(targetScope, targetBotId) || recordSeqRef.current !== seq) return;
        if (entry) {
          setPhase('');
          setDecision('');
          setWhy('');
          setEvidence('');
          setResult('');
          setFormOpen(false);
          toast.success(t('agent.harness.trail.toastRecorded'));
        } else {
          const storeState = useBotHarnessTrail.getState();
          const isSecret =
            storeState.accountScope === targetScope &&
            storeState.error === 'contains_secret';
          toast.error(
            null,
            t(
              isSecret
                ? 'agent.harness.trail.toastSecretRejected'
                : 'agent.harness.trail.toastRecordFailed',
            ),
          );
        }
      } catch {
        if (isContextCurrent(targetScope, targetBotId) && recordSeqRef.current === seq) {
          toast.error(null, t('agent.harness.trail.toastRecordFailed'));
        }
      } finally {
        if (recordSeqRef.current === seq) {
          recordingRef.current = false;
          if (mountedRef.current) {
            setRecording(false);
          }
        }
      }
    },
    [
      normalizedScope,
      normalizedBotId,
      phase,
      decision,
      why,
      evidence,
      result,
      isContextCurrent,
      t,
    ],
  );

  const handleCopyTsv = useCallback(async () => {
    if (!normalizedBotId || rows.length === 0 || copyingRef.current) return;
    const tsv = `${DECISION_LOG_HEADER}\n${rows.map(formatDecisionLogRow).join('\n')}`;
    if (containsAnySecret(tsv)) {
      toast.error(null, t('agent.harness.trail.toastCopySecretBlocked'));
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      toast.error(null, t('agent.harness.trail.toastCopyFailed'));
      return;
    }

    const targetScope = normalizedScope;
    const targetBotId = normalizedBotId;
    copyingRef.current = true;
    const seq = ++copySeqRef.current;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(tsv);
      if (!isContextCurrent(targetScope, targetBotId) || copySeqRef.current !== seq) return;
      setCopied(true);
      clearCopiedTimer();
      copiedTimerRef.current = setTimeout(() => {
        if (mountedRef.current && copySeqRef.current === seq) {
          setCopied(false);
        }
        copiedTimerRef.current = null;
      }, COPIED_RESET_MS);
      toast.success(t('agent.harness.trail.toastCopied'));
    } catch {
      if (isContextCurrent(targetScope, targetBotId) && copySeqRef.current === seq) {
        toast.error(null, t('agent.harness.trail.toastCopyFailed'));
      }
    } finally {
      if (copySeqRef.current === seq) {
        copyingRef.current = false;
        if (mountedRef.current) {
          setCopying(false);
        }
      }
    }
  }, [normalizedScope, normalizedBotId, rows, isContextCurrent, clearCopiedTimer, t]);

  const handleRunReview = useCallback(async () => {
    if (!normalizedBotId || reviewingRef.current) return;
    const targetScope = normalizedScope;
    const targetBotId = normalizedBotId;
    reviewingRef.current = true;
    const seq = ++reviewSeqRef.current;
    reviewAbortRef.current?.abort();
    const controller = new AbortController();
    reviewAbortRef.current = controller;
    setReviewing(true);
    try {
      const res = await runCrossModelTrailReview({
        accountScope: targetScope,
        botId: targetBotId,
        signal: controller.signal,
      });
      if (!isContextCurrent(targetScope, targetBotId) || reviewSeqRef.current !== seq) return;
      if (res.ok && res.report) {
        if (res.report.error) {
          toast.error(null, t('agent.harness.trail.toastReviewFailed'));
        } else if (res.report.noFlags) {
          toast.success(t('agent.harness.trail.toastReviewNoFlags'));
        } else {
          toast.success(
            t('agent.harness.trail.toastReviewDone', { count: res.report.flags.length }),
          );
        }
      } else {
        let errorKey: MessageKey = 'agent.harness.trail.toastReviewFailed';
        if (res.reason === 'no_entries') {
          errorKey = 'agent.harness.trail.toastReviewNoEntries';
        } else if (res.reason === 'missing_bot') {
          errorKey = 'agent.harness.trail.toastReviewMissingBot';
        } else if (res.reason === 'account_scope_mismatch') {
          errorKey = 'agent.harness.trail.toastScopeMismatch';
        }
        toast.error(null, t(errorKey));
      }
    } catch {
      if (isContextCurrent(targetScope, targetBotId) && reviewSeqRef.current === seq) {
        toast.error(null, t('agent.harness.trail.toastReviewFailed'));
      }
    } finally {
      if (reviewSeqRef.current === seq) {
        reviewingRef.current = false;
        if (reviewAbortRef.current === controller) {
          reviewAbortRef.current = null;
        }
        if (mountedRef.current) {
          setReviewing(false);
        }
      }
    }
  }, [normalizedScope, normalizedBotId, isContextCurrent, t]);

  const handleAcceptProposal = useCallback(
    async (proposalId: string) => {
      if (!normalizedBotId || resolvingProposalRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      resolvingProposalRef.current = true;
      const seq = ++proposalActionSeqRef.current;
      setResolvingProposalId(proposalId);
      try {
        const res = await acceptReflectProposal({
          accountScope: targetScope,
          proposalId,
        });
        if (
          !isContextCurrent(targetScope, targetBotId) ||
          proposalActionSeqRef.current !== seq
        ) {
          return;
        }
        if (res.ok) {
          toast.success(
            t(
              res.navigated
                ? 'agent.harness.reflect.toastAcceptedOpened'
                : 'agent.harness.reflect.toastAcceptedSaved',
            ),
          );
        } else {
          toast.error(
            null,
            t(mapResolveErrorKey(res.reason, 'agent.harness.reflect.toastAcceptFailed')),
          );
        }
      } catch {
        if (
          isContextCurrent(targetScope, targetBotId) &&
          proposalActionSeqRef.current === seq
        ) {
          toast.error(null, t('agent.harness.reflect.toastAcceptFailed'));
        }
      } finally {
        if (proposalActionSeqRef.current === seq) {
          resolvingProposalRef.current = false;
          if (mountedRef.current) {
            setResolvingProposalId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, isContextCurrent, t],
  );

  const handleDismissProposal = useCallback(
    (proposalId: string) => {
      if (!normalizedBotId || resolvingProposalRef.current) return;
      const targetScope = normalizedScope;
      const targetBotId = normalizedBotId;
      resolvingProposalRef.current = true;
      const seq = ++proposalActionSeqRef.current;
      setResolvingProposalId(proposalId);
      try {
        const res = dismissReflectProposal({
          accountScope: targetScope,
          proposalId,
        });
        if (
          !isContextCurrent(targetScope, targetBotId) ||
          proposalActionSeqRef.current !== seq
        ) {
          return;
        }
        if (res.ok) {
          toast.info(t('agent.harness.reflect.toastDismissed'));
        } else {
          toast.error(
            null,
            t(mapResolveErrorKey(res.reason, 'agent.harness.reflect.toastDismissFailed')),
          );
        }
      } catch {
        if (
          isContextCurrent(targetScope, targetBotId) &&
          proposalActionSeqRef.current === seq
        ) {
          toast.error(null, t('agent.harness.reflect.toastDismissFailed'));
        }
      } finally {
        if (proposalActionSeqRef.current === seq) {
          resolvingProposalRef.current = false;
          if (mountedRef.current) {
            setResolvingProposalId(null);
          }
        }
      }
    },
    [normalizedScope, normalizedBotId, isContextCurrent, t],
  );

  const latestReportSummary = useMemo(() => {
    if (!latestReport?.summary) return '';
    const safe = safeDisplayText(latestReport.summary);
    if (!safe) return '';
    if (latestReport.noFlags && safe.trim().toLowerCase() === 'no flags') {
      return '';
    }
    return safe;
  }, [latestReport]);

  return (
    <div className="flex flex-col gap-5">
      {/* Append-only decisions.tsv Audit Trail Card */}
      <div
        data-testid="harness-decision-trail"
        className="rounded-xl border border-line bg-surface-3 p-4 sm:p-5"
      >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <History size={14} className="shrink-0 text-ink-3" aria-hidden="true" />
              <h2 className="text-xs font-semibold text-ink">
                {t('agent.harness.trail.title')}
              </h2>
              {displayBotName ? (
                <span className="inline-flex max-w-[180px] truncate items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2">
                  {displayBotName}
                </span>
              ) : null}
              {rows.length > 0 ? (
                <span className="inline-flex items-center rounded-full bg-primary-light px-2 py-0.5 text-2xs font-semibold tabular-nums text-primary">
                  {t('agent.harness.trail.countBadge', { count: rows.length })}
                </span>
              ) : null}
            </div>
            <p className="text-xs leading-5 text-ink-3">{t('agent.harness.trail.desc')}</p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!normalizedBotId}
              aria-expanded={formOpen}
              onClick={() => setFormOpen((prev) => !prev)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              {formOpen ? (
                <X size={12} aria-hidden="true" />
              ) : (
                <Plus size={12} aria-hidden="true" />
              )}
              <span>
                {formOpen
                  ? t('agent.harness.trail.btnRecordClose')
                  : t('agent.harness.trail.btnRecord')}
              </span>
            </button>

            <button
              type="button"
              disabled={!normalizedBotId || rows.length === 0 || copying}
              onClick={() => void handleCopyTsv()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              {copied ? (
                <Check size={12} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy size={12} aria-hidden="true" />
              )}
              <span>
                {copied
                  ? t('agent.harness.trail.btnCopied')
                  : t('agent.harness.trail.btnCopyTsv')}
              </span>
            </button>

            <button
              type="button"
              data-testid="harness-run-review-btn"
              disabled={!normalizedBotId || reviewing}
              onClick={() => void handleRunReview()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
            >
              {reviewing ? (
                <Loader2
                  size={12}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <ShieldCheck size={12} aria-hidden="true" />
              )}
              <span>
                {reviewing
                  ? t('agent.harness.trail.btnReviewing')
                  : t('agent.harness.trail.btnRunReview')}
              </span>
            </button>
          </div>
        </div>

        {formOpen && normalizedBotId ? (
          <form
            aria-label={t('agent.harness.trail.formAria')}
            onSubmit={(e) => void handleSubmitDecision(e)}
            className="mb-3 rounded-lg border border-line bg-surface-2/80 p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                value={phase}
                onChange={(e) => setPhase(e.target.value)}
                maxLength={DECISION_LOG_CELL_LIMITS.phase}
                disabled={recording}
                aria-label={t('agent.harness.trail.fieldPhase')}
                placeholder={t('agent.harness.trail.fieldPhasePlaceholder')}
                className="h-8 rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                value={decision}
                onChange={(e) => setDecision(e.target.value)}
                maxLength={DECISION_LOG_CELL_LIMITS.decision}
                disabled={recording}
                aria-label={t('agent.harness.trail.fieldDecision')}
                placeholder={t('agent.harness.trail.fieldDecisionPlaceholder')}
                className="h-8 rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none sm:col-span-3"
              />
              <input
                type="text"
                value={why}
                onChange={(e) => setWhy(e.target.value)}
                maxLength={DECISION_LOG_CELL_LIMITS.why}
                disabled={recording}
                aria-label={t('agent.harness.trail.fieldWhy')}
                placeholder={t('agent.harness.trail.fieldWhyPlaceholder')}
                className="h-8 rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                maxLength={DECISION_LOG_CELL_LIMITS.evidence}
                disabled={recording}
                aria-label={t('agent.harness.trail.fieldEvidence')}
                placeholder={t('agent.harness.trail.fieldEvidencePlaceholder')}
                className="h-8 rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                value={result}
                onChange={(e) => setResult(e.target.value)}
                maxLength={DECISION_LOG_CELL_LIMITS.result}
                disabled={recording}
                aria-label={t('agent.harness.trail.fieldResult')}
                placeholder={t('agent.harness.trail.fieldResultPlaceholder')}
                className="h-8 rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none sm:col-span-3"
              />
            </div>

            <div className="mt-2 flex items-center justify-end gap-1.5">
              <button
                type="button"
                disabled={recording}
                onClick={() => setFormOpen(false)}
                className="inline-flex h-7 items-center rounded-md border border-line bg-surface-4 px-2.5 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
              >
                {t('agent.harness.trail.btnCancel')}
              </button>
              <button
                type="submit"
                disabled={recording}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
              >
                {recording ? (
                  <Loader2
                    size={12}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                <span>
                  {recording
                    ? t('agent.harness.trail.btnSubmitting')
                    : t('agent.harness.trail.btnSubmit')}
                </span>
              </button>
            </div>
          </form>
        ) : null}

        {loadFailed && normalizedBotId ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle size={13} aria-hidden="true" />
              {t('agent.harness.trail.loadFailed')}
            </span>
            <button
              type="button"
              disabled={isLoadingEntries}
              onClick={() => void runLoadEntries(normalizedScope, normalizedBotId)}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/35 bg-surface-4 px-2 text-xs font-medium text-ink transition hover:bg-fill-hover disabled:opacity-50"
            >
              <RefreshCw size={11} aria-hidden="true" />
              <span>{t('agent.harness.trail.btnRetry')}</span>
            </button>
          </div>
        ) : null}

        {latestReport ? (
          <div
            data-testid="harness-attention-report"
            className={`mb-3 rounded-lg border p-3 ${
              latestReport.noFlags
                ? 'border-emerald-500/30 bg-emerald-500/[0.06]'
                : latestReport.flags.some((f) => f.severity === 'high')
                  ? 'border-rose-500/30 bg-rose-500/[0.05]'
                  : 'border-line bg-surface-2/80'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-xs font-medium text-ink">
                  {t('agent.harness.trail.reviewedBy', {
                    reviewer: safeDisplayText(latestReport.reviewedBy) || 'reviewer',
                  })}
                </code>
                <span
                  className={
                    latestReport.heterogeneous
                      ? 'inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300'
                      : 'inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-2'
                  }
                >
                  {latestReport.heterogeneous
                    ? t('agent.harness.trail.badgeHeterogeneous')
                    : t('agent.harness.trail.badgeHomogeneous')}
                </span>
              </div>

              <div className="flex items-center gap-2 text-xs text-ink-3 tabular-nums">
                <span>
                  {t('agent.harness.trail.reviewedRows', { count: latestReport.rowCount })}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{formatReportTimestamp(latestReport.reviewedAt)}</span>
              </div>
            </div>

            {latestReportSummary ? (
              <p className="mt-1.5 text-xs leading-5 text-ink-2 break-words">
                {latestReportSummary}
              </p>
            ) : null}

            {latestReport.noFlags ? (
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>{t('agent.harness.trail.noFlags')}</span>
              </p>
            ) : latestReport.flags.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1.5">
                {latestReport.flags.map((flag, idx) => (
                  <li
                    key={`${flag.severity}-${flag.rowRef ?? idx}-${idx}`}
                    className="flex flex-wrap items-start gap-2 text-xs leading-5"
                  >
                    <span
                      className={`mt-0.5 inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium ${severityPillTone(flag.severity)}`}
                    >
                      {t(SEVERITY_KEY_MAP[flag.severity])}
                    </span>
                    {flag.rowRef ? (
                      <code className="shrink-0 rounded bg-surface-4 px-1.5 py-0.5 font-mono text-xs text-ink-3">
                        {safeDisplayText(flag.rowRef)}
                      </code>
                    ) : null}
                    <span className="min-w-0 flex-1 break-words text-ink">
                      {safeDisplayText(flag.summary)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : latestReport.error ? (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {t('agent.harness.trail.reportParseNotice')}
              </p>
            ) : (
              <p className="mt-2 text-xs text-ink-3">
                {t('agent.harness.trail.reportEmptyNotice')}
              </p>
            )}
          </div>
        ) : null}

        {!normalizedBotId ? (
          <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
            {t('agent.harness.trail.noBot')}
          </p>
        ) : isLoadingEntries && rows.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs text-ink-3">
            <Loader2
              size={13}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span>{t('agent.harness.trail.loading')}</span>
          </div>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
            {t('agent.harness.trail.empty')}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-ink-3">
                    <th className="py-2 pr-3 font-medium whitespace-nowrap">
                      {t('agent.harness.trail.colTime')}
                    </th>
                    <th className="py-2 pr-3 font-medium whitespace-nowrap">
                      {t('agent.harness.trail.colPhase')}
                    </th>
                    <th className="py-2 pr-3 font-medium">
                      {t('agent.harness.trail.colDecision')}
                    </th>
                    <th className="py-2 pr-3 font-medium">
                      {t('agent.harness.trail.colWhy')}
                    </th>
                    <th className="py-2 pr-3 font-medium">
                      {t('agent.harness.trail.colEvidence')}
                    </th>
                    <th className="py-2 text-right font-medium whitespace-nowrap">
                      {t('agent.harness.trail.colResult')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {visibleRows.map((entry, index) => {
                    const safeTs = safeDisplayText(entry.ts);
                    const safePhase = safeDisplayText(entry.phase);
                    const safeDecision = safeDisplayText(entry.decision);
                    const safeWhy = safeDisplayText(entry.why);
                    const safeEvidence = safeDisplayText(entry.evidence);
                    const safeResult = safeDisplayText(entry.result);
                    return (
                      <tr key={`${safeTs}-${safePhase}-${index}`} className="align-top">
                        <td
                          title={safeTs}
                          className="py-2 pr-3 font-mono text-ink-3 whitespace-nowrap tabular-nums"
                        >
                          {formatDecisionTimestamp(safeTs)}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <code className="font-mono text-xs text-ink-2">{safePhase}</code>
                        </td>
                        <td className="py-2 pr-3 font-medium text-ink break-words">
                          {safeDecision}
                        </td>
                        <td className="py-2 pr-3 text-ink-2 break-words">
                          {safeWhy || '—'}
                        </td>
                        <td className="py-2 pr-3 text-ink-2 break-words">
                          {safeEvidence ? (
                            <code className="break-all font-mono text-xs text-ink-2">
                              {safeEvidence}
                            </code>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2 text-right whitespace-nowrap">
                          {safeResult ? (
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium ${resultPillTone(safeResult)}`}
                            >
                              {safeResult}
                            </span>
                          ) : (
                            <span className="text-ink-3">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {rows.length > DEFAULT_VISIBLE_ROWS ? (
              <div className="mt-2.5 flex justify-center">
                <button
                  type="button"
                  onClick={() => setExpandedRows((prev) => !prev)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-3 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink"
                >
                  {expandedRows ? (
                    <>
                      <ChevronUp size={12} aria-hidden="true" />
                      <span>
                        {t('agent.harness.trail.btnCollapse', {
                          count: DEFAULT_VISIBLE_ROWS,
                        })}
                      </span>
                    </>
                  ) : (
                    <>
                      <ChevronDown size={12} aria-hidden="true" />
                      <span>
                        {t('agent.harness.trail.btnExpand', { count: rows.length })}
                      </span>
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* /reflect Diff Evolution Proposals Card */}
      <div
        data-testid="harness-reflect-section"
        className={`rounded-xl border bg-surface-3 p-4 sm:p-5 ${
          pendingProposals.length > 0 ? 'border-primary/35' : 'border-line'
        }`}
      >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles
                size={14}
                className={
                  pendingProposals.length > 0
                    ? 'shrink-0 text-primary'
                    : 'shrink-0 text-ink-3'
                }
                aria-hidden="true"
              />
              <h2 className="text-xs font-semibold text-ink">
                {t('agent.harness.reflect.title')}
              </h2>
              {pendingProposals.length > 0 ? (
                <span className="inline-flex items-center rounded-full bg-primary-light px-2 py-0.5 text-2xs font-semibold tabular-nums text-primary">
                  {t('agent.harness.reflect.pendingBadge', {
                    count: pendingProposals.length,
                  })}
                </span>
              ) : null}
            </div>
            <p className="text-xs leading-5 text-ink-3">
              {t('agent.harness.reflect.desc')}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {botProposals.length > pendingProposals.length ? (
              <div className="inline-flex items-center rounded-lg border border-line bg-surface-2 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setProposalFilter('pending')}
                  aria-pressed={proposalFilter === 'pending'}
                  className={`rounded-md px-2 py-1 text-xs transition ${
                    proposalFilter === 'pending'
                      ? 'bg-surface-4 font-medium text-ink'
                      : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  {t('agent.harness.reflect.filterPending', {
                    count: pendingProposals.length,
                  })}
                </button>
                <button
                  type="button"
                  onClick={() => setProposalFilter('all')}
                  aria-pressed={proposalFilter === 'all'}
                  className={`rounded-md px-2 py-1 text-xs transition ${
                    proposalFilter === 'all'
                      ? 'bg-surface-4 font-medium text-ink'
                      : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  {t('agent.harness.reflect.filterAll', {
                    count: botProposals.length,
                  })}
                </button>
              </div>
            ) : null}

            <button
              type="button"
              disabled={!normalizedBotId || scanning}
              onClick={() => void runScanProposals(normalizedScope, normalizedBotId, true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface-4 px-2.5 text-xs font-medium text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
            >
              {scanning ? (
                <Loader2
                  size={12}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <RefreshCw size={12} aria-hidden="true" />
              )}
              <span>
                {scanning
                  ? t('agent.harness.reflect.btnScanning')
                  : t('agent.harness.reflect.btnScan')}
              </span>
            </button>
          </div>
        </div>

        {!normalizedBotId ? (
          <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
            {t('agent.harness.reflect.noBot')}
          </p>
        ) : displayedProposals.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line bg-surface-2/60 px-3.5 py-3 text-xs leading-5 text-ink-3">
            {t('agent.harness.reflect.empty')}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {displayedProposals.map((proposal) => {
              const isPending = proposal.status === 'pending';
              const isBusy = resolvingProposalId === proposal.id;
              const safeTitle = safeDisplayText(proposal.title);
              const safeRationale = safeDisplayText(proposal.rationale);
              const beforeText = formatDiffExcerpt(
                proposal.beforeExcerpt,
                '-',
                proposal.afterExcerpt,
              );
              const afterText = formatDiffExcerpt(
                proposal.afterExcerpt,
                '+',
                proposal.beforeExcerpt,
              );

              return (
                <article
                  key={proposal.id}
                  data-testid="harness-reflect-card"
                  className={`rounded-lg border p-3.5 ${
                    isPending
                      ? 'border-line bg-surface-2/80'
                      : 'border-line-soft bg-surface-2/40 opacity-85'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold ${targetPillTone(proposal.targetKind)}`}
                        >
                          {t(TARGET_KEY_MAP[proposal.targetKind])}
                        </span>
                        <span className="text-xs text-ink-3">
                          {t(SOURCE_KEY_MAP[proposal.source])}
                        </span>
                        <span className="inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium tabular-nums text-ink-2">
                          {t('agent.harness.reflect.evidenceBadge', {
                            count: proposal.evidenceCount,
                          })}
                        </span>
                        {proposal.status === 'accepted' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            {t('agent.harness.reflect.statusAccepted')}
                          </span>
                        ) : proposal.status === 'dismissed' ? (
                          <span className="inline-flex items-center rounded-full bg-fill-2 px-2 py-0.5 text-2xs font-medium text-ink-3">
                            {t('agent.harness.reflect.statusDismissed')}
                          </span>
                        ) : null}
                      </div>

                      <h3 className="text-sm font-semibold text-ink break-words">
                        {safeTitle}
                      </h3>
                      {safeRationale ? (
                        <p className="text-xs leading-5 text-ink-2 break-words">
                          {safeRationale}
                        </p>
                      ) : null}
                    </div>

                    {isPending ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(resolvingProposalId)}
                          onClick={() => void handleAcceptProposal(proposal.id)}
                          className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2
                              size={12}
                              className="animate-spin motion-reduce:animate-none"
                              aria-hidden="true"
                            />
                          ) : (
                            <Check size={12} aria-hidden="true" />
                          )}
                          <span>
                            {isBusy
                              ? t('agent.harness.reflect.btnAccepting')
                              : t('agent.harness.reflect.btnAccept')}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={Boolean(resolvingProposalId)}
                          onClick={() => handleDismissProposal(proposal.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs text-ink-2 transition hover:bg-fill-hover hover:text-ink disabled:opacity-50"
                        >
                          <X size={12} aria-hidden="true" />
                          <span>{t('agent.harness.reflect.btnDismiss')}</span>
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {/* Safe plain-text Before / After Diff Block */}
                  <div className="mt-2.5 overflow-hidden rounded-md border border-line bg-surface-4 font-mono text-xs">
                    {beforeText ? (
                      <div className="border-b border-line-soft bg-rose-500/[0.08] px-2.5 py-1.5">
                        <div className="mb-0.5 font-sans text-xs font-medium text-rose-600 dark:text-rose-400">
                          {t('agent.harness.reflect.diffBeforeLabel')}
                        </div>
                        <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-rose-700 dark:text-rose-300">
                          <code>{beforeText}</code>
                        </pre>
                      </div>
                    ) : null}
                    <div className="bg-emerald-500/[0.08] px-2.5 py-1.5">
                      <div className="mb-0.5 font-sans text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        {t('agent.harness.reflect.diffAfterLabel')}
                      </div>
                      <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-emerald-700 dark:text-emerald-300">
                        <code>{afterText}</code>
                      </pre>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default HarnessTrailAndReflectSection;
