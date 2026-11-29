export type PaneKind = 'conversation' | 'terminal' | 'diff' | 'workcard';

export type SplitDirection = 'horizontal' | 'vertical';

export interface PaneTab {
  id: string;
  kind: PaneKind;
  title: string;
  closable?: boolean;
}

export interface SplitLeafNode {
  type: 'leaf';
  id: string;
  tabs: PaneTab[];
  activeTabId: string;
}

export interface SplitBranchNode {
  type: 'branch';
  id: string;
  direction: SplitDirection;
  ratio: number;
  first: SplitNode;
  second: SplitNode;
}

export type SplitNode = SplitLeafNode | SplitBranchNode;

export const MIN_SPLIT_RATIO = 0.25;
export const MAX_SPLIT_RATIO = 0.75;
export const DEFAULT_SPLIT_RATIO = 0.56;

export const DEFAULT_PRIMARY_LEAF_ID = 'leaf-primary';
export const DEFAULT_CONVERSATION_TAB_ID = 'tab-conversation';

export const PANE_KINDS: readonly PaneKind[] = [
  'conversation',
  'terminal',
  'diff',
  'workcard',
];

const MAX_NORMALIZE_DEPTH = 16;

const DEFAULT_TITLES: Record<PaneKind, string> = {
  conversation: '对话',
  terminal: '终端',
  diff: '变更对比',
  workcard: '工作卡片',
};

export function isPaneKind(value: unknown): value is PaneKind {
  return (
    value === 'conversation' ||
    value === 'terminal' ||
    value === 'diff' ||
    value === 'workcard'
  );
}

export function isSplitDirection(value: unknown): value is SplitDirection {
  return value === 'horizontal' || value === 'vertical';
}

export function getDefaultPaneTitle(kind: PaneKind): string {
  return DEFAULT_TITLES[kind];
}

function sanitizeTab(tab: PaneTab): PaneTab {
  const trimmedTitle = typeof tab.title === 'string' ? tab.title.trim() : '';
  const id = typeof tab.id === 'string' && tab.id.trim()
    ? tab.id.trim()
    : `tab-${tab.kind}`;
  return {
    id,
    kind: tab.kind,
    title: trimmedTitle || getDefaultPaneTitle(tab.kind),
    closable: tab.closable ?? (tab.kind !== 'conversation'),
  };
}

function defaultConversationTab(): PaneTab {
  return {
    id: DEFAULT_CONVERSATION_TAB_ID,
    kind: 'conversation',
    title: DEFAULT_TITLES.conversation,
    closable: false,
  };
}

export function clampSplitRatio(ratio: number): number {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) {
    return DEFAULT_SPLIT_RATIO;
  }
  if (ratio < MIN_SPLIT_RATIO) return MIN_SPLIT_RATIO;
  if (ratio > MAX_SPLIT_RATIO) return MAX_SPLIT_RATIO;
  return ratio;
}

export function createInitialSplitTree(primaryTab?: PaneTab): SplitNode {
  const tab = primaryTab ? sanitizeTab(primaryTab) : defaultConversationTab();
  return {
    type: 'leaf',
    id: DEFAULT_PRIMARY_LEAF_ID,
    tabs: [tab],
    activeTabId: tab.id,
  };
}

export function findLeafByPaneKind(
  root: SplitNode,
  kind: PaneKind,
): SplitLeafNode | null {
  if (root.type === 'leaf') {
    return root.tabs.some((tab) => tab.kind === kind) ? root : null;
  }
  return (
    findLeafByPaneKind(root.first, kind) ??
    findLeafByPaneKind(root.second, kind)
  );
}

export function findLeafById(
  root: SplitNode,
  leafId: string,
): SplitLeafNode | null {
  if (root.type === 'leaf') {
    return root.id === leafId ? root : null;
  }
  return findLeafById(root.first, leafId) ?? findLeafById(root.second, leafId);
}

export function findLeafByTabId(
  root: SplitNode,
  tabId: string,
): SplitLeafNode | null {
  if (root.type === 'leaf') {
    return root.tabs.some((tab) => tab.id === tabId) ? root : null;
  }
  return (
    findLeafByTabId(root.first, tabId) ??
    findLeafByTabId(root.second, tabId)
  );
}

export function findFirstBranch(root: SplitNode): SplitBranchNode | null {
  return root.type === 'branch' ? root : null;
}

export function findSecondaryLeaf(root: SplitNode): SplitLeafNode | null {
  if (root.type === 'leaf') return null;
  const secondLeaf = findFirstLeaf(root.second);
  if (secondLeaf && !secondLeaf.tabs.some((tab) => tab.kind === 'conversation')) {
    return secondLeaf;
  }
  const firstLeaf = findFirstLeaf(root.first);
  if (firstLeaf && !firstLeaf.tabs.some((tab) => tab.kind === 'conversation')) {
    return firstLeaf;
  }
  return secondLeaf;
}

function findFirstLeaf(node: SplitNode): SplitLeafNode {
  if (node.type === 'leaf') return node;
  return findFirstLeaf(node.first);
}

export function collectAllPaneTabs(root: SplitNode): PaneTab[] {
  if (root.type === 'leaf') {
    return root.tabs.map((tab) => ({ ...tab }));
  }
  return [
    ...collectAllPaneTabs(root.first),
    ...collectAllPaneTabs(root.second),
  ];
}

function collectNodeIds(node: SplitNode, out: Set<string>): void {
  out.add(node.id);
  if (node.type === 'branch') {
    collectNodeIds(node.first, out);
    collectNodeIds(node.second, out);
  }
}

function allocateUniqueId(base: string, existing: Set<string>): string {
  if (!existing.has(base)) {
    existing.add(base);
    return base;
  }
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const candidate = `${base}-${suffix}`;
  existing.add(candidate);
  return candidate;
}

function focusExistingPaneKind(
  node: SplitNode,
  kind: PaneKind,
  updatedTitle?: string,
): SplitNode {
  if (node.type === 'leaf') {
    const existing = node.tabs.find((tab) => tab.kind === kind);
    if (!existing) return node;
    const trimmed = typeof updatedTitle === 'string' ? updatedTitle.trim() : '';
    const titleChanged = Boolean(trimmed) && trimmed !== existing.title;
    if (node.activeTabId === existing.id && !titleChanged) {
      return node;
    }
    const nextTabs = titleChanged
      ? node.tabs.map((tab) =>
          tab.id === existing.id ? { ...tab, title: trimmed } : tab,
        )
      : node.tabs;
    return {
      ...node,
      tabs: nextTabs,
      activeTabId: existing.id,
    };
  }
  const nextFirst = focusExistingPaneKind(node.first, kind, updatedTitle);
  const nextSecond = focusExistingPaneKind(node.second, kind, updatedTitle);
  if (nextFirst === node.first && nextSecond === node.second) {
    return node;
  }
  return {
    ...node,
    first: nextFirst,
    second: nextSecond,
  };
}

export function splitLeafWithTab(
  root: SplitNode,
  targetLeafId: string,
  direction: SplitDirection,
  newTab: PaneTab,
  ratio: number = DEFAULT_SPLIT_RATIO,
): SplitNode {
  const sanitized = sanitizeTab(newTab);

  // Deduplicate by pane kind: focus the existing tab instead of duplicating.
  if (findLeafByPaneKind(root, sanitized.kind)) {
    return focusExistingPaneKind(root, sanitized.kind, sanitized.title);
  }

  const existingIds = new Set<string>();
  collectNodeIds(root, existingIds);

  const clamped = clampSplitRatio(ratio);
  const safeDirection: SplitDirection = isSplitDirection(direction)
    ? direction
    : 'horizontal';

  const replaceLeaf = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id !== targetLeafId) return node;
      const newLeafId = allocateUniqueId(`leaf-${sanitized.kind}`, existingIds);
      const newBranchId = allocateUniqueId(
        `branch-${node.id}-${newLeafId}`,
        existingIds,
      );
      const secondLeaf: SplitLeafNode = {
        type: 'leaf',
        id: newLeafId,
        tabs: [sanitized],
        activeTabId: sanitized.id,
      };
      return {
        type: 'branch',
        id: newBranchId,
        direction: safeDirection,
        ratio: clamped,
        first: node,
        second: secondLeaf,
      };
    }
    const nextFirst = replaceLeaf(node.first);
    if (nextFirst !== node.first) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = replaceLeaf(node.second);
    if (nextSecond !== node.second) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  return replaceLeaf(root);
}

export function addTabToLeaf(
  root: SplitNode,
  targetLeafId: string,
  newTab: PaneTab,
): SplitNode {
  const sanitized = sanitizeTab(newTab);

  if (findLeafByPaneKind(root, sanitized.kind)) {
    return focusExistingPaneKind(root, sanitized.kind, sanitized.title);
  }

  const insertIntoLeaf = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id !== targetLeafId) return node;
      return {
        ...node,
        tabs: [...node.tabs, sanitized],
        activeTabId: sanitized.id,
      };
    }
    const nextFirst = insertIntoLeaf(node.first);
    if (nextFirst !== node.first) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = insertIntoLeaf(node.second);
    if (nextSecond !== node.second) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  return insertIntoLeaf(root);
}

export function closeTabInTree(root: SplitNode, tabId: string): SplitNode {
  const allTabs = collectAllPaneTabs(root);
  const target = allTabs.find((tab) => tab.id === tabId);
  if (!target) return root;

  if (target.kind === 'conversation') {
    const conversationCount = allTabs.filter(
      (tab) => tab.kind === 'conversation',
    ).length;
    if (conversationCount <= 1) {
      return root;
    }
  }

  const removeRecursive = (node: SplitNode): SplitNode | null => {
    if (node.type === 'leaf') {
      const idx = node.tabs.findIndex((tab) => tab.id === tabId);
      if (idx < 0) return node;
      const nextTabs = node.tabs.filter((tab) => tab.id !== tabId);
      if (nextTabs.length === 0) return null;
      const nextActive =
        node.activeTabId === tabId
          ? nextTabs[Math.min(idx, nextTabs.length - 1)].id
          : node.activeTabId;
      return {
        ...node,
        tabs: nextTabs,
        activeTabId: nextActive,
      };
    }

    const nextFirst = removeRecursive(node.first);
    const nextSecond = removeRecursive(node.second);

    if (nextFirst === null && nextSecond === null) {
      return null;
    }
    if (nextFirst === null) {
      return nextSecond;
    }
    if (nextSecond === null) {
      return nextFirst;
    }
    if (nextFirst === node.first && nextSecond === node.second) {
      return node;
    }
    return {
      ...node,
      first: nextFirst,
      second: nextSecond,
    };
  };

  return removeRecursive(root) ?? createInitialSplitTree();
}

export function setBranchRatio(
  root: SplitNode,
  branchId: string,
  ratio: number,
): SplitNode {
  const clamped = clampSplitRatio(ratio);

  const update = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') return node;
    if (node.id === branchId) {
      if (node.ratio === clamped) return node;
      return { ...node, ratio: clamped };
    }
    const nextFirst = update(node.first);
    if (nextFirst !== node.first) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = update(node.second);
    if (nextSecond !== node.second) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  return update(root);
}

export function setBranchDirection(
  root: SplitNode,
  branchId: string,
  direction: SplitDirection,
): SplitNode {
  if (!isSplitDirection(direction)) return root;

  const update = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') return node;
    if (node.id === branchId) {
      if (node.direction === direction) return node;
      return { ...node, direction };
    }
    const nextFirst = update(node.first);
    if (nextFirst !== node.first) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = update(node.second);
    if (nextSecond !== node.second) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  return update(root);
}

export function setLeafActiveTab(
  root: SplitNode,
  leafId: string,
  tabId: string,
): SplitNode {
  const update = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id !== leafId) return node;
      if (node.activeTabId === tabId) return node;
      if (!node.tabs.some((tab) => tab.id === tabId)) return node;
      return { ...node, activeTabId: tabId };
    }
    const nextFirst = update(node.first);
    if (nextFirst !== node.first) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = update(node.second);
    if (nextSecond !== node.second) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  return update(root);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeSplitTree(raw: unknown): SplitNode {
  const seenNodeIds = new Set<string>();
  const seenTabIds = new Set<string>();
  const seenKinds = new Set<PaneKind>();

  const normalizeNode = (input: unknown, depth: number): SplitNode | null => {
    if (depth > MAX_NORMALIZE_DEPTH || !isPlainObject(input)) {
      return null;
    }

    if (input.type === 'leaf') {
      if (!Array.isArray(input.tabs)) return null;
      const validTabs: PaneTab[] = [];
      for (const rawTab of input.tabs) {
        if (!isPlainObject(rawTab) || !isPaneKind(rawTab.kind)) continue;
        if (seenKinds.has(rawTab.kind)) continue;

        const rawId =
          typeof rawTab.id === 'string' && rawTab.id.trim()
            ? rawTab.id.trim()
            : `tab-${rawTab.kind}`;
        const tabId = allocateUniqueId(rawId, seenTabIds);
        const rawTitle =
          typeof rawTab.title === 'string' ? rawTab.title.trim() : '';
        const closable =
          typeof rawTab.closable === 'boolean'
            ? rawTab.closable
            : rawTab.kind !== 'conversation';

        seenKinds.add(rawTab.kind);
        validTabs.push({
          id: tabId,
          kind: rawTab.kind,
          title: rawTitle || getDefaultPaneTitle(rawTab.kind),
          closable,
        });
      }

      if (validTabs.length === 0) return null;

      const rawLeafId =
        typeof input.id === 'string' && input.id.trim()
          ? input.id.trim()
          : DEFAULT_PRIMARY_LEAF_ID;
      const leafId = allocateUniqueId(rawLeafId, seenNodeIds);
      const activeCandidate =
        typeof input.activeTabId === 'string' ? input.activeTabId.trim() : '';
      const activeTabId = validTabs.some((tab) => tab.id === activeCandidate)
        ? activeCandidate
        : validTabs[0].id;

      return {
        type: 'leaf',
        id: leafId,
        tabs: validTabs,
        activeTabId,
      };
    }

    if (input.type === 'branch') {
      const first = normalizeNode(input.first, depth + 1);
      const second = normalizeNode(input.second, depth + 1);
      if (!first && !second) return null;
      if (!first) return second;
      if (!second) return first;

      const rawBranchId =
        typeof input.id === 'string' && input.id.trim()
          ? input.id.trim()
          : `branch-${first.id}-${second.id}`;
      const branchId = allocateUniqueId(rawBranchId, seenNodeIds);
      const direction: SplitDirection = isSplitDirection(input.direction)
        ? input.direction
        : 'horizontal';
      const ratio = clampSplitRatio(
        typeof input.ratio === 'number' ? input.ratio : DEFAULT_SPLIT_RATIO,
      );

      return {
        type: 'branch',
        id: branchId,
        direction,
        ratio,
        first,
        second,
      };
    }

    return null;
  };

  const normalized = normalizeNode(raw, 0);
  if (!normalized) {
    return createInitialSplitTree();
  }

  // Guarantee a primary conversation pane always exists after deserialization.
  if (!findLeafByPaneKind(normalized, 'conversation')) {
    const primaryLeafId = allocateUniqueId(DEFAULT_PRIMARY_LEAF_ID, seenNodeIds);
    const primaryTabId = allocateUniqueId(DEFAULT_CONVERSATION_TAB_ID, seenTabIds);
    const branchId = allocateUniqueId(
      `branch-${primaryLeafId}-${normalized.id}`,
      seenNodeIds,
    );
    return {
      type: 'branch',
      id: branchId,
      direction: 'horizontal',
      ratio: DEFAULT_SPLIT_RATIO,
      first: {
        type: 'leaf',
        id: primaryLeafId,
        tabs: [
          {
            id: primaryTabId,
            kind: 'conversation',
            title: DEFAULT_TITLES.conversation,
            closable: false,
          },
        ],
        activeTabId: primaryTabId,
      },
      second: normalized,
    };
  }

  return normalized;
}
