import type { LocalSessionMessage } from '../platform/desktopCommands';
import { stripMarkdownToPlain } from './workCardDigest';

export type ConversationTurn = Pick<LocalSessionMessage, 'role' | 'text'>;

function publicLines(turn?: ConversationTurn): string[] {
  if (turn?.role !== 'assistant') return [];
  return turn.text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))/gm, '')
    .split(/\r?\n/).filter((line) => !/^\s*>/.test(line))
    .map((line) => stripMarkdownToPlain(line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, ''))).filter(Boolean);
}

function questionsInLine(line: string, nextLine = ''): string[] {
  const [asks, explanation] = line.split(/(?<=[？?])\s*(?:内容是|具体是|即)[：:]\s*/u, 2);
  if (!/[？?]$/u.test(asks) || /https?:\/\//iu.test(asks)) return [];
  const parts = asks.match(/[^。！？!?]+[？?]/gu) ?? [];
  const context = explanation || /^(?:内容是|具体是|即)[：:]\s*(.+)$/u.exec(nextLine)?.[1];
  return parts.map((part, i) => context && i === parts.length - 1
    ? context.replace(/[。.!！]$/u, '') + '，' + part.trim() : part.trim());
}

export function questionsFromTurn(turn?: ConversationTurn): string {
  const lines = publicLines(turn);
  return lines.flatMap((line, i) => questionsInLine(line, lines[i + 1])).slice(0, 2).join(' ');
}

const OPERATOR_CUE = /(?:请(?:你|您)?|需要(?:你|您)|等(?:你|您)|由(?:你|您))(?:来)?(?:确认|批准|授权|决定|选择|拍板)|\b(?:please (?:confirm|choose|approve)|your (?:approval|decision|choice)|do you (?:want|prefer)|would you (?:like|prefer))\b/iu;
const EXPLICIT_OWNER = /(?:请(?:你|您)?|需要(?:你|您)|等(?:你|您)|由(?:你|您))(?:来)?(?:决定|选择|拍板|批准|授权)|\b(?:your (?:approval|decision|choice)|please (?:decide|choose|approve))\b/iu;
const CHOICE = /(?:批准|授权|拍板|选(?:择|哪)|还是|是否(?:现在)?(?:开始|继续)|发布|上线|部署|合并|回滚|采用|纳入|升级|(?:现在|一起|先)(?:开始|做|改)|要不要)|\b(?:approve|authorize|which (?:option|approach)|should (?:I|we) (?:start|include|release|deploy|merge|revert)|do you (?:want|prefer)|would you (?:like|prefer))\b/iu;
const TECHNICAL_CHECK = /(?:是否|要不要|能否|需不需要)(?:由我|我|先|再次|再)*(?:读取|核对|复查|查看|检查|排查|检索|重跑测试)|(?:发布|部署|合并|升级)(?:成功|完成|失败)(?:了)?[吗？?]|\bshould (?:I|we) (?:read|inspect|check|verify|look up)\b/iu;
const SELF_RESOLVED = /^(?:答案(?:是|[：:])|已经确认|(?:不用|无需)(?:你|您)?(?:回复|确认|决定|处理)|我(?:们)?(?:来|会|先|自己|自行|已(?:经)?|刚刚|正在)+(?:去)?(?:检查|核对|验证|排查|查看|确认|决定|处理))|^(?:answer:|I (?:checked|verified|will check|can check)|no decision (?:is )?needed)\b/iu;

/** Patrol only interrupts for an explicit human choice left open by the latest reply. */
export function pendingDecisionFromTurn(turn?: ConversationTurn): {question: string; reason?: string} | null {
  const lines = publicLines(turn);
  const questions: string[] = [];
  let addressed = false;
  let ownerDecides = false;
  let example = false;
  let reason: string | undefined;
  for (const [i, line] of lines.entries()) {
    if (/^(?:例如|比如|示例|举例|举个例子|for example|example)[：:,，\s]/iu.test(line)) { example = true; continue; }
    if (/^(?:回到本次|本次|现在请你|实际需要你|in this case|now,)/iu.test(line)) example = false;
    if (example) continue;
    if (OPERATOR_CUE.test(line)) addressed = true;
    if (EXPLICIT_OWNER.test(line)) ownerDecides = true;
    if (SELF_RESOLVED.test(line)) { questions.length = 0; addressed = false; ownerDecides = false; continue; }
    for (const sentence of line.match(/[^。！？!?\n]+(?:[。.!！]|$)/gu) ?? []) {
      if (/(?:已(?:经)?停止|已中断|已暂停|重启了|构建失败|测试失败|权限不足|\b(?:has stopped|was interrupted|build failed|permission denied)\b)/iu.test(sentence)
        && !/(?:如果|假设|可能|例如|\b(?:if|may|might|example)\b)/iu.test(sentence)) {
        reason = sentence.trim().slice(0, 180);
        break;
      }
    }
    for (const question of questionsInLine(line, lines[i + 1])) {
      const offeredChoice = CHOICE.test(question) && (addressed
        || /(?:还是|是否(?:批准|授权|发布|部署|合并|回滚)|能否(?:批准|授权)|\b(?:approve|authorize|do you|would you|which option)\b)/iu.test(question));
      if (!TECHNICAL_CHECK.test(question) && (ownerDecides || offeredChoice)) questions.push(question);
    }
  }
  return questions.length ? { question: questions.slice(0, 2).join(' '), ...(reason ? {reason} : {}) } : null;
}
