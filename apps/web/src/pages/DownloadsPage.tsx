import { useMemo, useState } from 'react';
import { ArrowLeft, Download, FileText, FolderOpen, Loader2, Search, Trash2 } from 'lucide-react';
import { useDownloadHistory } from '../stores/downloadHistory';
import { useUI } from '../stores/ui';
import { toast } from '../stores/toast';
import ProductivityFilter from '../components/ProductivityFilter';
import { ConfirmDialog } from '../components/Dialog';
import { isAbsoluteLocalPath } from '../lib/downloadHistory';
import { openDownloadedPath } from '../platform/desktopCommands';
import { useI18n, type ResolvedLocale } from '../i18n';
import { formatDateTime } from '../i18n/format';

function completedAtLabel(value: number, locale: ResolvedLocale): string {
  return formatDateTime(
    value,
    {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    },
    locale,
  );
}

export default function DownloadsPage() {
  const { t, locale } = useI18n();
  const records = useDownloadHistory((state) => state.history.records);
  const clear = useDownloadHistory((state) => state.clear);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const matching = useMemo(() => !term ? records : records.filter((record) =>
    [record.fileName, record.path, record.source?.roomName].some((field) => field?.toLocaleLowerCase().includes(term)),
  ), [records, term]);

  const openRecord = async (id: string, path: string, reveal: boolean) => {
    if (!isAbsoluteLocalPath(path)) {
      toast.error(t('pages.downloads.invalidPath'));
      return;
    }
    setBusy(`${id}:${reveal ? 'reveal' : 'open'}`);
    try {
      await openDownloadedPath(path, reveal);
    } catch (error) {
      toast.error(error, t(reveal ? 'pages.downloads.openFolderFailed' : 'pages.downloads.openFileFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="organizer-page">
      <header className="organizer-heading">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => useUI.getState().setModule('messages')}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-3 transition hover:bg-fill-hover hover:text-ink"
          >
            <ArrowLeft size={14} />
            <span>{t('nav.module.messages')}</span>
          </button>
          <h1>{t('pages.downloads.title')}</h1>
        </div>
        {records.length > 0 && !term && (
          <button
            onClick={() => setConfirmClear(true)}
            disabled={busy !== null}
            className="organizer-link is-destructive ml-auto"
          >
            <Trash2 size={14} />
            {t('pages.downloads.clearHistory')}
          </button>
        )}
      </header>

      {records.length > 0 && (
        <div className="organizer-toolbar">
          <p className="min-w-48 flex-1 text-xs text-ink-3">{t('pages.downloads.subtitle')}</p>
          <ProductivityFilter value={query} onChange={setQuery} label={t('pages.downloads.filter')} />
        </div>
      )}

      <div className="organizer-list">
        {matching.length === 0 && (
          <div className="organizer-empty" role="status">
            {term ? <Search size={32} strokeWidth={1.5} /> : <Download size={32} strokeWidth={1.5} />}
            <h2>{t(term ? 'nav.search.noResults' : 'pages.downloads.emptyTitle')}</h2>
            {term ? (
              <button type="button" className="organizer-link" onClick={() => setQuery('')}>
                {t('pages.filter.clear')}
              </button>
            ) : <p>{t('pages.downloads.emptyHint')}</p>}
          </div>
        )}
        {matching.map((record) => (
          <div key={record.id} className="organizer-row flex items-center gap-3.5 py-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-fill-2 text-ink-2">
              <FileText size={19} strokeWidth={1.6} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-ink" title={record.fileName}>
                {record.fileName}
              </div>
              <div className="mt-0.5 truncate text-xs text-ink-3" title={record.path}>
                {record.path}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                {record.source && (
                  <span
                    className="truncate rounded-md bg-fill-1 px-1.5 py-0.5"
                    title={`${record.source.roomName} · ${record.source.messageId}`}
                  >
                    {t('pages.downloads.source', { roomName: record.source.roomName })}
                  </span>
                )}
                <span>{completedAtLabel(record.completedAt, locale)}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                data-list-entry
                onClick={() => void openRecord(record.id, record.path, false)}
                disabled={busy !== null}
                aria-busy={busy === `${record.id}:open`}
                className="organizer-link"
              >
                {busy === `${record.id}:open` && <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />}
                {t('pages.downloads.openFile')}
              </button>
              <button
                onClick={() => void openRecord(record.id, record.path, true)}
                disabled={busy !== null}
                aria-busy={busy === `${record.id}:reveal`}
                className="organizer-link"
              >
                {busy === `${record.id}:reveal`
                  ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
                  : <FolderOpen size={14} />}
                {t('pages.downloads.openFolder')}
              </button>
            </div>
          </div>
        ))}
      </div>

      {confirmClear && (
        <ConfirmDialog
          title={t('pages.downloads.confirmClearTitle')}
          message={t('pages.downloads.confirmClearMessage')}
          confirmLabel={t('pages.downloads.clearHistory')}
          onConfirm={() => {
            clear();
            setConfirmClear(false);
            toast.success(t('pages.downloads.cleared'));
          }}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </main>
  );
}
