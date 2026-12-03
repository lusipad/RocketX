use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

const DEFAULT_PTY_RING_BYTES: usize = 128 * 1024;
const DEFAULT_PTY_COLS: u16 = 100;
const DEFAULT_PTY_ROWS: u16 = 28;
const DAEMON_TAILER_POLL_INTERVAL: Duration = Duration::from_millis(80);
const DAEMON_TAILER_MAX_CONSECUTIVE_ERRORS: u8 = 3;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub terminal_id: String,
    pub data: String,
    pub seq: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyExitEvent {
    pub terminal_id: String,
    pub exit_code: Option<i32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyStartInput {
    pub workspace_root: String,
    pub cwd: Option<String>,
    pub shell: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySnapshot {
    pub buffered_output: String,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub cwd: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActivePtySessionSummary {
    pub terminal_id: String,
    pub workspace_root: String,
    pub cwd: String,
    pub command: Option<String>,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub created_at: i64,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) struct PtyRingBuffer {
    bytes: Vec<u8>,
    limit: usize,
    truncated: bool,
}

impl PtyRingBuffer {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            limit,
            truncated: false,
        }
    }

    pub(crate) fn push(&mut self, chunk: &[u8]) {
        if chunk.is_empty() || self.limit == 0 {
            if self.limit == 0 && !chunk.is_empty() {
                self.truncated = true;
            }
            return;
        }
        if chunk.len() >= self.limit {
            self.bytes.clear();
            self.bytes
                .extend_from_slice(&chunk[chunk.len() - self.limit..]);
            self.truncated = true;
            return;
        }
        if self.bytes.len() + chunk.len() > self.limit {
            let overflow = self.bytes.len() + chunk.len() - self.limit;
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
        self.bytes.extend_from_slice(chunk);
    }

    pub(crate) fn snapshot_string(&self) -> String {
        let mut slice = self.bytes.as_slice();
        if self.truncated {
            let mut skip = 0;
            while skip < 3 && skip < slice.len() && (slice[skip] & 0b1100_0000) == 0b1000_0000 {
                skip += 1;
            }
            slice = &slice[skip..];
        }
        String::from_utf8_lossy(slice).into_owned()
    }
}

struct ManagedPtySession {
    workspace_root_canonical: PathBuf,
    cwd_canonical: PathBuf,
    command: Option<String>,
    created_at: i64,
    pid: Option<u32>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    ring: Arc<Mutex<PtyRingBuffer>>,
    exited: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<i32>>>,
}

pub struct PtyManagerState {
    sessions: Arc<Mutex<HashMap<String, Arc<ManagedPtySession>>>>,
    daemon_sessions: Arc<Mutex<HashSet<String>>>,
    daemon_tailers: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    next_id: AtomicU64,
}

impl Default for PtyManagerState {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            daemon_sessions: Arc::new(Mutex::new(HashSet::new())),
            daemon_tailers: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
        }
    }
}

fn daemon_summary_to_active(
    summary: crate::pty_daemon::DaemonPtySessionSummary,
) -> ActivePtySessionSummary {
    ActivePtySessionSummary {
        terminal_id: summary.terminal_id,
        workspace_root: summary.workspace_root,
        cwd: summary.cwd,
        command: summary.command,
        exited: summary.exited,
        exit_code: summary.exit_code,
        created_at: summary.created_at,
    }
}

fn merge_active_pty_summaries(
    mut embedded: Vec<ActivePtySessionSummary>,
    daemon_sessions: Vec<crate::pty_daemon::DaemonPtySessionSummary>,
) -> Vec<ActivePtySessionSummary> {
    let mut seen: HashSet<String> = embedded.iter().map(|s| s.terminal_id.clone()).collect();
    for item in daemon_sessions {
        if seen.insert(item.terminal_id.clone()) {
            embedded.push(daemon_summary_to_active(item));
        }
    }
    embedded.sort_by(|a, b| {
        a.exited
            .cmp(&b.exited)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.terminal_id.cmp(&b.terminal_id))
    });
    embedded
}

fn compute_incremental_snapshot_delta<'a>(prev: &str, curr: &'a str) -> &'a str {
    if curr.is_empty() || curr == prev {
        return "";
    }
    if prev.is_empty() {
        return curr;
    }
    if curr.len() > prev.len() && curr.starts_with(prev) {
        return &curr[prev.len()..];
    }

    // Ring buffer wrapped (oldest prefix drained, newest suffix appended).
    // Find the longest suffix of `prev` that is a valid UTF-8 prefix of `curr`.
    let prev_bytes = prev.as_bytes();
    let curr_bytes = curr.as_bytes();
    let max_overlap = prev_bytes.len().min(curr_bytes.len());

    const ANCHOR_LEN: usize = 16;
    if max_overlap >= ANCHOR_LEN {
        let needle = &prev_bytes[prev_bytes.len() - ANCHOR_LEN..];
        let search_end = max_overlap - ANCHOR_LEN;
        for pos in (0..=search_end).rev() {
            if &curr_bytes[pos..pos + ANCHOR_LEN] == needle {
                let overlap = pos + ANCHOR_LEN;
                if curr.is_char_boundary(overlap)
                    && prev_bytes[prev_bytes.len() - overlap..] == curr_bytes[..overlap]
                {
                    return &curr[overlap..];
                }
            }
        }
    }

    let short_max = max_overlap.min(ANCHOR_LEN - 1);
    for overlap in (1..=short_max).rev() {
        if curr.is_char_boundary(overlap)
            && prev_bytes[prev_bytes.len() - overlap..] == curr_bytes[..overlap]
        {
            return &curr[overlap..];
        }
    }

    curr
}

fn is_bare_daemon_executable(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.chars().any(char::is_whitespace)
}

fn has_active_daemon_tailer(
    daemon_tailers: &Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    terminal_id: &str,
) -> bool {
    daemon_tailers
        .lock()
        .ok()
        .and_then(|map| map.get(terminal_id).cloned())
        .is_some_and(|stop| !stop.load(Ordering::Acquire))
}

fn stop_daemon_tailer(
    daemon_sessions: &Arc<Mutex<HashSet<String>>>,
    daemon_tailers: &Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    terminal_id: &str,
) {
    if let Ok(mut guard) = daemon_tailers.lock() {
        if let Some(stop) = guard.remove(terminal_id) {
            stop.store(true, Ordering::Release);
        }
    }
    if let Ok(mut guard) = daemon_sessions.lock() {
        guard.remove(terminal_id);
    }
}

fn ensure_daemon_output_tailer(
    app_handle: tauri::AppHandle,
    client: crate::pty_daemon::PtyDaemonClient,
    terminal_id: String,
    initial_output: String,
    daemon_sessions: Arc<Mutex<HashSet<String>>>,
    daemon_tailers: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
) {
    let stop = {
        let Ok(mut guard) = daemon_tailers.lock() else {
            return;
        };
        if guard
            .get(&terminal_id)
            .is_some_and(|existing| !existing.load(Ordering::Acquire))
        {
            if let Ok(mut sessions_guard) = daemon_sessions.lock() {
                sessions_guard.insert(terminal_id);
            }
            return;
        }
        let stop = Arc::new(AtomicBool::new(false));
        guard.insert(terminal_id.clone(), Arc::clone(&stop));
        stop
    };
    if let Ok(mut sessions_guard) = daemon_sessions.lock() {
        sessions_guard.insert(terminal_id.clone());
    }

    thread::spawn(move || {
        let mut prev_output = initial_output;
        let mut seq: u64 = 0;
        let mut osc_scanner = crate::agent_hooks::Osc7501Scanner::new();
        let mut consecutive_errors: u8 = 0;

        loop {
            if stop.load(Ordering::Acquire) || app_handle.webview_windows().is_empty() {
                break;
            }

            match client.snapshot(&terminal_id) {
                Ok(snap) => {
                    consecutive_errors = 0;
                    let delta =
                        compute_incremental_snapshot_delta(&prev_output, &snap.buffered_output);
                    if !delta.is_empty() {
                        for osc_event in osc_scanner.feed(delta, &terminal_id, &snap.cwd) {
                            if crate::agent_hooks::should_accept_osc_fallback(
                                &app_handle,
                                &osc_event,
                            ) {
                                let _ = app_handle.emit("butler-agent-hook-event", osc_event);
                            }
                        }
                        seq = seq.saturating_add(1);
                        let _ = app_handle.emit(
                            "butler-pty-output",
                            PtyOutputEvent {
                                terminal_id: terminal_id.clone(),
                                data: delta.to_string(),
                                seq,
                            },
                        );
                    }
                    prev_output = snap.buffered_output;

                    if snap.exited {
                        let _ = app_handle.emit(
                            "butler-pty-exit",
                            PtyExitEvent {
                                terminal_id: terminal_id.clone(),
                                exit_code: snap.exit_code,
                            },
                        );
                        break;
                    }

                    if snap.detached {
                        break;
                    }
                }
                Err(err) => {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    let missing =
                        err.contains("PTY 会话不存在") || err.contains("session_not_found");
                    if missing {
                        let _ = app_handle.emit(
                            "butler-pty-exit",
                            PtyExitEvent {
                                terminal_id: terminal_id.clone(),
                                exit_code: None,
                            },
                        );
                        break;
                    }
                    consecutive_errors = consecutive_errors.saturating_add(1);
                    if consecutive_errors >= DAEMON_TAILER_MAX_CONSECUTIVE_ERRORS {
                        break;
                    }
                }
            }

            thread::sleep(DAEMON_TAILER_POLL_INTERVAL);
        }

        let mut removed_current = false;
        if let Ok(mut guard) = daemon_tailers.lock() {
            let is_same = guard
                .get(&terminal_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, &stop));
            if is_same {
                guard.remove(&terminal_id);
                removed_current = true;
            }
        }
        if removed_current {
            if let Ok(mut guard) = daemon_sessions.lock() {
                guard.remove(&terminal_id);
            }
        }
    });
}

fn start_daemon_session_inner(
    daemon_sessions: &Arc<Mutex<HashSet<String>>>,
    client: &crate::pty_daemon::PtyDaemonClient,
    input: &crate::pty_daemon::DaemonStartSessionInput,
) -> Result<crate::pty_daemon::DaemonStartSessionResult, String> {
    let started = client.start_session(input)?;
    if let Ok(mut guard) = daemon_sessions.lock() {
        guard.insert(started.terminal_id.clone());
    }
    Ok(started)
}

fn kill_daemon_session_inner(
    daemon_sessions: &Arc<Mutex<HashSet<String>>>,
    daemon_tailers: &Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    client: &crate::pty_daemon::PtyDaemonClient,
    terminal_id: &str,
) -> Result<bool, String> {
    stop_daemon_tailer(daemon_sessions, daemon_tailers, terminal_id);
    client.kill_session(terminal_id)
}

impl PtyManagerState {
    pub fn has_live_sessions(&self) -> bool {
        let has_embedded = self
            .sessions
            .lock()
            .map(|map| {
                map.values()
                    .any(|sess| !sess.exited.load(Ordering::Acquire))
            })
            .unwrap_or(false);
        if has_embedded {
            return true;
        }
        self.daemon_sessions
            .lock()
            .map(|set| !set.is_empty())
            .unwrap_or(false)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn is_daemon_session(&self, terminal_id: &str) -> bool {
        self.daemon_sessions
            .lock()
            .map(|set| set.contains(terminal_id))
            .unwrap_or(false)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn start_daemon_session(
        &self,
        client: &crate::pty_daemon::PtyDaemonClient,
        input: &crate::pty_daemon::DaemonStartSessionInput,
    ) -> Result<crate::pty_daemon::DaemonStartSessionResult, String> {
        start_daemon_session_inner(&self.daemon_sessions, client, input)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn write_daemon_session(
        &self,
        client: &crate::pty_daemon::PtyDaemonClient,
        terminal_id: &str,
        data: &str,
    ) -> Result<(), String> {
        client.write_input(terminal_id, data)?;
        if let Ok(mut guard) = self.daemon_sessions.lock() {
            guard.insert(terminal_id.to_string());
        }
        Ok(())
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn resize_daemon_session(
        &self,
        client: &crate::pty_daemon::PtyDaemonClient,
        terminal_id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        client.resize(terminal_id, cols.clamp(20, 400), rows.clamp(5, 200))
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn snapshot_daemon_session(
        &self,
        client: &crate::pty_daemon::PtyDaemonClient,
        terminal_id: &str,
    ) -> Result<PtySnapshot, String> {
        let snap = client.snapshot(terminal_id)?;
        Ok(PtySnapshot {
            buffered_output: snap.buffered_output,
            exited: snap.exited,
            exit_code: snap.exit_code,
            cwd: snap.cwd,
        })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn kill_daemon_session(
        &self,
        client: &crate::pty_daemon::PtyDaemonClient,
        terminal_id: &str,
    ) -> Result<bool, String> {
        kill_daemon_session_inner(
            &self.daemon_sessions,
            &self.daemon_tailers,
            client,
            terminal_id,
        )
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn list_active_with_daemon(
        &self,
        workspace_root: Option<&str>,
        client: Option<&crate::pty_daemon::PtyDaemonClient>,
    ) -> Result<Vec<ActivePtySessionSummary>, String> {
        let embedded = self.list_active(workspace_root)?;
        let Some(client) = client else {
            return Ok(embedded);
        };
        let daemon_list = match client.list_sessions(workspace_root) {
            Ok(list) => list,
            Err(_) => return Ok(embedded),
        };
        Ok(merge_active_pty_summaries(embedded, daemon_list))
    }

    pub(crate) fn list_active(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<ActivePtySessionSummary>, String> {
        let target_workspace = match workspace_root.map(str::trim).filter(|v| !v.is_empty()) {
            Some(raw) => {
                if raw.chars().any(char::is_control) {
                    return Err("工作区过滤路径包含非法控制字符".to_string());
                }
                if raw.split(['/', '\\']).any(|seg| seg == "..")
                    || Path::new(raw)
                        .components()
                        .any(|component| matches!(component, Component::ParentDir))
                {
                    return Err("工作区过滤路径禁止包含 .. 越界路径".to_string());
                }
                let path = PathBuf::from(raw);
                Some(path.canonicalize().unwrap_or(path))
            }
            None => None,
        };

        let entries: Vec<(String, Arc<ManagedPtySession>)> = self
            .sessions
            .lock()
            .map_err(|_| "PTY 注册表不可用".to_string())?
            .iter()
            .map(|(id, sess)| (id.clone(), Arc::clone(sess)))
            .collect();

        let mut summaries: Vec<ActivePtySessionSummary> = entries
            .into_iter()
            .filter(|(_, sess)| match target_workspace.as_deref() {
                Some(target) => {
                    cwd_matches_target_workspace(&sess.workspace_root_canonical, target)
                        || cwd_matches_target_workspace(&sess.cwd_canonical, target)
                }
                None => true,
            })
            .map(|(terminal_id, sess)| {
                let exit_code = sess.exit_code.lock().ok().and_then(|g| *g);
                ActivePtySessionSummary {
                    terminal_id,
                    workspace_root: crate::native::process::host_path(
                        &sess.workspace_root_canonical,
                    ),
                    cwd: crate::native::process::host_path(&sess.cwd_canonical),
                    command: sess.command.clone(),
                    exited: sess.exited.load(Ordering::Acquire),
                    exit_code,
                    created_at: sess.created_at,
                }
            })
            .collect();

        summaries.sort_by(|a, b| {
            a.exited
                .cmp(&b.exited)
                .then_with(|| b.created_at.cmp(&a.created_at))
                .then_with(|| a.terminal_id.cmp(&b.terminal_id))
        });

        Ok(summaries)
    }
}

fn drain_valid_utf8_chunks(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                out.push_str(valid);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(prefix) = std::str::from_utf8(&pending[..valid_up_to]) {
                        out.push_str(prefix);
                    }
                    pending.drain(..valid_up_to);
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        pending.drain(..invalid_len);
                    }
                    None => break, // Wait for remaining bytes of multi-byte char
                }
            }
        }
    }
    out
}

fn is_allowed_pty_command(raw: &str) -> bool {
    let lower = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "claude"
            | "claude.exe"
            | "claude.cmd"
            | "codex"
            | "codex.exe"
            | "codex.cmd"
            | "pi"
            | "pi.exe"
            | "pi.cmd"
            | "pwsh"
            | "pwsh.exe"
            | "powershell"
            | "powershell.exe"
            | "cmd"
            | "cmd.exe"
            | "bash"
            | "sh"
            | "zsh"
    )
}

fn resolve_pty_command_and_args(
    shell: Option<&str>,
    command: Option<&str>,
    extra_args: Option<&[String]>,
) -> Result<(PathBuf, Vec<String>), String> {
    if let Some(raw_cmd) = command.map(str::trim).filter(|s| !s.is_empty()) {
        if !is_allowed_pty_command(raw_cmd) {
            return Err(format!(
                "不允许在内置 PTY 中直接启动未受信任命令：{raw_cmd}"
            ));
        }
        let args = extra_args.unwrap_or(&[]).to_vec();
        let lower = raw_cmd.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "pwsh"
                | "pwsh.exe"
                | "powershell"
                | "powershell.exe"
                | "cmd"
                | "cmd.exe"
                | "bash"
                | "sh"
                | "zsh"
        ) {
            let (shell_exe, mut shell_args) = crate::acp::pick_interactive_shell(Some(raw_cmd))?;
            shell_args.extend(args);
            return Ok((shell_exe, shell_args));
        }
        let resolved = crate::native::dsh_discovery::find_program(raw_cmd)
            .or_else(|| {
                #[cfg(windows)]
                {
                    crate::native::dsh_discovery::find_program(&format!("{raw_cmd}.exe")).or_else(
                        || crate::native::dsh_discovery::find_program(&format!("{raw_cmd}.cmd")),
                    )
                }
                #[cfg(not(windows))]
                {
                    None
                }
            })
            .ok_or_else(|| format!("未找到本机命令：{raw_cmd}"))?;
        return Ok((resolved, args));
    }

    let (shell_exe, shell_args) = crate::acp::pick_interactive_shell(shell)?;
    Ok((shell_exe, shell_args))
}

fn normalize_path_entry_for_compare(entry: &str, case_insensitive: bool) -> String {
    let mut trimmed = entry.trim();
    if case_insensitive {
        trimmed = trimmed.trim_matches('"').trim();
    }
    let normalized = if case_insensitive {
        trimmed.replace('/', "\\")
    } else {
        trimmed.to_string()
    };
    let without_trailing = if normalized.len() > 1 {
        let sep_char = if case_insensitive { '\\' } else { '/' };
        let stripped = normalized.trim_end_matches(sep_char);
        if stripped.is_empty() {
            normalized.as_str()
        } else {
            stripped
        }
    } else {
        normalized.as_str()
    };
    if case_insensitive {
        without_trailing.to_ascii_lowercase()
    } else {
        without_trailing.to_string()
    }
}

fn prepend_path_dir_with_sep(
    wrapper_bin: &str,
    existing_path: Option<&str>,
    sep: char,
    case_insensitive: bool,
) -> String {
    let candidate = wrapper_bin.trim();
    if candidate.is_empty() {
        return existing_path.unwrap_or_default().to_string();
    }
    let target_key = normalize_path_entry_for_compare(candidate, case_insensitive);
    let mut parts: Vec<&str> = Vec::new();
    parts.push(candidate);
    if let Some(raw_existing) = existing_path {
        for entry in raw_existing.split(sep) {
            let trimmed = entry.trim();
            if trimmed.is_empty() {
                continue;
            }
            if normalize_path_entry_for_compare(trimmed, case_insensitive) == target_key {
                continue;
            }
            parts.push(trimmed);
        }
    }
    parts.join(&sep.to_string())
}

pub(crate) fn prepend_dir_to_path(wrapper_bin: &str, existing_path: Option<&str>) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    prepend_path_dir_with_sep(wrapper_bin, existing_path, sep, cfg!(windows))
}

fn is_valid_pty_env_key(key: &str) -> bool {
    !key.is_empty() && !key.contains('=') && !key.contains('\0')
}

fn scrub_bot_bridge_env_on_pty_command(cmd: &mut CommandBuilder) {
    for key in crate::acp::ROCKETX_BOT_BRIDGE_ENV_KEYS {
        cmd.env_remove(key);
    }
    for (existing_key, _) in std::env::vars() {
        if crate::acp::is_bot_bridge_env_key(&existing_key) {
            cmd.env_remove(&existing_key);
        }
    }
}

fn remove_case_variant_inherited_env(cmd: &mut CommandBuilder, canonical_key: &str) {
    for (existing_key, _) in std::env::vars() {
        if existing_key != canonical_key && existing_key.eq_ignore_ascii_case(canonical_key) {
            cmd.env_remove(&existing_key);
        }
    }
}

fn build_pty_bot_bridge_env_map(
    app_data_dir: &Path,
    workspace_root: &str,
    exe_path: Option<&Path>,
) -> HashMap<String, String> {
    let mut env_map = HashMap::new();
    for (key, value) in crate::acp::build_bot_bridge_env(app_data_dir, workspace_root, exe_path) {
        if is_valid_pty_env_key(key) {
            crate::acp::insert_env_case_insensitive(&mut env_map, key, value);
        }
    }
    env_map
}

fn collect_pty_process_env(
    terminal_id: &str,
    workspace_root: &str,
    hook_env: Option<(String, String, String)>,
    profile_env: Vec<(String, String)>,
    bot_bridge_env: Vec<(&'static str, String)>,
) -> Vec<(String, String)> {
    let mut env_map: HashMap<String, String> = HashMap::new();

    for (raw_key, value) in profile_env {
        let key = raw_key.trim();
        if !is_valid_pty_env_key(key) || crate::acp::is_bot_bridge_env_key(key) {
            continue;
        }
        crate::acp::insert_env_case_insensitive(&mut env_map, key, value);
    }

    if !terminal_id.trim().is_empty() {
        crate::acp::insert_env_case_insensitive(
            &mut env_map,
            "ROCKETX_TERMINAL_ID",
            terminal_id.to_string(),
        );
    }
    if !workspace_root.trim().is_empty() {
        crate::acp::insert_env_case_insensitive(
            &mut env_map,
            "ROCKETX_WORKSPACE_ROOT",
            workspace_root.to_string(),
        );
    }

    if let Some((hook_url, perm_url, hook_token)) = hook_env {
        crate::acp::insert_env_case_insensitive(&mut env_map, "ROCKETX_HOOK_URL", hook_url);
        crate::acp::insert_env_case_insensitive(
            &mut env_map,
            "ROCKETX_HOOK_PERMISSION_URL",
            perm_url,
        );
        crate::acp::insert_env_case_insensitive(&mut env_map, "ROCKETX_HOOK_TOKEN", hook_token);
    }

    for (key, value) in bot_bridge_env {
        if is_valid_pty_env_key(key) {
            crate::acp::insert_env_case_insensitive(&mut env_map, key, value);
        }
    }

    let mut entries: Vec<(String, String)> = env_map.into_iter().collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
}

fn apply_profile_env_to_pty_command(
    cmd: &mut CommandBuilder,
    profile_env: Vec<(String, String)>,
    current_path: Option<&str>,
) {
    scrub_bot_bridge_env_on_pty_command(cmd);

    let mut deduped: HashMap<String, String> = HashMap::new();
    for (raw_key, env_val) in profile_env {
        let key = raw_key.trim();
        if !is_valid_pty_env_key(key) {
            continue;
        }
        crate::acp::insert_env_case_insensitive(&mut deduped, key, env_val);
    }
    let mut ordered: Vec<(String, String)> = deduped.into_iter().collect();
    ordered.sort_by(|a, b| a.0.cmp(&b.0));

    let mut wrapper_bin_to_prepend: Option<String> = None;
    for (env_key, env_val) in ordered {
        if env_key.eq_ignore_ascii_case("ROCKETX_CLAUDE_WRAPPER_BIN")
            && Path::new(&env_val).is_dir()
        {
            wrapper_bin_to_prepend = Some(env_val.clone());
        }
        remove_case_variant_inherited_env(cmd, &env_key);
        cmd.env(env_key, env_val);
    }
    if let Some(wrapper_bin) = wrapper_bin_to_prepend {
        let updated_path = prepend_dir_to_path(&wrapper_bin, current_path);
        #[cfg(windows)]
        cmd.env_remove("Path");
        cmd.env("PATH", updated_path);
    }
}

fn build_pty_command(program: &Path, args: &[String], cwd: &Path) -> CommandBuilder {
    #[cfg(windows)]
    let (launch_exe, launch_args) = {
        let is_batch = program
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
        if is_batch {
            let mut wrapped = vec!["/C".to_string(), crate::native::process::host_path(program)];
            wrapped.extend(args.iter().cloned());
            (PathBuf::from("cmd.exe"), wrapped)
        } else {
            (program.to_path_buf(), args.to_vec())
        }
    };
    #[cfg(not(windows))]
    let (launch_exe, launch_args) = (program.to_path_buf(), args.to_vec());

    let mut builder = CommandBuilder::new(launch_exe);
    builder.args(launch_args);
    builder.cwd(cwd);
    builder.env("TERM", "xterm-256color");
    builder.env("COLORTERM", "truecolor");
    builder.env("TERM_PROGRAM", "RocketX");
    builder
}

pub(crate) fn cwd_matches_target_workspace(session_cwd: &Path, target_workspace: &Path) -> bool {
    let canonical_target = target_workspace
        .canonicalize()
        .unwrap_or_else(|_| target_workspace.to_path_buf());
    session_cwd == canonical_target || session_cwd.starts_with(&canonical_target)
}

pub(crate) fn has_live_pty_in_workspace(app: &tauri::AppHandle, workspace_path: &Path) -> bool {
    let Some(state) = app.try_state::<PtyManagerState>() else {
        return false;
    };
    let sessions: Vec<Arc<ManagedPtySession>> = state
        .sessions
        .lock()
        .map(|map| map.values().cloned().collect())
        .unwrap_or_default();
    let has_embedded = sessions.into_iter().any(|sess| {
        !sess.exited.load(Ordering::Acquire)
            && cwd_matches_target_workspace(&sess.cwd_canonical, workspace_path)
    });
    if has_embedded {
        return true;
    }
    let Some(client) = crate::pty_daemon::try_connect_live_detached_client(app) else {
        return false;
    };
    let filter_path = crate::native::process::host_path(workspace_path);
    client
        .list_sessions(Some(&filter_path))
        .map(|list| list.into_iter().any(|sess| !sess.exited))
        .unwrap_or(false)
}

pub(crate) fn active_pty_pids(app: &tauri::AppHandle) -> Vec<u32> {
    let Some(state) = app.try_state::<PtyManagerState>() else {
        return Vec::new();
    };
    let mut pids: Vec<u32> = state
        .sessions
        .lock()
        .map(|map| {
            map.values()
                .filter(|sess| !sess.exited.load(Ordering::Acquire))
                .filter_map(|sess| sess.pid)
                .collect()
        })
        .unwrap_or_default();
    if let Some(client) = crate::pty_daemon::try_connect_live_detached_client(app) {
        if let Ok(list) = client.list_sessions(None) {
            for sess in list {
                if !sess.exited {
                    if let Some(pid) = sess.pid {
                        if !pids.contains(&pid) {
                            pids.push(pid);
                        }
                    }
                }
            }
        }
    }
    pids
}

pub fn shutdown_all_pty_sessions(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<PtyManagerState>() else {
        return;
    };
    // Stop daemon tailer threads cleanly without killing detached sidecar PTYs so they
    // survive RocketX UI exit intact.
    if let Ok(mut tailers) = state.daemon_tailers.lock() {
        for (_, stop) in tailers.drain() {
            stop.store(true, Ordering::Release);
        }
    }
    if let Ok(mut daemon_ids) = state.daemon_sessions.lock() {
        daemon_ids.clear();
    }

    let drained: Vec<Arc<ManagedPtySession>> = state
        .sessions
        .lock()
        .map(|mut map| map.drain().map(|(_, s)| s).collect())
        .unwrap_or_default();
    for sess in drained {
        sess.exited.store(true, Ordering::Release);
        if let Ok(mut killer) = sess.killer.lock() {
            let _ = killer.kill();
        }
        if let Ok(mut writer) = sess.writer.lock() {
            let _ = writer.take();
        }
        if let Ok(mut master) = sess.master.lock() {
            let _ = master.take();
        }
    }
}

#[tauri::command]
pub async fn butler_pty_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    input: PtyStartInput,
) -> Result<String, String> {
    let sessions = Arc::clone(&state.sessions);
    let daemon_sessions = Arc::clone(&state.daemon_sessions);
    let daemon_tailers = Arc::clone(&state.daemon_tailers);
    let term_num = state.next_id.fetch_add(1, Ordering::Relaxed);
    let app_handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let requested_cwd = input
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or(".");
        let (resolved_root, resolved_cwd) =
            crate::acp::resolve_workspace_scoped_path(&input.workspace_root, requested_cwd, true)?;
        if !resolved_cwd.is_dir() {
            return Err("PTY 工作目录必须是目录".to_string());
        }
        let canonical_workspace_root = resolved_root.canonicalize().unwrap_or(resolved_root);
        let canonical_cwd = resolved_cwd.canonicalize().unwrap_or(resolved_cwd);
        let recorded_command = input
            .command
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let requested_shell = input
            .shell
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let created_at = now_epoch_ms();

        let cols = input.cols.unwrap_or(DEFAULT_PTY_COLS).clamp(20, 400);
        let rows = input.rows.unwrap_or(DEFAULT_PTY_ROWS).clamp(5, 200);

        if let Some(raw_cmd) = recorded_command.as_deref() {
            if !is_allowed_pty_command(raw_cmd) {
                return Err(format!(
                    "不允许在内置 PTY 中直接启动未受信任命令：{raw_cmd}"
                ));
            }
        }

        let cwd_host = crate::native::process::host_path(&canonical_cwd);
        let app_data_dir = app_handle.path().app_data_dir().ok();
        let current_exe = std::env::current_exe().ok();

        // Delegate to live detached sidecar daemon when reachable and command/shell are allowlisted.
        let command_ok_for_daemon = recorded_command
            .as_deref()
            .is_none_or(is_bare_daemon_executable);
        let shell_ok_for_daemon = requested_shell
            .as_deref()
            .is_none_or(|shell| is_allowed_pty_command(shell) && is_bare_daemon_executable(shell));
        if command_ok_for_daemon && shell_ok_for_daemon {
            if let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app_handle) {
                let sidecar_env = app_data_dir
                    .as_deref()
                    .map(|dir| build_pty_bot_bridge_env_map(dir, &cwd_host, current_exe.as_deref()))
                    .filter(|map| !map.is_empty());
                let daemon_input = crate::pty_daemon::DaemonStartSessionInput {
                    workspace_root: crate::native::process::host_path(&canonical_workspace_root),
                    cwd: Some(cwd_host.clone()),
                    shell: requested_shell.clone(),
                    command: recorded_command.clone(),
                    args: input.args.clone(),
                    cols: Some(cols),
                    rows: Some(rows),
                    env: sidecar_env,
                };
                match start_daemon_session_inner(&daemon_sessions, &client, &daemon_input) {
                    Ok(started) => {
                        let terminal_id = started.terminal_id;
                        ensure_daemon_output_tailer(
                            app_handle,
                            client,
                            terminal_id.clone(),
                            String::new(),
                            daemon_sessions,
                            daemon_tailers,
                        );
                        return Ok(terminal_id);
                    }
                    Err(err) => {
                        // If the daemon is still alive and explicitly rejected the start, fail closed.
                        // Only fall back to embedded PTY when the daemon disappeared mid-request.
                        if client.ping().is_ok() {
                            return Err(err);
                        }
                    }
                }
            }
        }

        let (program, args) = resolve_pty_command_and_args(
            input.shell.as_deref(),
            input.command.as_deref(),
            input.args.as_deref(),
        )?;

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("创建原生 PTY 失败：{error}"))?;

        let terminal_id = format!("butler-pty-{term_num}");
        let mut cmd = build_pty_command(&program, &args, &canonical_cwd);
        let hook_env = crate::agent_hooks::current_hook_env(&app_handle);
        let profile_env = crate::agent_accounts::active_profile_env_for_pty(&app_handle);
        let bot_bridge_env = app_data_dir
            .as_deref()
            .map(|dir| crate::acp::build_bot_bridge_env(dir, &cwd_host, current_exe.as_deref()))
            .unwrap_or_default();
        let merged_env = collect_pty_process_env(
            &terminal_id,
            &cwd_host,
            hook_env,
            profile_env,
            bot_bridge_env,
        );
        let current_path = std::env::var("PATH").ok();
        apply_profile_env_to_pty_command(&mut cmd, merged_env, current_path.as_deref());
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|error| format!("在 PTY 中启动命令失败：{error}"))?;
        drop(pair.slave);

        let pid = child.process_id();
        let killer = child.clone_killer();
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| format!("获取 PTY 写入流失败：{error}"))?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| format!("获取 PTY 读取流失败：{error}"))?;

        let reader_workspace = crate::native::process::host_path(&canonical_cwd);
        let ring = Arc::new(Mutex::new(PtyRingBuffer::new(DEFAULT_PTY_RING_BYTES)));
        let exited = Arc::new(AtomicBool::new(false));
        let exit_code = Arc::new(Mutex::new(None));

        let managed = Arc::new(ManagedPtySession {
            workspace_root_canonical: canonical_workspace_root,
            cwd_canonical: canonical_cwd,
            command: recorded_command,
            created_at,
            pid,
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(killer),
            ring: Arc::clone(&ring),
            exited: Arc::clone(&exited),
            exit_code: Arc::clone(&exit_code),
        });

        sessions
            .lock()
            .map_err(|_| "PTY 会话注册表不可用".to_string())?
            .insert(terminal_id.clone(), Arc::clone(&managed));

        // Wait for process exit in a dedicated watcher without holding any killer mutex, then
        // drop writer/master so Windows ConPTY closes pseudo-console pipes and sends EOF to reader.
        let waiter_session = Arc::clone(&managed);
        let waiter_exit_code = Arc::clone(&exit_code);
        let waiter_handle = thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code() as i32);
            if let Ok(mut guard) = waiter_exit_code.lock() {
                *guard = code;
            }
            if let Ok(mut writer_guard) = waiter_session.writer.lock() {
                let _ = writer_guard.take();
            }
            if let Ok(mut master_guard) = waiter_session.master.lock() {
                let _ = master_guard.take();
            }
            code
        });

        let reader_id = terminal_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending = Vec::new();
            let mut seq: u64 = 0;
            let mut osc_scanner = crate::agent_hooks::Osc7501Scanner::new();

            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let slice = &buf[..n];
                        if let Ok(mut guard) = ring.lock() {
                            guard.push(slice);
                        }
                        pending.extend_from_slice(slice);
                        let chunk_str = drain_valid_utf8_chunks(&mut pending);
                        if !chunk_str.is_empty() {
                            for osc_event in
                                osc_scanner.feed(&chunk_str, &reader_id, &reader_workspace)
                            {
                                if crate::agent_hooks::should_accept_osc_fallback(
                                    &app_handle,
                                    &osc_event,
                                ) {
                                    let _ = app_handle.emit("butler-agent-hook-event", osc_event);
                                }
                            }
                            seq = seq.saturating_add(1);
                            let _ = app_handle.emit(
                                "butler-pty-output",
                                PtyOutputEvent {
                                    terminal_id: reader_id.clone(),
                                    data: chunk_str,
                                    seq,
                                },
                            );
                        }
                    }
                    Err(_) => break,
                }
            }

            if !pending.is_empty() {
                let tail = String::from_utf8_lossy(&pending).into_owned();
                seq = seq.saturating_add(1);
                let _ = app_handle.emit(
                    "butler-pty-output",
                    PtyOutputEvent {
                        terminal_id: reader_id.clone(),
                        data: tail,
                        seq,
                    },
                );
            }

            let code = waiter_handle
                .join()
                .ok()
                .flatten()
                .or_else(|| exit_code.lock().ok().and_then(|g| *g));
            exited.store(true, Ordering::Release);
            let _ = app_handle.emit(
                "butler-pty-exit",
                PtyExitEvent {
                    terminal_id: reader_id,
                    exit_code: code,
                },
            );
        });

        Ok(terminal_id)
    })
    .await
    .map_err(|error| format!("启动 PTY 任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_write(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    terminal_id: String,
    data: String,
) -> Result<(), String> {
    let embedded_sess = state
        .sessions
        .lock()
        .map_err(|_| "PTY 注册表不可用".to_string())?
        .get(&terminal_id)
        .cloned();
    if let Some(sess) = embedded_sess {
        let mut writer_guard = sess
            .writer
            .lock()
            .map_err(|_| "PTY 写入流锁定失败".to_string())?;
        let Some(writer) = writer_guard.as_mut() else {
            return Err("PTY 会话已结束".to_string());
        };
        return writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|error| format!("写入 PTY 失败：{error}"));
    }

    let daemon_sessions = Arc::clone(&state.daemon_sessions);
    let daemon_tailers = Arc::clone(&state.daemon_tailers);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app) else {
            return Err("PTY 会话不存在或已关闭".to_string());
        };
        let needs_tailer = !has_active_daemon_tailer(&daemon_tailers, &terminal_id);
        let pre_write_output = if needs_tailer {
            client
                .snapshot(&terminal_id)
                .ok()
                .map(|snap| snap.buffered_output)
        } else {
            None
        };
        client.write_input(&terminal_id, &data)?;
        if needs_tailer {
            ensure_daemon_output_tailer(
                app,
                client,
                terminal_id,
                pre_write_output.unwrap_or_default(),
                daemon_sessions,
                daemon_tailers,
            );
        } else if let Ok(mut guard) = daemon_sessions.lock() {
            guard.insert(terminal_id);
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("写入守护 PTY 任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_resize(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    terminal_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let embedded_sess = state
        .sessions
        .lock()
        .map_err(|_| "PTY 注册表不可用".to_string())?
        .get(&terminal_id)
        .cloned();
    if let Some(sess) = embedded_sess {
        let master_guard = sess
            .master
            .lock()
            .map_err(|_| "PTY 主控锁定失败".to_string())?;
        let Some(master) = master_guard.as_ref() else {
            return Ok(());
        };
        return master
            .resize(PtySize {
                rows: rows.clamp(5, 200),
                cols: cols.clamp(20, 400),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("调整 PTY 窗口大小失败：{error}"));
    }

    let daemon_sessions = Arc::clone(&state.daemon_sessions);
    let daemon_tailers = Arc::clone(&state.daemon_tailers);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app) else {
            return Err("PTY 会话不存在或已关闭".to_string());
        };
        client.resize(&terminal_id, cols.clamp(20, 400), rows.clamp(5, 200))?;
        if !has_active_daemon_tailer(&daemon_tailers, &terminal_id) {
            if let Ok(snap) = client.snapshot(&terminal_id) {
                if !snap.exited && !snap.detached {
                    ensure_daemon_output_tailer(
                        app,
                        client,
                        terminal_id,
                        snap.buffered_output,
                        daemon_sessions,
                        daemon_tailers,
                    );
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("调整守护 PTY 窗口大小任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_snapshot(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    terminal_id: String,
) -> Result<PtySnapshot, String> {
    let embedded_sess = state
        .sessions
        .lock()
        .map_err(|_| "PTY 注册表不可用".to_string())?
        .get(&terminal_id)
        .cloned();
    if let Some(sess) = embedded_sess {
        let buffered_output = sess
            .ring
            .lock()
            .map(|ring| ring.snapshot_string())
            .unwrap_or_default();
        let exit_code = sess.exit_code.lock().ok().and_then(|g| *g);
        return Ok(PtySnapshot {
            buffered_output,
            exited: sess.exited.load(Ordering::Acquire),
            exit_code,
            cwd: crate::native::process::host_path(&sess.cwd_canonical),
        });
    }

    let daemon_sessions = Arc::clone(&state.daemon_sessions);
    let daemon_tailers = Arc::clone(&state.daemon_tailers);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app) else {
            return Err("PTY 会话不存在或已关闭".to_string());
        };
        let snap = client.snapshot(&terminal_id)?;
        if !snap.exited
            && !snap.detached
            && !has_active_daemon_tailer(&daemon_tailers, &terminal_id)
        {
            ensure_daemon_output_tailer(
                app,
                client,
                terminal_id,
                snap.buffered_output.clone(),
                daemon_sessions,
                daemon_tailers,
            );
        }
        Ok(PtySnapshot {
            buffered_output: snap.buffered_output,
            exited: snap.exited,
            exit_code: snap.exit_code,
            cwd: snap.cwd,
        })
    })
    .await
    .map_err(|error| format!("读取守护 PTY 快照任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_list_active(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    workspace_root: Option<String>,
) -> Result<Vec<ActivePtySessionSummary>, String> {
    let embedded = state.list_active(workspace_root.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app) else {
            return Ok(embedded);
        };
        let daemon_list = match client.list_sessions(workspace_root.as_deref()) {
            Ok(list) => list,
            Err(_) => return Ok(embedded),
        };
        Ok(merge_active_pty_summaries(embedded, daemon_list))
    })
    .await
    .map_err(|error| format!("查询活跃 PTY 会话任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_kill(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyManagerState>,
    terminal_id: String,
) -> Result<(), String> {
    let sess = state
        .sessions
        .lock()
        .map_err(|_| "PTY 注册表不可用".to_string())?
        .remove(&terminal_id);
    if let Some(sess) = sess {
        tauri::async_runtime::spawn_blocking(move || {
            sess.exited.store(true, Ordering::Release);
            if let Ok(mut killer) = sess.killer.lock() {
                let _ = killer.kill();
            }
            if let Ok(mut writer) = sess.writer.lock() {
                let _ = writer.take();
            }
            if let Ok(mut master) = sess.master.lock() {
                let _ = master.take();
            }
        })
        .await
        .map_err(|error| format!("关闭 PTY 会话失败：{error}"))?;
        return Ok(());
    }

    let daemon_sessions = Arc::clone(&state.daemon_sessions);
    let daemon_tailers = Arc::clone(&state.daemon_tailers);
    stop_daemon_tailer(&daemon_sessions, &daemon_tailers, &terminal_id);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(client) = crate::pty_daemon::try_connect_live_detached_client(&app) {
            let _ = kill_daemon_session_inner(
                &daemon_sessions,
                &daemon_tailers,
                &client,
                &terminal_id,
            )?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|error| format!("关闭守护 PTY 会话任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_caps_bytes_and_skips_split_utf8_prefix() {
        let mut ring = PtyRingBuffer::new(5);
        ring.push("你好".as_bytes()); // 6 bytes
        let text = ring.snapshot_string();
        assert!(!text.contains('\u{FFFD}'));
        assert_eq!(text, "好");
    }

    #[test]
    fn command_allowlist_blocks_arbitrary_binaries() {
        assert!(is_allowed_pty_command("claude"));
        assert!(is_allowed_pty_command("codex.exe"));
        assert!(is_allowed_pty_command("pwsh"));
        assert!(!is_allowed_pty_command("rm"));
        assert!(!is_allowed_pty_command("curl"));
    }

    #[test]
    fn workspace_match_respects_directory_boundary() {
        let base = std::env::temp_dir().join("rcx-pty-ws-test");
        let child = base.join("sub");
        let _ = std::fs::create_dir_all(&child);
        let canonical_base = base.canonicalize().unwrap_or(base.clone());
        let canonical_child = child.canonicalize().unwrap_or(child.clone());
        assert!(cwd_matches_target_workspace(
            &canonical_base,
            &canonical_base
        ));
        assert!(cwd_matches_target_workspace(
            &canonical_child,
            &canonical_base
        ));
        assert!(!cwd_matches_target_workspace(
            Path::new("C:/Windows"),
            &canonical_base
        ));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn live_pty_executes_command_and_captures_output() {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut cmd = if cfg!(windows) {
            let mut b = CommandBuilder::new("cmd.exe");
            b.args(["/C", "echo", "ROCKETX_PTY_OK"]);
            b
        } else {
            let mut b = CommandBuilder::new("sh");
            b.args(["-c", "echo ROCKETX_PTY_OK"]);
            b
        };
        cmd.cwd(std::env::temp_dir());
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let reader_handle = thread::spawn(move || {
            let mut captured = Vec::new();
            let _ = reader.read_to_end(&mut captured);
            captured
        });
        let status = child.wait().expect("wait");
        assert_eq!(status.exit_code(), 0);
        // Dropping master closes Windows ConPTY pseudo-console so the reader receives EOF.
        drop(pair.master);
        let captured = reader_handle.join().expect("join pty reader");
        let output = String::from_utf8_lossy(&captured);
        assert!(
            output.contains("ROCKETX_PTY_OK"),
            "unexpected pty output: {output}"
        );
    }

    #[derive(Debug)]
    struct DummyKiller;

    impl ChildKiller for DummyKiller {
        fn kill(&mut self) -> std::io::Result<()> {
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(DummyKiller)
        }
    }

    fn insert_mock_session(
        state: &PtyManagerState,
        terminal_id: &str,
        workspace_root: PathBuf,
        cwd: PathBuf,
        command: Option<&str>,
        exited: bool,
        exit_code: Option<i32>,
        created_at: i64,
    ) {
        let managed = Arc::new(ManagedPtySession {
            workspace_root_canonical: workspace_root,
            cwd_canonical: cwd,
            command: command.map(str::to_string),
            created_at,
            pid: Some(4242),
            master: Mutex::new(None),
            writer: Mutex::new(None),
            killer: Mutex::new(Box::new(DummyKiller)),
            ring: Arc::new(Mutex::new(PtyRingBuffer::new(1024))),
            exited: Arc::new(AtomicBool::new(exited)),
            exit_code: Arc::new(Mutex::new(exit_code)),
        });
        state
            .sessions
            .lock()
            .expect("lock sessions")
            .insert(terminal_id.to_string(), managed);
    }

    #[test]
    fn list_active_sessions_returns_metadata_and_respects_workspace_boundary() {
        let base = std::env::temp_dir().join(format!(
            "rcx-pty-list-active-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws_a = base.join("repo");
        let ws_a_sub = ws_a.join("apps").join("web");
        let ws_sibling = base.join("repo-other");
        let ws_b = base.join("another");
        std::fs::create_dir_all(&ws_a_sub).expect("create ws_a_sub");
        std::fs::create_dir_all(&ws_sibling).expect("create ws_sibling");
        std::fs::create_dir_all(&ws_b).expect("create ws_b");

        let canon_a = ws_a.canonicalize().unwrap_or(ws_a.clone());
        let canon_a_sub = ws_a_sub.canonicalize().unwrap_or(ws_a_sub.clone());
        let canon_sibling = ws_sibling.canonicalize().unwrap_or(ws_sibling.clone());
        let canon_b = ws_b.canonicalize().unwrap_or(ws_b.clone());

        let state = PtyManagerState::default();
        assert!(!state.has_live_sessions());
        insert_mock_session(
            &state,
            "butler-pty-2",
            canon_a.clone(),
            canon_a.clone(),
            Some("codex"),
            true,
            Some(0),
            1_750_000_005_000,
        );
        assert!(
            !state.has_live_sessions(),
            "exited-only sessions must not report as live"
        );
        insert_mock_session(
            &state,
            "butler-pty-1",
            canon_a.clone(),
            canon_a_sub.clone(),
            Some("claude"),
            false,
            None,
            1_750_000_001_000,
        );
        assert!(state.has_live_sessions());
        insert_mock_session(
            &state,
            "butler-pty-3",
            canon_sibling.clone(),
            canon_sibling.clone(),
            Some("pi"),
            false,
            None,
            1_750_000_002_000,
        );
        insert_mock_session(
            &state,
            "butler-pty-4",
            canon_b.clone(),
            canon_b.clone(),
            None,
            false,
            None,
            1_750_000_003_000,
        );

        let all = state.list_active(None).expect("list all");
        assert_eq!(all.len(), 4);
        // Live sessions sort ahead of exited sessions, newest created_at first.
        assert_eq!(all[0].terminal_id, "butler-pty-4");
        assert_eq!(all[1].terminal_id, "butler-pty-3");
        assert_eq!(all[2].terminal_id, "butler-pty-1");
        assert_eq!(all[3].terminal_id, "butler-pty-2");
        assert!(all[3].exited);
        assert_eq!(all[3].exit_code, Some(0));

        let ws_a_str = crate::native::process::host_path(&canon_a);
        let filtered = state.list_active(Some(&ws_a_str)).expect("list ws_a");
        assert_eq!(filtered.len(), 2);
        assert_eq!(filtered[0].terminal_id, "butler-pty-1");
        assert_eq!(filtered[0].command.as_deref(), Some("claude"));
        assert_eq!(filtered[0].workspace_root, ws_a_str);
        assert_eq!(
            filtered[0].cwd,
            crate::native::process::host_path(&canon_a_sub)
        );
        assert!(!filtered[0].exited);
        assert_eq!(filtered[0].created_at, 1_750_000_001_000);
        assert_eq!(filtered[1].terminal_id, "butler-pty-2");
        assert!(filtered[1].exited);
        assert_eq!(filtered[1].exit_code, Some(0));

        // Sibling prefix directory must never bleed into ws_a and filters cleanly on its own.
        let sibling_str = crate::native::process::host_path(&canon_sibling);
        let sibling_only = state.list_active(Some(&sibling_str)).expect("list sibling");
        assert_eq!(sibling_only.len(), 1);
        assert_eq!(sibling_only[0].terminal_id, "butler-pty-3");

        // Security checks: traversal and control characters are rejected.
        assert!(state.list_active(Some("../escape")).is_err());
        assert!(state.list_active(Some("C:/repo\n/evil")).is_err());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn prepend_path_dir_uses_platform_separator_and_deduplicates_wrapper_bin() {
        // Windows semantics (`;`, case-insensitive, trailing backslash & slash normalization)
        let win_bin = r"C:\Users\alice\AppData\Roaming\RocketX\agent_profiles\claude\bin";
        let win_existing = r#"C:\Windows\System32;"c:\users\alice\appdata\roaming\rocketx\agent_profiles\claude\bin\";C:\Program Files\nodejs"#;
        let win_merged = prepend_path_dir_with_sep(win_bin, Some(win_existing), ';', true);
        assert_eq!(
            win_merged,
            format!("{win_bin};C:\\Windows\\System32;C:\\Program Files\\nodejs")
        );
        assert_eq!(prepend_path_dir_with_sep(win_bin, None, ';', true), win_bin);
        assert_eq!(
            prepend_path_dir_with_sep(win_bin, Some(""), ';', true),
            win_bin
        );

        // Unix semantics (`:`, case-sensitive, trailing slash normalization)
        let unix_bin = "/home/alice/.local/share/rocketx/agent_profiles/claude/bin";
        let unix_existing =
            "/usr/local/bin:/home/alice/.local/share/rocketx/agent_profiles/claude/bin/:/usr/bin";
        let unix_merged = prepend_path_dir_with_sep(unix_bin, Some(unix_existing), ':', false);
        assert_eq!(unix_merged, format!("{unix_bin}:/usr/local/bin:/usr/bin"));
        assert_eq!(
            prepend_path_dir_with_sep(unix_bin, None, ':', false),
            unix_bin
        );

        // apply_profile_env_to_pty_command prepends only when wrapper bin dir exists on disk
        let temp_dir = std::env::temp_dir().join(format!(
            "rcx-pty-wrapper-bin-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).expect("create temp wrapper bin");
        let existing_wrapper = crate::native::process::host_path(&temp_dir);

        let mut cmd_existing = CommandBuilder::new("cmd.exe");
        apply_profile_env_to_pty_command(
            &mut cmd_existing,
            vec![
                (
                    "ROCKETX_CLAUDE_WRAPPER_BIN".to_string(),
                    existing_wrapper.clone(),
                ),
                ("CLAUDE_CONFIG_DIR".to_string(), existing_wrapper.clone()),
            ],
            Some(if cfg!(windows) {
                r"C:\Windows\System32"
            } else {
                "/usr/bin"
            }),
        );
        let expected_prefix = format!(
            "{}{}",
            existing_wrapper,
            if cfg!(windows) { ";" } else { ":" }
        );
        let configured_path = cmd_existing
            .get_env("PATH")
            .and_then(|v| v.to_str())
            .expect("PATH set on CommandBuilder");
        assert!(
            configured_path.starts_with(&expected_prefix),
            "expected PATH to start with {expected_prefix:?}, got {configured_path:?}"
        );

        let missing_dir = temp_dir.join("does-not-exist");
        let mut cmd_missing = CommandBuilder::new("cmd.exe");
        apply_profile_env_to_pty_command(
            &mut cmd_missing,
            vec![(
                "ROCKETX_CLAUDE_WRAPPER_BIN".to_string(),
                crate::native::process::host_path(&missing_dir),
            )],
            Some("/usr/bin"),
        );
        assert!(
            !cmd_missing
                .get_env("PATH")
                .and_then(|v| v.to_str())
                .is_some_and(|p| p.contains("does-not-exist")),
            "non-existent wrapper bin must not be prepended to PATH"
        );

        // Live PTY check: verify spawned shell process receives prepended wrapper bin on PATH.
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 200,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut live_cmd = if cfg!(windows) {
            let mut b = CommandBuilder::new("cmd.exe");
            b.args(["/C", "echo", "PTY_PATH=%PATH%"]);
            b
        } else {
            let mut b = CommandBuilder::new("sh");
            b.args(["-c", "printf 'PTY_PATH=%s\\n' \"$PATH\""]);
            b
        };
        live_cmd.cwd(std::env::temp_dir());
        let current_path = std::env::var("PATH").ok();
        apply_profile_env_to_pty_command(
            &mut live_cmd,
            vec![(
                "ROCKETX_CLAUDE_WRAPPER_BIN".to_string(),
                existing_wrapper.clone(),
            )],
            current_path.as_deref(),
        );
        let mut child = pair.slave.spawn_command(live_cmd).expect("spawn live pty");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let reader_handle = thread::spawn(move || {
            let mut captured = Vec::new();
            let _ = reader.read_to_end(&mut captured);
            captured
        });
        let status = child.wait().expect("wait");
        assert_eq!(status.exit_code(), 0);
        drop(pair.master);
        let captured = reader_handle.join().expect("join reader");
        let output = String::from_utf8_lossy(&captured);
        let normalized_output = output.replace('\r', "").replace('\n', "");
        assert!(
            normalized_output.contains(&format!("PTY_PATH={expected_prefix}")),
            "spawned PTY should receive wrapper bin prepended to PATH; output={output:?}"
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn incremental_snapshot_delta_handles_growth_wrap_and_utf8() {
        assert_eq!(compute_incremental_snapshot_delta("", ""), "");
        assert_eq!(compute_incremental_snapshot_delta("", "hello"), "hello");
        assert_eq!(compute_incremental_snapshot_delta("hello", "hello"), "");
        assert_eq!(
            compute_incremental_snapshot_delta("hello", "hello world"),
            " world"
        );
        assert_eq!(
            compute_incremental_snapshot_delta("你好", "你好世界"),
            "世界"
        );
        // Short ring-buffer wrap (<16 byte overlap)
        assert_eq!(
            compute_incremental_snapshot_delta("ABCDEFGH", "CDEFGHIJK"),
            "IJK"
        );
        // Long ring-buffer wrap (>=16 byte overlap) with multi-byte UTF-8
        let prev = "prefix-0123456789-中文输出-tail-1234567890";
        let curr = "0123456789-中文输出-tail-1234567890\n新的一行";
        assert_eq!(compute_incremental_snapshot_delta(prev, curr), "\n新的一行");
        // Complete turnover (zero overlap)
        assert_eq!(
            compute_incremental_snapshot_delta("old-buffer-content", "completely-new"),
            "completely-new"
        );
    }

    #[test]
    fn daemon_backed_delegation_roundtrip_start_write_snapshot_list_and_kill() {
        use crate::pty_daemon::{
            try_connect_live_detached_client_in_dir, DaemonStartSessionInput, PtyDaemonMode,
            PtyDaemonServerHandle,
        };
        use std::time::Instant;

        let base = std::env::temp_dir().join(format!(
            "rcx-pty-term-daemon-rt-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let app_dir = base.join("app-data");
        let ws_dir = base.join("workspace");
        std::fs::create_dir_all(&app_dir).expect("create app_dir");
        std::fs::create_dir_all(&ws_dir).expect("create ws_dir");
        let canon_ws = ws_dir.canonicalize().unwrap_or(ws_dir.clone());
        let ws_str = crate::native::process::host_path(&canon_ws);

        let mut server =
            PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::DetachedSidecar)
                .expect("start loopback detached daemon");
        let client = try_connect_live_detached_client_in_dir(&app_dir)
            .expect("live detached daemon client must connect");

        let state = PtyManagerState::default();
        assert!(!state.has_live_sessions());

        // 1. start via daemon delegation
        #[cfg(windows)]
        let shell_cmd = Some("cmd.exe".to_string());
        #[cfg(not(windows))]
        let shell_cmd = Some("sh".to_string());

        let started = state
            .start_daemon_session(
                &client,
                &DaemonStartSessionInput {
                    workspace_root: ws_str.clone(),
                    cwd: Some(ws_str.clone()),
                    shell: None,
                    command: shell_cmd,
                    args: None,
                    cols: Some(100),
                    rows: Some(24),
                    env: None,
                },
            )
            .expect("start_daemon_session");
        let term_id = started.terminal_id.clone();
        assert!(term_id.starts_with("daemon-pty-"));
        assert!(state.is_daemon_session(&term_id));
        assert!(state.has_live_sessions());

        // 2. resize via daemon delegation
        state
            .resize_daemon_session(&client, &term_id, 120, 32)
            .expect("resize_daemon_session");

        // 3. write via daemon delegation
        let marker = format!("ROCKETX_W3_DELEGATE_{}", uuid::Uuid::new_v4().simple());
        #[cfg(windows)]
        let input_line = format!("echo {marker}\r\n");
        #[cfg(not(windows))]
        let input_line = format!("echo {marker}\n");
        state
            .write_daemon_session(&client, &term_id, &input_line)
            .expect("write_daemon_session");

        // 4. snapshot via daemon delegation + verify incremental delta diffing
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut accumulated = String::new();
        let mut prev_buf = String::new();
        while Instant::now() < deadline {
            let snap = state
                .snapshot_daemon_session(&client, &term_id)
                .expect("snapshot_daemon_session");
            let delta = compute_incremental_snapshot_delta(&prev_buf, &snap.buffered_output);
            accumulated.push_str(delta);
            prev_buf = snap.buffered_output;
            if accumulated.contains(&marker) {
                assert!(!snap.exited);
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert!(
            accumulated.contains(&marker),
            "incremental daemon snapshot delta must capture {marker}, got: {accumulated:?}"
        );

        // 5. list_active_with_daemon merges embedded + detached daemon sessions
        insert_mock_session(
            &state,
            "butler-pty-local-1",
            canon_ws.clone(),
            canon_ws.clone(),
            Some("claude"),
            false,
            None,
            1_750_000_000_000,
        );
        let merged = state
            .list_active_with_daemon(Some(&ws_str), Some(&client))
            .expect("list merged sessions");
        assert_eq!(merged.len(), 2);
        assert!(merged.iter().any(|s| s.terminal_id == term_id));
        assert!(merged.iter().any(|s| s.terminal_id == "butler-pty-local-1"));

        // Simulating RocketX UI restart: fresh PtyManagerState discovers surviving detached session
        client.detach_all().expect("detach_all survives UI exit");
        let reopened_state = PtyManagerState::default();
        let discovered = reopened_state
            .list_active_with_daemon(Some(&ws_str), Some(&client))
            .expect("reopened state discovers surviving daemon session");
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].terminal_id, term_id);
        assert!(!discovered[0].exited);
        let reattached_snap = reopened_state
            .snapshot_daemon_session(&client, &term_id)
            .expect("reopened state reads surviving snapshot");
        assert!(reattached_snap.buffered_output.contains(&marker));

        // 6. kill via daemon delegation removes tracking and terminates daemon session
        let removed = state
            .kill_daemon_session(&client, &term_id)
            .expect("kill_daemon_session");
        assert!(removed);
        assert!(!state.is_daemon_session(&term_id));
        let after_kill = reopened_state
            .list_active_with_daemon(Some(&ws_str), Some(&client))
            .expect("list after kill");
        assert!(after_kill.is_empty());

        server.force_shutdown();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn pty_env_injects_bot_bridge_detects_bot_home_and_deduplicates_case_insensitively() {
        let base = std::env::temp_dir().join(format!(
            "rcx-pty-bot-bridge-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let app_data_dir = base.join("app-data");
        let regular_ws = base.join("repo");
        let bot_home = app_data_dir
            .join("bots")
            .join("scope-0123456789abcdef01234567")
            .join("ops-bot");
        let derived_bot_home = app_data_dir
            .join("bots")
            .join("scope-0123456789abcdef01234567")
            .join("triage-bot");
        std::fs::create_dir_all(&regular_ws).expect("create regular_ws");
        std::fs::create_dir_all(&bot_home).expect("create bot_home");
        std::fs::create_dir_all(&derived_bot_home).expect("create derived_bot_home");
        std::fs::write(
            bot_home.join("bot.json"),
            r#"{"id":"bot:ops-primary","slug":"ops-bot","accountScope":"acct:ops"}"#,
        )
        .expect("write bot.json");

        let fake_exe = base.join(if cfg!(windows) {
            "rocketx.exe"
        } else {
            "rocketx"
        });
        let expected_exe = crate::native::process::host_path(&fake_exe);
        let expected_data_dir = crate::native::process::host_path(&app_data_dir);

        // 1. Regular workspace: 5 ROCKETX_BOT_* vars, no ROCKETX_BOT_ID
        let regular_sidecar_map = build_pty_bot_bridge_env_map(
            &app_data_dir,
            &crate::native::process::host_path(&regular_ws),
            Some(&fake_exe),
        );
        assert_eq!(
            regular_sidecar_map
                .get("ROCKETX_BOT_CLI_COMMAND")
                .map(String::as_str),
            Some(expected_exe.as_str())
        );
        assert_eq!(
            regular_sidecar_map
                .get("ROCKETX_BOT_MCP_COMMAND")
                .map(String::as_str),
            Some(expected_exe.as_str())
        );
        assert_eq!(
            regular_sidecar_map
                .get("ROCKETX_BOT_DATA_DIR")
                .map(String::as_str),
            Some(expected_data_dir.as_str())
        );
        assert_eq!(
            regular_sidecar_map
                .get("ROCKETX_BOT_ACCOUNT_SCOPE")
                .map(String::as_str),
            Some("local")
        );
        assert!(!regular_sidecar_map.contains_key("ROCKETX_BOT_ID"));
        let regular_args: Vec<String> = serde_json::from_str(
            regular_sidecar_map
                .get("ROCKETX_BOT_MCP_ARGS_JSON")
                .unwrap(),
        )
        .expect("valid JSON args");
        assert_eq!(
            regular_args,
            vec![
                "--bot-mcp",
                "--data-dir",
                expected_data_dir.as_str(),
                "--account-scope",
                "local",
            ]
        );

        // 2. Bot Home with bot.json + stale lowercase profile env collisions deduplicated
        let bot_ws_str = crate::native::process::host_path(&bot_home);
        let bot_bridge =
            crate::acp::build_bot_bridge_env(&app_data_dir, &bot_ws_str, Some(&fake_exe));
        let merged = collect_pty_process_env(
            "butler-pty-99",
            &bot_ws_str,
            Some((
                "http://127.0.0.1:41234/hook".to_string(),
                "http://127.0.0.1:41234/hook/perm".to_string(),
                "tok".to_string(),
            )),
            vec![
                (
                    "rocketx_bot_mcp_command".to_string(),
                    "/stale/bin".to_string(),
                ),
                ("rocketx_bot_id".to_string(), "bot:stale".to_string()),
                (
                    "CLAUDE_CONFIG_DIR".to_string(),
                    "/custom/claude".to_string(),
                ),
            ],
            bot_bridge,
        );
        let merged_map: HashMap<String, String> = merged.iter().cloned().collect();
        assert!(!merged_map.contains_key("rocketx_bot_mcp_command"));
        assert!(!merged_map.contains_key("rocketx_bot_id"));
        assert_eq!(
            merged_map
                .get("ROCKETX_BOT_MCP_COMMAND")
                .map(String::as_str),
            Some(expected_exe.as_str())
        );
        assert_eq!(
            merged_map
                .get("ROCKETX_BOT_CLI_COMMAND")
                .map(String::as_str),
            Some(expected_exe.as_str())
        );
        assert_eq!(
            merged_map
                .get("ROCKETX_BOT_ACCOUNT_SCOPE")
                .map(String::as_str),
            Some("acct:ops")
        );
        assert_eq!(
            merged_map.get("ROCKETX_BOT_ID").map(String::as_str),
            Some("bot:ops-primary")
        );
        assert_eq!(
            merged_map.get("CLAUDE_CONFIG_DIR").map(String::as_str),
            Some("/custom/claude")
        );
        let bot_args: Vec<String> =
            serde_json::from_str(merged_map.get("ROCKETX_BOT_MCP_ARGS_JSON").unwrap())
                .expect("valid bot JSON args");
        assert_eq!(
            bot_args,
            vec![
                "--bot-mcp",
                "--data-dir",
                expected_data_dir.as_str(),
                "--account-scope",
                "acct:ops",
                "--bot-id",
                "bot:ops-primary",
            ]
        );

        // 3. Bot Home without bot.json safely derives bot:<slug> and reads .scope.json
        std::fs::write(
            app_data_dir
                .join("bots")
                .join("scope-0123456789abcdef01234567")
                .join(".scope.json"),
            r#"{"accountScope":"acct:from-scope-file"}"#,
        )
        .expect("write .scope.json");
        let derived_map = build_pty_bot_bridge_env_map(
            &app_data_dir,
            &crate::native::process::host_path(&derived_bot_home),
            Some(&fake_exe),
        );
        assert_eq!(
            derived_map.get("ROCKETX_BOT_ID").map(String::as_str),
            Some("bot:triage-bot")
        );
        assert_eq!(
            derived_map
                .get("ROCKETX_BOT_ACCOUNT_SCOPE")
                .map(String::as_str),
            Some("acct:from-scope-file")
        );

        // 3b. Regular non-Bot workspace scrubs stale ROCKETX_BOT_ID from profile_env
        let regular_ws_str = crate::native::process::host_path(&regular_ws);
        let regular_bridge =
            crate::acp::build_bot_bridge_env(&app_data_dir, &regular_ws_str, Some(&fake_exe));
        let scrubbed_regular = collect_pty_process_env(
            "butler-pty-100",
            &regular_ws_str,
            None,
            vec![
                ("ROCKETX_BOT_ID".to_string(), "bot:stale-upper".to_string()),
                ("rocketx_bot_id".to_string(), "bot:stale-lower".to_string()),
                (
                    "CLAUDE_CONFIG_DIR".to_string(),
                    "/custom/claude".to_string(),
                ),
            ],
            regular_bridge,
        );
        assert!(
            !scrubbed_regular
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("ROCKETX_BOT_ID")),
            "non-Bot PTY workspace must scrub stale ROCKETX_BOT_ID: {scrubbed_regular:?}"
        );
        let mut scrubbed_cmd = CommandBuilder::new("cmd.exe");
        scrubbed_cmd.env("ROCKETX_BOT_ID", "bot:preexisting");
        apply_profile_env_to_pty_command(&mut scrubbed_cmd, scrubbed_regular, None);
        assert!(
            scrubbed_cmd.get_env("ROCKETX_BOT_ID").is_none(),
            "CommandBuilder must have stale ROCKETX_BOT_ID removed for non-Bot workspace"
        );

        // 4. Live portable-pty verification that spawned shell receives ROCKETX_BOT_* env
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 200,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut live_cmd = if cfg!(windows) {
            let mut b = CommandBuilder::new("cmd.exe");
            b.args([
                "/C",
                "echo",
                "PTY_BOT=%ROCKETX_BOT_ID%__%ROCKETX_BOT_ACCOUNT_SCOPE%",
            ]);
            b
        } else {
            let mut b = CommandBuilder::new("sh");
            b.args([
                "-c",
                "printf 'PTY_BOT=%s__%s\\n' \"$ROCKETX_BOT_ID\" \"$ROCKETX_BOT_ACCOUNT_SCOPE\"",
            ]);
            b
        };
        live_cmd.cwd(&bot_home);
        apply_profile_env_to_pty_command(&mut live_cmd, merged, None);
        let mut child = pair.slave.spawn_command(live_cmd).expect("spawn live pty");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let reader_handle = thread::spawn(move || {
            let mut captured = Vec::new();
            let _ = reader.read_to_end(&mut captured);
            captured
        });
        let status = child.wait().expect("wait");
        assert_eq!(status.exit_code(), 0);
        drop(pair.master);
        let captured = reader_handle.join().expect("join reader");
        let output = String::from_utf8_lossy(&captured)
            .replace('\r', "")
            .replace('\n', "");
        assert!(
            output.contains("PTY_BOT=bot:ops-primary__acct:ops"),
            "live PTY must receive ROCKETX_BOT_* env vars, got: {output:?}"
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
