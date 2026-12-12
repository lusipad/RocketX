import { isMemoryCurrent, isMemoryInWorkspace, validateMemoryNoSecrets, useButlerMemory, type ButlerMemoryCategory, type ButlerMemoryEntry } from '../stores/butlerMemory';
import { createWorkAccountGuard } from './workAccountGuard';

export interface RecalledMemoryContext {
  memories: ButlerMemoryEntry[];
  promptBlock: string;
}

export interface MemoryCandidate {
  category: ButlerMemoryCategory;
  title: string;
  content: string;
  tags: string[];
}

const MAX_RECALLED_ITEMS = 5;
const MAX_RECALLED_CHARS = 1500;

export function formatRecalledMemoriesBlock(memories: readonly ButlerMemoryEntry[]): string {
  const usable = memories
    .filter((m) => m.enabled && !m.supersededBy && (!m.expiresAt || m.expiresAt > Date.now()))
    .slice(0, MAX_RECALLED_ITEMS);
  if (usable.length === 0) return '';

  const lines: string[] = ['<recalled_memory>'];
  const end = '</recalled_memory>';
  let remaining = MAX_RECALLED_CHARS - lines[0].length - end.length - 1;
  for (const item of usable) {
    const line = `- [${item.category}] ${item.title}: ${item.content}`
      .replace(/\s+/g, ' ').replace(/<\/?recalled_memory>/gu, '').trim();
    remaining -= 1;
    if (line.length > remaining) {
      if (lines.length === 1) lines.push(line.slice(0, remaining - 1) + '…');
      break;
    }
    lines.push(line);
    remaining -= line.length;
  }
  lines.push(end);
  return lines.join('\n');
}

export interface ParsedRecalledMemoryBlock {
  recalledCount: number;
  recalledLines: string[];
  cleanText: string;
}

export function parseRecalledMemoryBlock(text: string): ParsedRecalledMemoryBlock {
  const match = /^<recalled_memory>([\s\S]*?)<\/recalled_memory>\s*/u.exec(text);
  if (!match) {
    return { recalledCount: 0, recalledLines: [], cleanText: text };
  }
  const recalledLines = match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);
  return {
    recalledCount: recalledLines.length,
    recalledLines,
    cleanText: text.slice(match[0].length),
  };
}

export async function recallForPrompt(
  prompt: string,
  workspaceRoot?: string | null,
  limit = MAX_RECALLED_ITEMS,
): Promise<RecalledMemoryContext> {
  const cleanPrompt = prompt.trim();
  const state = useButlerMemory.getState();
  const guard = createWorkAccountGuard(state.accountScope);
  if (!cleanPrompt || state.memoryPaused || !guard.isCurrent()) {
    return { memories: [], promptBlock: '' };
  }
  try {
    const recalled = await state.recallRelevantMemories({
      query: cleanPrompt,
      workspaceRoot,
      limit: Math.min(limit, MAX_RECALLED_ITEMS),
    });
    const latest = useButlerMemory.getState();
    if (!guard.isCurrent() || latest.accountScope !== guard.scope || latest.memoryPaused) {
      return { memories: [], promptBlock: '' };
    }
    const memories = recalled.filter((item) =>
      item.accountScope === guard.scope && isMemoryCurrent(item) && isMemoryInWorkspace(item, workspaceRoot));
    return {
      memories,
      promptBlock: formatRecalledMemoriesBlock(memories),
    };
  } catch {
    return { memories: [], promptBlock: '' };
  }
}

// Only suggest direct forms of address. “叫我起床” and “call me tomorrow” are tasks.
const NAME_PREFERENCE = /^(?:请?(?:叫我|称呼我为?)\s*(?:主人|老板|[老小阿大]\p{Script=Han}{1,2}|\p{Script=Han}{1,3}(?:老师|经理|工|总|哥|姐)|[A-Za-z][A-Za-z0-9_-]{1,23})|(?:[Pp]lease\s+)?[Cc]all me [A-Z][a-zA-Z'-]{1,23})(?=\s*(?:[,，。！!.]|$))/u;

export function mergePartnerPreference(previous: string, candidate: MemoryCandidate): string {
  if (!candidate.tags.includes('name')) return [previous, candidate.content].filter(Boolean).join('\n');
  const lines = previous.split('\n').map(line => NAME_PREFERENCE.test(line)
    ? line.replace(NAME_PREFERENCE, '').replace(/^[，,。！!.\s]+/u, '') : line);
  return [candidate.content, ...lines.filter(Boolean)].join('\n');
}

const PREFERENCE_PATTERNS: ReadonlyArray<{
  regex: RegExp;
  category: ButlerMemoryCategory;
}> = [
  { regex: NAME_PREFERENCE, category: 'preference' },
  { regex: /(?:以后|今后|每次|总是|默认|请记住|记住我喜欢|别再|不要再)([^\n。！？!?]{4,140})/u, category: 'preference' },
  { regex: /\b(?:always use|prefer using|please remember|from now on|never use|do not use|don't use)\s+([^\n.!?]{4,140})/i, category: 'preference' },
  { regex: /(?:我们项目|本仓库|架构约定|构建命令|发布流程|约定是)([^\n。！？!?]{4,140})/u, category: 'project_fact' },
];

export function extractMemoryCandidates(
  userPrompt: string,
  _assistantReply: string,
  existingMemories: readonly ButlerMemoryEntry[] = [],
): MemoryCandidate[] {
  const text = userPrompt.trim().replace(/^[^。！？\n]{0,32}(?:不要|别)再?(?:叫我|称呼我)[^，,。！？\n]{1,24}[，,。]\s*(?=请?(?:叫我|称呼我))/u, '');
  if (!text) return [];

  const existingNormalized = new Set(
    existingMemories.map((item) => item.content.trim().toLowerCase()),
  );
  const candidates: MemoryCandidate[] = [];
  const seen = new Set<string>();

  for (const rule of PREFERENCE_PATTERNS) {
    const match = rule.regex.exec(text);
    if (!match) continue;
    const rawSentence = (match[0] || '').trim().replace(/^[,，:：\s]+/, '');
    if (!rawSentence) continue;
    const norm = rawSentence.toLowerCase();
    if (seen.has(norm) || existingNormalized.has(norm)) continue;
    if (!validateMemoryNoSecrets(rawSentence).ok) continue;

    seen.add(norm);
    candidates.push({
      category: rule.category,
      title: rawSentence.slice(0, 48),
      content: rawSentence,
      tags: rule.regex === NAME_PREFERENCE ? ['auto-extracted', '称呼', 'name'] : ['auto-extracted'],
    });
    if (candidates.length >= 2) break;
  }

  return candidates;
}
