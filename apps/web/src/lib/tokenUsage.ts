export type TokenUsageEngine = 'pi' | 'codex' | 'claude';
export type TokenUsageEngineFilter = 'all' | TokenUsageEngine;
export type TokenUsageRange = '1d' | '7d' | '30d' | 'all';

export type TokenUsageScene =
  | 'butler_chat'
  | 'ai_discussion'
  | 'message_followup'
  | 'routine'
  | 'codex_cli'
  | 'claude_code';

export interface TokenUsageSlice {
  timestampMs: number;
  engine: string;
  scene: string;
  provider: string;
  model: string;
  sessionId: string;
  sessionTitle: string;
  workspaceRoot: string;
  turnCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TokenUsageReport {
  generatedAt: number;
  slices: TokenUsageSlice[];
  scannedFiles: number;
}

export interface TokenUsageTotals {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
  sessionCount: number;
  cacheHitPercent: number;
}

export interface TokenUsageDailyBucket {
  dateKey: string;
  shortLabel: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
}

export interface TokenUsageModelRow {
  model: string;
  provider: string;
  engine: TokenUsageEngine;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
  sharePercent: number;
}

export interface TokenUsageSceneRow {
  scene: TokenUsageScene;
  engine: TokenUsageEngine;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
  sessionCount: number;
  sharePercent: number;
}

export interface TokenUsageSessionRow {
  key: string;
  sessionId: string;
  title: string;
  engine: TokenUsageEngine;
  scene: TokenUsageScene;
  model: string;
  workspaceRoot: string;
  workspaceLabel: string;
  updatedAt: number;
  turnCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TokenUsageDashboardView {
  totals: TokenUsageTotals;
  dailyBuckets: TokenUsageDailyBucket[];
  maxDailyTokens: number;
  byModel: TokenUsageModelRow[];
  byScene: TokenUsageSceneRow[];
  topSessions: TokenUsageSessionRow[];
  engineTotals: Record<TokenUsageEngine, number>;
}

const KNOWN_SCENES = new Set<TokenUsageScene>([
  'butler_chat',
  'ai_discussion',
  'message_followup',
  'routine',
  'codex_cli',
  'claude_code',
]);

export function normalizeUsageEngine(raw: string): TokenUsageEngine {
  if (raw === 'codex') return 'codex';
  if (raw === 'claude') return 'claude';
  return 'pi';
}

export function normalizeUsageScene(raw: string, engine: TokenUsageEngine): TokenUsageScene {
  if (KNOWN_SCENES.has(raw as TokenUsageScene)) {
    return raw as TokenUsageScene;
  }
  if (engine === 'codex') return 'codex_cli';
  if (engine === 'claude') return 'claude_code';
  return 'butler_chat';
}

export function computeCacheHitPercent(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): number {
  const promptTotal = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (promptTotal <= 0 || cacheReadTokens <= 0) return 0;
  return Math.min(100, Math.round((cacheReadTokens / promptTotal) * 1000) / 10);
}

export function formatCompactTokens(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  if (safe >= 1_000_000_000) {
    return `${(safe / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`;
  }
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (safe >= 10_000) {
    return `${(safe / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return safe.toLocaleString('en-US');
}

export function formatExactTokens(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  return safe.toLocaleString('en-US');
}

export function workspaceShortName(workspaceRoot: string): string {
  const clean = workspaceRoot.trim().replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

export function formatLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function localStartOfDayMs(tsMs: number): number {
  const d = new Date(tsMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function rangeCutoffMs(range: TokenUsageRange, nowMs: number): number {
  const startToday = localStartOfDayMs(nowMs);
  switch (range) {
    case '1d':
      return startToday;
    case '7d':
      return startToday - 6 * 86_400_000;
    case '30d':
      return startToday - 29 * 86_400_000;
    case 'all':
      return 0;
  }
}

function buildChartDateSpan(range: TokenUsageRange, nowMs: number): string[] {
  const days = range === '1d' ? 7 : range === '7d' ? 7 : 30;
  const startToday = localStartOfDayMs(nowMs);
  const keys: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    keys.push(formatLocalDateKey(startToday - offset * 86_400_000));
  }
  return keys;
}

export function buildTokenUsageDashboardView(
  report: TokenUsageReport | null | undefined,
  options: {
    range: TokenUsageRange;
    engine: TokenUsageEngineFilter;
    nowMs?: number;
  },
): TokenUsageDashboardView {
  const nowMs = options.nowMs ?? Date.now();
  const cutoff = rangeCutoffMs(options.range, nowMs);
  const rawSlices = report?.slices ?? [];

  const engineTotals: Record<TokenUsageEngine, number> = {
    pi: 0,
    codex: 0,
    claude: 0,
  };

  const rangeFiltered: TokenUsageSlice[] = [];
  for (const slice of rawSlices) {
    if (cutoff > 0 && slice.timestampMs < cutoff) continue;
    const eng = normalizeUsageEngine(slice.engine);
    engineTotals[eng] += slice.totalTokens;
    if (options.engine !== 'all' && eng !== options.engine) continue;
    rangeFiltered.push(slice);
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let turnCount = 0;
  const sessionIds = new Set<string>();

  const chartDateKeys = buildChartDateSpan(options.range, nowMs);
  const dailyMap = new Map<string, TokenUsageDailyBucket>();
  for (const key of chartDateKeys) {
    dailyMap.set(key, {
      dateKey: key,
      shortLabel: key.slice(5),
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      turnCount: 0,
    });
  }

  const modelMap = new Map<string, Omit<TokenUsageModelRow, 'sharePercent'>>();
  const sceneMap = new Map<
    TokenUsageScene,
    Omit<TokenUsageSceneRow, 'sessionCount' | 'sharePercent'> & { sessions: Set<string> }
  >();
  const sessionMap = new Map<string, TokenUsageSessionRow>();

  for (const slice of rangeFiltered) {
    const engine = normalizeUsageEngine(slice.engine);
    const scene = normalizeUsageScene(slice.scene, engine);
    const sessionKey = `${engine}:${slice.sessionId}`;

    inputTokens += slice.inputTokens;
    cacheReadTokens += slice.cacheReadTokens;
    cacheWriteTokens += slice.cacheWriteTokens;
    outputTokens += slice.outputTokens;
    totalTokens += slice.totalTokens;
    turnCount += slice.turnCount;
    sessionIds.add(sessionKey);

    if (slice.timestampMs > 0) {
      const dateKey = formatLocalDateKey(slice.timestampMs);
      const bucket = dailyMap.get(dateKey);
      if (bucket) {
        bucket.inputTokens += slice.inputTokens;
        bucket.cacheReadTokens += slice.cacheReadTokens;
        bucket.cacheWriteTokens += slice.cacheWriteTokens;
        bucket.outputTokens += slice.outputTokens;
        bucket.totalTokens += slice.totalTokens;
        bucket.turnCount += slice.turnCount;
      }
    }

    const modelKey = `${engine}|${slice.provider}|${slice.model}`;
    const existingModel = modelMap.get(modelKey);
    if (existingModel) {
      existingModel.inputTokens += slice.inputTokens;
      existingModel.cacheReadTokens += slice.cacheReadTokens;
      existingModel.cacheWriteTokens += slice.cacheWriteTokens;
      existingModel.outputTokens += slice.outputTokens;
      existingModel.totalTokens += slice.totalTokens;
      existingModel.turnCount += slice.turnCount;
    } else {
      modelMap.set(modelKey, {
        model: slice.model || 'unknown',
        provider: slice.provider || engine,
        engine,
        inputTokens: slice.inputTokens,
        cacheReadTokens: slice.cacheReadTokens,
        cacheWriteTokens: slice.cacheWriteTokens,
        outputTokens: slice.outputTokens,
        totalTokens: slice.totalTokens,
        turnCount: slice.turnCount,
      });
    }

    const existingScene = sceneMap.get(scene);
    if (existingScene) {
      existingScene.inputTokens += slice.inputTokens;
      existingScene.cacheReadTokens += slice.cacheReadTokens;
      existingScene.cacheWriteTokens += slice.cacheWriteTokens;
      existingScene.outputTokens += slice.outputTokens;
      existingScene.totalTokens += slice.totalTokens;
      existingScene.turnCount += slice.turnCount;
      existingScene.sessions.add(sessionKey);
    } else {
      sceneMap.set(scene, {
        scene,
        engine,
        inputTokens: slice.inputTokens,
        cacheReadTokens: slice.cacheReadTokens,
        cacheWriteTokens: slice.cacheWriteTokens,
        outputTokens: slice.outputTokens,
        totalTokens: slice.totalTokens,
        turnCount: slice.turnCount,
        sessions: new Set([sessionKey]),
      });
    }

    const existingSession = sessionMap.get(sessionKey);
    if (existingSession) {
      if (slice.timestampMs > existingSession.updatedAt) {
        existingSession.updatedAt = slice.timestampMs;
        if (slice.model) existingSession.model = slice.model;
      }
      if (!existingSession.title && slice.sessionTitle) {
        existingSession.title = slice.sessionTitle;
      }
      if (!existingSession.workspaceRoot && slice.workspaceRoot) {
        existingSession.workspaceRoot = slice.workspaceRoot;
        existingSession.workspaceLabel = workspaceShortName(slice.workspaceRoot);
      }
      existingSession.turnCount += slice.turnCount;
      existingSession.inputTokens += slice.inputTokens;
      existingSession.cacheReadTokens += slice.cacheReadTokens;
      existingSession.cacheWriteTokens += slice.cacheWriteTokens;
      existingSession.outputTokens += slice.outputTokens;
      existingSession.totalTokens += slice.totalTokens;
    } else {
      sessionMap.set(sessionKey, {
        key: sessionKey,
        sessionId: slice.sessionId,
        title: slice.sessionTitle,
        engine,
        scene,
        model: slice.model || 'unknown',
        workspaceRoot: slice.workspaceRoot,
        workspaceLabel: workspaceShortName(slice.workspaceRoot),
        updatedAt: slice.timestampMs,
        turnCount: slice.turnCount,
        inputTokens: slice.inputTokens,
        cacheReadTokens: slice.cacheReadTokens,
        cacheWriteTokens: slice.cacheWriteTokens,
        outputTokens: slice.outputTokens,
        totalTokens: slice.totalTokens,
      });
    }
  }

  const dailyBuckets = [...dailyMap.values()];
  const maxDailyTokens = dailyBuckets.reduce((max, b) => Math.max(max, b.totalTokens), 0);

  const byModel: TokenUsageModelRow[] = [...modelMap.values()]
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 12)
    .map((item) => ({
      ...item,
      sharePercent: totalTokens > 0 ? Math.round((item.totalTokens / totalTokens) * 1000) / 10 : 0,
    }));

  const byScene: TokenUsageSceneRow[] = [...sceneMap.values()]
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .map(({ sessions, ...rest }) => ({
      ...rest,
      sessionCount: sessions.size,
      sharePercent: totalTokens > 0 ? Math.round((rest.totalTokens / totalTokens) * 1000) / 10 : 0,
    }));

  const topSessions: TokenUsageSessionRow[] = [...sessionMap.values()]
    .filter((s) => !s.sessionId.startsWith('archived-'))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.updatedAt - a.updatedAt)
    .slice(0, 20);

  return {
    totals: {
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalTokens,
      turnCount,
      sessionCount: sessionIds.size,
      cacheHitPercent: computeCacheHitPercent(inputTokens, cacheReadTokens, cacheWriteTokens),
    },
    dailyBuckets,
    maxDailyTokens,
    byModel,
    byScene,
    topSessions,
    engineTotals,
  };
}
