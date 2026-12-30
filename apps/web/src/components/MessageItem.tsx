import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { tsMs, type RcMessage, type RcMessageAttachment } from '@rcx/rc-client';
import { pollFromMessage } from '../lib/poll';
import { cardTitleFromMessage } from '../lib/kanban';
import PollCard from './PollCard';
import {
  AlertCircle,
  Blocks,
  BookmarkPlus,
  Bot,
  Check,
  ClipboardList,
  Compass,
  Copy,
  Link2,
  Download,
  ExternalLink,
  File as FileIcon,
  GitPullRequest,
  Image as ImageIcon,
  ListChecks,
  ListTodo,
  Loader2,
  MessageSquareText,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  Reply,
  Share2,
  SmilePlus,
  SquareKanban,
  Star,
  Sparkles,
  Trash2,
  CalendarPlus,
  FolderOpen,
  X,
  Zap,
} from 'lucide-react';
import AuthImage from './AuthImage';
import FilePreview, { filePreviewKind } from './FilePreview';
import { isAbortError, saveFile } from '../lib/download';
import {
  findMessageDownload,
  isDownloadMissingError,
  type DownloadSourceV1,
} from '../lib/downloadHistory';
import { useDownloadHistory } from '../stores/downloadHistory';
import { openDownloadedPath } from '../platform/desktopCommands';
import { humanError, toast } from '../stores/toast';
import { messagesToMarkdown } from '../lib/messageOutput';
import { isLongMessage } from '../lib/longMessage';
import ImageLightbox from './ImageLightbox';
import Emoji from './Emoji';
import { fmtSize, fmtTime } from '../lib/format';
import type { EmojiEntry } from '../lib/emoji';
import { renderMarkdown, renderMarkdownDoc, LinkifiedText } from '../lib/markdown';
import { assetUrl, isTauri, normalizeAssetPath, openLocalPath, openUncPath, rest } from '../lib/client';
import { copyMessageImage } from '../lib/imageClipboard';
import { permalinkOf, stripQuotePrefix, useChat } from '../stores/chat';
import { useAuth } from '../stores/auth';
import { usePrefs } from '../stores/prefs';
import { useTodos } from '../stores/todos';
import { useUI } from '../stores/ui';
import { useUiPrefs } from '../stores/uiPrefs';
import { getAiRuntimeProvider, runtimeFeatures } from '../lib/runtimeMode';
import Avatar from './Avatar';
import EmojiPicker from './EmojiPicker';
import ContextMenu, { type MenuItem } from './ContextMenu';
import ForwardDialog from './ForwardDialog';
import TodoDialog from './TodoDialog';
import { todayKey } from '../stores/todos';
import CalendarEventDialog from './CalendarEventDialog';
import UserCard from './UserCard';
import CreateWorkItemDialog from './CreateWorkItemDialog';
import { useDialogBehavior } from './Dialog';
import CreateDiscussionDialog from './CreateDiscussionDialog';
import { findQuoteImage, quoteAttachmentText } from '../lib/messageQuote';
import { codexSkillGateway } from '../agent/codexSkillGateway';
import { useMessageFollowupStatus } from '../agent/messageFollowupRecords';
import MessageFollowupInlineBar from './MessageFollowupInlineBar';
import IntelligentUiView from './IntelligentUiView';
import {
  INTELLIGENT_UI_ATTACHMENT_TYPE,
  intelligentUiFromAttachments,
} from '../lib/intelligentUi';
import { askButlerAboutMessages } from '../kernel/butler';
import {
  parseSharedSkillFromMessage,
  writeChatToButlerDrag,
} from '../lib/butlerChatBridge';
import { useButlerSkills } from '../stores/butlerSkills';
import { useKernelContributions } from '../kernel/registry';
import {
  extractMessageAction,
  toTodoPrefill,
  toWorkItemPrefill,
  type TodoPrefill,
  type WorkItemPrefill,
} from '../agent/messageActionExtraction';
import { parseAgentSessionCard, stripAgentSessionMarker } from '../agent/card';
import {
  canCollectMessageSticker,
  collectStickerFromMessage,
  describeStickerImport,
} from '../lib/stickerLibrary';
import { parseRocketXStickerShortcodeMessage } from '../lib/stickerServerCompat';
import { extractUncPaths, uncHostOf } from '../lib/uncPath';
import { useI18n, useT } from '../i18n';

/** 悬浮栏直达的快捷表情（飞书习惯） */
const QUICK_EMOJIS: EmojiEntry[] = [
  { code: 'thumbsup', char: '👍' },
  { code: 'white_check_mark', char: '✅' },
  { code: 'tada', char: '🎉' },
];

/**
 * 图片附件：列表显示缩略图（image_url），点击后灯箱加载原图（title_link）。
 * Rocket.Chat 会为大图生成独立 fileId 的缩略图，两者 URL 不同。
 * autoImageLoad 关闭时先显示占位，点击才加载（省流量）。
 */
function ImageAttachment({
  thumbPath,
  fullPath,
  name,
  dims,
  source,
}: {
  thumbPath: string;
  fullPath: string;
  name: string;
  dims?: { width?: number; height?: number };
  source: DownloadSourceV1;
}) {
  const t = useT();
  const autoLoad = usePrefs((s) => s.prefs.autoImageLoad);
  const [lightbox, setLightbox] = useState(false);
  const [manualLoad, setManualLoad] = useState(false);
  const show = autoLoad || manualLoad;

  // 已知原图尺寸就按显示上限（360×288 = max-w-[360px] × max-h-72）等比预留好占位，
  // 图片加载完成时不再撑开消息列表——异步撑高正是滚动「回缩/跳动」的来源之一（issue #19-3）
  let box: React.CSSProperties | undefined;
  if (dims?.width && dims.height) {
    const scale = Math.min(360 / dims.width, 288 / dims.height, 1);
    box = { width: Math.round(dims.width * scale), height: Math.round(dims.height * scale) };
  }

  if (!show) {
    return (
      <button
        onClick={() => setManualLoad(true)}
        className="mt-1.5 flex w-56 items-center gap-2 rounded-lg bg-surface-4 shadow-raise px-3 py-2.5 text-left transition hover:border-primary"
      >
        <ImageIcon size={16} className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 truncate text-xs text-ink-2">{name}</span>
        <span className="shrink-0 text-xs text-primary">{t('chat.message.clickToLoad')}</span>
      </button>
    );
  }

  return (
    <>
      <button onClick={() => setLightbox(true)} className="mt-1.5 block cursor-zoom-in">
        <AuthImage
          path={thumbPath}
          alt={name}
          style={box}
          className="max-h-72 max-w-[360px] rounded-lg bg-fill-1 object-contain"
          fallback={<span className="text-xs text-ink-3">{t('chat.message.imageLoadFailed', { name })}</span>}
        />
      </button>
      {lightbox && (
        <ImageLightbox
          path={fullPath}
          fileName={name}
          source={source}
          onClose={() => setLightbox(false)}
        />
      )}
    </>
  );
}

/**
 * 文件附件卡片。
 * 文本/代码/Markdown/PDF 点一下直接预览（飞书就是这个行为，不必先下载再找），
 * 其余类型点击即下载。下载按钮永远在，两种类型都能存到本地。
 *
 * 桌面端已经下载过的附件（下载记录里有这条消息）：点击直接用系统应用打开本地文件，
 * 不再弹「另存为」；右侧另给「打开本地文件」和「重新下载」。本地文件被删或被移走时
 * 提示一句后退回正常下载，不能只报个错就算了。
 */
function FileAttachment({
  path,
  name,
  contentType,
  kind,
  size,
  localPath,
  source,
}: {
  path: string;
  name: string;
  contentType?: string;
  kind: ReturnType<typeof filePreviewKind>;
  size?: number;
  localPath?: string;
  source: DownloadSourceV1;
}) {
  const t = useT();
  // 进行中的动作：null 空闲；打开本地文件与下载在状态行上要说清是哪一个
  const [busy, setBusy] = useState<'open' | 'download' | null>(null);
  const [preview, setPreview] = useState(false);
  // 下载进度（issue #385）：桌面流式分支回调；网页端由浏览器接管，保持 null
  const [progress, setProgress] = useState<{ loaded: number; total: number | null } | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const previewable = !localPath && kind;
  // 下载记录只在桌面端有本地路径；局域网直传的文件已经有 localPath，不需要再查
  const downloaded = useDownloadHistory((s) =>
    isTauri && !localPath ? findMessageDownload(s.history.records, source) : undefined,
  );
  const opensLocal = !!localPath || !!downloaded;

  const saveRemote = async () => {
    setBusy('download');
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    await saveFile(path, name, source, {
      signal: controller.signal,
      onProgress: (loaded, total) => setProgress({ loaded, total }),
    });
  };

  const run = async (action: () => Promise<void>) => {
    if ((!path && !localPath) || busy) return;
    setBusy('open');
    try {
      await action();
    } catch (err) {
      if (isAbortError(err)) toast.info(t('chat.message.downloadCanceled'));
      else toast.error(err, t('chat.preview.downloadFailed'));
    } finally {
      downloadAbortRef.current = null;
      setProgress(null);
      setBusy(null);
    }
  };

  /** 主动作：局域网文件和已下载文件直接打开，其余下载 */
  const openOrDownload = () =>
    run(async () => {
      if (localPath) {
        await openLocalPath(localPath);
        return;
      }
      if (downloaded) {
        try {
          await openDownloadedPath(downloaded.path, false);
          return;
        } catch (err) {
          // 文件还在、只是打不开（比如没有关联程序），重新下载也解决不了
          if (!isDownloadMissingError(err)) {
            toast.error(err, t('chat.message.openFileFailed'));
            return;
          }
          toast.info(t('chat.message.localMissingRedownload'));
        }
      }
      await saveRemote();
    });

  const redownload = () => run(saveRemote);

  const cancelDownload = () => downloadAbortRef.current?.abort();

  const iconButton =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-primary disabled:opacity-50';
  const idleHint = previewable
    ? t('chat.message.clickToPreview')
    : opensLocal
      ? t('chat.message.openLocalFile')
      : t('chat.message.clickToDownload');
  const idleTag = localPath
    ? t('chat.message.lanFileTag')
    : downloaded
      ? t('chat.message.downloadedTag')
      : previewable
        ? t('chat.message.clickToPreview')
        : '';

  return (
    <>
      <div className="mt-1.5 flex w-64 items-center gap-3 rounded-lg bg-surface-4 shadow-raise p-3 transition hover:border-primary">
        <button
          onClick={() => (previewable ? setPreview(true) : void openOrDownload())}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          title={idleHint}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
            <FileIcon size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-ink">{name}</span>
            <span className="block text-xs text-ink-3">
              {busy && progress
                ? progress.total !== null
                  ? t('chat.message.downloadingPercent', {
                      percent: Math.floor((progress.loaded / progress.total) * 100),
                    })
                  : fmtSize(progress.loaded)
                : busy === 'open'
                ? t('chat.message.openingFile')
                : busy === 'download'
                ? t('chat.message.downloading')
                : [fmtSize(size), idleTag].filter(Boolean).join(' · ') || idleHint}
            </span>
          </span>
        </button>
        {progress ? (
          <button
            onClick={cancelDownload}
            title={t('chat.message.cancelDownload')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-3 transition hover:bg-fill-hover hover:text-danger"
          >
            <X size={14} />
          </button>
        ) : downloaded ? (
          <>
            <button
              onClick={() => void openOrDownload()}
              disabled={!!busy}
              className={iconButton}
              title={t('chat.message.openLocalFile')}
              aria-label={t('chat.message.openLocalFile')}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
            </button>
            <button
              onClick={() => void redownload()}
              disabled={!!busy}
              className={iconButton}
              title={t('chat.message.redownload')}
              aria-label={t('chat.message.redownload')}
            >
              <Download size={14} />
            </button>
          </>
        ) : (
          <button
            onClick={() => void openOrDownload()}
            disabled={!!busy}
            className={iconButton}
            title={localPath ? t('chat.message.openLocalFile') : t('chat.preview.download')}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
          </button>
        )}
      </div>
      {preview && previewable && (previewable === 'image' ? (
        <ImageLightbox path={path} fileName={name} source={source} onClose={() => setPreview(false)} />
      ) : (
        <FilePreview
          path={path}
          fileName={name}
          kind={previewable}
          contentType={contentType}
          size={size}
          source={source}
          onClose={() => setPreview(false)}
        />
      ))}
    </>
  );
}

/** 引用回复的原消息：点击跳转并高亮原消息（飞书交互） */
function QuoteCard({ att }: { att: RcMessageAttachment }) {
  const t = useT();
  const jumpToMessage = useChat((s) => s.jumpToMessage);
  const image = findQuoteImage(att);
  const text = quoteAttachmentText(att);
  // message_link 形如 .../channel/xx?msg=<id>
  const query = att.message_link?.split('?')[1]?.split('#')[0];
  const mid = new URLSearchParams(query).get('msg');

  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        if (mid) jumpToMessage(mid);
      }}
      disabled={!mid}
      className="mt-1 mb-0.5 block max-w-md rounded-r-md border-l-2 border-primary/40 bg-fill-1 px-2.5 py-1.5 text-left transition enabled:hover:bg-fill-hover"
      title={mid ? t('chat.message.jumpToOriginal') : undefined}
    >
      <div className="text-xs font-medium text-ink-2">{att.author_name}</div>
      {text && (
        <div className="line-clamp-2 text-xs break-words whitespace-pre-wrap text-ink-3">
          {text}
        </div>
      )}
      {image?.image_url && (
        <AuthImage
          path={image.image_url}
          alt={image.title || t('chat.message.quotedImageAlt')}
          className="mt-1.5 max-h-28 max-w-48 rounded-md object-contain"
          fallback={<span className="mt-1 block text-xs text-ink-3">{t('chat.message.quotedImageFailed')}</span>}
        />
      )}
    </button>
  );
}

/** 链接卡片预览（服务端 OEmbed 解析结果） */
function UrlPreviewCard({ url, meta }: { url: string; meta: Record<string, string> }) {
  const title = meta.ogTitle ?? meta.pageTitle ?? meta.oembedTitle;
  const desc = meta.ogDescription ?? meta.description ?? meta.oembedProviderName;
  const image = meta.ogImage ?? meta.oembedThumbnailUrl;
  if (!title) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="mt-1.5 flex max-w-md gap-3 rounded-lg bg-surface-4 shadow-raise p-3 transition hover:border-primary"
    >
      <span className="min-w-0 flex-1">
        <span className="line-clamp-1 text-sm font-medium text-primary">{title}</span>
        {desc && <span className="mt-0.5 line-clamp-2 text-xs text-ink-3">{desc}</span>}
      </span>
      {image && (
        <img
          src={image}
          alt=""
          className="h-14 w-14 shrink-0 rounded-md object-cover"
          onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')}
        />
      )}
    </a>
  );
}

/**
 * 附件的 title_link 转成安全的 href。相对路径走本站资源;绝对地址只放行 http/https,
 * 其余(javascript:/data:/vbscript:…)一律不当链接 —— 这个字段来自服务端消息,
 * 机器人/集成/被入侵的 App 都能通过 chat.postMessage 构造,是整个渲染层唯一
 * 「外部数据直接进 href」的口子(markdown 渲染器已硬编码只认 https?://)。
 */
function safeTitleHref(link: string): string | null {
  const t = link.trim();
  if (t.startsWith('/')) return assetUrl(t);
  return /^https?:\/\//i.test(t) ? t : null;
}

/** 附件卡片：ADO 集成等富文本消息载体 */
function AttachmentDescription({
  att,
  message,
}: {
  att: RcMessageAttachment;
  message: RcMessage;
}) {
  const description = att.description?.trim();
  if (!description || message.msg.trim()) return null;
  return (
    <div className="mt-1.5 select-text text-sm leading-relaxed break-words whitespace-pre-wrap">
      <LinkifiedText text={description} />
    </div>
  );
}

export function AttachmentCard({
  att,
  message,
  source,
}: {
  att: RcMessageAttachment;
  message: RcMessage;
  source: DownloadSourceV1;
}) {
  const t = useT();
  const renderers = useKernelContributions('message.renderer');
  // 引用回复
  if (att.message_link) {
    return <QuoteCard att={att} />;
  }
  const files = message.files?.length ? message.files : message.file ? [message.file] : [];
  // 有些历史记录只有 title_link。只把与本消息文件元数据匹配的上传地址认作附件。
  const upload = normalizeAssetPath(att.title_link ?? '').match(/^\/file-upload\/([^/?#]+)\/([^/?#]+)/);
  const linkedFile = upload && (files.find((f) => encodeURIComponent(f._id) === upload[1]) ??
    files.find((f) => f.name === upload[2] || encodeURIComponent(f.name) === upload[2]));
  const file = att.file ?? files.find((f) => f._id === att.fileId) ?? linkedFile ??
    files.find((f) => f.name === att.title) ?? (!att.fileId ? message.file : undefined);
  const name = file?.name ?? att.title;
  const mediaPath = att.video_url || att.audio_url;
  const contentType = att.video_type || att.audio_type || file?.type;
  const kind = att.video_url ? 'video' : att.audio_url ? 'audio' : filePreviewKind(name ?? '', contentType);
  const isFile = att.title_link_download || att.type === 'file' || att.fileId || att.file || linkedFile;
  const filePath = mediaPath || (isFile && att.title_link);
  // 视频的 image_url 可能只是封面；点击必须使用视频原件。
  if (att.image_url && !(filePath && (kind === 'video' || kind === 'audio'))) {
    return (
      <>
        <ImageAttachment
          thumbPath={att.image_url}
          fullPath={att.title_link || att.image_url}
          name={name || t('chat.message.imageFallback')}
          dims={att.image_dimensions}
          source={source}
        />
        <AttachmentDescription att={att} message={message} />
      </>
    );
  }
  // 文件附件（上传的文件）
  if (filePath && (message.rocketxLocalPath || safeTitleHref(filePath))) {
    return (
      <>
        <FileAttachment
          path={filePath}
          name={
            name ||
            (att.video_url
              ? t('chat.message.videoFallback')
              : att.audio_url
                ? t('chat.message.audioFallback')
                : t('chat.common.file'))
          }
          contentType={contentType}
          kind={kind}
          size={file?.size}
          localPath={message.rocketxLocalPath}
          source={source}
        />
        <AttachmentDescription att={att} message={message} />
      </>
    );
  }
  const extensionRenderer = renderers.find((renderer) =>
    renderer.match({ message, attachment: att }),
  );
  if (extensionRenderer) return extensionRenderer.render({ message, attachment: att });
  // 富文本卡片（ADO 事件等）
  return (
    <div
      className="mt-1.5 max-w-md rounded-lg bg-surface-4 shadow-raise p-3"
      style={{ borderLeft: `3px solid ${att.color ?? '#3370ff'}` }}
    >
      {att.author_name && <div className="mb-1 text-xs text-ink-3">{att.author_name}</div>}
      {att.title &&
        (() => {
          const href = att.title_link ? safeTitleHref(att.title_link) : null;
          return href ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="block text-sm font-medium text-primary hover:underline"
            >
              {att.title}
            </a>
          ) : (
            <div className="text-sm font-medium text-ink">{att.title}</div>
          );
        })()}
      {att.text && (
        <div className="mt-1 text-sm whitespace-pre-wrap text-ink-2">
          <LinkifiedText text={att.text} />
        </div>
      )}
      {att.fields && att.fields.length > 0 && (
        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5">
          {att.fields.map((f, i) => (
            <div key={i} className={f.short === false ? 'col-span-2' : ''}>
              <div className="text-xs text-ink-3">{f.title}</div>
              <div className="text-sm text-ink">{f.value}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Reactions({ message }: { message: RcMessage }) {
  const t = useT();
  const toggleReaction = useChat((s) => s.toggleReaction);
  const myUsername = useAuth((s) => s.user?.username);
  if (!message.reactions) return null;
  const entries = Object.entries(message.reactions);
  if (entries.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {entries.map(([code, { usernames }]) => {
        const reacted = !!myUsername && usernames.includes(myUsername);
        return (
          <button
            key={code}
            onClick={() => void toggleReaction(message._id, code)}
            title={usernames.join(t('chat.common.listSep'))}
            className={`flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition ${
              reacted
                ? 'border-primary bg-primary-light text-primary'
                : 'border-line bg-surface-4 text-ink-2 hover:border-primary'
            }`}
          >
            <Emoji code={code} size={14} />
            <span>{usernames.length}</span>
          </button>
        );
      })}
    </div>
  );
}

function ConfirmDeleteDialog({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const dialogRef = useDialogBehavior(onCancel);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('chat.message.deleteTitle')}
        tabIndex={-1}
        className="w-80 rounded-xl bg-surface-4 p-5 shadow-2xl"
      >
        <div className="text-base font-semibold text-ink">{t('chat.message.deleteTitle')}</div>
        <div className="mt-2 text-sm text-ink-2">{t('chat.message.deleteConfirm')}</div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="h-8 rounded-md border border-line px-4 text-sm text-ink-2 transition hover:bg-fill-hover"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={onConfirm}
            className="h-8 rounded-md bg-danger px-4 text-sm text-white transition hover:opacity-90"
          >
            {t('common.delete')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 打开 UNC 共享路径前的确认：点击即触发 SMB 连接，必须用户明确确认。 */
function UncOpenDialog({
  path,
  onConfirm,
  onCancel,
}: {
  path: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const dialogRef = useDialogBehavior(onCancel);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('chat.message.openUncTitle')}
        tabIndex={-1}
        className="w-96 rounded-xl bg-surface-4 p-5 shadow-2xl"
      >
        <div className="text-base font-semibold text-ink">{t('chat.message.openUncTitle')}</div>
        <div className="mt-2 break-all text-sm text-ink-2">{path}</div>
        <div className="mt-2 text-xs text-ink-3">
          {t('chat.message.openUncDesc', { host: uncHostOf(path) })}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="h-8 rounded-md border border-line px-4 text-sm text-ink-2 transition hover:bg-fill-hover"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={onConfirm}
            className="h-8 rounded-md bg-primary px-4 text-sm text-white transition hover:opacity-90"
          >
            {t('common.open')}
          </button>
        </div>
      </div>
    </div>
  );
}

function EditBox({ message, onDone }: { message: RcMessage; onDone: () => void }) {
  const t = useT();
  const editMessage = useChat((s) => s.editMessage);
  // 只编辑可见文本；引用链接前缀保存时原样带回
  const prefix = (message.msg ?? '').slice(
    0,
    (message.msg ?? '').length - stripQuotePrefix(message.msg ?? '').length,
  );
  const [value, setValue] = useState(stripQuotePrefix(message.msg ?? ''));

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const next = prefix + value;
      if (value.trim() && next !== message.msg) void editMessage(message._id, next);
      onDone();
    } else if (e.key === 'Escape') {
      onDone();
    }
  };

  return (
    <div className="w-72">
      <textarea
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        rows={Math.min(6, Math.max(2, value.split('\n').length))}
        className="w-full resize-none rounded-md border border-primary bg-surface-4 px-2.5 py-1.5 text-sm outline-none"
      />
      <div className="mt-0.5 text-xs text-ink-3">{t('chat.message.editHint')}</div>
    </div>
  );
}

import {
  inferHostedAgentRole,
  parseDecisionBlockFromBody,
  parseHostedAgentAnswer,
  type HostedAgentAnswer,
  type RoundtableDecisionPayload,
} from '../lib/hostedAgentAnswer';
import { dispatchRoundtableDecisionToWork } from '../agent/roomAiParticipantRuntime';
import {
  canUseGitHubIssueRuntime,
  deliverGitHubIssuePullRequest,
} from '../agent/githubIssueDelivery';
import {
  resolvePreferredProjectWorkspace,
  useRoomAiParticipants,
} from '../stores/roomAiParticipants';
import { useWorkLedger } from '../stores/workLedger';

export { parseHostedAgentAnswer, type HostedAgentAnswer };

function RoundtableDecisionCard({
  rid,
  mid,
  decision,
}: {
  rid: string;
  mid: string;
  decision: RoundtableDecisionPayload;
}) {
  const t = useT();
  const participant = useRoomAiParticipants((s) => s.participants[rid]);
  const linkedIssue = participant?.linkedGithubIssue;
  const defaultOptionId =
    decision.options.find((opt) => opt.recommended)?.id ?? decision.options[0]?.id ?? '';
  const [chosenId, setChosenId] = useState(defaultOptionId);
  const [forceIsolate, setForceIsolate] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchedCardId, setDispatchedCardId] = useState<string | null>(null);
  const [commentIssueOnPr, setCommentIssueOnPr] = useState(true);
  const [deliveringPr, setDeliveringPr] = useState(false);
  const [deliveredPrUrl, setDeliveredPrUrl] = useState<string | null>(null);

  const effectiveCardId = dispatchedCardId ?? participant?.linkedCardId ?? null;
  const cardStage = useWorkLedger((s) =>
    effectiveCardId ? s.cards.find((c) => c.id === effectiveCardId)?.state.stage : undefined,
  );
  const executionInFlight = cardStage === 'in_progress' || cardStage === 'verifying';

  const handleDispatch = async () => {
    if (dispatching || dispatchedCardId) return;
    setDispatching(true);
    try {
      const result = await dispatchRoundtableDecisionToWork({
        rid,
        mid,
        decision,
        chosenOptionId: chosenId,
        forceIsolateWorktree: forceIsolate,
      });
      setDispatchedCardId(result.cardId);
      toast.success(t('chat.aiParticipant.dispatchedCardBtn'));
    } catch (error) {
      toast.error(error, t('chat.aiParticipant.dispatchFailed'));
    } finally {
      setDispatching(false);
    }
  };

  const handleDeliverPr = async () => {
    if (!linkedIssue || deliveringPr || executionInFlight) return;
    setDeliveringPr(true);
    try {
      const workspaceRoot = participant?.workspaceRoot || resolvePreferredProjectWorkspace();
      const result = await deliverGitHubIssuePullRequest({
        workspaceRoot,
        issue: linkedIssue,
        decisionTitle: decision.title,
        decisionSummary: participant?.latestDecisionSummary,
        commentOnIssue: commentIssueOnPr,
      });
      if (result.prUrl) {
        setDeliveredPrUrl(result.prUrl);
      }
      const statusText = [
        `🤖 **GitHub ${linkedIssue.owner}/${linkedIssue.repo}#${linkedIssue.number}**`,
        t('chat.aiParticipant.githubPrDeliveredMsg', {
          branch: result.branch,
          url: result.prUrl || result.message,
          commentStatus: result.commented
            ? t('chat.aiParticipant.githubCommentSynced')
            : t('chat.aiParticipant.githubCommentSkipped'),
        }),
      ].join('\n');
      await rest.sendMessage(rid, statusText).catch(() => undefined);
      toast.success(result.message);
    } catch (error) {
      toast.error(error, t('chat.aiParticipant.githubDeliverFailed'));
    } finally {
      setDeliveringPr(false);
    }
  };

  return (
    <div className="mt-2.5 rounded-xl border border-primary/30 bg-surface-4 p-3 text-xs shadow-raise">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-ink">{decision.title}</span>
        <div className="flex items-center gap-1.5">
          {linkedIssue ? (
            <a
              href={linkedIssue.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-5 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 font-mono text-2xs font-medium text-primary hover:bg-primary/20"
            >
              <GitPullRequest size={10} />
              <span>GitHub #{linkedIssue.number}</span>
            </a>
          ) : null}
          {dispatchedCardId ? (
            <span className="inline-flex h-5 items-center gap-1 rounded-full bg-primary-light px-2 text-2xs font-medium text-primary">
              <Check size={11} />
              {t('chat.aiParticipant.dispatchedCardBtn')}
            </span>
          ) : null}
        </div>
      </div>

      {decision.consensus.length > 0 ? (
        <div className="mt-2 space-y-1">
          <div className="font-medium text-ink-3">{t('chat.aiParticipant.decisionConsensusLabel')}</div>
          {decision.consensus.map((item, idx) => (
            <div key={idx} className="flex items-start gap-1.5 text-ink-2">
              <Check size={12} className="mt-0.5 shrink-0 text-primary" />
              <span>{item}</span>
            </div>
          ))}
        </div>
      ) : null}

      {decision.contention ? (
        <div className="mt-2 rounded-lg border border-line-soft bg-surface-3 px-2.5 py-1.5 text-ink-2">
          <span className="font-medium text-ink">{t('chat.aiParticipant.decisionContentionLabel')}：</span>
          <span>{decision.contention}</span>
        </div>
      ) : null}

      {decision.targetFiles && decision.targetFiles.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="text-ink-3">{t('chat.aiParticipant.decisionFilesLabel')}:</span>
          {decision.targetFiles.slice(0, 5).map((file) => (
            <span key={file} className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-ink-2">
              {file}
            </span>
          ))}
        </div>
      ) : null}

      <div className="mt-2.5">
        <div className="mb-1.5 font-medium text-ink-3">{t('chat.aiParticipant.decisionOptionsLabel')}</div>
        <div className="space-y-1.5">
          {decision.options.map((opt) => {
            const selected = opt.id === chosenId;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={Boolean(dispatchedCardId)}
                onClick={() => setChosenId(opt.id)}
                className={`flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${
                  selected
                    ? 'border-primary bg-primary-light/70 text-ink'
                    : 'border-line bg-surface-3 text-ink-2 hover:border-primary/40'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 font-medium">
                    <span>{opt.label}</span>
                    {opt.recommended ? (
                      <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-2xs font-medium text-primary">
                        {t('chat.aiParticipant.decisionRecommendedTag')}
                      </span>
                    ) : null}
                  </div>
                  {opt.summary ? <div className="mt-0.5 text-ink-3">{opt.summary}</div> : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={Boolean(dispatchedCardId)}
            onClick={() => setForceIsolate((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition ${
              forceIsolate
                ? 'border-primary/40 bg-primary-light text-primary'
                : 'border-line bg-surface-3 text-ink-2 hover:border-primary/30'
            }`}
          >
            <span>
              {forceIsolate
                ? t('chat.aiParticipant.execModeWorktree')
                : t('chat.aiParticipant.execModeInPlace')}
            </span>
          </button>
          <button
            type="button"
            disabled={dispatching}
            onClick={() => {
              void useChat.getState().send(t('chat.aiParticipant.decisionReDebatePrompt'), { rid });
            }}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-3 px-2 py-1 text-xs text-ink-2 transition hover:border-primary/40 hover:text-primary"
          >
            <span>{t('chat.aiParticipant.decisionReDebateBtn')}</span>
          </button>
        </div>
        <button
          type="button"
          disabled={dispatching || Boolean(dispatchedCardId)}
          onClick={() => void handleDispatch()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-60"
        >
          {dispatching ? (
            <Loader2 size={12} className="animate-spin" />
          ) : dispatchedCardId ? (
            <Check size={12} />
          ) : (
            <Sparkles size={12} />
          )}
          <span>
            {dispatchedCardId
              ? t('chat.aiParticipant.dispatchedCardBtn')
              : t('chat.aiParticipant.dispatchToWorkBtn')}
          </span>
        </button>
      </div>

      {linkedIssue && effectiveCardId && canUseGitHubIssueRuntime() ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
            <input
              type="checkbox"
              checked={commentIssueOnPr}
              onChange={(event) => setCommentIssueOnPr(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-line text-primary"
            />
            <span>{t('chat.aiParticipant.githubCommentOnPrToggle')}</span>
          </label>
          <div className="flex items-center gap-2">
            {deliveredPrUrl ? (
              <a
                href={deliveredPrUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-success/30 bg-success/10 px-2.5 py-1 text-xs font-medium text-success hover:bg-success/20"
              >
                <GitPullRequest size={11} />
                <span>{t('chat.aiParticipant.githubViewPrBtn')}</span>
              </a>
            ) : (
              <button
                type="button"
                disabled={deliveringPr || executionInFlight}
                onClick={() => void handleDeliverPr()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition hover:bg-primary/20 disabled:opacity-50"
              >
                {deliveringPr || executionInFlight ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <GitPullRequest size={11} />
                )}
                <span>
                  {executionInFlight
                    ? t('chat.aiParticipant.githubWaitingVerifyBtn')
                    : t('chat.aiParticipant.githubDeliverPrBtn', { number: linkedIssue.number })}
                </span>
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

type MessageItemProps = {
  message: RcMessage;
  mine: boolean;
  grouped: boolean;
  inThread?: boolean;
};

function MessageItem({ message, mine, grouped, inThread = false }: MessageItemProps) {
  const { t, tp } = useI18n();
  const features = runtimeFeatures();
  const myUsername = useAuth((s) => s.user?.username);
  const myId = useAuth((s) => s.user?._id);
  const openThread = useChat((s) => s.openThread);
  const toggleReaction = useChat((s) => s.toggleReaction);
  const togglePin = useChat((s) => s.togglePin);
  const toggleStar = useChat((s) => s.toggleStar);
  const deleteMessage = useChat((s) => s.deleteMessage);
  const createDiscussionFrom = useChat((s) => s.createDiscussionFrom);
  const setReplyTo = useChat((s) => s.setReplyTo);
  const resendMessage = useChat((s) => s.resendMessage);
  const discardMessage = useChat((s) => s.discardMessage);
  const receipt = useChat((s) => s.readReceipts[message.rid]);
  const roomType = useChat((s) => s.subscriptions[message.rid]?.t ?? s.rooms[message.rid]?.t);
  const followupStatus = useMessageFollowupStatus(message);
  const senderStatus = useChat((s) => s.userStatus[message.u.username]);
  // 多选合并转发（issue #16）
  const selectMode = useChat((s) => s.selectMode);
  const selected = useChat((s) => s.selectedMids.has(message._id));
  const enterSelectMode = useChat((s) => s.enterSelectMode);
  const toggleSelectMid = useChat((s) => s.toggleSelectMid);
  const showAvatars = usePrefs((s) => s.prefs.displayAvatars);
  const collapseLong = usePrefs((s) => s.prefs.rcxCollapseLongMessages);
  const longMessageFoldAt = usePrefs((s) => s.prefs.rcxLongMessageFoldAt);
  const highlighted = useChat((s) => s.highlightMid === message._id);
  const rootRef = useRef<HTMLDivElement>(null);

  // 主会话由 MessageList 定位；话题面板有独立的滚动容器。
  useEffect(() => {
    if (inThread && highlighted) {
      rootRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [inThread, highlighted]);

  const [editing, setEditing] = useState(false);
  // 超长消息默认折叠成预览（设置 → 消息 可关）；展开状态只影响本机本次展示
  const [expanded, setExpanded] = useState(false);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [forwarding, setForwarding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uncOpen, setUncOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showCard, setShowCard] = useState(false);
  const [todoOpen, setTodoOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [createDiscussionOpen, setCreateDiscussionOpen] = useState(false);
  const [createWi, setCreateWi] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  const [aiExtracting, setAiExtracting] = useState(false);
  const [aiTodo, setAiTodo] = useState<TodoPrefill | null>(null);
  const [aiWorkItem, setAiWorkItem] = useState<WorkItemPrefill | null>(null);

  // 悬浮操作栏延迟出现：鼠标停留一段时间才显示，避免划过消息就闪一排按钮
  // （issue #18.4，默认 3 秒，设置里可调）。离开立即收起。
  const hoverDelayMs = useUiPrefs((s) => s.hoverDelayMs);
  const [keyboardActions, setKeyboardActions] = useState(false);
  const [hoverActions, setHoverActions] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onBarEnter = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHoverActions(true), hoverDelayMs);
  };
  const onBarLeave = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setHoverActions(false);
  };
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);

  const inTodo = useTodos((s) => s.todos.some((t) => t.mid === message._id && !t.done));
  const setModule = useUI((s) => s.setModule);
  const extensionActions = useKernelContributions('message.action');
  const extensionRenderers = useKernelContributions('message.renderer');
  const messageRenderer = extensionRenderers.find((renderer) => renderer.match({ message }));
  const roomName = useChat(
    (s) => s.subscriptions[message.rid]?.fname || s.subscriptions[message.rid]?.name || '',
  ) || t('chat.common.conversation');
  // 服务端关掉讨论后不再摆入口（issue：#369 现场的「创建讨论」路径一并收口）
  const discussionsEnabled = useChat((s) => s.discussionsEnabled);

  const displayName = message.u.name || message.u.username;
  const groupFollowup = roomType === 'c' || roomType === 'p';
  const canHandOverToButler = features.butler && (!groupFollowup || (
    !message.pending && !message.failed && !message.rocketxOffline && !message.rocketxLanHash && !message.t
  ));
  const handOverToButler = async (): Promise<void> => {
    if (!groupFollowup) {
      askButlerAboutMessages(message.rid, [message], t('chat.message.butlerPrompt'));
      return;
    }
    if (handingOver) return;
    setHandingOver(true);
    const toastId = toast.loading(t('chat.message.butlerFollowupStarting'));
    try {
      const { startMessageFollowup } = await import('../agent/messageFollowup');
      const result = await startMessageFollowup(message);
      toast.update(toastId, { kind: 'success', message: t(`chat.message.butlerFollowupResult.${result}`) });
    } catch (error) {
      toast.update(toastId, { kind: 'error', message: humanError(error, t('chat.message.butlerFollowupFailed')) });
    } finally {
      setHandingOver(false);
    }
  };

  const loadExtractionContext = async (text: string) => {
    // 普通消息不读取历史；只有根消息或回复属于话题时才补齐上下文。
    const rootId = message.tmid ?? (message.tcount ? message._id : undefined);
    if (!rootId) return undefined;

    const cached = useChat.getState().messages[message.rid] ?? [];
    const byId = new Map<string, RcMessage>();
    for (const item of cached) {
      if (item._id === rootId || item.tmid === rootId) byId.set(item._id, item);
    }
    // 话题面板可能尚未打开，缓存里没有回复；读取失败时仍退回当前消息提取。
    try {
      for (const item of await rest.getThreadMessages(rootId)) byId.set(item._id, item);
    } catch {
      // 话题上下文是增强信息，不应阻断单条消息提取。
    }
    byId.set(message._id, message);

    const ordered = [...byId.values()]
      .sort((a, b) => tsMs(a.ts) - tsMs(b.ts))
      .map((item) => ({
        author: item.u.name || item.u.username,
        text: stripQuotePrefix(stripAgentSessionMarker(item.msg ?? '')).trim(),
        sentAt: new Date(item.rocketxOriginalTs ?? tsMs(item.ts)).toISOString(),
        id: item._id,
      }))
      .filter((item) => item.text);
    if (ordered.length === 0) return undefined;

    // 保留根消息与当前消息，剩余上下文取最近 18 条，控制提示词长度。
    const root = ordered.find((item) => item.id === rootId);
    const recent = ordered.filter((item) => item.id !== rootId).slice(-18);
    const selected = root ? [root, ...recent] : recent;
    if (!selected.some((item) => item.id === message._id)) {
      selected.push({
        author: message.u.name || message.u.username,
        text,
        sentAt: new Date(message.rocketxOriginalTs ?? tsMs(message.ts)).toISOString(),
        id: message._id,
      });
    }
    selected.sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    let budget = 12_000;
    return selected.flatMap(({ id: _id, ...item }) => {
      if (budget <= 0) return [];
      const text = item.text.slice(0, Math.min(2_000, budget));
      budget -= text.length;
      return text ? [{ ...item, text }] : [];
    });
  };

  const extractWithAi = async (target: 'todo' | 'workitem') => {
    if (aiExtracting) return;
    const text = stripQuotePrefix(stripAgentSessionMarker(message.msg ?? '')).trim();
    if (!text) {
      toast.error(t('chat.message.noExtractableText'));
      return;
    }
    setAiExtracting(true);
    /**
     * 菜单里那个「AI 提取中…」是永远看不到的：右键菜单先 onClick 再 onClose，
     * React 批处理让它在转圈渲染前就卸载了。而实测走 Codex 要十几秒——
     * 没有这条提示，用户点完看到的是一动不动的界面，只会以为没点上、再点几次。
     */
    const toastId = toast.loading(t('chat.message.readingMessage'));
    try {
      const context = await loadExtractionContext(text);
      const draft = await extractMessageAction(
        {
          rid: message.rid,
          mid: message._id,
          roomName,
          author: displayName,
          text,
          context,
          sentAt: new Date(message.rocketxOriginalTs ?? tsMs(message.ts)).toISOString(),
        },
        codexSkillGateway('message-action-extraction', t('chat.message.extractActionTaskTitle')),
      );
      if (target === 'todo') setAiTodo(toTodoPrefill(draft, text));
      else setAiWorkItem(toWorkItemPrefill(draft));
      toast.update(toastId, {
        kind: 'success',
        message: target === 'todo' ? t('chat.message.todoDraftReady') : t('chat.message.workItemDraftReady'),
      });
    } catch (error) {
      toast.update(toastId, {
        kind: 'error',
        message: humanError(
          error,
          target === 'todo' ? t('chat.message.extractTodoFailed') : t('chat.message.extractWorkItemFailed'),
        ),
      });
    } finally {
      setAiExtracting(false);
    }
  };
  const time = fmtTime(message.rocketxOriginalTs ?? tsMs(message.ts));
  // 纯媒体消息（只有图片/文件，没有文字与其他卡片）→ 不套气泡
  const visibleText = stripQuotePrefix(stripAgentSessionMarker(message.msg ?? ''));
  const sharedSkill = useMemo(
    () => (messageRenderer ? null : parseSharedSkillFromMessage(visibleText)),
    [messageRenderer, visibleText],
  );
  const [importingSharedSkill, setImportingSharedSkill] = useState(false);
  const [importedSharedSkill, setImportedSharedSkill] = useState(false);
  // 投票消息：卡片接管正文与附件展示（官方客户端看到的是正文里的题目文本）
  const pollInfo = pollFromMessage(message);
  const hostedAgentAnswer = messageRenderer ? null : parseHostedAgentAnswer(visibleText);
  const hostedAgentRole = hostedAgentAnswer
    ? inferHostedAgentRole(hostedAgentAnswer.provider, hostedAgentAnswer.note)
    : null;
  const parsedDecision = hostedAgentAnswer
    ? parseDecisionBlockFromBody(hostedAgentAnswer.body)
    : null;
  const rocketXSticker = messageRenderer || hostedAgentAnswer
    ? null
    : parseRocketXStickerShortcodeMessage(visibleText);
  // 投票正文带编号列表，会误命中 markdown 判定；卡片自己排版，别套富文本容器
  const richMarkdown = !hostedAgentAnswer && !pollInfo && /(^|\n)(#{1,6}\s+|>\s?|```|\s*[-*+]\s+|\s*\d+[.)]\s+|\|.+\|)/.test(visibleText);
  // 插件 renderer 接管整条消息的展示，折叠不介入；阈值按当前窗口与设置的折叠时机预估
  const longMessage =
    collapseLong && !messageRenderer && isLongMessage(visibleText, window.innerHeight, longMessageFoldAt);
  const collapsed = longMessage && !expanded && !editing;
  const visuallyMine = mine && !hostedAgentAnswer;
  const visuallyGrouped = grouped && !hostedAgentAnswer;
  const replyThreadId = message.tmid;
  const agentSessionCard = parseAgentSessionCard(message.msg ?? '', message);
  // 旧记录或导入的记录有时只有文件元数据。服务端缩略图也是 files 条目，不能再画成独立附件。
  const attachments: RcMessageAttachment[] = message.attachments?.length ? message.attachments :
    (message.files?.length ? message.files : message.file ? [message.file] : [])
      .filter((file) => file.typeGroup !== 'thumb' && file._id && file.name)
      .map((file) => ({
        file,
        title_link: `/file-upload/${encodeURIComponent(file._id)}/${encodeURIComponent(file.name)}`,
        title_link_download: true,
      }));
  const intelligentUiSpecs = useMemo(() => intelligentUiFromAttachments(attachments), [attachments]);

  const copy = async () => {
    try {
      // 图片消息复制真实位图（issue #92）；失败时退回文本，至少不空手
      const copiedImage = await copyMessageImage(message, (path) => rest.fetchFile(path)).catch(
        (error) => {
          toast.error(error, t('chat.message.copyImageFallback'));
          return false;
        },
      );
      if (!copiedImage) await navigator.clipboard.writeText(messagesToMarkdown([message]));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch (err) {
      toast.error(err, t('chat.common.copyFailed'));
    }
  };

  const copyLink = () => {
    void navigator.clipboard?.writeText(permalinkOf(message.rid, message._id));
    toast.success(t('chat.message.linkCopied'));
  };

  const collectSticker = async () => {
    try {
      const report = await collectStickerFromMessage(message);
      if (report.total > 0) toast.success(describeStickerImport(report));
    } catch (error) {
      toast.error(error, t('chat.message.collectStickerFailed'));
    }
  };

  const collectibleSticker = canCollectMessageSticker(message);

  // LAN 直传文件从未上过服务器：引用、转发、置顶、复制消息链接等依赖服务端
  // 消息/附件的操作都不开放；多选合并转发会静默丢附件，同样排除。
  const isLanFile = Boolean(message.rocketxLanHash);

  // 消息文本里的 UNC 共享路径（\\host\share\...），渲染成可点击卡片；
  // 点击后弹确认框，再用系统默认程序打开（blueprint §5.3）。
  const uncPaths = useMemo(() => extractUncPaths(message.msg ?? ''), [message.msg]);
  const textBubble = !editing && visibleText.trim() && !messageRenderer && !richMarkdown &&
    !pollInfo && !rocketXSticker && !sharedSkill && !attachments.length && !message.urls?.length && !uncPaths.length;
  const openMessageUncPath = async (path: string): Promise<void> => {
    if (!isTauri) {
      toast.info(t('chat.message.uncDesktopOnly'));
      return;
    }
    try {
      await openUncPath(path);
    } catch (error) {
      toast.error(error, t('chat.message.openUncFailed'));
    }
  };

  const rawMenuItems: Array<MenuItem & { serverOnly?: boolean }> = [
    { label: t('chat.message.reply'), icon: Reply, serverOnly: true, onClick: () => setReplyTo(message) },
    ...(!inThread
      ? [
          {
            label: t('chat.message.replyInThread'),
            icon: MessageSquareText,
            serverOnly: true,
            onClick: () => void openThread(message.tmid ?? message._id),
          },
        ]
      : []),
    { label: t('chat.messageList.forward'), icon: Share2, serverOnly: true, onClick: () => setForwarding(true) },
    { label: t('chat.message.multiSelect'), icon: ListChecks, serverOnly: true, onClick: () => enterSelectMode(message._id) },
    {
      label: t('chat.message.addToBoard'),
      icon: SquareKanban,
      onClick: () => {
        void useChat
          .getState()
          .addKanbanCard(message.rid, { title: cardTitleFromMessage(message), sourceMid: message._id });
      },
    },
    ...(!inThread && discussionsEnabled
      ? [
          {
            label: t('chat.discussion.createTitle'),
            icon: MessagesSquare,
            serverOnly: true,
            onClick: () => setCreateDiscussionOpen(true),
          },
        ]
      : []),
    { label: copied ? t('common.copied') : t('common.copy'), icon: Copy, onClick: () => void copy() },
    { label: t('chat.message.copyLink'), icon: Link2, serverOnly: true, onClick: copyLink },
    ...(collectibleSticker
      ? [{ label: t('chat.message.saveSticker'), icon: SmilePlus, onClick: () => void collectSticker() }]
      : []),
    {
      label: inTodo ? t('chat.message.alreadyInTodos') : t('chat.message.markAsTodo'),
      icon: ListTodo,
      onClick: () => {
        if (inTodo) setModule('todos');
        else setTodoOpen(true);
      },
    },
    {
      label: t('chat.message.addToCalendar'),
      icon: CalendarPlus,
      onClick: () => setCalendarOpen(true),
    },
    {
      label: message.pinned ? t('chat.message.unpin') : t('chat.message.pin'),
      icon: Pin,
      serverOnly: true,
      onClick: () => void togglePin(message),
    },
    {
      label: message.starred?.some((s) => s._id === myId) ? t('chat.message.unstar') : t('chat.message.star'),
      icon: Star,
      onClick: () => void toggleStar(message),
    },
    { label: t('chat.message.createWorkItem'), icon: ClipboardList, onClick: () => setCreateWi(true) },
    ...(features.ai && getAiRuntimeProvider() === 'pi'
      ? [
          {
            label: aiExtracting ? t('chat.message.aiExtracting') : t('chat.message.aiExtractTodo'),
            icon: aiExtracting ? Loader2 : Sparkles,
            onClick: () => void extractWithAi('todo'),
          },
          {
            label: aiExtracting ? t('chat.message.aiExtracting') : t('chat.message.aiExtractWorkItem'),
            icon: aiExtracting ? Loader2 : Sparkles,
            onClick: () => void extractWithAi('workitem'),
          },
        ]
      : []),
    ...(canHandOverToButler ? [groupFollowup
      ? { label: t('chat.message.butlerFollowup'), icon: Bot, onClick: () => void handOverToButler() }
      : { label: t('chat.message.handOverToButler'), icon: Bot, onClick: () => void handOverToButler() }
    ] : []),
    ...extensionActions.map((action) => ({
      label: action.label,
      icon: action.icon,
      onClick: () => void action.run({ message }),
    })),
    ...(mine && message.msg && !agentSessionCard
      ? [{ label: t('common.edit'), icon: Pencil, onClick: () => setEditing(true) }]
      : []),
    ...(mine
      ? [{ label: t('common.delete'), icon: Trash2, danger: true, onClick: () => setConfirmDelete(true) }]
      : []),
  ];
  const menuItems: MenuItem[] = (
    isLanFile ? rawMenuItems.filter((item) => !item.serverOnly) : rawMenuItems
  ).map(({ serverOnly: _, ...item }) => item);

  const onContextMenu = (e: ReactMouseEvent) => {
    if (selectMode) {
      e.preventDefault();
      return;
    }
    // 附件卡片里的链接保持浏览器默认右键；发送中/失败的消息无菜单
    if ((e.target as HTMLElement).closest('a')) return;
    if (message.pending || message.failed) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };

  const hoverBtn = 'chat-icon-btn';
  const canOpenActions = !selectMode && !editing && !message.pending && !message.failed;

  return (
    <div
      ref={rootRef}
      data-message-id={message._id}
      data-chat-message={canOpenActions && !inThread ? '' : undefined}
      tabIndex={canOpenActions && !inThread ? -1 : undefined}
      onFocus={(event) => {
        if (event.target === event.currentTarget && event.target.matches(':focus-visible')) setKeyboardActions(true);
      }}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setKeyboardActions(false);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !canOpenActions || event.nativeEvent.isComposing) return;
        if (event.key !== 'Enter' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        setMenu({ x: visuallyMine ? bounds.right - 180 : bounds.left + 8, y: bounds.top + 22 });
      }}
      onContextMenu={onContextMenu}
      onMouseEnter={onBarEnter}
      onMouseLeave={onBarLeave}
      onClick={selectMode && !isLanFile && !message.pending && !message.failed ? () => toggleSelectMid(message._id) : undefined}
      className={`group flex gap-3 rounded-lg px-1 transition-colors duration-500 ${
        hostedAgentAnswer ? 'rocketx-agent-answer-row' : ''
      } ${visuallyGrouped ? 'mt-0.5' : 'mt-4'} ${visuallyMine ? 'flex-row-reverse' : ''} ${
        selected ? 'bg-primary-light' : highlighted ? 'bg-primary-light' : ''
      } ${selectMode ? 'cursor-pointer' : ''}`}
    >
      {/* 多选合并转发：勾选框（issue #16） */}
      {selectMode && !isLanFile && (
        <button
          type="button"
          aria-label={selected ? t('chat.message.deselectAria') : t('chat.message.selectAria')}
          onClick={(event) => {
            event.stopPropagation();
            toggleSelectMid(message._id);
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center self-center rounded-full"
        >
          <span
            className={`flex h-4.5 w-4.5 items-center justify-center rounded-full border transition ${
              selected ? 'border-primary bg-primary text-white' : 'border-line bg-surface-4'
            }`}
          >
            {selected && <Check size={12} strokeWidth={3} />}
          </span>
        </button>
      )}
      {/* 头像列：分组消息用占位保持对齐；点击弹个人卡片。多选态下整条只响应「选中」 */}
      {showAvatars && (
        <div className={`w-8 shrink-0 ${selectMode ? 'pointer-events-none' : ''}`}>
          {!visuallyGrouped && (
            hostedAgentAnswer ? (
              <span
                className="rocketx-agent-answer-avatar"
                data-role={hostedAgentRole ?? undefined}
                aria-hidden="true"
              >
                {hostedAgentRole === 'product' ? (
                  <Compass size={17} />
                ) : hostedAgentRole === 'architect' ? (
                  <Blocks size={17} />
                ) : hostedAgentRole === 'contrarian' ? (
                  <Zap size={17} />
                ) : hostedAgentRole === 'captain' ? (
                  <Sparkles size={17} />
                ) : (
                  <Bot size={17} />
                )}
              </span>
            ) : (
              <button onClick={() => setShowCard(true)} className="block cursor-pointer">
                {/* 自己的消息不点在线状态点（意义不大且总是在线） */}
                <Avatar
                  name={displayName}
                  username={message.u.username}
                  size={30}
                  status={mine ? undefined : senderStatus}
                />
              </button>
            )
          )}
        </div>
      )}

      <div
        className={`flex min-w-0 flex-col ${
          hostedAgentAnswer
            ? 'rocketx-agent-answer flex-1 items-stretch'
            : `${richMarkdown || !visuallyMine ? 'w-full' : 'max-w-[76%]'} ${visuallyMine ? 'items-end' : 'items-start'}`
        } ${
          selectMode ? 'pointer-events-none' : ''
        }`}
      >
        {!visuallyGrouped && (
          <div className={`mb-1 flex items-baseline gap-2 ${visuallyMine ? 'flex-row-reverse' : ''}`}>
            {hostedAgentAnswer ? (
              <>
                <span className="rocketx-agent-answer-provider">{hostedAgentAnswer.provider}</span>
                {hostedAgentAnswer.note && (
                  <span className="rocketx-agent-answer-note">{hostedAgentAnswer.note}</span>
                )}
              </>
            ) : (
              <span className="text-xs font-semibold text-ink">{mine ? '' : displayName}</span>
            )}
            <span className="text-xs tabular-nums text-ink-3">{time}</span>
          </div>
        )}

        <div className={`relative flex min-w-0 max-w-full items-end gap-2 ${hostedAgentAnswer || richMarkdown ? 'w-full' : ''} ${
          visuallyMine ? 'flex-row-reverse' : ''
        }`}>
          {/* 悬浮操作栏：整体浮在气泡上方（bottom-full = 底边贴气泡顶边），不再盖住本条
              第一行文字（issue #6）。停留 HOVER_DELAY_MS 才出现（issue #18.4）；
              表情面板/菜单打开时保持显示，免得选到一半栏没了。 */}
          {canOpenActions && (hoverActions || keyboardActions || !!picker || !!menu) && (
            <div
              className={`absolute bottom-full z-10 mb-0.5 flex ${
                visuallyMine ? 'right-0' : 'left-0'
              }`}
            >
              <div
                role="group"
                aria-label={t('chat.message.actions')}
                className="chat-message-actions relative flex items-center rounded-xl border border-line bg-panel p-1 shadow-card"
              >
                {QUICK_EMOJIS.map((e) => (
                  <button
                    key={e.code}
                    title={`:${e.code}:`}
                    className="chat-icon-btn text-base"
                    onClick={() => void toggleReaction(message._id, `:${e.code}:`)}
                  >
                    {e.char}
                  </button>
                ))}
                <button
                  title={t('chat.message.moreEmojis')}
                  className={hoverBtn}
                  onClick={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setPicker(picker ? null : { x: r.left, y: r.bottom + 4 });
                  }}
                >
                  <SmilePlus size={14} />
                </button>
                <div className="mx-0.5 h-4 w-px bg-line" />
                <button
                  title={t('chat.message.reply')}
                  className={isLanFile ? 'hidden' : hoverBtn}
                  onClick={() => setReplyTo(message)}
                >
                  <Reply size={14} />
                </button>
                {!inThread && !isLanFile && (
                  <button
                    title={t('chat.message.replyInThread')}
                    className={hoverBtn}
                    onClick={() => void openThread(message.tmid ?? message._id)}
                  >
                    <MessageSquareText size={14} />
                  </button>
                )}
                <button
                  title={t('chat.messageList.forward')}
                  className={isLanFile ? 'hidden' : hoverBtn}
                  onClick={() => setForwarding(true)}
                >
                  <Share2 size={14} />
                </button>
                {canHandOverToButler && !isLanFile ? (
                  <button
                    type="button"
                    draggable
                    title={groupFollowup ? t('chat.message.butlerFollowupTip') : t('chat.butlerBridge.dragMessageToButlerTooltip')}
                    aria-label={groupFollowup ? t('chat.message.butlerFollowup') : t('chat.butlerBridge.dragMessageToButlerAria')}
                    disabled={handingOver}
                    className={`${hoverBtn} cursor-grab active:cursor-grabbing`}
                    onDragStart={(e) => {
                      const state = useChat.getState();
                      const selectedIds = state.selectMode ? state.selectedMids : new Set<string>();
                      const picked = selectedIds.size > 0
                        ? (state.messages[message.rid] ?? []).filter((m) => selectedIds.has(m._id))
                        : [message];
                      const bundle = picked.length > 0 ? picked : [message];
                      writeChatToButlerDrag(e.dataTransfer, {
                        rid: message.rid,
                        roomName,
                        messages: bundle.map((m) => ({
                          mid: m._id,
                          sender: m.u.name || m.u.username,
                          username: m.u.username,
                          ts: tsMs(m.ts),
                          text: stripQuotePrefix(stripAgentSessionMarker(m.msg ?? '')),
                          ...(m.tmid ? { tmid: m.tmid } : {}),
                        })),
                      });
                    }}
                    onClick={() => void handOverToButler()}
                  >
                    <Bot size={14} />
                  </button>
                ) : null}
                <button
                  title={t('chat.area.more')}
                  className={hoverBtn}
                  aria-expanded={!!menu}
                  onMouseDown={(event) => { if (menu) event.stopPropagation(); }}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenu(menu ? null : { x: rect.left, y: rect.bottom + 4 });
                  }}
                >
                  {copied ? <Check size={14} className="text-success" /> : <MoreHorizontal size={14} />}
                </button>
              </div>
            </div>
          )}

          {/* 只给文本加气泡，附件、投票和富文本保留自己的排版。
              min-w-0：气泡是 flex 子项，默认 min-width:auto 会让不可断行的内容
              （长路径、长文件名）把整行顶宽，聊天区出现横向滚动条（issue #378）。 */}
          <div
            className={`min-w-0 text-sm leading-relaxed break-words ${
              hostedAgentAnswer
                ? 'rocketx-agent-answer-body w-full'
                : `whitespace-pre-wrap text-ink ${richMarkdown ? 'w-full' : ''} ${
                  textBubble ? (mine ? 'chat-bubble chat-bubble-mine' : 'chat-bubble') : ''
                }`
            }`}
          >
            {editing ? (
              <EditBox message={message} onDone={() => setEditing(false)} />
            ) : (
              <>
                {messageRenderer ? (
                  messageRenderer.render({ message })
                ) : (
                  <>
                <div className={collapsed ? 'max-h-60 overflow-hidden' : undefined}>
                {message.pinned && (
                  <span className="mr-1 inline-flex items-center text-primary" title={t('chat.message.pinnedBadge')}>
                    <Pin size={12} />
                  </span>
                )}
                {message.starred?.some((s) => s._id === myId) && (
                  <span className="mr-1 inline-flex items-center text-[#ff8800]" title={t('chat.message.starredBadge')}>
                    <Star size={12} fill="currentColor" />
                  </span>
                )}
                {inTodo && (
                  <button
                    onClick={() => setModule('todos')}
                    className="mr-1 inline-flex items-center text-primary"
                    title={t('chat.message.inTodoBadge')}
                  >
                    <ListTodo size={12} />
                  </button>
                )}
                {hostedAgentAnswer ? (
                  <>
                    {renderMarkdownDoc(parsedDecision?.cleanBody || hostedAgentAnswer.body, myUsername)}
                    {parsedDecision?.decision ? (
                      <RoundtableDecisionCard
                        rid={message.rid}
                        mid={message._id}
                        decision={parsedDecision.decision}
                      />
                    ) : null}
                  </>
                ) : pollInfo
                    ? <PollCard message={message} poll={pollInfo.poll} />
                    : rocketXSticker
                    ? (
                      <AuthImage
                        path={`/emoji-custom/${encodeURIComponent(rocketXSticker.name)}.${rocketXSticker.format}`}
                        alt={rocketXSticker.name}
                        className="block h-[72px] w-[72px] object-contain"
                        fallback={<span className="text-xs text-ink-3">{t('chat.message.stickerLoadFailed')}</span>}
                      />
                    )
                  : visibleText
                    ? renderMarkdown(visibleText, myUsername)
                    : null}
                {sharedSkill ? (
                  <div className="mt-2 rounded-xl border border-primary/30 bg-surface-4 p-2.5 text-xs shadow-raise">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Sparkles size={13} className="shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate font-semibold text-ink">{sharedSkill.name}</span>
                        <span className="rounded bg-fill-1 px-1.5 py-0.5 font-mono text-ink-3">/{sharedSkill.slug}</span>
                        <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
                          {sharedSkill.category}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={importingSharedSkill || importedSharedSkill}
                        onClick={() => {
                          setImportingSharedSkill(true);
                          void useButlerSkills
                            .getState()
                            .importMarkdown(sharedSkill.rawMarkdown)
                            .then(() => {
                              setImportedSharedSkill(true);
                              toast.success(t('chat.butlerBridge.importedSkillToast', { name: sharedSkill.name }));
                            })
                            .catch((err) => toast.error(err, t('chat.butlerBridge.importSkillFailed')))
                            .finally(() => setImportingSharedSkill(false));
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-white transition hover:bg-primary-hover disabled:opacity-60"
                      >
                        {importingSharedSkill ? (
                          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        ) : importedSharedSkill ? (
                          <Check size={11} aria-hidden="true" />
                        ) : (
                          <BookmarkPlus size={11} aria-hidden="true" />
                        )}
                        <span>
                          {t(importedSharedSkill ? 'chat.butlerBridge.importedSkillBtn' : 'chat.butlerBridge.importSkillBtn')}
                        </span>
                      </button>
                    </div>
                    {sharedSkill.description ? (
                      <p className="mt-1 text-ink-2">{sharedSkill.description}</p>
                    ) : null}
                  </div>
                ) : null}
                {!message.msg && !attachments.length ? (
                  <span className="text-ink-3">{t('chat.message.unsupportedType')}</span>
                ) : null}
                {intelligentUiSpecs.map((spec, idx) => (
                  <IntelligentUiView
                    key={`rcx-ui:${message._id}:${spec.id}:${idx}`}
                    spec={spec}
                    surface="room"
                    onSendReply={(replyText) => {
                      void useChat.getState().send(replyText, {
                        rid: message.rid,
                        tmid: message.tmid || message._id,
                      });
                    }}
                  />
                ))}
                {attachments.map((att, i) =>
                  (pollInfo && i === pollInfo.attIndex) || att.type === INTELLIGENT_UI_ATTACHMENT_TYPE ? null : (
                    <AttachmentCard
                      key={i}
                      att={att}
                      message={message}
                      source={{ rid: message.rid, roomName, messageId: message._id }}
                    />
                  ),
                )}
                {message.urls
                  ?.filter((u) => u.meta && Object.keys(u.meta).length > 0)
                  .slice(0, 2)
                  .map((u, i) => <UrlPreviewCard key={i} url={u.url} meta={u.meta!} />)}
                {uncPaths.map((uncPath) => (
                  <button
                    key={uncPath}
                    type="button"
                    title={isTauri ? t('chat.message.openUncTitle') : t('chat.message.uncDesktopOnly')}
                    onClick={() => setUncOpen(uncPath)}
                    className="mt-1 flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-left text-xs text-ink-2 transition hover:bg-fill-hover"
                  >
                    <FolderOpen size={12} className="shrink-0 text-ink-3" />
                    {/* 长路径必须能断行：truncate 的 nowrap 会把卡片的最小宽度顶成整条
                        路径的宽度，气泡跟着被撑开，整个聊天区出现横向滚动条
                        （issue #378）。断行 + 最多两行，完整路径在打开确认框里看。 */}
                    <span className="min-w-0 break-all line-clamp-2">{uncPath}</span>
                  </button>
                ))}
                {message.editedAt && <span className="ml-1 text-xs text-ink-3">{t('chat.message.editedTag')}</span>}
                </div>
                {longMessage && !editing && (
                  <button
                    onClick={() => setExpanded((v) => !v)}
                    className="mt-1 text-xs text-primary hover:underline"
                  >
                    {expanded
                      ? t('chat.message.collapse')
                      : t('chat.message.expandAll', { count: visibleText.length })}
                  </button>
                )}
                  </>
                )}
              </>
            )}
          </div>
          {visuallyGrouped && (
            <span className="pb-0.5 text-xs tabular-nums text-ink-3 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
              {time}
            </span>
          )}
          {/* 发送状态：发送中 / 失败可重试 */}
          {message.pending && (
            <Loader2 size={14} className="mb-1 shrink-0 animate-spin text-ink-3" />
          )}
          {message.rocketxOffline && !message.pending && !message.failed && (
            <span
              className="mb-0.5 shrink-0 text-xs text-ink-3"
              title={
                message.rocketxLanHash
                  ? t('chat.message.lanFileTooltip')
                  : t('chat.message.lanMsgTooltip')
              }
            >
              {message.rocketxLanBytesPerSecond
                ? t('chat.message.lanSpeed', { speed: fmtSize(message.rocketxLanBytesPerSecond) })
                : message.rocketxLanHash
                  ? t('chat.message.lanLocalOnly')
                  : t('chat.message.lanPendingSync')}
            </span>
          )}
          {message.failed && (
            <span className="mb-0.5 flex shrink-0 items-center gap-1">
              <button
                title={t('chat.message.failedRetryTooltip')}
                onClick={() => void resendMessage(message._id)}
                className="text-danger"
              >
                <AlertCircle size={14} />
              </button>
              <button
                title={t('chat.message.discardTooltip')}
                onClick={() => discardMessage(message._id)}
                className="text-ink-3 hover:text-danger"
              >
                <Trash2 size={12} />
              </button>
            </span>
          )}
        </div>

        {/* 已读回执：只在自己最后一条消息下显示（飞书交互） */}
        {mine && !message.pending && !message.failed && receipt?.mid === message._id && (
          <span
            className="mt-0.5 text-xs text-ink-3"
            title={receipt.users.map((u) => u.name || u.username).join(t('chat.common.listSep'))}
          >
            {roomType === 'd'
              ? receipt.users.length > 0
                ? t('chat.message.receiptRead')
                : t('chat.message.receiptUnread')
              : receipt.users.length > 0
                ? tp(receipt.users.length, 'chat.message.receiptReadByOne', 'chat.message.receiptReadByOther')
                : t('chat.message.receiptNone')}
          </span>
        )}

        {followupStatus ? (
          <MessageFollowupInlineBar
            message={message}
            inThread={inThread}
            selectMode={selectMode}
            settingsSection={features.mode === 'performance' ? 'desktop' : 'ai'}
            onOpenThread={(rootId) => void openThread(rootId)}
          />
        ) : null}

        {(!followupStatus || followupStatus === 'needs_setup') && !inThread && message.tcount ? (
          <button
            onClick={() => void openThread(message._id)}
            className="mt-1 flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <MessageSquareText size={14} />
            {tp(message.tcount, 'chat.message.threadRepliesOne', 'chat.message.threadRepliesOther')}
          </button>
        ) : null}

        {(!followupStatus || followupStatus === 'needs_setup') && !inThread && replyThreadId ? (
          <button
            onClick={() => void openThread(replyThreadId)}
            className="mt-1 flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <MessageSquareText size={14} />
            {t('chat.message.viewThread')}
          </button>
        ) : null}

        {pollInfo ? null : <Reactions message={message} />}
      </div>

      {/* 右侧留白，让长消息在全宽聊天区不顶满 */}
      <div className="w-10 shrink-0" />


      {picker && (
        <EmojiPicker
          pos={picker}
          onPick={(e) => {
            setPicker(null);
            void toggleReaction(message._id, `:${e.code}:`);
          }}
          onClose={() => setPicker(null)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}
      {forwarding && <ForwardDialog message={message} onClose={() => setForwarding(false)} />}
      {createDiscussionOpen && (
        <CreateDiscussionDialog
          message={message}
          onCreate={(name) => createDiscussionFrom(message, name)}
          onClose={() => setCreateDiscussionOpen(false)}
        />
      )}
      {calendarOpen && (
        <CalendarEventDialog
          defaultDate={todayKey()}
          defaultTitle={visibleText.slice(0, 60) || (message.file?.name ? t('chat.projection.filePrefix', { name: message.file.name }) : '')}
          origin={{
            kind: 'message',
            id: message._id,
            mid: message._id,
            rid: message.rid,
            label: `${roomName} · ${displayName}`,
          }}
          onClose={() => setCalendarOpen(false)}
        />
      )}
      {todoOpen && (
        <TodoDialog
          source={{
            rid: message.rid,
            mid: message._id,
            roomName,
            // 待办里存快照：原消息被删了也还看得懂当时是什么事
            excerpt: visibleText.slice(0, 200) ||
              (message.file?.name
                ? t('chat.projection.filePrefix', { name: message.file.name })
                : t('chat.projection.mediaAttachment')),
            author: displayName,
          }}
          onClose={() => setTodoOpen(false)}
        />
      )}
      {aiTodo && (
        <TodoDialog
          source={{
            rid: aiTodo.rid,
            mid: aiTodo.mid,
            roomName: aiTodo.roomName,
            excerpt: aiTodo.excerpt.slice(0, 200),
            author: aiTodo.author,
          }}
          initialNote={aiTodo.note}
          initialDue={aiTodo.due}
          onClose={() => setAiTodo(null)}
        />
      )}
      {showCard && (
        <UserCard
          user={{ username: message.u.username, name: message.u.name }}
          onClose={() => setShowCard(false)}
        />
      )}
      {uncOpen && (
        <UncOpenDialog
          path={uncOpen}
          onCancel={() => setUncOpen(null)}
          onConfirm={() => {
            setUncOpen(null);
            void openMessageUncPath(uncOpen);
          }}
        />
      )}
      {confirmDelete && (
        <ConfirmDeleteDialog
          onConfirm={() => {
            setConfirmDelete(false);
            void deleteMessage(message);
          }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {createWi && (
        <CreateWorkItemDialog
          defaultTitle={visibleText.slice(0, 200)}
          rid={message.rid}
          onClose={() => setCreateWi(false)}
        />
      )}
      {aiWorkItem && (
        <CreateWorkItemDialog
          defaultTitle={aiWorkItem.title}
          defaultDescription={aiWorkItem.description}
          defaultType={aiWorkItem.type}
          defaultTags={aiWorkItem.tags}
          rid={message.rid}
          onClose={() => setAiWorkItem(null)}
        />
      )}
    </div>
  );
}

/**
 * 每条消息都订阅 store，但列表里的"正在输入"、滚动等状态变化会重渲染父组件。
 * 消息对象在 store 里是不可变替换的（改一条只换那一条的引用），
 * 所以按引用比较即可挡掉整列表的无谓重渲染。
 */
export default memo(MessageItem);
