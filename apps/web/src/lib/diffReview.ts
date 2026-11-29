export type DiffReviewSide = 'add' | 'del' | 'context';

export interface DiffReviewComment {
  id: string;
  filePath: string;
  side: DiffReviewSide;
  oldLine: number | null;
  newLine: number | null;
  lineText: string;
  note: string;
  createdAt: number;
  sentAt: number | null;
}

export interface DiffCommentSummary {
  total: number;
  pending: number;
  sent: number;
  byFile: Record<string, number>;
}

/**
 * Resolve a safe line anchor string for display and Agent prompts.
 */
export function formatDiffLineAnchor(comment: Pick<DiffReviewComment, 'filePath' | 'side' | 'oldLine' | 'newLine'>): string {
  const line = comment.side === 'del'
    ? (comment.oldLine ?? comment.newLine)
    : (comment.newLine ?? comment.oldLine);
  const sideTag = comment.side === 'del' ? ' (旧行)' : '';
  return line != null ? `${comment.filePath}:${line}${sideTag}` : comment.filePath;
}

/**
 * Safely join a workspace root and repo-relative file path, blocking path traversal.
 */
export function buildExternalFileOpenTarget(workspaceRoot: string, relativePath: string): string | null {
  const root = workspaceRoot.trim().replace(/[\\/]+$/, '');
  const rel = relativePath.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!root || !rel) return null;
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('\0'))) {
    return null;
  }
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${root}${sep}${segments.join(sep)}`;
}

export function summarizeDiffComments(comments: readonly DiffReviewComment[]): DiffCommentSummary {
  const byFile: Record<string, number> = {};
  let pending = 0;
  let sent = 0;
  for (const item of comments) {
    if (item.sentAt == null) {
      pending += 1;
      byFile[item.filePath] = (byFile[item.filePath] ?? 0) + 1;
    } else {
      sent += 1;
    }
  }
  return { total: comments.length, pending, sent, byFile };
}

/**
 * Format unsent diff review comments into a structured prompt packet for Butler/ACP agents.
 */
export function formatDiffCommentsForAgent(
  comments: readonly DiffReviewComment[],
  context: { workspaceRoot?: string | null; branch?: string | null } = {},
): string {
  const pending = comments.filter((c) => c.sentAt == null && c.note.trim().length > 0);
  if (pending.length === 0) return '';

  const grouped = new Map<string, DiffReviewComment[]>();
  for (const comment of pending) {
    const bucket = grouped.get(comment.filePath) ?? [];
    bucket.push(comment);
    grouped.set(comment.filePath, bucket);
  }

  const lines: string[] = [
    `请根据以下 ${pending.length} 条代码 Diff 审阅批注逐项修改并验证：`,
  ];
  if (context.branch) {
    lines.push(`当前分支：\`${context.branch}\``);
  }
  if (context.workspaceRoot) {
    lines.push(`工作区：\`${context.workspaceRoot}\``);
  }
  lines.push('');

  let idx = 0;
  for (const [filePath, items] of grouped) {
    lines.push(`### \`${filePath}\``);
    for (const item of items) {
      idx += 1;
      const anchor = formatDiffLineAnchor(item);
      const prefix = item.side === 'add' ? '+' : item.side === 'del' ? '-' : ' ';
      const trimmedLine = item.lineText.trimEnd();
      lines.push(`${idx}. **${anchor}**`);
      if (trimmedLine) {
        lines.push('```diff');
        lines.push(`${prefix}${trimmedLine.slice(0, 240)}`);
        lines.push('```');
      }
      lines.push(`> 审阅意见：${item.note.trim()}`);
      lines.push('');
    }
  }

  lines.push('修改完成后请简要说明每条批注的处理结果，并运行相关类型检查或单元测试。');
  return lines.join('\n').trim();
}
