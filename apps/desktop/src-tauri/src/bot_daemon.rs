use std::{
    ffi::OsString,
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, OnceLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use rusqlite::{
    params, params_from_iter, types::Value, Connection, ErrorCode, OpenFlags, OptionalExtension,
    TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

pub const BOT_VETO_QUEUE_DB_FILENAME: &str = "bot_veto_queue.sqlite";
pub const DEFAULT_VETO_DELAY_SECONDS: i64 = 3_600;
pub const MIN_VETO_DELAY_SECONDS: i64 = 30;
pub const MAX_VETO_DELAY_SECONDS: i64 = 86_400;
pub const DEFAULT_DAEMON_POLL_INTERVAL_MS: u64 = 3_000;
pub const DEFAULT_LOOKAROUND_TICK_INTERVAL_MS: i64 = 60_000;
const STARTUP_LOOKAROUND_GRACE_MS: i64 = 15_000;
const WAKEUP_REEMIT_INTERVAL_MS: i64 = 30_000;

const MAX_ACCOUNT_SCOPE_CHARS: usize = 256;
const MAX_BOT_ID_CHARS: usize = 128;
const MAX_ACTION_ID_CHARS: usize = 128;
const MAX_TITLE_CHARS: usize = 200;
const MAX_SUMMARY_CHARS: usize = 2_000;
const MAX_REASON_CHARS: usize = 1_000;
const MAX_PAYLOAD_JSON_BYTES: usize = 64 * 1024;
const MAX_EVIDENCE_JSON_BYTES: usize = 32 * 1024;
const DEFAULT_LIST_LIMIT: usize = 50;
const MAX_LIST_LIMIT: usize = 200;

pub const EVENT_BOT_VETO_READY: &str = "butler-bot-veto-ready";
pub const EVENT_BOT_WAKEUP_PENDING: &str = "butler-bot-wakeup-pending";
pub const EVENT_BOT_LOOKAROUND_TICK: &str = "butler-bot-lookaround-tick";

const VETO_ACTION_COLUMNS: &str = "id, account_scope, bot_id, kind, title, summary, payload_json, evidence_json, delay_seconds, status, created_at, expires_at, resolved_at, resolved_reason, updated_at";

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS bot_veto_actions (
        id TEXT PRIMARY KEY,
        account_scope TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN (
            'delegate_worker',
            'git_push_pr',
            'external_reply',
            'handover_workspace',
            'rule_promotion'
        )),
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        evidence_json TEXT,
        delay_seconds INTEGER NOT NULL CHECK (delay_seconds >= 30 AND delay_seconds <= 86400),
        status TEXT NOT NULL CHECK (status IN (
            'pending',
            'ready_to_execute',
            'executed',
            'vetoed',
            'failed'
        )),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        resolved_at INTEGER,
        resolved_reason TEXT,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_veto_actions_scope_status_expires
        ON bot_veto_actions(account_scope, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_bot_veto_actions_status_expires
        ON bot_veto_actions(status, expires_at);
";

static VETO_DB_INIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn veto_init_lock() -> &'static Mutex<()> {
    VETO_DB_INIT_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotVetoActionRecord {
    pub id: String,
    pub account_scope: String,
    pub bot_id: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub payload_json: String,
    pub evidence_json: Option<String>,
    pub delay_seconds: i64,
    pub status: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub resolved_at: Option<i64>,
    pub resolved_reason: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotVetoEnqueueInput {
    #[serde(default)]
    pub id: Option<String>,
    pub account_scope: String,
    pub bot_id: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub payload_json: String,
    #[serde(default)]
    pub evidence_json: Option<String>,
    #[serde(default)]
    pub delay_seconds: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotDaemonStatus {
    pub running: bool,
    pub enabled: bool,
    pub poll_interval_ms: u64,
    pub last_tick_at: Option<i64>,
    pub pending_mailbox_count: u64,
    pub pending_veto_count: u64,
    pub ready_veto_count: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotVetoReadyEvent {
    pub id: String,
    pub account_scope: String,
    pub bot_id: String,
    pub kind: String,
    pub title: String,
    pub timestamp_ms: i64,
}

impl BotVetoReadyEvent {
    fn from_record(record: &BotVetoActionRecord, timestamp_ms: i64) -> Self {
        Self {
            id: record.id.clone(),
            account_scope: record.account_scope.clone(),
            bot_id: record.bot_id.clone(),
            kind: record.kind.clone(),
            title: record.title.clone(),
            timestamp_ms,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotWakeupPendingEvent {
    pub pending_count: u64,
    pub latest_message_id: Option<String>,
    pub timestamp_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotLookAroundTickEvent {
    pub tick_at: i64,
    pub interval_ms: i64,
}

#[derive(Clone, Copy, Debug)]
struct DaemonTickSchedule {
    poll_interval: Duration,
    lookaround_interval_ms: i64,
    lookaround_startup_grace_ms: i64,
}

impl Default for DaemonTickSchedule {
    fn default() -> Self {
        Self::with_poll(Duration::from_millis(DEFAULT_DAEMON_POLL_INTERVAL_MS))
    }
}

impl DaemonTickSchedule {
    fn with_poll(poll_interval: Duration) -> Self {
        Self {
            poll_interval,
            lookaround_interval_ms: DEFAULT_LOOKAROUND_TICK_INTERVAL_MS,
            lookaround_startup_grace_ms: STARTUP_LOOKAROUND_GRACE_MS,
        }
    }
}

pub fn should_emit_lookaround_tick(last_emitted_ms: i64, now_ms: i64, interval_ms: i64) -> bool {
    if interval_ms <= 0 || now_ms < last_emitted_ms {
        return false;
    }
    now_ms.saturating_sub(last_emitted_ms) >= interval_ms
}

fn initial_lookaround_anchor_ms(now_ms: i64, interval_ms: i64, startup_grace_ms: i64) -> i64 {
    let interval = interval_ms.max(0);
    let grace = startup_grace_ms.clamp(0, interval);
    now_ms.saturating_sub(interval.saturating_sub(grace))
}

fn next_lookaround_tick_event(
    last_emitted_ms: &mut i64,
    enabled: bool,
    now_ms: i64,
    interval_ms: i64,
) -> Option<BotLookAroundTickEvent> {
    if !enabled || interval_ms <= 0 {
        return None;
    }
    if now_ms < *last_emitted_ms {
        // Re-anchor on backward clock skew so future ticks recover after interval_ms.
        *last_emitted_ms = now_ms;
        return None;
    }
    if should_emit_lookaround_tick(*last_emitted_ms, now_ms, interval_ms) {
        *last_emitted_ms = now_ms;
        Some(BotLookAroundTickEvent {
            tick_at: now_ms,
            interval_ms,
        })
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MailboxProbeSummary {
    pending_count: u64,
    latest_message_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LastWakeupSnapshot {
    pending_count: u64,
    latest_message_id: Option<String>,
    emitted_at_ms: i64,
}

#[derive(Debug)]
struct DaemonMetrics {
    poll_interval_ms: u64,
    last_tick_at: Option<i64>,
    pending_mailbox_count: u64,
    last_error: Option<String>,
    last_wakeup: Option<LastWakeupSnapshot>,
}

struct DaemonInner {
    running: AtomicBool,
    enabled: AtomicBool,
    stop_requested: AtomicBool,
    metrics: Mutex<DaemonMetrics>,
    wake_lock: Mutex<u64>,
    wake_cvar: Condvar,
}

impl DaemonInner {
    fn new(poll_interval_ms: u64) -> Self {
        Self {
            running: AtomicBool::new(false),
            enabled: AtomicBool::new(true),
            stop_requested: AtomicBool::new(false),
            metrics: Mutex::new(DaemonMetrics {
                poll_interval_ms,
                last_tick_at: None,
                pending_mailbox_count: 0,
                last_error: None,
                last_wakeup: None,
            }),
            wake_lock: Mutex::new(0),
            wake_cvar: Condvar::new(),
        }
    }

    fn notify_worker(&self) {
        {
            let mut generation = self
                .wake_lock
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *generation = generation.wrapping_add(1);
        }
        self.wake_cvar.notify_all();
    }

    fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        self.notify_worker();
    }

    fn snapshot_status(
        &self,
        pending_mailbox_override: Option<u64>,
        pending_veto_count: u64,
        ready_veto_count: u64,
    ) -> BotDaemonStatus {
        let running = self.running.load(Ordering::SeqCst);
        let enabled = self.enabled.load(Ordering::SeqCst);
        let metrics = self
            .metrics
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        BotDaemonStatus {
            running,
            enabled,
            poll_interval_ms: metrics.poll_interval_ms,
            last_tick_at: metrics.last_tick_at,
            pending_mailbox_count: pending_mailbox_override
                .unwrap_or(metrics.pending_mailbox_count),
            pending_veto_count,
            ready_veto_count,
            last_error: metrics.last_error.clone(),
        }
    }
}

struct RunningFlagGuard(Arc<DaemonInner>);

impl Drop for RunningFlagGuard {
    fn drop(&mut self) {
        self.0.running.store(false, Ordering::SeqCst);
    }
}

pub struct BotDaemonState {
    inner: Arc<DaemonInner>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Default for BotDaemonState {
    fn default() -> Self {
        Self::new()
    }
}

impl BotDaemonState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(DaemonInner::new(DEFAULT_DAEMON_POLL_INTERVAL_MS)),
            worker: Mutex::new(None),
        }
    }

    fn inner_arc(&self) -> Arc<DaemonInner> {
        Arc::clone(&self.inner)
    }

    fn start_with_callbacks<FV, FW, FL>(
        &self,
        app_data_dir: PathBuf,
        schedule: DaemonTickSchedule,
        mut emit_veto_ready: FV,
        mut emit_wakeup_pending: FW,
        mut emit_lookaround_tick: FL,
    ) -> Result<(), String>
    where
        FV: FnMut(BotVetoReadyEvent) + Send + 'static,
        FW: FnMut(BotWakeupPendingEvent) + Send + 'static,
        FL: FnMut(BotLookAroundTickEvent) + Send + 'static,
    {
        let clean_dir = guard_app_data_dir(&app_data_dir, false)?;
        let poll_interval = schedule.poll_interval.max(Duration::from_millis(1));
        let poll_interval_ms = poll_interval.as_millis().min(u128::from(u64::MAX)) as u64;
        let lookaround_interval_ms = schedule.lookaround_interval_ms;
        let lookaround_startup_grace_ms = schedule.lookaround_startup_grace_ms;

        let mut worker_slot = self
            .worker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = worker_slot.as_ref() {
            if !existing.is_finished() && !self.inner.stop_requested.load(Ordering::SeqCst) {
                return Ok(());
            }
            if let Some(finished) = worker_slot.take() {
                let _ = finished.join();
            }
        }

        self.inner.stop_requested.store(false, Ordering::SeqCst);
        {
            let mut metrics = self
                .inner
                .metrics
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            metrics.poll_interval_ms = poll_interval_ms;
            metrics.last_error = None;
            metrics.last_wakeup = None;
        }
        self.inner.running.store(true, Ordering::SeqCst);

        let thread_inner = Arc::clone(&self.inner);
        let handle = thread::Builder::new()
            .name("rocketx-bot-daemon".to_string())
            .spawn(move || {
                let _running_guard = RunningFlagGuard(Arc::clone(&thread_inner));
                let mut last_lookaround_tick_ms = initial_lookaround_anchor_ms(
                    now_epoch_ms(),
                    lookaround_interval_ms,
                    lookaround_startup_grace_ms,
                );
                loop {
                    if thread_inner.stop_requested.load(Ordering::SeqCst) {
                        break;
                    }
                    if !thread_inner.enabled.load(Ordering::SeqCst) {
                        let mut guard = thread_inner
                            .wake_lock
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        while !thread_inner.stop_requested.load(Ordering::SeqCst)
                            && !thread_inner.enabled.load(Ordering::SeqCst)
                        {
                            guard = thread_inner
                                .wake_cvar
                                .wait(guard)
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                        }
                        continue;
                    }

                    let tick_now_ms = now_epoch_ms();
                    let (ready_events, wakeup_event) =
                        run_single_tick(&thread_inner, &clean_dir, tick_now_ms);
                    let lookaround_event = next_lookaround_tick_event(
                        &mut last_lookaround_tick_ms,
                        thread_inner.enabled.load(Ordering::SeqCst),
                        tick_now_ms,
                        lookaround_interval_ms,
                    );

                    for event in ready_events {
                        emit_veto_ready(event);
                    }
                    if let Some(event) = wakeup_event {
                        emit_wakeup_pending(event);
                    }
                    if let Some(event) = lookaround_event {
                        emit_lookaround_tick(event);
                    }

                    let deadline = Instant::now() + poll_interval;
                    let mut guard = thread_inner
                        .wake_lock
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let start_gen = *guard;
                    loop {
                        if thread_inner.stop_requested.load(Ordering::SeqCst) || *guard != start_gen
                        {
                            break;
                        }
                        let now = Instant::now();
                        if now >= deadline {
                            break;
                        }
                        let (next_guard, wait_res) = thread_inner
                            .wake_cvar
                            .wait_timeout(guard, deadline.saturating_duration_since(now))
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        guard = next_guard;
                        if wait_res.timed_out() {
                            break;
                        }
                    }
                }
            })
            .map_err(|error| {
                self.inner.running.store(false, Ordering::SeqCst);
                format!("failed to spawn bot wakeup daemon thread: {error}")
            })?;

        *worker_slot = Some(handle);
        Ok(())
    }

    pub fn shutdown(&self) {
        self.inner.stop_requested.store(true, Ordering::SeqCst);
        self.inner.notify_worker();
        let handle = {
            let mut worker_slot = self
                .worker
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            worker_slot.take()
        };
        if let Some(handle) = handle {
            let _ = handle.join();
        }
        self.inner.running.store(false, Ordering::SeqCst);
    }
}

impl Drop for BotDaemonState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn ensure_started(app: &tauri::AppHandle) -> Result<(), String> {
    let app_data_dir = app_base_dir(app)?;
    let state = app.state::<BotDaemonState>();
    let veto_app = app.clone();
    let wakeup_app = app.clone();
    let lookaround_app = app.clone();
    state.start_with_callbacks(
        app_data_dir,
        DaemonTickSchedule::default(),
        move |event| {
            let _ = veto_app.emit(EVENT_BOT_VETO_READY, event);
        },
        move |event| {
            let _ = wakeup_app.emit(EVENT_BOT_WAKEUP_PENDING, event);
        },
        move |event| {
            let _ = lookaround_app.emit(EVENT_BOT_LOOKAROUND_TICK, event);
        },
    )
}

pub fn shutdown_bot_daemon(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<BotDaemonState>() {
        state.shutdown();
    }
}

fn app_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve app data directory: {error}"))
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn veto_db_path(app_data_dir: &Path) -> PathBuf {
    strip_trailing_separators_path(app_data_dir).join(BOT_VETO_QUEUE_DB_FILENAME)
}

fn mailbox_db_path(app_data_dir: &Path) -> PathBuf {
    strip_trailing_separators_path(app_data_dir)
        .join(crate::dispatch_mailbox::DISPATCH_MAILBOX_DB_FILENAME)
}

fn strip_trailing_separators_str(raw: &str) -> &str {
    let mut s = raw;
    while s.len() > 1 && (s.ends_with('/') || s.ends_with('\\')) {
        let bytes = s.as_bytes();
        // Preserve Windows drive roots such as "C:\" or "C:/".
        if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            break;
        }
        // Preserve Windows verbatim drive roots such as "\\?\C:\".
        if bytes.len() == 7
            && s.starts_with(r"\\?\")
            && bytes[4].is_ascii_alphabetic()
            && bytes[5] == b':'
        {
            break;
        }
        s = &s[..s.len() - 1];
    }
    s
}

fn strip_trailing_separators_path(path: &Path) -> PathBuf {
    if let Some(text) = path.to_str() {
        PathBuf::from(strip_trailing_separators_str(text))
    } else {
        path.components().collect()
    }
}

fn ends_with_path_separator(path: &Path) -> bool {
    path.to_str()
        .is_some_and(|text| text.ends_with('/') || text.ends_with('\\'))
}

fn contains_parent_dir(path: &Path) -> bool {
    path.components()
        .any(|component| matches!(component, Component::ParentDir))
        || path
            .to_str()
            .is_some_and(|text| text.split(['/', '\\']).any(|segment| segment == ".."))
}

fn is_symlink_or_reparse(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn reject_symlink_dir(path: &Path, label: &str) -> Result<(), String> {
    let clean = strip_trailing_separators_path(path);
    match fs::symlink_metadata(&clean) {
        Ok(meta) => {
            if is_symlink_or_reparse(&meta) {
                return Err(format!(
                    "refusing symlinked or reparse-point directory for {label}"
                ));
            }
            if !meta.file_type().is_dir() {
                return Err(format!("{label} path is not a directory"));
            }
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("failed to inspect {label} metadata: {err}")),
    }
}

fn reject_symlink_file(path: &Path, label: &str) -> Result<bool, String> {
    if ends_with_path_separator(path) {
        return Err(format!("{label} path must not end with a path separator"));
    }
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if is_symlink_or_reparse(&meta) {
                return Err(format!(
                    "refusing symlinked or reparse-point file for {label}"
                ));
            }
            if !meta.file_type().is_file() {
                return Err(format!("{label} path is not a regular file"));
            }
            Ok(true)
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!("failed to inspect {label} metadata: {err}")),
    }
}

fn sqlite_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut raw = OsString::from(db_path.as_os_str());
    raw.push(suffix);
    PathBuf::from(raw)
}

fn guard_app_data_dir(app_data_dir: &Path, create_if_missing: bool) -> Result<PathBuf, String> {
    if app_data_dir.as_os_str().is_empty() {
        return Err("app data directory path must not be empty".to_string());
    }
    if contains_parent_dir(app_data_dir) {
        return Err("app data directory must not contain parent traversal ('..')".to_string());
    }
    let clean = strip_trailing_separators_path(app_data_dir);
    reject_symlink_dir(&clean, "app data directory")?;
    if create_if_missing {
        fs::create_dir_all(&clean)
            .map_err(|error| format!("failed to create app data directory: {error}"))?;
        reject_symlink_dir(&clean, "app data directory")?;
    }
    Ok(clean)
}

fn guard_sqlite_path(
    db_path: &Path,
    label: &str,
    create_parent: bool,
) -> Result<(PathBuf, bool), String> {
    if db_path.as_os_str().is_empty() {
        return Err(format!("{label} path must not be empty"));
    }
    if ends_with_path_separator(db_path) {
        return Err(format!("{label} path must not end with a path separator"));
    }
    if contains_parent_dir(db_path) {
        return Err(format!(
            "{label} path must not contain parent traversal ('..')"
        ));
    }
    let parent = db_path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .ok_or_else(|| format!("{label} path is missing a parent directory"))?;
    let clean_parent = guard_app_data_dir(parent, create_parent)?;
    let file_name = db_path
        .file_name()
        .ok_or_else(|| format!("{label} path is missing a filename"))?;
    let clean_db = clean_parent.join(file_name);

    let exists = reject_symlink_file(&clean_db, label)?;
    let _ = reject_symlink_file(&sqlite_sidecar_path(&clean_db, "-wal"), "SQLite WAL file")?;
    let _ = reject_symlink_file(&sqlite_sidecar_path(&clean_db, "-shm"), "SQLite SHM file")?;
    Ok((clean_db, exists))
}

fn open_veto_connection(db_path: &Path) -> Result<Connection, String> {
    let _guard = veto_init_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let (clean_db, _) = guard_sqlite_path(db_path, "bot veto queue database", true)?;
    let connection = Connection::open(&clean_db)
        .map_err(|error| format!("failed to open bot veto queue database: {error}"))?;
    connection
        .execute_batch(
            "PRAGMA busy_timeout = 5000;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|error| format!("failed to configure bot veto queue WAL pragmas: {error}"))?;
    connection
        .execute_batch(SCHEMA_SQL)
        .map_err(|error| format!("failed to initialize bot veto queue schema: {error}"))?;
    Ok(connection)
}

fn validate_single_line_required(
    field: &str,
    raw: &str,
    max_chars: usize,
) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err(format!(
            "veto field '{field}' must not contain control characters"
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("veto field '{field}' must not be empty"));
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "veto field '{field}' exceeds max length ({max_chars} chars)"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_single_line(
    field: &str,
    raw: Option<String>,
    max_chars: usize,
) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.chars().any(char::is_control) {
        return Err(format!(
            "veto field '{field}' must not contain control characters"
        ));
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "veto field '{field}' exceeds max length ({max_chars} chars)"
        ));
    }
    Ok(Some(trimmed.to_string()))
}

fn contains_disallowed_multiline_control(raw: &str) -> bool {
    raw.chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

fn validate_multiline_required(field: &str, raw: &str, max_chars: usize) -> Result<String, String> {
    if contains_disallowed_multiline_control(raw) {
        return Err(format!(
            "veto field '{field}' must not contain control characters"
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("veto field '{field}' must not be empty"));
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "veto field '{field}' exceeds max length ({max_chars} chars)"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_reason(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if contains_disallowed_multiline_control(&value) {
        return Err("veto field 'reason' must not contain control characters".to_string());
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_REASON_CHARS {
        return Err(format!(
            "veto field 'reason' exceeds max length ({MAX_REASON_CHARS} chars)"
        ));
    }
    reject_secret_pattern("reason", trimmed)?;
    Ok(Some(trimmed.to_string()))
}

fn validate_account_scope(raw: &str) -> Result<String, String> {
    validate_single_line_required("accountScope", raw, MAX_ACCOUNT_SCOPE_CHARS)
}

fn validate_bot_id(raw: &str) -> Result<String, String> {
    validate_single_line_required("botId", raw, MAX_BOT_ID_CHARS)
}

fn validate_action_id(raw: &str) -> Result<String, String> {
    validate_single_line_required("id", raw, MAX_ACTION_ID_CHARS)
}

fn validate_kind(raw: &str) -> Result<&'static str, String> {
    if raw.chars().any(char::is_control) {
        return Err("veto field 'kind' must not contain control characters".to_string());
    }
    match raw.trim() {
        "delegate_worker" => Ok("delegate_worker"),
        "git_push_pr" => Ok("git_push_pr"),
        "external_reply" => Ok("external_reply"),
        "handover_workspace" => Ok("handover_workspace"),
        "rule_promotion" => Ok("rule_promotion"),
        other => Err(format!(
            "unsupported veto action kind '{other}' (expected delegate_worker|git_push_pr|external_reply|handover_workspace|rule_promotion)"
        )),
    }
}

fn validate_status(raw: &str) -> Result<&'static str, String> {
    if raw.chars().any(char::is_control) {
        return Err("veto field 'status' must not contain control characters".to_string());
    }
    match raw.trim() {
        "pending" => Ok("pending"),
        "ready_to_execute" => Ok("ready_to_execute"),
        "executed" => Ok("executed"),
        "vetoed" => Ok("vetoed"),
        "failed" => Ok("failed"),
        other => Err(format!(
            "unsupported veto action status '{other}' (expected pending|ready_to_execute|executed|vetoed|failed)"
        )),
    }
}

fn reject_secret_pattern(field: &str, value: &str) -> Result<(), String> {
    if let Some(secret_kind) = crate::bot_registry::detect_secret_pattern(value) {
        return Err(format!(
            "veto field '{field}' rejected: potential secret detected ({secret_kind})"
        ));
    }
    Ok(())
}

fn reject_secret_in_json_value(field: &str, root: &serde_json::Value) -> Result<(), String> {
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node {
            serde_json::Value::String(text) => reject_secret_pattern(field, text)?,
            serde_json::Value::Array(items) => stack.extend(items.iter()),
            serde_json::Value::Object(map) => {
                for (key, val) in map {
                    reject_secret_pattern(field, key)?;
                    stack.push(val);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_json_string(field: &str, raw: &str, max_bytes: usize) -> Result<String, String> {
    if raw.len() > max_bytes {
        return Err(format!(
            "veto field '{field}' exceeds max size of {max_bytes} bytes (got {} bytes)",
            raw.len()
        ));
    }
    if raw.trim().is_empty() {
        return Err(format!("veto field '{field}' must not be empty"));
    }
    reject_secret_pattern(field, raw)?;
    let parsed = serde_json::from_str::<serde_json::Value>(raw)
        .map_err(|error| format!("veto field '{field}' must be valid JSON: {error}"))?;
    reject_secret_in_json_value(field, &parsed)?;
    Ok(raw.to_string())
}

fn validate_delay_seconds(raw: Option<i64>) -> Result<i64, String> {
    let delay = raw.unwrap_or(DEFAULT_VETO_DELAY_SECONDS);
    if !(MIN_VETO_DELAY_SECONDS..=MAX_VETO_DELAY_SECONDS).contains(&delay) {
        return Err(format!(
            "veto field 'delaySeconds' out of range ({delay}): must be between {MIN_VETO_DELAY_SECONDS} and {MAX_VETO_DELAY_SECONDS} seconds"
        ));
    }
    Ok(delay)
}

fn map_veto_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BotVetoActionRecord> {
    Ok(BotVetoActionRecord {
        id: row.get(0)?,
        account_scope: row.get(1)?,
        bot_id: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        summary: row.get(5)?,
        payload_json: row.get(6)?,
        evidence_json: row.get(7)?,
        delay_seconds: row.get(8)?,
        status: row.get(9)?,
        created_at: row.get(10)?,
        expires_at: row.get(11)?,
        resolved_at: row.get(12)?,
        resolved_reason: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn query_scoped_status(
    tx: &rusqlite::Transaction<'_>,
    account_scope: &str,
    id: &str,
) -> Result<Option<String>, String> {
    tx.query_row(
        "SELECT status FROM bot_veto_actions WHERE id = ?1 AND account_scope = ?2",
        params![id, account_scope],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| format!("failed to inspect veto action status: {error}"))
}

fn query_scoped_record(
    tx: &rusqlite::Transaction<'_>,
    account_scope: &str,
    id: &str,
) -> Result<BotVetoActionRecord, String> {
    let sql = format!(
        "SELECT {VETO_ACTION_COLUMNS} FROM bot_veto_actions WHERE id = ?1 AND account_scope = ?2"
    );
    tx.query_row(&sql, params![id, account_scope], map_veto_row)
        .map_err(|error| format!("failed to load updated veto action '{id}': {error}"))
}

pub fn enqueue_veto_action_at(
    db_path: &Path,
    input: BotVetoEnqueueInput,
    now_ms: i64,
) -> Result<BotVetoActionRecord, String> {
    let explicit_id = validate_optional_single_line("id", input.id, MAX_ACTION_ID_CHARS)?;
    let account_scope = validate_account_scope(&input.account_scope)?;
    let bot_id = validate_bot_id(&input.bot_id)?;
    let kind = validate_kind(&input.kind)?;
    let title = validate_single_line_required("title", &input.title, MAX_TITLE_CHARS)?;
    let summary = validate_multiline_required("summary", &input.summary, MAX_SUMMARY_CHARS)?;
    reject_secret_pattern("title", &title)?;
    reject_secret_pattern("summary", &summary)?;
    let payload_json =
        validate_json_string("payloadJson", &input.payload_json, MAX_PAYLOAD_JSON_BYTES)?;
    let evidence_json = match input.evidence_json {
        Some(raw) => Some(validate_json_string(
            "evidenceJson",
            &raw,
            MAX_EVIDENCE_JSON_BYTES,
        )?),
        None => None,
    };
    let delay_seconds = validate_delay_seconds(input.delay_seconds)?;
    let delay_ms = delay_seconds
        .checked_mul(1_000)
        .ok_or_else(|| "veto delaySeconds overflow".to_string())?;
    let expires_at = now_ms
        .checked_add(delay_ms)
        .ok_or_else(|| "veto expiresAt timestamp overflow".to_string())?;
    let id = explicit_id.unwrap_or_else(|| format!("veto-{}", uuid::Uuid::new_v4().simple()));

    let mut connection = open_veto_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin veto enqueue transaction: {error}"))?;

    tx.execute(
        "INSERT INTO bot_veto_actions (
            id, account_scope, bot_id, kind, title, summary,
            payload_json, evidence_json, delay_seconds, status,
            created_at, expires_at, resolved_at, resolved_reason, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?11, NULL, NULL, ?10)",
        params![
            &id,
            &account_scope,
            &bot_id,
            kind,
            &title,
            &summary,
            &payload_json,
            &evidence_json,
            delay_seconds,
            now_ms,
            expires_at,
        ],
    )
    .map_err(|error| match error {
        rusqlite::Error::SqliteFailure(sqlite_err, _)
            if sqlite_err.code == ErrorCode::ConstraintViolation =>
        {
            "failed to enqueue veto action: duplicate or invalid action id".to_string()
        }
        other => format!("failed to enqueue veto action: {other}"),
    })?;

    tx.commit()
        .map_err(|error| format!("failed to commit veto enqueue transaction: {error}"))?;

    Ok(BotVetoActionRecord {
        id,
        account_scope,
        bot_id,
        kind: kind.to_string(),
        title,
        summary,
        payload_json,
        evidence_json,
        delay_seconds,
        status: "pending".to_string(),
        created_at: now_ms,
        expires_at,
        resolved_at: None,
        resolved_reason: None,
        updated_at: now_ms,
    })
}

pub fn list_veto_actions_at(
    db_path: &Path,
    account_scope: &str,
    status: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<BotVetoActionRecord>, String> {
    let account_scope = validate_account_scope(account_scope)?;
    let status_filter = match status {
        Some(raw) => {
            if raw.chars().any(char::is_control) {
                return Err("veto field 'status' must not contain control characters".to_string());
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(validate_status(trimmed)?.to_string())
            }
        }
        None => None,
    };
    let bounded_limit = limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT);

    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Ok(Vec::new());
    }

    let connection = open_veto_connection(db_path)?;
    let mut sql =
        format!("SELECT {VETO_ACTION_COLUMNS} FROM bot_veto_actions WHERE account_scope = ?");
    let mut values: Vec<Value> = vec![Value::Text(account_scope)];
    if let Some(status_value) = status_filter {
        sql.push_str(" AND status = ?");
        values.push(Value::Text(status_value));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT ?");
    values.push(Value::Integer(bounded_limit as i64));

    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("failed to prepare veto list query: {error}"))?;
    let rows = statement
        .query_map(params_from_iter(values), map_veto_row)
        .map_err(|error| format!("failed to execute veto list query: {error}"))?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(|error| format!("failed to decode veto action row: {error}"))?);
    }
    Ok(records)
}

pub fn promote_expired_veto_actions_at(
    db_path: &Path,
    now_ms: i64,
) -> Result<Vec<BotVetoActionRecord>, String> {
    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Ok(Vec::new());
    }

    let mut connection = open_veto_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin veto promotion transaction: {error}"))?;

    let sql = format!(
        "UPDATE bot_veto_actions
         SET status = 'ready_to_execute', updated_at = ?1
         WHERE status = 'pending' AND expires_at <= ?1
         RETURNING {VETO_ACTION_COLUMNS}"
    );
    let mut promoted = {
        let mut statement = tx
            .prepare(&sql)
            .map_err(|error| format!("failed to prepare veto promotion statement: {error}"))?;
        let rows = statement
            .query_map(params![now_ms], map_veto_row)
            .map_err(|error| format!("failed to promote expired veto actions: {error}"))?;
        let mut items = Vec::new();
        for row in rows {
            items.push(
                row.map_err(|error| format!("failed to decode promoted veto action row: {error}"))?,
            );
        }
        items
    };

    tx.commit()
        .map_err(|error| format!("failed to commit veto promotion transaction: {error}"))?;

    promoted.sort_by(|a, b| {
        a.expires_at
            .cmp(&b.expires_at)
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(promoted)
}

pub fn cancel_veto_action_at(
    db_path: &Path,
    account_scope: &str,
    id: &str,
    reason: Option<String>,
    now_ms: i64,
) -> Result<BotVetoActionRecord, String> {
    let account_scope = validate_account_scope(account_scope)?;
    let id = validate_action_id(id)?;
    let reason = validate_optional_reason(reason)?;

    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Err(format!("veto action not found: '{id}'"));
    }

    let mut connection = open_veto_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin veto cancel transaction: {error}"))?;

    let changed = tx
        .execute(
            "UPDATE bot_veto_actions
             SET status = 'vetoed',
                 resolved_at = ?1,
                 resolved_reason = ?2,
                 updated_at = ?1
             WHERE id = ?3 AND account_scope = ?4 AND status = 'pending'",
            params![now_ms, &reason, &id, &account_scope],
        )
        .map_err(|error| format!("failed to cancel veto action '{id}': {error}"))?;

    if changed != 1 {
        return match query_scoped_status(&tx, &account_scope, &id)? {
            Some(current_status) => Err(format!(
                "cannot cancel veto action '{id}': current status is '{current_status}' (expected 'pending')"
            )),
            None => Err(format!("veto action not found: '{id}'")),
        };
    }

    let record = query_scoped_record(&tx, &account_scope, &id)?;
    tx.commit()
        .map_err(|error| format!("failed to commit veto cancel transaction: {error}"))?;
    Ok(record)
}

pub fn approve_veto_now_at(
    db_path: &Path,
    account_scope: &str,
    id: &str,
    now_ms: i64,
) -> Result<BotVetoActionRecord, String> {
    let account_scope = validate_account_scope(account_scope)?;
    let id = validate_action_id(id)?;

    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Err(format!("veto action not found: '{id}'"));
    }

    let mut connection = open_veto_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin veto approve transaction: {error}"))?;

    let changed = tx
        .execute(
            "UPDATE bot_veto_actions
             SET status = 'ready_to_execute',
                 updated_at = ?1
             WHERE id = ?2 AND account_scope = ?3 AND status = 'pending'",
            params![now_ms, &id, &account_scope],
        )
        .map_err(|error| format!("failed to approve veto action '{id}': {error}"))?;

    if changed != 1 {
        return match query_scoped_status(&tx, &account_scope, &id)? {
            Some(current_status) => Err(format!(
                "cannot approve veto action '{id}': current status is '{current_status}' (expected 'pending')"
            )),
            None => Err(format!("veto action not found: '{id}'")),
        };
    }

    let record = query_scoped_record(&tx, &account_scope, &id)?;
    tx.commit()
        .map_err(|error| format!("failed to commit veto approve transaction: {error}"))?;
    Ok(record)
}

pub fn mark_veto_outcome_at(
    db_path: &Path,
    account_scope: &str,
    id: &str,
    executed: bool,
    reason: Option<String>,
    now_ms: i64,
) -> Result<BotVetoActionRecord, String> {
    let account_scope = validate_account_scope(account_scope)?;
    let id = validate_action_id(id)?;
    let reason = validate_optional_reason(reason)?;
    let target_status = if executed { "executed" } else { "failed" };

    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Err(format!("veto action not found: '{id}'"));
    }

    let mut connection = open_veto_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin veto outcome transaction: {error}"))?;

    let changed = tx
        .execute(
            "UPDATE bot_veto_actions
             SET status = ?1,
                 resolved_at = ?2,
                 resolved_reason = ?3,
                 updated_at = ?2
             WHERE id = ?4 AND account_scope = ?5 AND status = 'ready_to_execute'",
            params![target_status, now_ms, &reason, &id, &account_scope],
        )
        .map_err(|error| format!("failed to mark veto outcome for '{id}': {error}"))?;

    if changed != 1 {
        return match query_scoped_status(&tx, &account_scope, &id)? {
            Some(current_status) => Err(format!(
                "cannot mark outcome for veto action '{id}': current status is '{current_status}' (expected 'ready_to_execute')"
            )),
            None => Err(format!("veto action not found: '{id}'")),
        };
    }

    let record = query_scoped_record(&tx, &account_scope, &id)?;
    tx.commit()
        .map_err(|error| format!("failed to commit veto outcome transaction: {error}"))?;
    Ok(record)
}

fn count_scoped_veto_actions_at(db_path: &Path, account_scope: &str) -> Result<(u64, u64), String> {
    let account_scope = validate_account_scope(account_scope)?;
    let (_, exists) = guard_sqlite_path(db_path, "bot veto queue database", false)?;
    if !exists {
        return Ok((0, 0));
    }
    let connection = open_veto_connection(db_path)?;
    let (pending, ready): (i64, i64) = connection
        .query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'ready_to_execute' THEN 1 ELSE 0 END), 0)
             FROM bot_veto_actions
             WHERE account_scope = ?1",
            params![&account_scope],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("failed to count veto actions: {error}"))?;
    Ok((pending.max(0) as u64, ready.max(0) as u64))
}

fn probe_dispatch_mailbox_at(db_path: &Path) -> Result<MailboxProbeSummary, String> {
    let (clean_db, exists) = guard_sqlite_path(db_path, "dispatch mailbox database", false)?;
    if !exists {
        return Ok(MailboxProbeSummary {
            pending_count: 0,
            latest_message_id: None,
        });
    }

    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = Connection::open_with_flags(&clean_db, flags)
        .map_err(|error| format!("failed to open dispatch mailbox read-only: {error}"))?;
    connection
        .busy_timeout(Duration::from_millis(5_000))
        .map_err(|error| format!("failed to set dispatch mailbox busy timeout: {error}"))?;
    let _ = connection.execute_batch("PRAGMA query_only = ON;");

    let has_table: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mailbox_messages' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to inspect dispatch mailbox schema: {error}"))?;
    if has_table.is_none() {
        return Ok(MailboxProbeSummary {
            pending_count: 0,
            latest_message_id: None,
        });
    }

    let (count, latest_id): (i64, Option<String>) = connection
        .query_row(
            "SELECT
                (SELECT COUNT(*) FROM mailbox_messages WHERE status IN ('pending', 'delivered')),
                (SELECT id FROM mailbox_messages
                 WHERE status IN ('pending', 'delivered')
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("failed to probe dispatch mailbox counts: {error}"))?;

    Ok(MailboxProbeSummary {
        pending_count: count.max(0) as u64,
        latest_message_id: if count > 0 { latest_id } else { None },
    })
}

fn next_wakeup_event(
    last_wakeup: &mut Option<LastWakeupSnapshot>,
    summary: &MailboxProbeSummary,
    now_ms: i64,
) -> Option<BotWakeupPendingEvent> {
    if summary.pending_count == 0 {
        *last_wakeup = None;
        return None;
    }

    let should_emit = match last_wakeup.as_ref() {
        None => true,
        Some(prev) => {
            prev.pending_count != summary.pending_count
                || prev.latest_message_id != summary.latest_message_id
                || now_ms.saturating_sub(prev.emitted_at_ms) > WAKEUP_REEMIT_INTERVAL_MS
        }
    };

    if should_emit {
        *last_wakeup = Some(LastWakeupSnapshot {
            pending_count: summary.pending_count,
            latest_message_id: summary.latest_message_id.clone(),
            emitted_at_ms: now_ms,
        });
        Some(BotWakeupPendingEvent {
            pending_count: summary.pending_count,
            latest_message_id: summary.latest_message_id.clone(),
            timestamp_ms: now_ms,
        })
    } else {
        None
    }
}

fn run_single_tick(
    inner: &DaemonInner,
    app_data_dir: &Path,
    now_ms: i64,
) -> (Vec<BotVetoReadyEvent>, Option<BotWakeupPendingEvent>) {
    let veto_db = veto_db_path(app_data_dir);
    let mailbox_db = mailbox_db_path(app_data_dir);

    let veto_res = promote_expired_veto_actions_at(&veto_db, now_ms);
    let mailbox_res = probe_dispatch_mailbox_at(&mailbox_db);

    let mut errors = Vec::new();
    let ready_events = match veto_res {
        Ok(rows) => rows
            .iter()
            .map(|record| BotVetoReadyEvent::from_record(record, now_ms))
            .collect(),
        Err(error) => {
            errors.push(format!("veto: {error}"));
            Vec::new()
        }
    };
    let mailbox_summary = match mailbox_res {
        Ok(summary) => Some(summary),
        Err(error) => {
            errors.push(format!("mailbox: {error}"));
            None
        }
    };
    let combined_error = if errors.is_empty() {
        None
    } else {
        Some(errors.join("; "))
    };

    // Never hold the daemon metrics mutex across disk/SQLite I/O or Tauri event emission.
    let wakeup_event = {
        let mut metrics = inner
            .metrics
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        metrics.last_tick_at = Some(now_ms);
        metrics.last_error = combined_error;
        if let Some(ref summary) = mailbox_summary {
            metrics.pending_mailbox_count = summary.pending_count;
            next_wakeup_event(&mut metrics.last_wakeup, summary, now_ms)
        } else {
            None
        }
    };

    (ready_events, wakeup_event)
}

// ---- Tauri Command Layer (all SQLite I/O offloaded to spawn_blocking) ----

#[tauri::command]
pub async fn butler_bot_daemon_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, BotDaemonState>,
    account_scope: String,
) -> Result<BotDaemonStatus, String> {
    let base_dir = app_base_dir(&app)?;
    let inner = state.inner_arc();
    tauri::async_runtime::spawn_blocking(move || {
        let scope = validate_account_scope(&account_scope)?;
        let (pending_veto_count, ready_veto_count) =
            count_scoped_veto_actions_at(&veto_db_path(&base_dir), &scope)?;
        let mailbox_summary = probe_dispatch_mailbox_at(&mailbox_db_path(&base_dir))?;
        Ok(inner.snapshot_status(
            Some(mailbox_summary.pending_count),
            pending_veto_count,
            ready_veto_count,
        ))
    })
    .await
    .map_err(|error| format!("bot daemon status task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_bot_daemon_set_enabled(
    app: tauri::AppHandle,
    state: tauri::State<'_, BotDaemonState>,
    enabled: bool,
) -> Result<BotDaemonStatus, String> {
    let base_dir = app_base_dir(&app)?;
    let inner = state.inner_arc();
    tauri::async_runtime::spawn_blocking(move || {
        let mailbox_summary = probe_dispatch_mailbox_at(&mailbox_db_path(&base_dir))?;
        inner.set_enabled(enabled);
        // Veto counts remain 0 here because no accountScope is provided; this avoids
        // disclosing another account's pending/ready veto counts across scopes.
        Ok(inner.snapshot_status(Some(mailbox_summary.pending_count), 0, 0))
    })
    .await
    .map_err(|error| format!("bot daemon set_enabled task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_bot_veto_enqueue(
    app: tauri::AppHandle,
    input: BotVetoEnqueueInput,
) -> Result<BotVetoActionRecord, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        enqueue_veto_action_at(&veto_db_path(&base_dir), input, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("bot veto enqueue task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_bot_veto_list(
    app: tauri::AppHandle,
    account_scope: String,
    status: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<BotVetoActionRecord>, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        list_veto_actions_at(
            &veto_db_path(&base_dir),
            &account_scope,
            status.as_deref(),
            limit,
        )
    })
    .await
    .map_err(|error| format!("bot veto list task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_bot_veto_cancel(
    app: tauri::AppHandle,
    account_scope: String,
    id: String,
    reason: Option<String>,
) -> Result<BotVetoActionRecord, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        cancel_veto_action_at(
            &veto_db_path(&base_dir),
            &account_scope,
            &id,
            reason,
            now_epoch_ms(),
        )
    })
    .await
    .map_err(|error| format!("bot veto cancel task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_bot_veto_approve_now(
    app: tauri::AppHandle,
    account_scope: String,
    id: String,
) -> Result<BotVetoActionRecord, String> {
    let base_dir = app_base_dir(&app)?;
    let record = tauri::async_runtime::spawn_blocking(move || {
        approve_veto_now_at(
            &veto_db_path(&base_dir),
            &account_scope,
            &id,
            now_epoch_ms(),
        )
    })
    .await
    .map_err(|error| format!("bot veto approve_now task failed: {error}"))??;

    let _ = app.emit(
        EVENT_BOT_VETO_READY,
        BotVetoReadyEvent::from_record(&record, record.updated_at),
    );
    Ok(record)
}

#[tauri::command]
pub async fn butler_bot_veto_mark_outcome(
    app: tauri::AppHandle,
    account_scope: String,
    id: String,
    executed: bool,
    reason: Option<String>,
) -> Result<BotVetoActionRecord, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        mark_veto_outcome_at(
            &veto_db_path(&base_dir),
            &account_scope,
            &id,
            executed,
            reason,
            now_epoch_ms(),
        )
    })
    .await
    .map_err(|error| format!("bot veto mark_outcome task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dispatch_mailbox::{send_mailbox_message_at, MailboxSendInput};
    use std::sync::Barrier;

    struct TempDaemonDir {
        dir: PathBuf,
    }

    impl TempDaemonDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("rcx-bot-daemon-{label}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }

        fn path(&self) -> &Path {
            &self.dir
        }

        fn veto_db(&self) -> PathBuf {
            veto_db_path(&self.dir)
        }

        fn mailbox_db(&self) -> PathBuf {
            mailbox_db_path(&self.dir)
        }
    }

    impl Drop for TempDaemonDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn sample_input(scope: &str) -> BotVetoEnqueueInput {
        BotVetoEnqueueInput {
            id: None,
            account_scope: scope.to_string(),
            bot_id: "bot:butler".to_string(),
            kind: "git_push_pr".to_string(),
            title: "Push feature branch and open PR".to_string(),
            summary: "All tests passed; ready to push after veto window.".to_string(),
            payload_json: r#"{"branch":"feat/bot-daemon","prTitle":"Add daemon"}"#.to_string(),
            evidence_json: Some(r#"{"testsPassed":42}"#.to_string()),
            delay_seconds: None,
        }
    }

    fn create_test_dir_link(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            if std::os::windows::fs::symlink_dir(target, link).is_ok() {
                return true;
            }
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .is_ok_and(|out| out.status.success())
        }
    }

    fn create_test_file_link(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(target, link).is_ok()
        }
    }

    #[test]
    fn enqueue_defaults_to_3600s_and_enforces_validation_bounds_json_and_secrets() {
        let tmp = TempDaemonDir::new("enqueue-validation");
        let db = tmp.veto_db();
        let now = 1_700_000_000_000_i64;

        // Default delay_seconds = 3600
        let created = enqueue_veto_action_at(&db, sample_input("alice@chat.local"), now).unwrap();
        assert!(created.id.starts_with("veto-"));
        assert_eq!(created.delay_seconds, 3_600);
        assert_eq!(created.status, "pending");
        assert_eq!(created.created_at, now);
        assert_eq!(created.expires_at, now + 3_600_000);
        assert_eq!(created.updated_at, now);
        assert_eq!(created.resolved_at, None);
        assert_eq!(created.resolved_reason, None);

        // Verify WAL mode is active
        let conn = Connection::open(&db).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");
        drop(conn);

        // Exact boundary values: 30s and 86400s succeed
        let mut min_input = sample_input("alice@chat.local");
        min_input.delay_seconds = Some(30);
        let min_rec = enqueue_veto_action_at(&db, min_input, now).unwrap();
        assert_eq!(min_rec.delay_seconds, 30);
        assert_eq!(min_rec.expires_at, now + 30_000);

        let mut max_input = sample_input("alice@chat.local");
        max_input.delay_seconds = Some(86_400);
        let max_rec = enqueue_veto_action_at(&db, max_input, now).unwrap();
        assert_eq!(max_rec.delay_seconds, 86_400);
        assert_eq!(max_rec.expires_at, now + 86_400_000);

        // All 5 supported kinds accepted
        for kind in [
            "delegate_worker",
            "git_push_pr",
            "external_reply",
            "handover_workspace",
            "rule_promotion",
        ] {
            let mut input = sample_input("alice@chat.local");
            input.kind = kind.to_string();
            assert_eq!(enqueue_veto_action_at(&db, input, now).unwrap().kind, kind);
        }

        // Out-of-range delay rejected
        for bad_delay in [-10, 0, 1, 29, 86_401, 1_000_000] {
            let mut input = sample_input("alice@chat.local");
            input.delay_seconds = Some(bad_delay);
            let err = enqueue_veto_action_at(&db, input, now).unwrap_err();
            assert!(
                err.contains("delaySeconds"),
                "expected delaySeconds error for {bad_delay}, got: {err}"
            );
        }

        // Invalid kind rejected
        let mut bad_kind = sample_input("alice@chat.local");
        bad_kind.kind = "delete_database".to_string();
        assert!(enqueue_veto_action_at(&db, bad_kind, now).is_err());

        // Invalid account_scope / bot_id / control chars / oversized title & summary
        let mut empty_scope = sample_input("   ");
        empty_scope.title = "Valid".to_string();
        assert!(enqueue_veto_action_at(&db, empty_scope, now).is_err());

        let ctrl_scope = sample_input("alice\n@chat.local");
        assert!(enqueue_veto_action_at(&db, ctrl_scope, now).is_err());

        let long_scope = sample_input(&"a".repeat(257));
        assert!(enqueue_veto_action_at(&db, long_scope, now).is_err());

        let mut long_bot = sample_input("alice@chat.local");
        long_bot.bot_id = "b".repeat(129);
        assert!(enqueue_veto_action_at(&db, long_bot, now).is_err());

        let mut ctrl_bot = sample_input("alice@chat.local");
        ctrl_bot.bot_id = "bot:\x00evil".to_string();
        assert!(enqueue_veto_action_at(&db, ctrl_bot, now).is_err());

        let mut long_title = sample_input("alice@chat.local");
        long_title.title = "t".repeat(201);
        assert!(enqueue_veto_action_at(&db, long_title, now).is_err());

        let mut long_summary = sample_input("alice@chat.local");
        long_summary.summary = "s".repeat(2_001);
        assert!(enqueue_veto_action_at(&db, long_summary, now).is_err());

        // Multiline summary with \n / \t allowed, NUL rejected
        let mut multiline_ok = sample_input("alice@chat.local");
        multiline_ok.summary = "Line 1\n\tLine 2".to_string();
        assert!(enqueue_veto_action_at(&db, multiline_ok, now).is_ok());

        let mut multiline_bad = sample_input("alice@chat.local");
        multiline_bad.summary = "Line 1\x07bell".to_string();
        assert!(enqueue_veto_action_at(&db, multiline_bad, now).is_err());

        // Invalid or oversized JSON rejected
        let mut bad_payload = sample_input("alice@chat.local");
        bad_payload.payload_json = "{not-valid-json".to_string();
        assert!(enqueue_veto_action_at(&db, bad_payload, now).is_err());

        let mut huge_payload = sample_input("alice@chat.local");
        huge_payload.payload_json = format!(r#"{{"pad":"{}"}}"#, "x".repeat(64 * 1024));
        assert!(enqueue_veto_action_at(&db, huge_payload, now).is_err());

        let mut bad_evidence = sample_input("alice@chat.local");
        bad_evidence.evidence_json = Some("   ".to_string());
        assert!(enqueue_veto_action_at(&db, bad_evidence, now).is_err());

        let mut huge_evidence = sample_input("alice@chat.local");
        huge_evidence.evidence_json = Some(format!(r#"{{"pad":"{}"}}"#, "y".repeat(32 * 1024)));
        assert!(enqueue_veto_action_at(&db, huge_evidence, now).is_err());

        // Secret patterns rejected in both title and summary without echoing the secret
        let secret_token = "sk-liveSecretToken987654321";
        let mut secret_title = sample_input("alice@chat.local");
        secret_title.title = format!("Deploy with {secret_token}");
        let title_err = enqueue_veto_action_at(&db, secret_title, now).unwrap_err();
        assert!(title_err.contains("secret"));
        assert!(!title_err.contains(secret_token));

        let gh_token = "ghp_abcDEF1234567890";
        let mut secret_summary = sample_input("alice@chat.local");
        secret_summary.summary = format!("Use token {gh_token} to push");
        let summary_err = enqueue_veto_action_at(&db, secret_summary, now).unwrap_err();
        assert!(summary_err.contains("secret"));
        assert!(!summary_err.contains(gh_token));

        // Secret patterns rejected in payload_json (raw, PEM, and JSON unicode-escaped) without echoing
        let aws_key = "AKIAIOSFODNN7EXAMPLE";
        let mut secret_payload = sample_input("alice@chat.local");
        secret_payload.payload_json = format!(r#"{{"nested":{{"aws":"{aws_key}"}}}}"#);
        let payload_err = enqueue_veto_action_at(&db, secret_payload, now).unwrap_err();
        assert!(payload_err.contains("payloadJson"));
        assert!(payload_err.contains("secret"));
        assert!(!payload_err.contains(aws_key));

        let mut pem_payload = sample_input("alice@chat.local");
        pem_payload.payload_json =
            r#"{"key":"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqh\n-----END PRIVATE KEY-----"}"#
                .to_string();
        let pem_err = enqueue_veto_action_at(&db, pem_payload, now).unwrap_err();
        assert!(pem_err.contains("payloadJson"));
        assert!(pem_err.contains("secret"));
        assert!(!pem_err.contains("MIIEvQIBADANBgkqh"));

        let mut escaped_payload = sample_input("alice@chat.local");
        escaped_payload.payload_json = r#"{"token":"\u0073k-escapedSecret987654"}"#.to_string();
        let escaped_err = enqueue_veto_action_at(&db, escaped_payload, now).unwrap_err();
        assert!(escaped_err.contains("payloadJson"));
        assert!(escaped_err.contains("secret"));
        assert!(!escaped_err.contains("escapedSecret987654"));

        // Secret patterns rejected in evidence_json without echoing
        let bearer_token = "Bearer superSecretJwtToken12345";
        let mut secret_evidence = sample_input("alice@chat.local");
        secret_evidence.evidence_json = Some(format!(r#"{{"auth":"{bearer_token}"}}"#));
        let evidence_err = enqueue_veto_action_at(&db, secret_evidence, now).unwrap_err();
        assert!(evidence_err.contains("evidenceJson"));
        assert!(evidence_err.contains("secret"));
        assert!(!evidence_err.contains("superSecretJwtToken12345"));

        // Secret patterns rejected in cancel and outcome reasons without echoing or mutating status
        let reason_guard_rec =
            enqueue_veto_action_at(&db, sample_input("reason-guard@chat.local"), now).unwrap();
        let cancel_secret_err = cancel_veto_action_at(
            &db,
            "reason-guard@chat.local",
            &reason_guard_rec.id,
            Some(format!("aborted: {bearer_token}")),
            now + 1,
        )
        .unwrap_err();
        assert!(cancel_secret_err.contains("reason"));
        assert!(cancel_secret_err.contains("secret"));
        assert!(!cancel_secret_err.contains("superSecretJwtToken12345"));
        let still_pending =
            list_veto_actions_at(&db, "reason-guard@chat.local", Some("pending"), None).unwrap();
        assert_eq!(still_pending.len(), 1);

        approve_veto_now_at(
            &db,
            "reason-guard@chat.local",
            &reason_guard_rec.id,
            now + 2,
        )
        .unwrap();
        let outcome_secret_err = mark_veto_outcome_at(
            &db,
            "reason-guard@chat.local",
            &reason_guard_rec.id,
            false,
            Some(format!("failed with {gh_token}")),
            now + 3,
        )
        .unwrap_err();
        assert!(outcome_secret_err.contains("reason"));
        assert!(outcome_secret_err.contains("secret"));
        assert!(!outcome_secret_err.contains(gh_token));
        let still_ready = list_veto_actions_at(
            &db,
            "reason-guard@chat.local",
            Some("ready_to_execute"),
            None,
        )
        .unwrap();
        assert_eq!(still_ready.len(), 1);

        // Duplicate explicit ID rejected across scopes without leaking details
        let mut explicit = sample_input("alice@chat.local");
        explicit.id = Some("veto-fixed-id-1".to_string());
        enqueue_veto_action_at(&db, explicit, now).unwrap();

        let mut dup = sample_input("bob@chat.local");
        dup.id = Some("veto-fixed-id-1".to_string());
        assert!(enqueue_veto_action_at(&db, dup, now).is_err());

        // List limit clamping (default 50, min 1, max 200)
        let listed = list_veto_actions_at(&db, "alice@chat.local", None, Some(2)).unwrap();
        assert_eq!(listed.len(), 2);
        let listed_zero = list_veto_actions_at(&db, "alice@chat.local", None, Some(0)).unwrap();
        assert_eq!(listed_zero.len(), 1);
        assert!(list_veto_actions_at(&db, "alice@chat.local", Some("invalid"), None).is_err());

        // Absent DB read/mutation calls stay read-clean without creating files
        let fresh_tmp = TempDaemonDir::new("absent-veto-db");
        let fresh_db = fresh_tmp.veto_db();
        assert!(
            list_veto_actions_at(&fresh_db, "alice@chat.local", None, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            cancel_veto_action_at(&fresh_db, "alice@chat.local", "veto-missing", None, now)
                .is_err()
        );
        assert!(approve_veto_now_at(&fresh_db, "alice@chat.local", "veto-missing", now).is_err());
        assert!(mark_veto_outcome_at(
            &fresh_db,
            "alice@chat.local",
            "veto-missing",
            true,
            None,
            now
        )
        .is_err());
        assert!(!fresh_db.exists());
    }

    #[test]
    fn mailbox_probe_handles_absent_empty_and_filters_active_statuses() {
        let tmp = TempDaemonDir::new("mailbox-probe");
        let mbx = tmp.mailbox_db();

        // Absent file -> zero error, zero count
        let absent = probe_dispatch_mailbox_at(&mbx).unwrap();
        assert_eq!(absent.pending_count, 0);
        assert_eq!(absent.latest_message_id, None);
        assert!(!mbx.exists());

        // Empty 0-byte file before schema creation -> zero error, zero count
        fs::write(&mbx, b"").unwrap();
        let empty_file = probe_dispatch_mailbox_at(&mbx).unwrap();
        assert_eq!(empty_file.pending_count, 0);
        assert_eq!(empty_file.latest_message_id, None);
        let _ = fs::remove_file(&mbx);

        // Insert pending ('ask') + delivered ('worker_done'), then reply to resolve the 'ask'
        let ask = send_mailbox_message_at(
            &mbx,
            MailboxSendInput {
                id: Some("mbx-ask-1".to_string()),
                thread_id: None,
                task_id: "t1".to_string(),
                dispatch_id: "d1".to_string(),
                kind: "ask".to_string(),
                sender_id: "worker-a".to_string(),
                recipient_id: "bot:butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"q":1}"#.to_string(),
                reply_to_id: None,
            },
            1_000,
        )
        .unwrap();
        assert_eq!(ask.status, "pending");

        let done = send_mailbox_message_at(
            &mbx,
            MailboxSendInput {
                id: Some("mbx-done-2".to_string()),
                thread_id: None,
                task_id: "t1".to_string(),
                dispatch_id: "d1".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-a".to_string(),
                recipient_id: "bot:butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"ok":true}"#.to_string(),
                reply_to_id: None,
            },
            2_000,
        )
        .unwrap();
        assert_eq!(done.status, "delivered");

        let two_active = probe_dispatch_mailbox_at(&mbx).unwrap();
        assert_eq!(two_active.pending_count, 2);
        assert_eq!(two_active.latest_message_id.as_deref(), Some("mbx-done-2"));

        // Mark both resolved/rejected_stale directly -> active count drops to 0
        let conn = Connection::open(&mbx).unwrap();
        conn.execute(
            "UPDATE mailbox_messages SET status = 'resolved' WHERE id = 'mbx-ask-1'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE mailbox_messages SET status = 'rejected_stale' WHERE id = 'mbx-done-2'",
            [],
        )
        .unwrap();
        drop(conn);

        let cleared = probe_dispatch_mailbox_at(&mbx).unwrap();
        assert_eq!(cleared.pending_count, 0);
        assert_eq!(cleared.latest_message_id, None);
    }

    #[test]
    fn daemon_status_and_events_serialize_with_exact_camel_case_keys() {
        let status = BotDaemonStatus {
            running: true,
            enabled: true,
            poll_interval_ms: 3_000,
            last_tick_at: Some(1_700_000_000_000),
            pending_mailbox_count: 2,
            pending_veto_count: 3,
            ready_veto_count: 1,
            last_error: None,
        };
        let status_json = serde_json::to_value(&status).unwrap();
        assert_eq!(status_json["running"], true);
        assert_eq!(status_json["enabled"], true);
        assert_eq!(status_json["pollIntervalMs"], 3_000);
        assert_eq!(status_json["lastTickAt"], 1_700_000_000_000_i64);
        assert_eq!(status_json["pendingMailboxCount"], 2);
        assert_eq!(status_json["pendingVetoCount"], 3);
        assert_eq!(status_json["readyVetoCount"], 1);
        assert!(status_json.get("lastError").is_some());

        let ready_evt = serde_json::to_value(BotVetoReadyEvent {
            id: "veto-1".to_string(),
            account_scope: "alice@local".to_string(),
            bot_id: "bot:butler".to_string(),
            kind: "git_push_pr".to_string(),
            title: "Push PR".to_string(),
            timestamp_ms: 42,
        })
        .unwrap();
        assert_eq!(ready_evt["accountScope"], "alice@local");
        assert_eq!(ready_evt["botId"], "bot:butler");
        assert_eq!(ready_evt["timestampMs"], 42);

        let wake_evt = serde_json::to_value(BotWakeupPendingEvent {
            pending_count: 4,
            latest_message_id: Some("mbx-9".to_string()),
            timestamp_ms: 99,
        })
        .unwrap();
        assert_eq!(wake_evt["pendingCount"], 4);
        assert_eq!(wake_evt["latestMessageId"], "mbx-9");
        assert_eq!(wake_evt["timestampMs"], 99);
    }

    #[test]
    fn cancel_vs_promote_expired_atomic_cas_race_safety() {
        let tmp = TempDaemonDir::new("cas-race");
        let db = tmp.veto_db();
        let base_now = 1_700_000_000_000_i64;

        // Deterministic checks first
        let mut item = sample_input("alice@chat.local");
        item.delay_seconds = Some(60);
        let rec = enqueue_veto_action_at(&db, item, base_now).unwrap();

        // Not expired yet -> nothing promoted
        let none = promote_expired_veto_actions_at(&db, base_now + 59_999).unwrap();
        assert!(none.is_empty());

        // Exactly at expires_at -> promoted once, second promote returns empty
        let promoted = promote_expired_veto_actions_at(&db, base_now + 60_000).unwrap();
        assert_eq!(promoted.len(), 1);
        assert_eq!(promoted[0].id, rec.id);
        assert_eq!(promoted[0].status, "ready_to_execute");
        assert!(promote_expired_veto_actions_at(&db, base_now + 60_001)
            .unwrap()
            .is_empty());

        // Cancel after promotion MUST fail with explicit status error
        let cancel_err = cancel_veto_action_at(
            &db,
            "alice@chat.local",
            &rec.id,
            Some("too late".to_string()),
            base_now + 60_002,
        )
        .unwrap_err();
        assert!(cancel_err.contains("ready_to_execute"));

        // Concurrent cancel vs promote_expired race across 24 rounds:
        // in every single round, EXACTLY ONE winner must transition from 'pending'.
        for round in 0..24 {
            let mut race_input = sample_input("alice@chat.local");
            race_input.id = Some(format!("veto-race-{round}"));
            race_input.delay_seconds = Some(30);
            let race_rec = enqueue_veto_action_at(&db, race_input, base_now).unwrap();
            let expire_ms = race_rec.expires_at;

            let barrier = Arc::new(Barrier::new(2));
            let db_cancel = db.clone();
            let id_cancel = race_rec.id.clone();
            let b_cancel = Arc::clone(&barrier);
            let cancel_thread = thread::spawn(move || {
                b_cancel.wait();
                cancel_veto_action_at(
                    &db_cancel,
                    "alice@chat.local",
                    &id_cancel,
                    Some("user veto".to_string()),
                    expire_ms,
                )
            });

            let db_promote = db.clone();
            let id_promote = race_rec.id.clone();
            let b_promote = Arc::clone(&barrier);
            let promote_thread = thread::spawn(move || {
                b_promote.wait();
                promote_expired_veto_actions_at(&db_promote, expire_ms).map(|rows| {
                    rows.into_iter()
                        .any(|row| row.id == id_promote && row.status == "ready_to_execute")
                })
            });

            let cancel_won = cancel_thread.join().unwrap().is_ok();
            let promote_won = promote_thread.join().unwrap().unwrap();
            assert_ne!(
                cancel_won, promote_won,
                "round {round}: cancel_won={cancel_won} and promote_won={promote_won} must be mutually exclusive"
            );
        }
    }

    #[test]
    fn cross_account_scope_isolation_and_once_only_approve_to_outcome() {
        let tmp = TempDaemonDir::new("scope-and-outcome");
        let db = tmp.veto_db();
        let now = 1_700_000_000_000_i64;

        let alice_rec = enqueue_veto_action_at(&db, sample_input("alice@server-a"), now).unwrap();
        let bob_rec = enqueue_veto_action_at(&db, sample_input("bob@server-b"), now).unwrap();

        // List returns strictly matching scope
        let alice_list = list_veto_actions_at(&db, "alice@server-a", None, None).unwrap();
        assert_eq!(alice_list.len(), 1);
        assert_eq!(alice_list[0].id, alice_rec.id);

        let bob_list = list_veto_actions_at(&db, "bob@server-b", None, None).unwrap();
        assert_eq!(bob_list.len(), 1);
        assert_eq!(bob_list[0].id, bob_rec.id);

        // Cross-scope cancel / approve / mark_outcome MUST fail with generic not-found (no status leak)
        let cross_cancel =
            cancel_veto_action_at(&db, "bob@server-b", &alice_rec.id, None, now + 1).unwrap_err();
        assert!(cross_cancel.contains("not found"));

        let cross_approve =
            approve_veto_now_at(&db, "bob@server-b", &alice_rec.id, now + 1).unwrap_err();
        assert!(cross_approve.contains("not found"));

        let cross_outcome =
            mark_veto_outcome_at(&db, "bob@server-b", &alice_rec.id, true, None, now + 1)
                .unwrap_err();
        assert!(cross_outcome.contains("not found"));

        // mark_outcome directly from pending MUST fail
        let premature_outcome =
            mark_veto_outcome_at(&db, "alice@server-a", &alice_rec.id, true, None, now + 2)
                .unwrap_err();
        assert!(premature_outcome.contains("pending"));

        // approve_now transitions pending -> ready_to_execute once only
        let approved = approve_veto_now_at(&db, "alice@server-a", &alice_rec.id, now + 5).unwrap();
        assert_eq!(approved.status, "ready_to_execute");
        assert_eq!(approved.updated_at, now + 5);
        assert_eq!(approved.resolved_at, None);

        let second_approve =
            approve_veto_now_at(&db, "alice@server-a", &alice_rec.id, now + 6).unwrap_err();
        assert!(second_approve.contains("ready_to_execute"));

        // Cross-scope mark_outcome still blocked even when ready_to_execute
        let cross_ready_outcome =
            mark_veto_outcome_at(&db, "bob@server-b", &alice_rec.id, true, None, now + 7)
                .unwrap_err();
        assert!(cross_ready_outcome.contains("not found"));

        // Scoped counts reflect alice's ready action and bob's pending action independently
        assert_eq!(
            count_scoped_veto_actions_at(&db, "alice@server-a").unwrap(),
            (0, 1)
        );
        assert_eq!(
            count_scoped_veto_actions_at(&db, "bob@server-b").unwrap(),
            (1, 0)
        );

        // mark_outcome transitions ready_to_execute -> executed ONCE; 2nd call fails
        let executed = mark_veto_outcome_at(
            &db,
            "alice@server-a",
            &alice_rec.id,
            true,
            Some("PR #123 opened".to_string()),
            now + 10,
        )
        .unwrap();
        assert_eq!(executed.status, "executed");
        assert_eq!(executed.resolved_at, Some(now + 10));
        assert_eq!(executed.resolved_reason.as_deref(), Some("PR #123 opened"));

        let second_outcome = mark_veto_outcome_at(
            &db,
            "alice@server-a",
            &alice_rec.id,
            false,
            Some("double fire".to_string()),
            now + 11,
        )
        .unwrap_err();
        assert!(second_outcome.contains("executed"));

        // Verify 'failed' outcome path + status filter on bob
        approve_veto_now_at(&db, "bob@server-b", &bob_rec.id, now + 12).unwrap();
        let failed = mark_veto_outcome_at(
            &db,
            "bob@server-b",
            &bob_rec.id,
            false,
            Some("network timeout".to_string()),
            now + 15,
        )
        .unwrap();
        assert_eq!(failed.status, "failed");
        assert_eq!(failed.resolved_at, Some(now + 15));
        assert_eq!(failed.resolved_reason.as_deref(), Some("network timeout"));
        assert!(
            mark_veto_outcome_at(&db, "bob@server-b", &bob_rec.id, true, None, now + 16).is_err()
        );

        let bob_failed = list_veto_actions_at(&db, "bob@server-b", Some("failed"), None).unwrap();
        assert_eq!(bob_failed.len(), 1);
        assert_eq!(bob_failed[0].id, bob_rec.id);

        // Verify cancel path on a fresh pending item cannot be approved or cancelled twice
        let veto_target =
            enqueue_veto_action_at(&db, sample_input("alice@server-a"), now + 20).unwrap();
        let cancelled = cancel_veto_action_at(
            &db,
            "alice@server-a",
            &veto_target.id,
            Some("changed plan".to_string()),
            now + 21,
        )
        .unwrap();
        assert_eq!(cancelled.status, "vetoed");
        assert_eq!(cancelled.resolved_at, Some(now + 21));
        assert_eq!(cancelled.resolved_reason.as_deref(), Some("changed plan"));
        assert!(
            cancel_veto_action_at(&db, "alice@server-a", &veto_target.id, None, now + 22).is_err()
        );
        assert!(approve_veto_now_at(&db, "alice@server-a", &veto_target.id, now + 22).is_err());
    }

    #[test]
    fn wakeup_deduplication_and_30s_reemit_behavior() {
        let mut last = None;
        let empty = MailboxProbeSummary {
            pending_count: 0,
            latest_message_id: None,
        };
        assert_eq!(next_wakeup_event(&mut last, &empty, 1_000), None);

        let one = MailboxProbeSummary {
            pending_count: 1,
            latest_message_id: Some("mbx-1".to_string()),
        };
        let first_evt = next_wakeup_event(&mut last, &one, 1_000).unwrap();
        assert_eq!(first_evt.pending_count, 1);
        assert_eq!(first_evt.latest_message_id.as_deref(), Some("mbx-1"));

        // Unchanged within 30s -> suppressed (exact boundary 30_000ms still suppressed)
        assert_eq!(next_wakeup_event(&mut last, &one, 31_000), None);

        // Strictly >30s elapsed -> re-emits
        let reemit = next_wakeup_event(&mut last, &one, 31_001).unwrap();
        assert_eq!(reemit.timestamp_ms, 31_001);

        // Changed latest_message_id -> emits immediately
        let changed_id = MailboxProbeSummary {
            pending_count: 1,
            latest_message_id: Some("mbx-2".to_string()),
        };
        assert!(next_wakeup_event(&mut last, &changed_id, 31_500).is_some());

        // Drain to 0 clears dedupe memory so next arrival emits immediately
        assert_eq!(next_wakeup_event(&mut last, &empty, 32_000), None);
        assert!(next_wakeup_event(&mut last, &changed_id, 32_100).is_some());
    }

    #[test]
    fn daemon_background_start_tick_pause_resume_and_clean_stop() {
        let tmp = TempDaemonDir::new("lifecycle");
        let veto_events = Arc::new(Mutex::new(Vec::<BotVetoReadyEvent>::new()));
        let wakeup_events = Arc::new(Mutex::new(Vec::<BotWakeupPendingEvent>::new()));

        // Pre-seed one already-expired veto action and one pending mailbox message
        let past_ms = now_epoch_ms() - 120_000;
        let mut expired_input = sample_input("alice@chat.local");
        expired_input.id = Some("veto-expired-startup".to_string());
        expired_input.delay_seconds = Some(30);
        enqueue_veto_action_at(&tmp.veto_db(), expired_input, past_ms).unwrap();

        let msg = send_mailbox_message_at(
            &tmp.mailbox_db(),
            MailboxSendInput {
                id: Some("mbx-wake-1".to_string()),
                thread_id: None,
                task_id: "task-1".to_string(),
                dispatch_id: "disp-1".to_string(),
                kind: "ask".to_string(),
                sender_id: "worker-1".to_string(),
                recipient_id: "bot:butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"question":"proceed?"}"#.to_string(),
                reply_to_id: None,
            },
            now_epoch_ms(),
        )
        .unwrap();
        assert_eq!(msg.status, "pending");

        let state = BotDaemonState::new();
        let veto_sink = Arc::clone(&veto_events);
        let wakeup_sink = Arc::clone(&wakeup_events);
        state
            .start_with_callbacks(
                tmp.path().to_path_buf(),
                DaemonTickSchedule::with_poll(Duration::from_millis(25)),
                move |evt| veto_sink.lock().unwrap().push(evt),
                move |evt| wakeup_sink.lock().unwrap().push(evt),
                |_| {},
            )
            .unwrap();

        // Calling start again while running is a safe no-op
        state
            .start_with_callbacks(
                tmp.path().to_path_buf(),
                DaemonTickSchedule::with_poll(Duration::from_millis(25)),
                |_| {},
                |_| {},
                |_| {},
            )
            .unwrap();

        let wait_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < wait_deadline {
            let has_veto = !veto_events.lock().unwrap().is_empty();
            let has_wake = !wakeup_events.lock().unwrap().is_empty();
            if has_veto && has_wake {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }

        let captured_vetos = veto_events.lock().unwrap().clone();
        assert_eq!(captured_vetos.len(), 1);
        assert_eq!(captured_vetos[0].id, "veto-expired-startup");
        assert_eq!(captured_vetos[0].account_scope, "alice@chat.local");

        let captured_wakes = wakeup_events.lock().unwrap().clone();
        assert_eq!(captured_wakes.len(), 1);
        assert_eq!(captured_wakes[0].pending_count, 1);
        assert_eq!(
            captured_wakes[0].latest_message_id.as_deref(),
            Some("mbx-wake-1")
        );

        let status = state.inner.snapshot_status(None, 0, 1);
        assert!(status.running);
        assert!(status.enabled);
        assert!(status.last_tick_at.is_some());
        assert_eq!(status.pending_mailbox_count, 1);
        assert_eq!(status.last_error, None);

        // Disable pauses ticks; enqueueing another expired veto stays pending while disabled
        state.inner.set_enabled(false);
        thread::sleep(Duration::from_millis(60));
        let mut paused_input = sample_input("alice@chat.local");
        paused_input.id = Some("veto-while-paused".to_string());
        paused_input.delay_seconds = Some(30);
        enqueue_veto_action_at(&tmp.veto_db(), paused_input, past_ms).unwrap();
        thread::sleep(Duration::from_millis(80));
        assert_eq!(
            veto_events.lock().unwrap().len(),
            1,
            "daemon must not promote veto actions while disabled"
        );

        // Re-enabling immediately wakes the condvar and promotes the waiting action
        state.inner.set_enabled(true);
        let resume_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < resume_deadline {
            if veto_events.lock().unwrap().len() >= 2 {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(veto_events.lock().unwrap().len(), 2);

        // Shutdown interrupts even a long poll interval immediately without hanging
        let stop_started = Instant::now();
        state.shutdown();
        assert!(
            stop_started.elapsed() < Duration::from_secs(2),
            "daemon shutdown took too long: {:?}",
            stop_started.elapsed()
        );
        assert!(!state.inner.snapshot_status(None, 0, 0).running);

        // Long-interval daemon wakes up immediately on shutdown too (proves Condvar wakeup)
        let long_state = BotDaemonState::new();
        let empty_tmp = TempDaemonDir::new("empty-dir");
        long_state
            .start_with_callbacks(
                empty_tmp.path().to_path_buf(),
                DaemonTickSchedule::with_poll(Duration::from_secs(60)),
                |_| {},
                |_| {},
                |_| {},
            )
            .unwrap();
        let tick_deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < tick_deadline {
            if long_state
                .inner
                .snapshot_status(None, 0, 0)
                .last_tick_at
                .is_some()
            {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        // Absent dispatch_mailbox.sqlite & bot_veto_queue.sqlite produce zero errors
        let empty_status = long_state.inner.snapshot_status(None, 0, 0);
        assert_eq!(empty_status.last_error, None);
        assert_eq!(empty_status.pending_mailbox_count, 0);
        assert!(!empty_tmp.mailbox_db().exists());

        let long_stop = Instant::now();
        long_state.shutdown();
        assert!(
            long_stop.elapsed() < Duration::from_secs(2),
            "long-interval daemon must stop immediately via Condvar, took {:?}",
            long_stop.elapsed()
        );
    }

    #[test]
    fn symlink_reparse_and_trailing_separator_rejection() {
        assert_eq!(strip_trailing_separators_str("/"), "/");
        assert_eq!(strip_trailing_separators_str("///"), "/");
        assert_eq!(strip_trailing_separators_str(r"C:\"), r"C:\");
        assert_eq!(strip_trailing_separators_str(r"C:\\"), r"C:\");
        assert_eq!(strip_trailing_separators_str(r"\\?\C:\"), r"\\?\C:\");
        assert_eq!(strip_trailing_separators_str("/tmp/foo/"), "/tmp/foo");
        assert_eq!(strip_trailing_separators_str(r"C:\tmp\foo\"), r"C:\tmp\foo");

        let real_dir = TempDaemonDir::new("symlink-target");
        let link_holder = TempDaemonDir::new("symlink-holder");
        let linked_app_dir = link_holder.path().join("linked-app-data");
        assert!(
            create_test_dir_link(real_dir.path(), &linked_app_dir),
            "failed to create directory symlink/junction for security test"
        );

        // Symlinked/junction app_data_dir must be rejected with or without trailing slash/backslash
        let linked_str = linked_app_dir.to_string_lossy().into_owned();
        for variant in [
            linked_str.clone(),
            format!("{linked_str}/"),
            format!("{linked_str}\\"),
            format!("{linked_str}///"),
        ] {
            let dir_path = PathBuf::from(&variant);
            assert!(
                guard_app_data_dir(&dir_path, false).is_err(),
                "expected symlinked app_data_dir rejection for {variant}"
            );
            assert!(
                enqueue_veto_action_at(
                    &veto_db_path(&dir_path),
                    sample_input("alice@chat.local"),
                    1_700_000_000_000,
                )
                .is_err(),
                "expected enqueue rejection on symlinked app_data_dir {variant}"
            );
            assert!(
                promote_expired_veto_actions_at(&veto_db_path(&dir_path), 1_700_000_000_000)
                    .is_err(),
                "expected promote rejection on symlinked app_data_dir {variant}"
            );
            assert!(
                probe_dispatch_mailbox_at(&mailbox_db_path(&dir_path)).is_err(),
                "expected mailbox probe rejection on symlinked app_data_dir {variant}"
            );
        }

        // Daemon refuses to start against a symlinked app_data_dir
        let daemon = BotDaemonState::new();
        assert!(daemon
            .start_with_callbacks(
                PathBuf::from(format!("{linked_str}/")),
                DaemonTickSchedule::with_poll(Duration::from_millis(50)),
                |_| {},
                |_| {},
                |_| {},
            )
            .is_err());

        // Remove junction/symlink cleanly before TempDaemonDir drop
        let _ = fs::remove_dir(&linked_app_dir).or_else(|_| fs::remove_file(&linked_app_dir));

        // Directory masquerading as db file must be rejected
        let dir_as_db = TempDaemonDir::new("dir-as-db");
        fs::create_dir_all(dir_as_db.veto_db()).unwrap();
        assert!(enqueue_veto_action_at(
            &dir_as_db.veto_db(),
            sample_input("alice@chat.local"),
            1_700_000_000_000,
        )
        .is_err());

        // Trailing separator on db file path must be rejected
        let trailing_db = PathBuf::from(format!("{}/", real_dir.veto_db().to_string_lossy()));
        assert!(guard_sqlite_path(&trailing_db, "bot veto queue database", false).is_err());

        // Symlinked SQLite db file & WAL sidecar must be rejected when OS permits file symlinks
        let outside = TempDaemonDir::new("outside-file");
        let outside_db = outside.path().join("outside.sqlite");
        fs::write(&outside_db, b"").unwrap();
        let file_link_dir = TempDaemonDir::new("file-link");
        let linked_db = file_link_dir.veto_db();
        if create_test_file_link(&outside_db, &linked_db) {
            assert!(enqueue_veto_action_at(
                &linked_db,
                sample_input("alice@chat.local"),
                1_700_000_000_000,
            )
            .is_err());
            assert!(promote_expired_veto_actions_at(&linked_db, 1_700_000_000_000).is_err());
            let _ = fs::remove_file(&linked_db);
        }

        let linked_wal = sqlite_sidecar_path(&file_link_dir.veto_db(), "-wal");
        if create_test_file_link(&outside_db, &linked_wal) {
            assert!(enqueue_veto_action_at(
                &file_link_dir.veto_db(),
                sample_input("alice@chat.local"),
                1_700_000_000_000,
            )
            .is_err());
            let _ = fs::remove_file(&linked_wal);
        }
    }

    #[test]
    fn lookaround_tick_respects_interval_boundary_startup_grace_and_clock_skew() {
        assert_eq!(EVENT_BOT_LOOKAROUND_TICK, "butler-bot-lookaround-tick");
        assert_eq!(DEFAULT_LOOKAROUND_TICK_INTERVAL_MS, 60_000);

        let interval = DEFAULT_LOOKAROUND_TICK_INTERVAL_MS;
        let base = 1_700_000_000_000_i64;

        // Exact interval boundary checks
        assert!(!should_emit_lookaround_tick(base, base, interval));
        assert!(!should_emit_lookaround_tick(
            base,
            base + interval - 1,
            interval
        ));
        assert!(should_emit_lookaround_tick(base, base + interval, interval));
        assert!(should_emit_lookaround_tick(
            base,
            base + interval + 1,
            interval
        ));

        // Backward clock skew and invalid interval suppression (overflow-safe)
        assert!(!should_emit_lookaround_tick(base, base - 1, interval));
        assert!(!should_emit_lookaround_tick(base, base - 300_000, interval));
        assert!(!should_emit_lookaround_tick(base, base + interval, 0));
        assert!(!should_emit_lookaround_tick(base, base + interval, -1_000));
        assert!(should_emit_lookaround_tick(i64::MIN, 100, interval));
        assert!(!should_emit_lookaround_tick(i64::MAX, i64::MIN, interval));

        // Startup grace emits once after STARTUP_LOOKAROUND_GRACE_MS, then every interval_ms
        let mut last = initial_lookaround_anchor_ms(base, interval, STARTUP_LOOKAROUND_GRACE_MS);
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, base, interval),
            None
        );
        assert_eq!(
            next_lookaround_tick_event(
                &mut last,
                true,
                base + STARTUP_LOOKAROUND_GRACE_MS - 1,
                interval
            ),
            None
        );
        let first_at = base + STARTUP_LOOKAROUND_GRACE_MS;
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, first_at, interval),
            Some(BotLookAroundTickEvent {
                tick_at: first_at,
                interval_ms: interval,
            })
        );
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, first_at + interval - 1, interval),
            None
        );
        let second_at = first_at + interval;
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, second_at, interval),
            Some(BotLookAroundTickEvent {
                tick_at: second_at,
                interval_ms: interval,
            })
        );

        // Backward clock jump suppresses emission and re-anchors so future ticks recover
        let skewed_at = second_at - 120_000;
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, skewed_at, interval),
            None
        );
        assert_eq!(last, skewed_at);
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, skewed_at + interval - 1, interval),
            None
        );
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, skewed_at + interval, interval),
            Some(BotLookAroundTickEvent {
                tick_at: skewed_at + interval,
                interval_ms: interval,
            })
        );
    }

    #[test]
    fn lookaround_tick_serializes_camel_case_and_suppresses_when_disabled() {
        let payload = BotLookAroundTickEvent {
            tick_at: 1_700_000_015_000,
            interval_ms: DEFAULT_LOOKAROUND_TICK_INTERVAL_MS,
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["tickAt"], 1_700_000_015_000_i64);
        assert_eq!(json["intervalMs"], 60_000_i64);
        assert!(json.get("tick_at").is_none());
        assert!(json.get("interval_ms").is_none());
        let decoded: BotLookAroundTickEvent = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, payload);

        // Helper suppresses emission without advancing anchor when disabled
        let mut last = 1_000_i64;
        assert_eq!(
            next_lookaround_tick_event(&mut last, false, 100_000, 60_000),
            None
        );
        assert_eq!(last, 1_000);
        assert_eq!(
            next_lookaround_tick_event(&mut last, true, 100_000, 60_000),
            Some(BotLookAroundTickEvent {
                tick_at: 100_000,
                interval_ms: 60_000,
            })
        );
        assert_eq!(last, 100_000);

        // Background thread emits periodically while enabled and stays silent while paused
        let tmp = TempDaemonDir::new("lookaround-pulse");
        let ticks = Arc::new(Mutex::new(Vec::<BotLookAroundTickEvent>::new()));
        let tick_sink = Arc::clone(&ticks);
        let state = BotDaemonState::new();
        state
            .start_with_callbacks(
                tmp.path().to_path_buf(),
                DaemonTickSchedule {
                    poll_interval: Duration::from_millis(10),
                    lookaround_interval_ms: 40,
                    lookaround_startup_grace_ms: 20,
                },
                |_| {},
                |_| {},
                move |evt| tick_sink.lock().unwrap().push(evt),
            )
            .unwrap();

        let first_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < first_deadline {
            if !ticks.lock().unwrap().is_empty() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        {
            let captured = ticks.lock().unwrap();
            assert!(
                !captured.is_empty(),
                "expected at least one look-around tick while enabled"
            );
            assert_eq!(captured[0].interval_ms, 40);
            assert!(captured[0].tick_at > 0);
        }

        state.inner.set_enabled(false);
        thread::sleep(Duration::from_millis(50));
        let paused_count = ticks.lock().unwrap().len();
        thread::sleep(Duration::from_millis(120));
        assert_eq!(
            ticks.lock().unwrap().len(),
            paused_count,
            "daemon must not emit look-around ticks while disabled"
        );

        state.inner.set_enabled(true);
        let resume_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < resume_deadline {
            if ticks.lock().unwrap().len() > paused_count {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            ticks.lock().unwrap().len() > paused_count,
            "daemon should resume look-around ticks after re-enable"
        );
        state.shutdown();
    }
}
