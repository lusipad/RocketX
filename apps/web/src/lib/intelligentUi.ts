/**
 * Strict DP1 pure module: RocketX Intelligent UI (Tier 1 declarative composable
 * UI tree + Tier 2 sandboxed inline HTML/JS widget extraction & hardening +
 * Rocket.Chat `rcx-ui` attachment codec with graceful Markdown fallback).
 *
 * ZERO runtime imports from stores/, agent/, kernel/, lan/, platform/,
 * lib/client.ts, or direct Tauri runtime APIs.
 */

import { containsAnySecret } from './botLookAround';

export const INTELLIGENT_UI_ATTACHMENT_TYPE = 'rcx-ui';
export const MAX_INTELLIGENT_UI_SPECS_PER_MESSAGE = 4;
export const MAX_INTELLIGENT_WIDGETS_PER_MESSAGE = 2;

const MAX_UI_FENCE_CHARS = 65_536;
const MAX_WIDGET_HTML_CHARS = 80_000;
const MAX_TREE_DEPTH = 6;
const MAX_TOTAL_NODES = 120;
const MAX_TABLE_ROWS = 80;
const MAX_TABLE_COLS = 10;
const MAX_CHART_POINTS = 24;
const MAX_CHECKLIST_ITEMS = 30;
const MAX_WORK_LIST_ITEMS = 30;
const MAX_TIMELINE_ITEMS = 24;
const MAX_TABS = 8;
const MAX_ACTION_BUTTONS = 8;

const NON_WHITESPACE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g;

export type IntelligentUiTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
export type IntelligentUiSurface = 'butler' | 'room';

export type IntelligentUiActionKind =
  | 'send_reply'
  | 'open_work_card'
  | 'dispatch_work_card'
  | 'create_work_card';

export interface IntelligentUiAction {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  kind: IntelligentUiActionKind;
  replyText?: string;
  todoId?: string;
  agentId?: string;
  instruction?: string;
  title?: string;
  goal?: string;
}

export interface IntelligentUiStatNode {
  type: 'stat';
  label: string;
  value: string;
  delta?: string;
  tone?: IntelligentUiTone;
}

export interface IntelligentUiProgressNode {
  type: 'progress';
  label: string;
  value: number;
  detail?: string;
  tone?: IntelligentUiTone;
}

export interface IntelligentUiBadgeNode {
  type: 'badge';
  label: string;
  tone?: IntelligentUiTone;
}

export interface IntelligentUiCalloutNode {
  type: 'callout';
  title?: string;
  body: string;
  tone?: IntelligentUiTone;
}

export interface IntelligentUiTextNode {
  type: 'text';
  content: string;
  muted?: boolean;
}

export interface IntelligentUiTableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
}

export interface IntelligentUiTableNode {
  type: 'table';
  title?: string;
  columns: IntelligentUiTableColumn[];
  rows: Array<Record<string, string | number>>;
  searchable?: boolean;
  sortable?: boolean;
}

export interface IntelligentUiChartPoint {
  label: string;
  value: number;
  hint?: string;
  tone?: IntelligentUiTone;
}

export interface IntelligentUiChartNode {
  type: 'chart';
  chartType: 'bar' | 'horizontal_bar' | 'sparkline';
  title?: string;
  unit?: string;
  series: IntelligentUiChartPoint[];
}

export interface IntelligentUiTimelineItem {
  title: string;
  time?: string;
  detail?: string;
  status?: 'done' | 'active' | 'blocked' | 'pending';
}

export interface IntelligentUiTimelineNode {
  type: 'timeline';
  title?: string;
  items: IntelligentUiTimelineItem[];
}

export interface IntelligentUiChecklistItem {
  id: string;
  label: string;
  detail?: string;
  checked?: boolean;
  badge?: string;
  todoId?: string;
  suggestedAgentId?: string;
  instruction?: string;
}

export interface IntelligentUiChecklistNode {
  type: 'checklist';
  id: string;
  title?: string;
  items: IntelligentUiChecklistItem[];
  batchActionLabel?: string;
  batchActionKind?: 'dispatch_work_cards' | 'create_and_dispatch' | 'send_reply';
}

export interface IntelligentUiWorkListItem {
  todoId: string;
  title: string;
  stage?: string;
  assigneeName?: string;
  summary?: string;
  tone?: IntelligentUiTone;
  canDispatch?: boolean;
  suggestedAgentId?: string;
}

export interface IntelligentUiWorkListNode {
  type: 'work_list';
  title?: string;
  items: IntelligentUiWorkListItem[];
}

export interface IntelligentUiActionsNode {
  type: 'actions';
  buttons: IntelligentUiAction[];
}

export interface IntelligentUiStackNode {
  type: 'stack';
  direction?: 'vertical' | 'horizontal';
  children: IntelligentUiNode[];
}

export interface IntelligentUiGridNode {
  type: 'grid';
  columns?: 2 | 3 | 4;
  children: IntelligentUiNode[];
}

export interface IntelligentUiTabPanel {
  id: string;
  label: string;
  badge?: string;
  children: IntelligentUiNode[];
}

export interface IntelligentUiTabsNode {
  type: 'tabs';
  tabs: IntelligentUiTabPanel[];
}

export interface IntelligentUiAccordionNode {
  type: 'accordion';
  title: string;
  defaultOpen?: boolean;
  children: IntelligentUiNode[];
}

export type IntelligentUiNode =
  | IntelligentUiStatNode
  | IntelligentUiProgressNode
  | IntelligentUiBadgeNode
  | IntelligentUiCalloutNode
  | IntelligentUiTextNode
  | IntelligentUiTableNode
  | IntelligentUiChartNode
  | IntelligentUiTimelineNode
  | IntelligentUiChecklistNode
  | IntelligentUiWorkListNode
  | IntelligentUiActionsNode
  | IntelligentUiStackNode
  | IntelligentUiGridNode
  | IntelligentUiTabsNode
  | IntelligentUiAccordionNode;

export interface IntelligentUiSpec {
  id: string;
  title: string;
  subtitle?: string;
  nodes: IntelligentUiNode[];
}

export interface IntelligentWidgetSpec {
  id: string;
  title: string;
  html: string;
  initialHeight?: number;
}

export interface ExtractedIntelligentUiResult {
  proseText: string;
  uiSpecs: IntelligentUiSpec[];
  widgets: IntelligentWidgetSpec[];
  rejectedSecretCount: number;
}

export interface IntelligentUiAttachmentPayload {
  type: typeof INTELLIGENT_UI_ATTACHMENT_TYPE;
  color: string;
  title?: string;
  text: string;
  ui: IntelligentUiSpec;
}

function cleanLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanMultiline(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_RE, '')
    .trim()
    .slice(0, maxLen);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readTone(value: unknown): IntelligentUiTone | undefined {
  if (
    value === 'neutral'
    || value === 'primary'
    || value === 'success'
    || value === 'warning'
    || value === 'danger'
  ) {
    return value;
  }
  return undefined;
}

function objectContainsSecret(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (typeof value === 'string') return containsAnySecret(value);
  if (Array.isArray(value)) return value.some((item) => objectContainsSecret(item, depth + 1));
  if (isPlainRecord(value)) {
    return Object.values(value).some((item) => objectContainsSecret(item, depth + 1));
  }
  return false;
}

function parseAction(raw: unknown, fallbackIndex: number): IntelligentUiAction | null {
  if (!isPlainRecord(raw)) return null;
  const label = cleanLine(raw.label, 64);
  const kind = raw.kind;
  if (
    !label
    || (kind !== 'send_reply'
      && kind !== 'open_work_card'
      && kind !== 'dispatch_work_card'
      && kind !== 'create_work_card')
  ) {
    return null;
  }
  const variant =
    raw.variant === 'primary'
    || raw.variant === 'secondary'
    || raw.variant === 'ghost'
    || raw.variant === 'danger'
      ? raw.variant
      : undefined;
  return {
    id: cleanLine(raw.id, 64) || `act-${fallbackIndex + 1}`,
    label,
    ...(variant ? { variant } : {}),
    kind,
    ...(cleanMultiline(raw.replyText, 800) ? { replyText: cleanMultiline(raw.replyText, 800) } : {}),
    ...(cleanLine(raw.todoId, 128) ? { todoId: cleanLine(raw.todoId, 128) } : {}),
    ...(cleanLine(raw.agentId, 128) ? { agentId: cleanLine(raw.agentId, 128) } : {}),
    ...(cleanMultiline(raw.instruction, 1000) ? { instruction: cleanMultiline(raw.instruction, 1000) } : {}),
    ...(cleanLine(raw.title, 160) ? { title: cleanLine(raw.title, 160) } : {}),
    ...(cleanMultiline(raw.goal, 600) ? { goal: cleanMultiline(raw.goal, 600) } : {}),
  };
}

function parseNode(
  raw: unknown,
  depth: number,
  budget: { remaining: number },
): IntelligentUiNode | null {
  if (depth > MAX_TREE_DEPTH || budget.remaining <= 0 || !isPlainRecord(raw)) return null;
  const type = raw.type;
  if (typeof type !== 'string') return null;
  budget.remaining -= 1;

  switch (type) {
    case 'stat': {
      const label = cleanLine(raw.label, 80);
      const value = typeof raw.value === 'number' ? String(raw.value) : cleanLine(raw.value, 64);
      if (!label || !value) return null;
      const delta = cleanLine(raw.delta, 48);
      const tone = readTone(raw.tone);
      return { type: 'stat', label, value, ...(delta ? { delta } : {}), ...(tone ? { tone } : {}) };
    }
    case 'progress': {
      const label = cleanLine(raw.label, 120);
      const num = typeof raw.value === 'number' && Number.isFinite(raw.value) ? raw.value : NaN;
      if (!label || Number.isNaN(num)) return null;
      const clamped = Math.max(0, Math.min(100, Math.round(num)));
      const detail = cleanLine(raw.detail, 140);
      const tone = readTone(raw.tone);
      return { type: 'progress', label, value: clamped, ...(detail ? { detail } : {}), ...(tone ? { tone } : {}) };
    }
    case 'badge': {
      const label = cleanLine(raw.label, 48);
      if (!label) return null;
      const tone = readTone(raw.tone);
      return { type: 'badge', label, ...(tone ? { tone } : {}) };
    }
    case 'callout': {
      const body = cleanMultiline(raw.body, 600);
      if (!body) return null;
      const title = cleanLine(raw.title, 120);
      const tone = readTone(raw.tone);
      return { type: 'callout', ...(title ? { title } : {}), body, ...(tone ? { tone } : {}) };
    }
    case 'text': {
      const content = cleanMultiline(raw.content, 1000);
      if (!content) return null;
      return { type: 'text', content, ...(raw.muted === true ? { muted: true } : {}) };
    }
    case 'table': {
      if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
      const columns: IntelligentUiTableColumn[] = [];
      for (const col of raw.columns.slice(0, MAX_TABLE_COLS)) {
        if (!isPlainRecord(col)) continue;
        const key = cleanLine(col.key, 48);
        const label = cleanLine(col.label, 64);
        if (!key || !label) continue;
        const align = col.align === 'right' || col.align === 'center' ? col.align : 'left';
        columns.push({ key, label, align });
      }
      if (columns.length === 0) return null;
      const rows: Array<Record<string, string | number>> = [];
      for (const row of raw.rows.slice(0, MAX_TABLE_ROWS)) {
        if (!isPlainRecord(row)) continue;
        const cleanRow: Record<string, string | number> = {};
        for (const col of columns) {
          const val = row[col.key];
          if (typeof val === 'number' && Number.isFinite(val)) {
            cleanRow[col.key] = val;
          } else if (typeof val === 'string') {
            cleanRow[col.key] = cleanLine(val, 200);
          } else if (val !== null && val !== undefined) {
            cleanRow[col.key] = cleanLine(String(val), 200);
          } else {
            cleanRow[col.key] = '';
          }
        }
        rows.push(cleanRow);
      }
      const title = cleanLine(raw.title, 120);
      return {
        type: 'table',
        ...(title ? { title } : {}),
        columns,
        rows,
        searchable: raw.searchable !== false && rows.length >= 4,
        sortable: raw.sortable !== false,
      };
    }
    case 'chart': {
      if (!Array.isArray(raw.series)) return null;
      const chartType =
        raw.chartType === 'horizontal_bar' || raw.chartType === 'sparkline'
          ? raw.chartType
          : 'bar';
      const series: IntelligentUiChartPoint[] = [];
      for (const pt of raw.series.slice(0, MAX_CHART_POINTS)) {
        if (!isPlainRecord(pt)) continue;
        const label = cleanLine(pt.label, 64);
        const val = typeof pt.value === 'number' && Number.isFinite(pt.value) ? pt.value : NaN;
        if (!label || Number.isNaN(val)) continue;
        const hint = cleanLine(pt.hint, 120);
        const tone = readTone(pt.tone);
        series.push({ label, value: val, ...(hint ? { hint } : {}), ...(tone ? { tone } : {}) });
      }
      if (series.length === 0) return null;
      const title = cleanLine(raw.title, 120);
      const unit = cleanLine(raw.unit, 24);
      return {
        type: 'chart',
        chartType,
        ...(title ? { title } : {}),
        ...(unit ? { unit } : {}),
        series,
      };
    }
    case 'timeline': {
      if (!Array.isArray(raw.items)) return null;
      const items: IntelligentUiTimelineItem[] = [];
      for (const item of raw.items.slice(0, MAX_TIMELINE_ITEMS)) {
        if (!isPlainRecord(item)) continue;
        const title = cleanLine(item.title, 140);
        if (!title) continue;
        const time = cleanLine(item.time, 48);
        const detail = cleanLine(item.detail, 240);
        const status =
          item.status === 'done'
          || item.status === 'active'
          || item.status === 'blocked'
          || item.status === 'pending'
            ? item.status
            : undefined;
        items.push({ title, ...(time ? { time } : {}), ...(detail ? { detail } : {}), ...(status ? { status } : {}) });
      }
      if (items.length === 0) return null;
      const title = cleanLine(raw.title, 120);
      return { type: 'timeline', ...(title ? { title } : {}), items };
    }
    case 'checklist': {
      if (!Array.isArray(raw.items)) return null;
      const items: IntelligentUiChecklistItem[] = [];
      raw.items.slice(0, MAX_CHECKLIST_ITEMS).forEach((item, idx) => {
        if (!isPlainRecord(item)) return;
        const label = cleanLine(item.label, 160);
        if (!label) return;
        const detail = cleanLine(item.detail, 260);
        const badge = cleanLine(item.badge, 48);
        const todoId = cleanLine(item.todoId, 128);
        const suggestedAgentId = cleanLine(item.suggestedAgentId, 128);
        const instruction = cleanMultiline(item.instruction, 800);
        items.push({
          id: cleanLine(item.id, 64) || `chk-${idx + 1}`,
          label,
          ...(detail ? { detail } : {}),
          ...(item.checked === true ? { checked: true } : {}),
          ...(badge ? { badge } : {}),
          ...(todoId ? { todoId } : {}),
          ...(suggestedAgentId ? { suggestedAgentId } : {}),
          ...(instruction ? { instruction } : {}),
        });
      });
      if (items.length === 0) return null;
      const title = cleanLine(raw.title, 120);
      const batchActionLabel = cleanLine(raw.batchActionLabel, 64);
      const batchActionKind =
        raw.batchActionKind === 'dispatch_work_cards'
        || raw.batchActionKind === 'create_and_dispatch'
        || raw.batchActionKind === 'send_reply'
          ? raw.batchActionKind
          : undefined;
      return {
        type: 'checklist',
        id: cleanLine(raw.id, 64) || 'checklist',
        ...(title ? { title } : {}),
        items,
        ...(batchActionLabel ? { batchActionLabel } : {}),
        ...(batchActionKind ? { batchActionKind } : {}),
      };
    }
    case 'work_list': {
      if (!Array.isArray(raw.items)) return null;
      const items: IntelligentUiWorkListItem[] = [];
      for (const item of raw.items.slice(0, MAX_WORK_LIST_ITEMS)) {
        if (!isPlainRecord(item)) continue;
        const todoId = cleanLine(item.todoId, 128);
        const title = cleanLine(item.title, 160);
        if (!todoId || !title) continue;
        const stage = cleanLine(item.stage, 32);
        const assigneeName = cleanLine(item.assigneeName, 64);
        const summary = cleanLine(item.summary, 240);
        const tone = readTone(item.tone);
        const suggestedAgentId = cleanLine(item.suggestedAgentId, 128);
        items.push({
          todoId,
          title,
          ...(stage ? { stage } : {}),
          ...(assigneeName ? { assigneeName } : {}),
          ...(summary ? { summary } : {}),
          ...(tone ? { tone } : {}),
          ...(typeof item.canDispatch === 'boolean' ? { canDispatch: item.canDispatch } : {}),
          ...(suggestedAgentId ? { suggestedAgentId } : {}),
        });
      }
      if (items.length === 0) return null;
      const title = cleanLine(raw.title, 120);
      return { type: 'work_list', ...(title ? { title } : {}), items };
    }
    case 'actions': {
      if (!Array.isArray(raw.buttons)) return null;
      const buttons = raw.buttons
        .slice(0, MAX_ACTION_BUTTONS)
        .map((btn, i) => parseAction(btn, i))
        .filter((btn): btn is IntelligentUiAction => btn !== null);
      if (buttons.length === 0) return null;
      return { type: 'actions', buttons };
    }
    case 'stack': {
      if (!Array.isArray(raw.children)) return null;
      const children = raw.children
        .map((child) => parseNode(child, depth + 1, budget))
        .filter((child): child is IntelligentUiNode => child !== null);
      if (children.length === 0) return null;
      return {
        type: 'stack',
        direction: raw.direction === 'horizontal' ? 'horizontal' : 'vertical',
        children,
      };
    }
    case 'grid': {
      if (!Array.isArray(raw.children)) return null;
      const children = raw.children
        .map((child) => parseNode(child, depth + 1, budget))
        .filter((child): child is IntelligentUiNode => child !== null);
      if (children.length === 0) return null;
      const columns: 2 | 3 | 4 = raw.columns === 4 ? 4 : raw.columns === 3 ? 3 : 2;
      return { type: 'grid', columns, children };
    }
    case 'tabs': {
      if (!Array.isArray(raw.tabs)) return null;
      const tabs: IntelligentUiTabPanel[] = [];
      raw.tabs.slice(0, MAX_TABS).forEach((tab, idx) => {
        if (!isPlainRecord(tab) || !Array.isArray(tab.children)) return;
        const label = cleanLine(tab.label, 48);
        if (!label) return;
        const children = tab.children
          .map((child) => parseNode(child, depth + 1, budget))
          .filter((child): child is IntelligentUiNode => child !== null);
        if (children.length === 0) return;
        const badge = cleanLine(tab.badge, 24);
        tabs.push({
          id: cleanLine(tab.id, 48) || `tab-${idx + 1}`,
          label,
          ...(badge ? { badge } : {}),
          children,
        });
      });
      if (tabs.length === 0) return null;
      return { type: 'tabs', tabs };
    }
    case 'accordion': {
      if (!Array.isArray(raw.children)) return null;
      const title = cleanLine(raw.title, 120);
      if (!title) return null;
      const children = raw.children
        .map((child) => parseNode(child, depth + 1, budget))
        .filter((child): child is IntelligentUiNode => child !== null);
      if (children.length === 0) return null;
      return {
        type: 'accordion',
        title,
        ...(raw.defaultOpen === true ? { defaultOpen: true } : {}),
        children,
      };
    }
    default:
      return null;
  }
}

export function parseIntelligentUiSpec(
  raw: unknown,
  fallbackIndex = 0,
): { ok: true; spec: IntelligentUiSpec } | { ok: false; secretRejected: boolean } {
  if (!isPlainRecord(raw)) return { ok: false, secretRejected: false };
  if (objectContainsSecret(raw)) return { ok: false, secretRejected: true };
  if (!Array.isArray(raw.nodes)) return { ok: false, secretRejected: false };
  const budget = { remaining: MAX_TOTAL_NODES };
  const nodes = raw.nodes
    .map((node) => parseNode(node, 0, budget))
    .filter((node): node is IntelligentUiNode => node !== null);
  if (nodes.length === 0) return { ok: false, secretRejected: false };

  const title = cleanLine(raw.title, 160) || '交互视图';
  const subtitle = cleanLine(raw.subtitle, 220);
  const id = cleanLine(raw.id, 80) || `ui-${fallbackIndex + 1}`;
  return {
    ok: true,
    spec: {
      id,
      title,
      ...(subtitle ? { subtitle } : {}),
      nodes,
    },
  };
}

function parseWidgetTitle(html: string, infoTitle: string, fallbackIndex: number): string {
  if (infoTitle) return infoTitle;
  const titleMatch = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html);
  const fromTag = titleMatch ? cleanLine(titleMatch[1], 100) : '';
  if (fromTag) return fromTag;
  const headingMatch = /<h[1-3][^>]*>([^<]{1,100})<\/h[1-3]>/i.exec(html);
  const fromHeading = headingMatch ? cleanLine(headingMatch[1], 100) : '';
  return fromHeading || `交互画布 ${fallbackIndex + 1}`;
}

/**
 * Extracts closed ```rocketx-ui JSON fences and ```rocketx-widget HTML fences
 * from assistant prose. Unclosed fences during streaming remain untouched.
 */
export function extractIntelligentUiFromMessage(
  text: string,
  options?: { allowWidgets?: boolean },
): ExtractedIntelligentUiResult {
  const allowWidgets = options?.allowWidgets !== false;
  if (!text || !text.includes('```')) {
    return { proseText: text, uiSpecs: [], widgets: [], rejectedSecretCount: 0 };
  }

  const lines = text.split('\n');
  const proseLines: string[] = [];
  const uiSpecs: IntelligentUiSpec[] = [];
  const widgets: IntelligentWidgetSpec[] = [];
  let rejectedSecretCount = 0;

  let activeFence: {
    kind: 'rocketx-ui' | 'rocketx-widget';
    fenceLen: number;
    infoTitle: string;
    rawLines: string[];
    bodyLines: string[];
  } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (activeFence) {
      const closeMatch = /^\s*(`{3,})\s*$/.exec(line);
      if (closeMatch && closeMatch[1].length >= activeFence.fenceLen) {
        const fence = activeFence;
        activeFence = null;
        const body = fence.bodyLines.join('\n').trim();
        if (fence.kind === 'rocketx-ui') {
          if (body.length <= MAX_UI_FENCE_CHARS && uiSpecs.length < MAX_INTELLIGENT_UI_SPECS_PER_MESSAGE) {
            try {
              const parsed = JSON.parse(body) as unknown;
              const outcome = parseIntelligentUiSpec(parsed, uiSpecs.length);
              if (outcome.ok) {
                uiSpecs.push(outcome.spec);
                continue;
              }
              if (outcome.secretRejected) {
                rejectedSecretCount += 1;
                continue;
              }
            } catch {
              // Fall through to keep invalid JSON fence in prose
            }
          }
          proseLines.push(...fence.rawLines, line);
        } else {
          // rocketx-widget
          if (containsAnySecret(body)) {
            rejectedSecretCount += 1;
            continue;
          }
          if (allowWidgets && body.length > 0 && body.length <= MAX_WIDGET_HTML_CHARS && widgets.length < MAX_INTELLIGENT_WIDGETS_PER_MESSAGE) {
            widgets.push({
              id: `widget-${widgets.length + 1}`,
              title: parseWidgetTitle(body, fence.infoTitle, widgets.length),
              html: body,
            });
            continue;
          }
          if (!allowWidgets) {
            // Strip widget fences completely on disallowed surfaces (e.g. multi-user group rooms)
            continue;
          }
          proseLines.push(...fence.rawLines, line);
        }
      } else {
        activeFence.rawLines.push(line);
        activeFence.bodyLines.push(line);
      }
      continue;
    }

    const openMatch = /^\s*(`{3,})\s*(rocketx-ui|rocketx-widget)(?:\s+(.*))?\s*$/i.exec(line);
    if (openMatch) {
      activeFence = {
        kind: openMatch[2].toLowerCase() as 'rocketx-ui' | 'rocketx-widget',
        fenceLen: openMatch[1].length,
        infoTitle: cleanLine(openMatch[3] ?? '', 100),
        rawLines: [line],
        bodyLines: [],
      };
      continue;
    }

    proseLines.push(line);
  }

  if (activeFence) {
    proseLines.push(...activeFence.rawLines);
  }

  return {
    proseText: proseLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    uiSpecs,
    widgets,
    rejectedSecretCount,
  };
}

function summarizeNodes(nodes: readonly IntelligentUiNode[], out: string[], depth = 0): void {
  for (const node of nodes) {
    if (out.length >= 24) return;
    switch (node.type) {
      case 'stat':
        out.push(`• ${node.label}：${node.value}${node.delta ? ` (${node.delta})` : ''}`);
        break;
      case 'progress':
        out.push(`• ${node.label}：${node.value}%${node.detail ? ` — ${node.detail}` : ''}`);
        break;
      case 'callout':
        out.push(`${node.title ? `**${node.title}**：` : ''}${node.body}`);
        break;
      case 'text':
        out.push(node.content);
        break;
      case 'work_list':
        if (node.title) out.push(`**${node.title}**`);
        for (const item of node.items.slice(0, 8)) {
          out.push(
            `• ${item.title}${item.stage ? ` [${item.stage}]` : ''}${item.assigneeName ? ` · ${item.assigneeName}` : ''}${item.summary ? ` — ${item.summary}` : ''}`,
          );
        }
        break;
      case 'checklist':
        if (node.title) out.push(`**${node.title}**`);
        for (const item of node.items.slice(0, 8)) {
          out.push(`${item.checked ? '[x]' : '[ ]'} ${item.label}${item.detail ? ` — ${item.detail}` : ''}`);
        }
        break;
      case 'table':
        if (node.title) out.push(`**${node.title}**`);
        for (const row of node.rows.slice(0, 6)) {
          const cells = node.columns.slice(0, 4).map((col) => `${col.label}: ${row[col.key] ?? ''}`);
          out.push(`• ${cells.join(' | ')}`);
        }
        break;
      case 'chart':
        if (node.title) out.push(`**${node.title}**`);
        out.push(
          node.series
            .slice(0, 8)
            .map((pt) => `${pt.label}: ${pt.value}${node.unit ?? ''}`)
            .join(' · '),
        );
        break;
      case 'timeline':
        if (node.title) out.push(`**${node.title}**`);
        for (const item of node.items.slice(0, 6)) {
          out.push(`• ${item.time ? `${item.time} ` : ''}${item.title}${item.detail ? ` — ${item.detail}` : ''}`);
        }
        break;
      case 'actions':
        out.push(`可执行操作：${node.buttons.map((b) => `「${b.label}」`).join(' / ')}`);
        break;
      case 'stack':
      case 'grid':
      case 'accordion':
        if (depth < 4) summarizeNodes(node.children, out, depth + 1);
        break;
      case 'tabs':
        for (const tab of node.tabs.slice(0, 4)) {
          out.push(`**${tab.label}**`);
          if (depth < 4) summarizeNodes(tab.children, out, depth + 1);
        }
        break;
      case 'badge':
        break;
    }
  }
}

/**
 * Generates clean, human-readable Markdown summary for stock Rocket.Chat clients
 * so non-RocketX users NEVER see raw JSON or HTML.
 */
export function renderIntelligentUiFallbackText(spec: IntelligentUiSpec): string {
  const lines: string[] = [];
  if (spec.subtitle) lines.push(spec.subtitle);
  summarizeNodes(spec.nodes, lines);
  return lines.join('\n').trim() || spec.title;
}

export function intelligentUiAttachment(spec: IntelligentUiSpec): IntelligentUiAttachmentPayload {
  return {
    type: INTELLIGENT_UI_ATTACHMENT_TYPE,
    color: '#3370ff',
    title: spec.title,
    text: renderIntelligentUiFallbackText(spec),
    ui: spec,
  };
}

export function intelligentUiFromAttachments(
  attachments: ReadonlyArray<{ type?: string; ui?: unknown }> | undefined,
): IntelligentUiSpec[] {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];
  const specs: IntelligentUiSpec[] = [];
  for (const att of attachments) {
    if (!att || att.type !== INTELLIGENT_UI_ATTACHMENT_TYPE) continue;
    const parsed = parseIntelligentUiSpec(att.ui, specs.length);
    if (parsed.ok) {
      specs.push(parsed.spec);
      if (specs.length >= MAX_INTELLIGENT_UI_SPECS_PER_MESSAGE) break;
    }
  }
  return specs;
}

/**
 * Builds a hardened, theme-aware, auto-resizing HTML document for Tier 2
 * inline sandboxed widgets (`iframe sandbox="allow-scripts"`).
 * Strict CSP blocks all external network requests (`connect-src 'none'`).
 */
export function buildSandboxedWidgetHtml(input: {
  html: string;
  token: string;
  dark: boolean;
}): string {
  const { html, token, dark } = input;
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "form-action 'none'",
  ].join('; ');

  const safeToken = JSON.stringify(token);
  const themeCss = dark
    ? `:root { color-scheme: dark; --rx-bg: #0f172a; --rx-surface: #1e293b; --rx-surface-soft: #162033; --rx-ink: #f1f5f9; --rx-ink-muted: #94a3b8; --rx-border: rgba(148,163,184,0.22); --rx-primary: #3b82f6; --rx-success: #22c55e; --rx-warning: #f59e0b; --rx-danger: #ef4444; }`
    : `:root { color-scheme: light; --rx-bg: #ffffff; --rx-surface: #f8fafc; --rx-surface-soft: #f1f5f9; --rx-ink: #0f172a; --rx-ink-muted: #64748b; --rx-border: rgba(15,23,42,0.12); --rx-primary: #2563eb; --rx-success: #16a34a; --rx-warning: #d97706; --rx-danger: #dc2626; }`;

  const headInject = [
    `<meta charset="utf-8" />`,
    `<meta http-equiv="Content-Security-Policy" content="${csp}" />`,
    `<style>${themeCss}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--rx-bg); color: var(--rx-ink); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.5; }
body { padding: 12px; overflow-x: auto; }
button { font: inherit; cursor: pointer; }
input, select, textarea { font: inherit; color: var(--rx-ink); background: var(--rx-surface); border: 1px solid var(--rx-border); border-radius: 6px; padding: 4px 8px; }
</style>`,
    `<script>
(function(){
  var TOKEN = ${safeToken};
  function post(type, payload) {
    try { window.parent.postMessage(Object.assign({ type: type, token: TOKEN }, payload || {}), '*'); } catch (e) {}
  }
  window.rocketx = {
    emitAction: function(label, payload) {
      post('rcx-widget:action', { kind: 'send_reply', label: String(label || ''), replyText: typeof payload === 'string' ? payload : (label ? String(label) : '') + (payload ? '\\n' + JSON.stringify(payload) : '') });
    },
    sendReply: function(text) {
      post('rcx-widget:action', { kind: 'send_reply', replyText: String(text || '') });
    },
    openWorkCard: function(todoId) {
      post('rcx-widget:action', { kind: 'open_work_card', todoId: String(todoId || '') });
    },
    dispatchWorkCard: function(todoId, agentId, instruction) {
      post('rcx-widget:action', { kind: 'dispatch_work_card', todoId: String(todoId || ''), agentId: agentId ? String(agentId) : undefined, instruction: instruction ? String(instruction) : undefined });
    }
  };
  function reportHeight() {
    var h = Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0);
    if (h > 0) post('rcx-widget:resize', { height: h });
  }
  window.addEventListener('load', function(){
    reportHeight();
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      new ResizeObserver(reportHeight).observe(document.body);
    }
    setTimeout(reportHeight, 120);
  });
})();
</script>`,
  ].join('\n');

  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (head) => `${head}\n${headInject}`);
  }
  if (/<html(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (tag) => `${tag}<head>${headInject}</head>`);
  }
  return `<!doctype html><html><head>${headInject}</head><body>${html}</body></html>`;
}
