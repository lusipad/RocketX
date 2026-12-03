//! Detached PTY Sidecar Daemon protocol, loopback JSON-line server, and client supervisor.
//!
//! Security invariants:
//! - Loopback-only TCP listener strictly bound to `127.0.0.1:0` with peer loopback verification.
//! - 32-byte CSPRNG (`getrandom`) hex bearer token verified via constant-time byte comparison.
//! - Manifest persisted atomically (`create_new` tmp + `sync_all` + `rename`, `0o600` on Unix,
//!   symlink rejection) at `<appDataDir>/pty_daemon.json`.
//! - Bounded request line reading (max 64 KiB) and bounded per-connection I/O timeouts.
//! - Idle-exit guard: `shutdown_if_idle` refuses shutdown while any live PTY session exists.
//! - Allowlisted PTY executables and strict canonical workspace boundary enforcement.

use std::{
    collections::HashMap,
    fmt,
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::Manager;

pub const PTY_DAEMON_MANIFEST_FILENAME: &str = "pty_daemon.json";
pub const PTY_DAEMON_PROTOCOL_VERSION: u32 = 1;
pub const PTY_DAEMON_CLI_ARG: &str = "--rocketx-pty-daemon";
pub const PTY_DAEMON_DATA_DIR_ARG: &str = "--data-dir";
pub const MAX_REQUEST_LINE_BYTES: usize = 64 * 1024;

const MAX_RESPONSE_LINE_BYTES: usize = 512 * 1024;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024;
const DEFAULT_PTY_RING_BYTES: usize = 128 * 1024;
const DEFAULT_PTY_COLS: u16 = 100;
const DEFAULT_PTY_ROWS: u16 = 28;
const MAX_CONCURRENT_CONNECTIONS: usize = 32;
const MAX_SESSIONS: usize = 64;
const MAX_ARGS_COUNT: usize = 64;
const MAX_ARG_LEN: usize = 4096;
const MAX_DAEMON_ENV_ENTRIES: usize = 32;
const MAX_DAEMON_ENV_KEY_LEN: usize = 128;
const MAX_DAEMON_ENV_VALUE_LEN: usize = 8192;

const SERVER_IO_TIMEOUT: Duration = Duration::from_secs(5);
const CLIENT_CONNECT_TIMEOUT: Duration = Duration::from_millis(800);
const CLIENT_IO_TIMEOUT: Duration = Duration::from_secs(5);
const SIDECAR_BOOT_TIMEOUT: Duration = Duration::from_millis(2_000);
const SIDECAR_BOOT_POLL_INTERVAL: Duration = Duration::from_millis(25);

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PtyDaemonMode {
    DetachedSidecar,
    Embedded,
    Stopped,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonManifest {
    pub protocol_version: u32,
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub started_at_ms: i64,
    pub mode: PtyDaemonMode,
}

impl fmt::Debug for PtyDaemonManifest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PtyDaemonManifest")
            .field("protocol_version", &self.protocol_version)
            .field("pid", &self.pid)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("started_at_ms", &self.started_at_ms)
            .field("mode", &self.mode)
            .finish()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonStatus {
    pub protocol_version: u32,
    pub mode: PtyDaemonMode,
    pub running: bool,
    pub reachable: bool,
    pub pid: Option<u32>,
    pub port: Option<u16>,
    pub started_at_ms: Option<i64>,
    pub session_count: usize,
    pub live_session_count: usize,
    pub sessions_survive_ui_exit: bool,
    pub manifest_path: Option<String>,
    pub stale_manifest_cleaned: bool,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonDetachSummary {
    pub mode: PtyDaemonMode,
    pub daemon_running: bool,
    pub detached_count: usize,
    pub surviving_session_count: usize,
    pub surviving_session_ids: Vec<String>,
    pub sessions_survive_ui_exit: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStartSessionInput {
    pub workspace_root: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub shell: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<HashMap<String, String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonPtySessionSummary {
    pub terminal_id: String,
    pub workspace_root: String,
    pub cwd: String,
    pub command: Option<String>,
    pub pid: Option<u32>,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub detached: bool,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonPtySnapshot {
    pub terminal_id: String,
    pub buffered_output: String,
    pub exited: bool,
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub detached: bool,
    pub cwd: String,
    pub workspace_root: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonPingResponse {
    pub protocol_version: u32,
    pub pid: u32,
    pub port: u16,
    pub started_at_ms: i64,
    pub mode: PtyDaemonMode,
    pub session_count: usize,
    pub live_session_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStartSessionResult {
    pub terminal_id: String,
    pub session: DaemonPtySessionSummary,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonDetachAllResult {
    pub detached_count: usize,
    pub surviving_session_count: usize,
    pub surviving_session_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonShutdownResult {
    pub ok: bool,
    pub reason: Option<String>,
    pub active_sessions: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonRequestEnvelope {
    token: String,
    action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    args: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cols: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rows: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    terminal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    env: Option<HashMap<String, String>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonResponseEnvelope {
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protocol_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<PtyDaemonMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_session_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active_sessions: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    terminal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<DaemonPtySessionSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sessions: Option<Vec<DaemonPtySessionSummary>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    snapshot: Option<DaemonPtySnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    removed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detached_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    surviving_session_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    surviving_session_ids: Option<Vec<String>>,
}

impl DaemonResponseEnvelope {
    fn err(reason: &str, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            error: Some(message.into()),
            ..Self::default()
        }
    }
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn host_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = value.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    value.into_owned()
}

pub fn manifest_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(PTY_DAEMON_MANIFEST_FILENAME)
}

fn generate_daemon_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|error| format!("生成 PTY 守护进程随机令牌失败：{error}"))?;
    let mut hex = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&left, &right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    std::hint::black_box(diff) == 0
}

fn is_valid_hex_token(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn reject_symlink_if_exists(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("拒绝读写符号链接形式的 PTY 守护进程清单文件".to_string());
            }
            if !meta.file_type().is_file() {
                return Err("PTY 守护进程清单路径不是普通文件".to_string());
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("检查 PTY 守护进程清单元数据失败：{error}")),
    }
}

pub fn write_manifest_atomic(
    app_data_dir: &Path,
    manifest: &PtyDaemonManifest,
) -> Result<PathBuf, String> {
    fs::create_dir_all(app_data_dir)
        .map_err(|error| format!("无法创建 PTY 守护进程清单目录：{error}"))?;
    let manifest_path = manifest_file_path(app_data_dir);
    reject_symlink_if_exists(&manifest_path)?;

    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|error| format!("序列化 PTY 守护进程清单失败：{error}"))?;
    let tmp_path = app_data_dir.join(format!(
        ".{PTY_DAEMON_MANIFEST_FILENAME}.{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));

    let write_result = (|| -> std::io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入 PTY 守护进程临时清单失败：{error}"));
    }

    if let Err(error) = fs::rename(&tmp_path, &manifest_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换 PTY 守护进程清单失败：{error}"));
    }

    Ok(manifest_path)
}

pub fn read_manifest(app_data_dir: &Path) -> Result<Option<PtyDaemonManifest>, String> {
    let manifest_path = manifest_file_path(app_data_dir);
    let meta = match fs::symlink_metadata(&manifest_path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取 PTY 守护进程清单元数据失败：{error}")),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err("PTY 守护进程清单文件类型不受信任".to_string());
    }
    if meta.len() > MAX_MANIFEST_BYTES {
        return Err("PTY 守护进程清单文件过大".to_string());
    }

    let raw = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("读取 PTY 守护进程清单失败：{error}"))?;
    let manifest: PtyDaemonManifest = serde_json::from_str(&raw)
        .map_err(|error| format!("解析 PTY 守护进程清单失败：{error}"))?;
    if manifest.protocol_version != PTY_DAEMON_PROTOCOL_VERSION {
        return Err(format!(
            "不支持的 PTY 守护进程协议版本：{}",
            manifest.protocol_version
        ));
    }
    if manifest.port == 0 || !is_valid_hex_token(&manifest.token) {
        return Err("PTY 守护进程清单端口或令牌无效".to_string());
    }
    Ok(Some(manifest))
}

fn remove_manifest_if_matching(app_data_dir: &Path, expected_token: Option<&str>) -> bool {
    let manifest_path = manifest_file_path(app_data_dir);
    let Ok(meta) = fs::symlink_metadata(&manifest_path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return false;
    }
    if let Some(expected) = expected_token {
        match read_manifest(app_data_dir) {
            Ok(Some(current)) => {
                if !constant_time_eq(current.token.as_bytes(), expected.as_bytes()) {
                    return false;
                }
            }
            Ok(None) => return false,
            Err(_) => return false,
        }
    }
    fs::remove_file(&manifest_path).is_ok()
}

fn contains_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn contains_parent_traversal(raw: &str) -> bool {
    if raw.split(['/', '\\']).any(|segment| segment == "..") {
        return true;
    }
    Path::new(raw)
        .components()
        .any(|component| matches!(component, Component::ParentDir))
}

fn canonicalize_if_exists(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn normalized_path_key(path: &Path) -> String {
    let resolved = canonicalize_if_exists(path);
    let display = host_path(&resolved).replace('\\', "/");
    let trimmed = display.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn path_within_workspace(candidate: &Path, workspace: &Path) -> bool {
    let cand_key = normalized_path_key(candidate);
    let ws_key = normalized_path_key(workspace);
    if cand_key == ws_key {
        return true;
    }
    cand_key
        .strip_prefix(&ws_key)
        .is_some_and(|rest| rest.starts_with('/'))
}

fn validate_workspace_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("工作区路径不能为空".to_string());
    }
    if contains_control_chars(trimmed) {
        return Err("工作区路径包含非法控制字符".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("工作区路径禁止包含 .. 越界路径".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("工作区路径必须是绝对路径".to_string());
    }
    if path.parent().is_none() {
        return Err("工作区路径不能是文件系统根目录".to_string());
    }
    let canonical =
        fs::canonicalize(&path).map_err(|error| format!("工作区目录不存在或无法访问：{error}"))?;
    if !canonical.is_dir() {
        return Err("工作区路径必须是目录".to_string());
    }
    if canonical.parent().is_none() {
        return Err("工作区路径不能是文件系统根目录".to_string());
    }
    Ok(canonical)
}

fn validate_workspace_filter(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("工作区过滤路径不能为空".to_string());
    }
    if contains_control_chars(trimmed) {
        return Err("工作区过滤路径包含非法控制字符".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("工作区过滤路径禁止包含 .. 越界路径".to_string());
    }
    let path = PathBuf::from(trimmed);
    Ok(canonicalize_if_exists(&path))
}

fn validate_session_cwd(
    workspace_canonical: &Path,
    raw_cwd: Option<&str>,
) -> Result<PathBuf, String> {
    let Some(trimmed) = raw_cwd.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(workspace_canonical.to_path_buf());
    };
    if contains_control_chars(trimmed) {
        return Err("会话工作目录包含非法控制字符".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("会话工作目录禁止包含 .. 越界路径".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    let joined = if candidate.is_absolute() {
        candidate
    } else {
        workspace_canonical.join(candidate)
    };
    let canonical = fs::canonicalize(&joined)
        .map_err(|error| format!("会话工作目录不存在或无法访问：{error}"))?;
    if !canonical.is_dir() {
        return Err("会话工作目录必须是目录".to_string());
    }
    if !path_within_workspace(&canonical, workspace_canonical) {
        return Err("会话工作目录必须位于工作区边界内".to_string());
    }
    Ok(canonical)
}

fn is_allowed_shell_name(raw: &str) -> bool {
    matches!(
        raw.to_ascii_lowercase().as_str(),
        "pwsh"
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

fn is_allowed_command_name(raw: &str) -> bool {
    is_allowed_shell_name(raw)
        || matches!(
            raw.to_ascii_lowercase().as_str(),
            "claude"
                | "claude.exe"
                | "claude.cmd"
                | "codex"
                | "codex.exe"
                | "codex.cmd"
                | "pi"
                | "pi.exe"
                | "pi.cmd"
        )
}

fn validate_bare_executable_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || contains_control_chars(trimmed)
        || contains_parent_traversal(trimmed)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(format!("命令名包含非法字符或路径分隔符：{trimmed}"));
    }
    Ok(trimmed.to_string())
}

fn validate_args(raw: Option<&[String]>) -> Result<Vec<String>, String> {
    let Some(items) = raw else {
        return Ok(Vec::new());
    };
    if items.len() > MAX_ARGS_COUNT {
        return Err("命令参数数量超出上限".to_string());
    }
    let mut out = Vec::with_capacity(items.len());
    for arg in items {
        if arg.len() > MAX_ARG_LEN || arg.contains('\0') {
            return Err("命令参数过长或包含非法空字节".to_string());
        }
        out.push(arg.clone());
    }
    Ok(out)
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path)
        .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
        .unwrap_or(false)
}

#[cfg(windows)]
fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

fn find_program_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH");
    let dirs: Vec<PathBuf> = path_var
        .as_deref()
        .map(|raw| std::env::split_paths(raw).collect())
        .unwrap_or_default();

    #[cfg(windows)]
    {
        let has_ext = Path::new(name).extension().is_some();
        let candidates: Vec<String> = if has_ext {
            vec![name.to_string()]
        } else {
            vec![
                format!("{name}.exe"),
                format!("{name}.cmd"),
                format!("{name}.bat"),
            ]
        };
        for dir in &dirs {
            for candidate in &candidates {
                let full = dir.join(candidate);
                if is_executable_file(&full) {
                    return Some(full);
                }
            }
        }
        if let Some(sys_root) = std::env::var_os("SystemRoot") {
            let sys32 = PathBuf::from(sys_root).join("System32");
            for candidate in &candidates {
                let full = sys32.join(candidate);
                if is_executable_file(&full) {
                    return Some(full);
                }
            }
            let ps_dir = sys32.join("WindowsPowerShell").join("v1.0");
            for candidate in &candidates {
                let full = ps_dir.join(candidate);
                if is_executable_file(&full) {
                    return Some(full);
                }
            }
        }
        None
    }

    #[cfg(not(windows))]
    {
        for dir in &dirs {
            let full = dir.join(name);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
        for fallback_dir in ["/bin", "/usr/bin", "/usr/local/bin"] {
            let full = Path::new(fallback_dir).join(name);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
        None
    }
}

fn resolve_default_shell() -> Result<(PathBuf, Vec<String>), String> {
    #[cfg(windows)]
    {
        for candidate in ["pwsh.exe", "powershell.exe", "cmd.exe"] {
            if let Some(path) = find_program_in_path(candidate) {
                return Ok((path, Vec::new()));
            }
        }
        Err("未在本机找到可用的默认交互式 Shell".to_string())
    }

    #[cfg(not(windows))]
    {
        if let Ok(env_shell) = std::env::var("SHELL") {
            let candidate = PathBuf::from(env_shell.trim());
            let base = candidate.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if is_allowed_shell_name(base) && is_executable_file(&candidate) {
                return Ok((candidate, Vec::new()));
            }
        }
        for candidate in ["bash", "zsh", "sh"] {
            if let Some(path) = find_program_in_path(candidate) {
                return Ok((path, Vec::new()));
            }
        }
        Err("未在本机找到可用的默认交互式 Shell".to_string())
    }
}

fn resolve_daemon_pty_command(
    shell: Option<&str>,
    command: Option<&str>,
    extra_args: Option<&[String]>,
) -> Result<(PathBuf, Vec<String>, Option<String>), String> {
    let validated_args = validate_args(extra_args)?;

    if let Some(raw_cmd) = command.map(str::trim).filter(|s| !s.is_empty()) {
        let bare = validate_bare_executable_name(raw_cmd)?;
        if !is_allowed_command_name(&bare) {
            return Err(format!("不允许在 PTY 守护进程中启动未受信任命令：{bare}"));
        }
        let resolved =
            find_program_in_path(&bare).ok_or_else(|| format!("未找到本机命令：{bare}"))?;
        return Ok((resolved, validated_args, Some(bare)));
    }

    if let Some(raw_shell) = shell.map(str::trim).filter(|s| !s.is_empty()) {
        let bare = validate_bare_executable_name(raw_shell)?;
        if !is_allowed_shell_name(&bare) {
            return Err(format!("不允许使用未受信任的 Shell：{bare}"));
        }
        let resolved =
            find_program_in_path(&bare).ok_or_else(|| format!("未找到指定 Shell：{bare}"))?;
        return Ok((resolved, validated_args, Some(bare)));
    }

    let (default_exe, mut default_args) = resolve_default_shell()?;
    default_args.extend(validated_args);
    let recorded = default_exe
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::to_string);
    Ok((default_exe, default_args, recorded))
}

fn is_allowed_daemon_env_key(key: &str) -> bool {
    crate::acp::is_bot_bridge_env_key(key)
}

fn scrub_bot_bridge_env_on_command_builder(builder: &mut CommandBuilder) {
    for key in crate::acp::ROCKETX_BOT_BRIDGE_ENV_KEYS {
        builder.env_remove(key);
    }
    for (existing_key, _) in std::env::vars() {
        if crate::acp::is_bot_bridge_env_key(&existing_key) {
            builder.env_remove(&existing_key);
        }
    }
}

fn validate_daemon_session_env(
    raw: Option<&HashMap<String, String>>,
) -> Result<Vec<(String, String)>, String> {
    let Some(map) = raw else {
        return Ok(Vec::new());
    };
    if map.len() > MAX_DAEMON_ENV_ENTRIES {
        return Err(format!(
            "环境变量数量超过上限（最多 {MAX_DAEMON_ENV_ENTRIES} 项）"
        ));
    }
    let mut deduped: HashMap<String, String> = HashMap::new();
    for (raw_key, value) in map {
        let key = raw_key.trim();
        if key.is_empty()
            || key.len() > MAX_DAEMON_ENV_KEY_LEN
            || key.contains('=')
            || contains_control_chars(key)
        {
            return Err("PTY 守护进程拒绝非法环境变量名".to_string());
        }
        if !is_allowed_daemon_env_key(key) {
            return Err(format!("PTY 守护进程不允许注入未授权环境变量：{key}"));
        }
        if value.len() > MAX_DAEMON_ENV_VALUE_LEN || contains_control_chars(value) {
            return Err(format!("PTY 守护进程拒绝非法环境变量值：{key}"));
        }
        crate::acp::insert_env_case_insensitive(&mut deduped, key, value.clone());
    }
    let mut entries: Vec<(String, String)> = deduped.into_iter().collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(entries)
}

fn collect_daemon_bot_bridge_env(
    app_data_dir: &Path,
    cwd_canonical: &Path,
    exe_path: Option<&Path>,
) -> Vec<(String, String)> {
    let mut env_map: HashMap<String, String> = HashMap::new();
    let cwd_host = host_path(cwd_canonical);
    for (key, value) in crate::acp::build_bot_bridge_env(app_data_dir, &cwd_host, exe_path) {
        crate::acp::insert_env_case_insensitive(&mut env_map, key, value);
    }
    let mut entries: Vec<(String, String)> = env_map.into_iter().collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
}

fn remove_case_variant_inherited_env(builder: &mut CommandBuilder, canonical_key: &str) {
    for (existing_key, _) in std::env::vars() {
        if existing_key != canonical_key && existing_key.eq_ignore_ascii_case(canonical_key) {
            builder.env_remove(&existing_key);
        }
    }
}

fn build_pty_command(
    program: &Path,
    args: &[String],
    cwd: &Path,
    workspace_root: &Path,
    terminal_id: &str,
    extra_env: &[(String, String)],
) -> CommandBuilder {
    #[cfg(windows)]
    let (launch_exe, launch_args) = {
        let is_batch = program
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
        if is_batch {
            let mut wrapped = vec!["/C".to_string(), host_path(program)];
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
    builder.env("ROCKETX_PTY_DAEMON", "1");
    builder.env("ROCKETX_TERMINAL_ID", terminal_id);
    builder.env("ROCKETX_WORKSPACE_ROOT", host_path(workspace_root));
    scrub_bot_bridge_env_on_command_builder(&mut builder);
    for (key, value) in extra_env {
        remove_case_variant_inherited_env(&mut builder, key);
        builder.env(key, value);
    }
    builder
}

struct PtyRingBuffer {
    bytes: Vec<u8>,
    limit: usize,
    truncated: bool,
}

impl PtyRingBuffer {
    fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            limit,
            truncated: false,
        }
    }

    fn push(&mut self, chunk: &[u8]) {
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

    fn snapshot_string(&self) -> String {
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

struct DaemonPtySession {
    terminal_id: String,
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
    detached: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<i32>>>,
}

impl DaemonPtySession {
    fn summary(&self) -> DaemonPtySessionSummary {
        let exit_code = self.exit_code.lock().ok().and_then(|g| *g);
        DaemonPtySessionSummary {
            terminal_id: self.terminal_id.clone(),
            workspace_root: host_path(&self.workspace_root_canonical),
            cwd: host_path(&self.cwd_canonical),
            command: self.command.clone(),
            pid: self.pid,
            exited: self.exited.load(Ordering::Acquire),
            exit_code,
            detached: self.detached.load(Ordering::Acquire),
            created_at: self.created_at,
        }
    }

    fn terminate(&self) {
        self.exited.store(true, Ordering::Release);
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
        if let Ok(mut writer) = self.writer.lock() {
            let _ = writer.take();
        }
        if let Ok(mut master) = self.master.lock() {
            let _ = master.take();
        }
    }
}

struct DaemonRegistry {
    sessions: HashMap<String, Arc<DaemonPtySession>>,
    shutting_down: bool,
}

struct DaemonServerState {
    app_data_dir: PathBuf,
    mode: PtyDaemonMode,
    pid: u32,
    port: u16,
    token: String,
    started_at_ms: i64,
    registry: Mutex<DaemonRegistry>,
    next_id: AtomicU64,
    shutdown: AtomicBool,
    active_connections: AtomicUsize,
}

impl DaemonServerState {
    fn session_counts(&self) -> (usize, usize) {
        let guard = self
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let total = guard.sessions.len();
        let live = guard
            .sessions
            .values()
            .filter(|sess| !sess.exited.load(Ordering::Acquire))
            .count();
        (total, live)
    }

    fn handle_request(&self, req: DaemonRequestEnvelope) -> (DaemonResponseEnvelope, bool) {
        if !constant_time_eq(req.token.as_bytes(), self.token.as_bytes()) {
            return (
                DaemonResponseEnvelope::err("unauthorized", "invalid daemon token"),
                false,
            );
        }

        match req.action.as_str() {
            "ping" => {
                let (session_count, live_session_count) = self.session_counts();
                (
                    DaemonResponseEnvelope {
                        ok: true,
                        protocol_version: Some(PTY_DAEMON_PROTOCOL_VERSION),
                        pid: Some(self.pid),
                        port: Some(self.port),
                        started_at_ms: Some(self.started_at_ms),
                        mode: Some(self.mode),
                        session_count: Some(session_count),
                        live_session_count: Some(live_session_count),
                        ..DaemonResponseEnvelope::default()
                    },
                    false,
                )
            }
            "list_sessions" => (
                self.handle_list_sessions(req.workspace_root.as_deref()),
                false,
            ),
            "start_session" => (self.handle_start_session(req), false),
            "write_input" => (self.handle_write_input(req.terminal_id, req.data), false),
            "resize" => (
                self.handle_resize(req.terminal_id, req.cols, req.rows),
                false,
            ),
            "snapshot" => (self.handle_snapshot(req.terminal_id), false),
            "kill_session" => (self.handle_kill_session(req.terminal_id), false),
            "detach_all" => (self.handle_detach_all(), false),
            "shutdown_if_idle" => self.handle_shutdown_if_idle(),
            other => (
                DaemonResponseEnvelope::err(
                    "unknown_action",
                    format!("unsupported daemon action: {other}"),
                ),
                false,
            ),
        }
    }

    fn handle_list_sessions(&self, workspace_root: Option<&str>) -> DaemonResponseEnvelope {
        let target_workspace = match workspace_root.map(str::trim).filter(|v| !v.is_empty()) {
            Some(raw) => match validate_workspace_filter(raw) {
                Ok(path) => Some(path),
                Err(error) => return DaemonResponseEnvelope::err("invalid_workspace", error),
            },
            None => None,
        };

        let entries: Vec<Arc<DaemonPtySession>> = {
            let guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.sessions.values().cloned().collect()
        };

        let mut summaries: Vec<DaemonPtySessionSummary> = entries
            .into_iter()
            .filter(|sess| match target_workspace.as_deref() {
                Some(target) => {
                    path_within_workspace(&sess.workspace_root_canonical, target)
                        || path_within_workspace(&sess.cwd_canonical, target)
                }
                None => true,
            })
            .map(|sess| sess.summary())
            .collect();

        summaries.sort_by(|a, b| {
            a.exited
                .cmp(&b.exited)
                .then_with(|| b.created_at.cmp(&a.created_at))
                .then_with(|| a.terminal_id.cmp(&b.terminal_id))
        });

        DaemonResponseEnvelope {
            ok: true,
            sessions: Some(summaries),
            ..DaemonResponseEnvelope::default()
        }
    }

    fn handle_start_session(&self, req: DaemonRequestEnvelope) -> DaemonResponseEnvelope {
        let Some(raw_workspace) = req.workspace_root.as_deref() else {
            return DaemonResponseEnvelope::err("invalid_request", "workspaceRoot 不能为空");
        };

        let workspace_canonical = match validate_workspace_dir(raw_workspace) {
            Ok(path) => path,
            Err(error) => return DaemonResponseEnvelope::err("invalid_workspace", error),
        };
        let cwd_canonical = match validate_session_cwd(&workspace_canonical, req.cwd.as_deref()) {
            Ok(path) => path,
            Err(error) => return DaemonResponseEnvelope::err("invalid_cwd", error),
        };
        let (program, args, recorded_command) = match resolve_daemon_pty_command(
            req.shell.as_deref(),
            req.command.as_deref(),
            req.args.as_deref(),
        ) {
            Ok(resolved) => resolved,
            Err(error) => return DaemonResponseEnvelope::err("command_rejected", error),
        };
        if let Err(error) = validate_daemon_session_env(req.env.as_ref()) {
            return DaemonResponseEnvelope::err("invalid_env", error);
        }

        {
            let guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.shutting_down {
                return DaemonResponseEnvelope::err("shutting_down", "PTY 守护进程正在关闭");
            }
            if guard.sessions.len() >= MAX_SESSIONS {
                return DaemonResponseEnvelope::err(
                    "session_limit_reached",
                    format!("PTY 守护进程会话数量已达上限 ({MAX_SESSIONS})"),
                );
            }
        }

        let cols = req.cols.unwrap_or(DEFAULT_PTY_COLS).clamp(20, 400);
        let rows = req.rows.unwrap_or(DEFAULT_PTY_ROWS).clamp(5, 200);
        let pty_system = native_pty_system();
        let pair = match pty_system.openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        }) {
            Ok(pair) => pair,
            Err(error) => {
                return DaemonResponseEnvelope::err(
                    "pty_open_failed",
                    format!("创建守护 PTY 失败：{error}"),
                );
            }
        };

        let term_num = self.next_id.fetch_add(1, Ordering::Relaxed);
        let terminal_id = format!("daemon-pty-{term_num}");
        let current_exe = std::env::current_exe().ok();
        let bot_bridge_env = collect_daemon_bot_bridge_env(
            &self.app_data_dir,
            &cwd_canonical,
            current_exe.as_deref(),
        );
        let cmd = build_pty_command(
            &program,
            &args,
            &cwd_canonical,
            &workspace_canonical,
            &terminal_id,
            &bot_bridge_env,
        );

        let mut child = match pair.slave.spawn_command(cmd) {
            Ok(child) => child,
            Err(error) => {
                return DaemonResponseEnvelope::err(
                    "spawn_failed",
                    format!("在守护 PTY 中启动命令失败：{error}"),
                );
            }
        };
        drop(pair.slave);

        let pid = child.process_id();
        let killer = child.clone_killer();
        let writer = match pair.master.take_writer() {
            Ok(writer) => writer,
            Err(error) => {
                let mut k = killer;
                let _ = k.kill();
                return DaemonResponseEnvelope::err(
                    "pty_writer_failed",
                    format!("获取守护 PTY 写入流失败：{error}"),
                );
            }
        };
        let mut reader = match pair.master.try_clone_reader() {
            Ok(reader) => reader,
            Err(error) => {
                let mut k = killer;
                let _ = k.kill();
                return DaemonResponseEnvelope::err(
                    "pty_reader_failed",
                    format!("获取守护 PTY 读取流失败：{error}"),
                );
            }
        };

        let ring = Arc::new(Mutex::new(PtyRingBuffer::new(DEFAULT_PTY_RING_BYTES)));
        let exited = Arc::new(AtomicBool::new(false));
        let detached = Arc::new(AtomicBool::new(false));
        let exit_code = Arc::new(Mutex::new(None));
        let created_at = now_epoch_ms();

        let session = Arc::new(DaemonPtySession {
            terminal_id: terminal_id.clone(),
            workspace_root_canonical: workspace_canonical,
            cwd_canonical,
            command: recorded_command,
            created_at,
            pid,
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(killer),
            ring: Arc::clone(&ring),
            exited: Arc::clone(&exited),
            detached,
            exit_code: Arc::clone(&exit_code),
        });

        {
            let mut guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.shutting_down {
                drop(guard);
                session.terminate();
                return DaemonResponseEnvelope::err("shutting_down", "PTY 守护进程正在关闭");
            }
            guard
                .sessions
                .insert(terminal_id.clone(), Arc::clone(&session));
        }

        let waiter_session = Arc::clone(&session);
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

        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut guard) = ring.lock() {
                            guard.push(&buf[..n]);
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = waiter_handle.join();
            exited.store(true, Ordering::Release);
        });

        let summary = session.summary();
        DaemonResponseEnvelope {
            ok: true,
            terminal_id: Some(terminal_id),
            session: Some(summary),
            ..DaemonResponseEnvelope::default()
        }
    }

    fn lookup_session(
        &self,
        terminal_id: Option<String>,
    ) -> Result<Arc<DaemonPtySession>, DaemonResponseEnvelope> {
        let Some(id) = terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Err(DaemonResponseEnvelope::err(
                "invalid_request",
                "terminalId 不能为空",
            ));
        };
        let guard = self
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.sessions.get(id).cloned().ok_or_else(|| {
            DaemonResponseEnvelope::err("session_not_found", format!("PTY 会话不存在：{id}"))
        })
    }

    fn handle_write_input(
        &self,
        terminal_id: Option<String>,
        data: Option<String>,
    ) -> DaemonResponseEnvelope {
        let sess = match self.lookup_session(terminal_id) {
            Ok(sess) => sess,
            Err(resp) => return resp,
        };
        let Some(text) = data else {
            return DaemonResponseEnvelope::err("invalid_request", "写入内容 data 不能为空");
        };
        sess.detached.store(false, Ordering::Release);
        let mut writer_guard = match sess.writer.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return DaemonResponseEnvelope::err("write_failed", "PTY 写入流锁定失败");
            }
        };
        let Some(writer) = writer_guard.as_mut() else {
            return DaemonResponseEnvelope::err("session_exited", "PTY 会话已结束");
        };
        match writer
            .write_all(text.as_bytes())
            .and_then(|_| writer.flush())
        {
            Ok(()) => DaemonResponseEnvelope {
                ok: true,
                ..DaemonResponseEnvelope::default()
            },
            Err(error) => {
                DaemonResponseEnvelope::err("write_failed", format!("写入 PTY 失败：{error}"))
            }
        }
    }

    fn handle_resize(
        &self,
        terminal_id: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
    ) -> DaemonResponseEnvelope {
        let sess = match self.lookup_session(terminal_id) {
            Ok(sess) => sess,
            Err(resp) => return resp,
        };
        let (Some(cols), Some(rows)) = (cols, rows) else {
            return DaemonResponseEnvelope::err(
                "invalid_request",
                "resize 需要有效的 cols 和 rows",
            );
        };
        if !sess.exited.load(Ordering::Acquire) {
            sess.detached.store(false, Ordering::Release);
        }
        let master_guard = match sess.master.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return DaemonResponseEnvelope::err("resize_failed", "PTY 主控锁定失败");
            }
        };
        let Some(master) = master_guard.as_ref() else {
            return DaemonResponseEnvelope {
                ok: true,
                ..DaemonResponseEnvelope::default()
            };
        };
        match master.resize(PtySize {
            rows: rows.clamp(5, 200),
            cols: cols.clamp(20, 400),
            pixel_width: 0,
            pixel_height: 0,
        }) {
            Ok(()) => DaemonResponseEnvelope {
                ok: true,
                ..DaemonResponseEnvelope::default()
            },
            Err(error) => DaemonResponseEnvelope::err(
                "resize_failed",
                format!("调整 PTY 窗口大小失败：{error}"),
            ),
        }
    }

    fn handle_snapshot(&self, terminal_id: Option<String>) -> DaemonResponseEnvelope {
        let sess = match self.lookup_session(terminal_id) {
            Ok(sess) => sess,
            Err(resp) => return resp,
        };
        let buffered_output = sess
            .ring
            .lock()
            .map(|ring| ring.snapshot_string())
            .unwrap_or_default();
        let exit_code = sess.exit_code.lock().ok().and_then(|g| *g);
        DaemonResponseEnvelope {
            ok: true,
            snapshot: Some(DaemonPtySnapshot {
                terminal_id: sess.terminal_id.clone(),
                buffered_output,
                exited: sess.exited.load(Ordering::Acquire),
                exit_code,
                detached: sess.detached.load(Ordering::Acquire),
                cwd: host_path(&sess.cwd_canonical),
                workspace_root: host_path(&sess.workspace_root_canonical),
            }),
            ..DaemonResponseEnvelope::default()
        }
    }

    fn handle_kill_session(&self, terminal_id: Option<String>) -> DaemonResponseEnvelope {
        let Some(id) = terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return DaemonResponseEnvelope::err("invalid_request", "terminalId 不能为空");
        };
        let removed_session = {
            let mut guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.sessions.remove(id)
        };
        let removed = if let Some(sess) = removed_session {
            sess.terminate();
            true
        } else {
            false
        };
        DaemonResponseEnvelope {
            ok: true,
            removed: Some(removed),
            ..DaemonResponseEnvelope::default()
        }
    }

    fn handle_detach_all(&self) -> DaemonResponseEnvelope {
        let sessions: Vec<Arc<DaemonPtySession>> = {
            let guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.sessions.values().cloned().collect()
        };

        let mut surviving_ids = Vec::new();
        let mut detached_count = 0usize;
        for sess in sessions {
            if !sess.exited.load(Ordering::Acquire) {
                sess.detached.store(true, Ordering::Release);
                detached_count += 1;
                surviving_ids.push(sess.terminal_id.clone());
            }
        }
        surviving_ids.sort();

        DaemonResponseEnvelope {
            ok: true,
            detached_count: Some(detached_count),
            surviving_session_count: Some(surviving_ids.len()),
            surviving_session_ids: Some(surviving_ids),
            ..DaemonResponseEnvelope::default()
        }
    }

    fn handle_shutdown_if_idle(&self) -> (DaemonResponseEnvelope, bool) {
        let mut guard = self
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let active_sessions = guard
            .sessions
            .values()
            .filter(|sess| !sess.exited.load(Ordering::Acquire))
            .count();
        if active_sessions > 0 {
            return (
                DaemonResponseEnvelope {
                    ok: false,
                    reason: Some("active_sessions_present".to_string()),
                    error: Some(format!(
                        "refusing idle shutdown while {active_sessions} active PTY session(s) exist"
                    )),
                    active_sessions: Some(active_sessions),
                    ..DaemonResponseEnvelope::default()
                },
                false,
            );
        }

        guard.shutting_down = true;
        self.shutdown.store(true, Ordering::Release);
        (
            DaemonResponseEnvelope {
                ok: true,
                reason: Some("shutting_down".to_string()),
                active_sessions: Some(0),
                ..DaemonResponseEnvelope::default()
            },
            true,
        )
    }

    fn terminate_all_sessions(&self) {
        let drained: Vec<Arc<DaemonPtySession>> = {
            let mut guard = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.shutting_down = true;
            guard.sessions.drain().map(|(_, sess)| sess).collect()
        };
        for sess in drained {
            sess.terminate();
        }
    }
}

#[derive(Debug)]
enum ReadLineOutcome {
    Line(String),
    Eof,
    TooLarge,
}

fn read_bounded_line(stream: &mut TcpStream, max_bytes: usize) -> std::io::Result<ReadLineOutcome> {
    let mut buf = Vec::with_capacity(256);
    let mut chunk = [0u8; 1024];
    loop {
        let remaining_budget = (max_bytes + 1).saturating_sub(buf.len());
        if remaining_budget == 0 {
            return Ok(ReadLineOutcome::TooLarge);
        }
        let to_read = chunk.len().min(remaining_budget);
        let n = stream.read(&mut chunk[..to_read])?;
        if n == 0 {
            if buf.is_empty() {
                return Ok(ReadLineOutcome::Eof);
            }
            if buf.len() > max_bytes {
                return Ok(ReadLineOutcome::TooLarge);
            }
            break;
        }
        if let Some(nl_pos) = chunk[..n].iter().position(|&b| b == b'\n') {
            if buf.len() + nl_pos > max_bytes {
                return Ok(ReadLineOutcome::TooLarge);
            }
            buf.extend_from_slice(&chunk[..nl_pos]);
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > max_bytes {
            return Ok(ReadLineOutcome::TooLarge);
        }
    }
    if buf.ends_with(b"\r") {
        buf.pop();
    }
    let text = String::from_utf8(buf)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid UTF-8"))?;
    Ok(ReadLineOutcome::Line(text))
}

fn write_response_line(stream: &mut TcpStream, response: &DaemonResponseEnvelope) {
    if let Ok(mut encoded) = serde_json::to_vec(response) {
        encoded.push(b'\n');
        let _ = stream.write_all(&encoded);
        let _ = stream.flush();
    }
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

fn wake_listener_loop(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(150));
}

struct ConnectionGuard<'a>(&'a AtomicUsize);

impl Drop for ConnectionGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn handle_client_connection(mut stream: TcpStream, state: Arc<DaemonServerState>) {
    let _conn_guard = ConnectionGuard(&state.active_connections);
    let _ = stream.set_read_timeout(Some(SERVER_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SERVER_IO_TIMEOUT));

    match stream.peer_addr() {
        Ok(addr) if addr.ip().is_loopback() => {}
        _ => {
            let resp = DaemonResponseEnvelope::err("forbidden_peer", "loopback clients only");
            write_response_line(&mut stream, &resp);
            return;
        }
    }

    let line = match read_bounded_line(&mut stream, MAX_REQUEST_LINE_BYTES) {
        Ok(ReadLineOutcome::Line(text)) => text,
        Ok(ReadLineOutcome::Eof) => return,
        Ok(ReadLineOutcome::TooLarge) => {
            let resp = DaemonResponseEnvelope::err(
                "line_too_large",
                format!("request line exceeds {MAX_REQUEST_LINE_BYTES} bytes"),
            );
            write_response_line(&mut stream, &resp);
            return;
        }
        Err(error) => {
            let resp = DaemonResponseEnvelope::err(
                "read_failed",
                format!("failed to read request: {error}"),
            );
            write_response_line(&mut stream, &resp);
            return;
        }
    };

    if line.trim().is_empty() {
        let resp = DaemonResponseEnvelope::err("invalid_request", "empty request line");
        write_response_line(&mut stream, &resp);
        return;
    }

    let request: DaemonRequestEnvelope = match serde_json::from_str(&line) {
        Ok(req) => req,
        Err(error) => {
            let resp = DaemonResponseEnvelope::err(
                "invalid_json",
                format!("malformed JSON request: {error}"),
            );
            write_response_line(&mut stream, &resp);
            return;
        }
    };

    let (response, trigger_shutdown) = state.handle_request(request);
    write_response_line(&mut stream, &response);
    if trigger_shutdown {
        wake_listener_loop(state.port);
    }
}

pub struct PtyDaemonServerHandle {
    manifest: PtyDaemonManifest,
    state: Arc<DaemonServerState>,
    accept_thread: Option<JoinHandle<()>>,
}

impl PtyDaemonServerHandle {
    pub fn start(app_data_dir: PathBuf, mode: PtyDaemonMode) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("绑定 PTY 守护进程本机监听端口失败：{error}"))?;
        let local_addr = listener
            .local_addr()
            .map_err(|error| format!("获取 PTY 守护进程监听地址失败：{error}"))?;
        let port = local_addr.port();
        let token = generate_daemon_token()?;
        let pid = std::process::id();
        let started_at_ms = now_epoch_ms();

        let manifest = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid,
            port,
            token: token.clone(),
            started_at_ms,
            mode,
        };
        write_manifest_atomic(&app_data_dir, &manifest)?;

        let state = Arc::new(DaemonServerState {
            app_data_dir: app_data_dir.clone(),
            mode,
            pid,
            port,
            token,
            started_at_ms,
            registry: Mutex::new(DaemonRegistry {
                sessions: HashMap::new(),
                shutting_down: false,
            }),
            next_id: AtomicU64::new(1),
            shutdown: AtomicBool::new(false),
            active_connections: AtomicUsize::new(0),
        });

        let thread_state = Arc::clone(&state);
        let accept_thread = thread::spawn(move || {
            for incoming in listener.incoming() {
                if thread_state.shutdown.load(Ordering::Acquire) {
                    break;
                }
                match incoming {
                    Ok(mut stream) => {
                        if thread_state.shutdown.load(Ordering::Acquire) {
                            break;
                        }
                        let prev = thread_state
                            .active_connections
                            .fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_CONCURRENT_CONNECTIONS {
                            thread_state
                                .active_connections
                                .fetch_sub(1, Ordering::AcqRel);
                            let resp = DaemonResponseEnvelope::err(
                                "too_many_connections",
                                "daemon connection limit reached",
                            );
                            write_response_line(&mut stream, &resp);
                            continue;
                        }
                        let conn_state = Arc::clone(&thread_state);
                        thread::spawn(move || handle_client_connection(stream, conn_state));
                    }
                    Err(error) => {
                        if thread_state.shutdown.load(Ordering::Acquire) {
                            break;
                        }
                        if error.kind() == std::io::ErrorKind::Interrupted {
                            continue;
                        }
                        thread::sleep(Duration::from_millis(10));
                    }
                }
            }
            remove_manifest_if_matching(&thread_state.app_data_dir, Some(&thread_state.token));
        });

        Ok(Self {
            manifest,
            state,
            accept_thread: Some(accept_thread),
        })
    }

    #[allow(dead_code)]
    pub fn manifest(&self) -> &PtyDaemonManifest {
        &self.manifest
    }

    pub fn client(&self) -> PtyDaemonClient {
        PtyDaemonClient::from_manifest(&self.manifest)
    }

    pub fn wait_until_shutdown(mut self) {
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
        remove_manifest_if_matching(&self.state.app_data_dir, Some(&self.state.token));
    }

    pub fn force_shutdown(&mut self) {
        self.state.terminate_all_sessions();
        self.state.shutdown.store(true, Ordering::Release);
        wake_listener_loop(self.state.port);
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
        remove_manifest_if_matching(&self.state.app_data_dir, Some(&self.state.token));
    }
}

impl Drop for PtyDaemonServerHandle {
    fn drop(&mut self) {
        if self.accept_thread.is_some() {
            self.force_shutdown();
        }
    }
}

#[derive(Clone)]
pub struct PtyDaemonClient {
    port: u16,
    token: String,
    connect_timeout: Duration,
    io_timeout: Duration,
}

impl fmt::Debug for PtyDaemonClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PtyDaemonClient")
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .finish()
    }
}

impl PtyDaemonClient {
    pub fn from_manifest(manifest: &PtyDaemonManifest) -> Self {
        Self {
            port: manifest.port,
            token: manifest.token.clone(),
            connect_timeout: CLIENT_CONNECT_TIMEOUT,
            io_timeout: CLIENT_IO_TIMEOUT,
        }
    }

    #[allow(dead_code)]
    pub fn new(port: u16, token: String) -> Self {
        Self {
            port,
            token,
            connect_timeout: CLIENT_CONNECT_TIMEOUT,
            io_timeout: CLIENT_IO_TIMEOUT,
        }
    }

    fn send(&self, request: &DaemonRequestEnvelope) -> Result<DaemonResponseEnvelope, String> {
        let mut encoded = serde_json::to_vec(request)
            .map_err(|error| format!("序列化守护进程请求失败：{error}"))?;
        if encoded.len() > MAX_REQUEST_LINE_BYTES {
            return Err(format!(
                "请求行长度超过上限 ({MAX_REQUEST_LINE_BYTES} 字节)"
            ));
        }
        encoded.push(b'\n');

        let addr = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream =
            TcpStream::connect_timeout(&addr, self.connect_timeout).map_err(|error| {
                format!(
                    "无法连接本地 PTY 守护进程 (127.0.0.1:{}): {error}",
                    self.port
                )
            })?;
        let _ = stream.set_read_timeout(Some(self.io_timeout));
        let _ = stream.set_write_timeout(Some(self.io_timeout));

        stream
            .write_all(&encoded)
            .and_then(|_| stream.flush())
            .map_err(|error| format!("发送 PTY 守护进程请求失败：{error}"))?;

        let raw_line = match read_bounded_line(&mut stream, MAX_RESPONSE_LINE_BYTES) {
            Ok(ReadLineOutcome::Line(line)) => line,
            Ok(ReadLineOutcome::Eof) => {
                return Err("PTY 守护进程未返回响应即关闭连接".to_string());
            }
            Ok(ReadLineOutcome::TooLarge) => {
                return Err("PTY 守护进程响应体积超出上限".to_string());
            }
            Err(error) => {
                return Err(format!("读取 PTY 守护进程响应失败：{error}"));
            }
        };

        serde_json::from_str::<DaemonResponseEnvelope>(&raw_line)
            .map_err(|error| format!("解析 PTY 守护进程响应失败：{error}"))
    }

    fn base_request(&self, action: &str) -> DaemonRequestEnvelope {
        DaemonRequestEnvelope {
            token: self.token.clone(),
            action: action.to_string(),
            workspace_root: None,
            cwd: None,
            shell: None,
            command: None,
            args: None,
            cols: None,
            rows: None,
            terminal_id: None,
            data: None,
            env: None,
        }
    }

    pub fn ping(&self) -> Result<DaemonPingResponse, String> {
        let resp = self.send(&self.base_request("ping"))?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "ping failed".to_string()));
        }
        Ok(DaemonPingResponse {
            protocol_version: resp.protocol_version.unwrap_or(PTY_DAEMON_PROTOCOL_VERSION),
            pid: resp.pid.ok_or_else(|| "ping 响应缺少 pid".to_string())?,
            port: resp.port.unwrap_or(self.port),
            started_at_ms: resp.started_at_ms.unwrap_or(0),
            mode: resp.mode.unwrap_or(PtyDaemonMode::DetachedSidecar),
            session_count: resp.session_count.unwrap_or(0),
            live_session_count: resp.live_session_count.unwrap_or(0),
        })
    }

    #[allow(dead_code)]
    pub fn list_sessions(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<DaemonPtySessionSummary>, String> {
        let mut req = self.base_request("list_sessions");
        req.workspace_root = workspace_root.map(str::to_string);
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "list_sessions failed".to_string()));
        }
        Ok(resp.sessions.unwrap_or_default())
    }

    #[allow(dead_code)]
    pub fn start_session(
        &self,
        input: &DaemonStartSessionInput,
    ) -> Result<DaemonStartSessionResult, String> {
        let mut req = self.base_request("start_session");
        req.workspace_root = Some(input.workspace_root.clone());
        req.cwd = input.cwd.clone();
        req.shell = input.shell.clone();
        req.command = input.command.clone();
        req.args = input.args.clone();
        req.cols = input.cols;
        req.rows = input.rows;
        req.env = input.env.clone();
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "start_session failed".to_string()));
        }
        let terminal_id = resp
            .terminal_id
            .ok_or_else(|| "start_session 响应缺少 terminalId".to_string())?;
        let session = resp
            .session
            .ok_or_else(|| "start_session 响应缺少 session".to_string())?;
        Ok(DaemonStartSessionResult {
            terminal_id,
            session,
        })
    }

    #[allow(dead_code)]
    pub fn write_input(&self, terminal_id: &str, data: &str) -> Result<(), String> {
        let mut req = self.base_request("write_input");
        req.terminal_id = Some(terminal_id.to_string());
        req.data = Some(data.to_string());
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "write_input failed".to_string()));
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn resize(&self, terminal_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let mut req = self.base_request("resize");
        req.terminal_id = Some(terminal_id.to_string());
        req.cols = Some(cols);
        req.rows = Some(rows);
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "resize failed".to_string()));
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn snapshot(&self, terminal_id: &str) -> Result<DaemonPtySnapshot, String> {
        let mut req = self.base_request("snapshot");
        req.terminal_id = Some(terminal_id.to_string());
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "snapshot failed".to_string()));
        }
        resp.snapshot
            .ok_or_else(|| "snapshot 响应缺少 snapshot 数据".to_string())
    }

    #[allow(dead_code)]
    pub fn kill_session(&self, terminal_id: &str) -> Result<bool, String> {
        let mut req = self.base_request("kill_session");
        req.terminal_id = Some(terminal_id.to_string());
        let resp = self.send(&req)?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "kill_session failed".to_string()));
        }
        Ok(resp.removed.unwrap_or(false))
    }

    pub fn detach_all(&self) -> Result<DaemonDetachAllResult, String> {
        let resp = self.send(&self.base_request("detach_all"))?;
        if !resp.ok {
            return Err(resp
                .error
                .or(resp.reason)
                .unwrap_or_else(|| "detach_all failed".to_string()));
        }
        let surviving_session_ids = resp.surviving_session_ids.unwrap_or_default();
        let surviving_session_count = resp
            .surviving_session_count
            .unwrap_or(surviving_session_ids.len());
        Ok(DaemonDetachAllResult {
            detached_count: resp.detached_count.unwrap_or(surviving_session_count),
            surviving_session_count,
            surviving_session_ids,
        })
    }

    #[allow(dead_code)]
    pub fn shutdown_if_idle(&self) -> Result<DaemonShutdownResult, String> {
        let resp = self.send(&self.base_request("shutdown_if_idle"))?;
        Ok(DaemonShutdownResult {
            ok: resp.ok,
            reason: resp.reason,
            active_sessions: resp.active_sessions.unwrap_or(0),
        })
    }
}

#[cfg(unix)]
const POSIX_SIGHUP: i32 = 1;
#[cfg(unix)]
const POSIX_SIG_IGN: usize = 1;

#[cfg(unix)]
extern "C" {
    fn setsid() -> i32;
    fn signal(sig: i32, handler: usize) -> usize;
}

#[cfg(unix)]
fn ignore_sighup_current_process() {
    unsafe {
        let _ = signal(POSIX_SIGHUP, POSIX_SIG_IGN);
    }
}

#[cfg(not(unix))]
fn ignore_sighup_current_process() {}

fn build_detached_sidecar_command(executable: &Path, app_data_dir: &Path) -> Command {
    let mut cmd = Command::new(executable);
    cmd.arg(PTY_DAEMON_CLI_ARG)
        .arg(PTY_DAEMON_DATA_DIR_ARG)
        .arg(app_data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                let _ = setsid();
                let _ = signal(POSIX_SIGHUP, POSIX_SIG_IGN);
                Ok(())
            });
        }
    }

    cmd
}

/// Returns `true` when process CLI args invoke detached PTY sidecar daemon mode.
pub fn is_pty_daemon_cli_mode(args: &[String]) -> bool {
    args.iter().any(|arg| arg == PTY_DAEMON_CLI_ARG)
}

fn parse_data_dir_from_args(args: &[String]) -> Result<PathBuf, String> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == PTY_DAEMON_DATA_DIR_ARG {
            let value = iter
                .next()
                .ok_or_else(|| "缺少 --data-dir 目录参数".to_string())?;
            return validate_cli_data_dir(value);
        }
        if let Some(value) = arg.strip_prefix(&format!("{PTY_DAEMON_DATA_DIR_ARG}=")) {
            return validate_cli_data_dir(value);
        }
    }
    Err("启动 PTY 常驻守护进程必须提供 --data-dir <path>".to_string())
}

fn validate_cli_data_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) || contains_parent_traversal(trimmed) {
        return Err("无效的 --data-dir 路径".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("--data-dir 必须是绝对路径".to_string());
    }
    Ok(path)
}

/// Standalone CLI entry point invoked by `main.rs` before Tauri startup when
/// `--rocketx-pty-daemon` is present in `std::env::args()`.
pub fn run_pty_daemon_cli_mode(args: &[String]) -> Result<(), String> {
    if !is_pty_daemon_cli_mode(args) {
        return Err("未检测到 --rocketx-pty-daemon 参数".to_string());
    }
    let data_dir = parse_data_dir_from_args(args)?;
    ignore_sighup_current_process();
    let handle = PtyDaemonServerHandle::start(data_dir, PtyDaemonMode::DetachedSidecar)?;
    handle.wait_until_shutdown();
    Ok(())
}

#[derive(Clone, Debug)]
enum SpawnPolicy {
    AutoDetachedWithFallback(Option<PathBuf>),
    #[allow(dead_code)]
    EmbeddedOnly,
}

pub struct PtyDaemonSupervisor {
    app_data_dir: PathBuf,
    spawn_policy: SpawnPolicy,
    lifecycle_lock: Mutex<()>,
    embedded_server: Mutex<Option<PtyDaemonServerHandle>>,
}

impl PtyDaemonSupervisor {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            spawn_policy: SpawnPolicy::AutoDetachedWithFallback(None),
            lifecycle_lock: Mutex::new(()),
            embedded_server: Mutex::new(None),
        }
    }

    #[allow(dead_code)]
    pub fn new_embedded_only(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            spawn_policy: SpawnPolicy::EmbeddedOnly,
            lifecycle_lock: Mutex::new(()),
            embedded_server: Mutex::new(None),
        }
    }

    #[allow(dead_code)]
    pub fn with_sidecar_executable(app_data_dir: PathBuf, executable: PathBuf) -> Self {
        Self {
            app_data_dir,
            spawn_policy: SpawnPolicy::AutoDetachedWithFallback(Some(executable)),
            lifecycle_lock: Mutex::new(()),
            embedded_server: Mutex::new(None),
        }
    }

    fn manifest_display(&self) -> Option<String> {
        Some(host_path(&manifest_file_path(&self.app_data_dir)))
    }

    fn stopped_status(&self, stale_cleaned: bool, last_error: Option<String>) -> PtyDaemonStatus {
        PtyDaemonStatus {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            mode: PtyDaemonMode::Stopped,
            running: false,
            reachable: false,
            pid: None,
            port: None,
            started_at_ms: None,
            session_count: 0,
            live_session_count: 0,
            sessions_survive_ui_exit: false,
            manifest_path: self.manifest_display(),
            stale_manifest_cleaned: stale_cleaned,
            last_error,
        }
    }

    fn status_from_ping(
        &self,
        ping: DaemonPingResponse,
        stale_cleaned: bool,
        last_error: Option<String>,
    ) -> PtyDaemonStatus {
        PtyDaemonStatus {
            protocol_version: ping.protocol_version,
            mode: ping.mode,
            running: true,
            reachable: true,
            pid: Some(ping.pid),
            port: Some(ping.port),
            started_at_ms: Some(ping.started_at_ms),
            session_count: ping.session_count,
            live_session_count: ping.live_session_count,
            sessions_survive_ui_exit: ping.mode == PtyDaemonMode::DetachedSidecar,
            manifest_path: self.manifest_display(),
            stale_manifest_cleaned: stale_cleaned,
            last_error,
        }
    }

    fn probe_manifest_unlocked(
        &self,
    ) -> (
        Option<(PtyDaemonManifest, DaemonPingResponse)>,
        bool,
        Option<String>,
    ) {
        match read_manifest(&self.app_data_dir) {
            Ok(Some(manifest)) => {
                let client = PtyDaemonClient::from_manifest(&manifest);
                match client.ping() {
                    Ok(ping) => (Some((manifest, ping)), false, None),
                    Err(error) => {
                        let cleaned =
                            remove_manifest_if_matching(&self.app_data_dir, Some(&manifest.token));
                        (None, cleaned, Some(error))
                    }
                }
            }
            Ok(None) => (None, false, None),
            Err(error) => {
                let cleaned = remove_manifest_if_matching(&self.app_data_dir, None);
                (None, cleaned, Some(error))
            }
        }
    }

    pub fn status(&self) -> PtyDaemonStatus {
        let _guard = self
            .lifecycle_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (live, stale_cleaned, last_error) = self.probe_manifest_unlocked();
        match live {
            Some((_, ping)) => self.status_from_ping(ping, stale_cleaned, None),
            None => self.stopped_status(stale_cleaned, last_error),
        }
    }

    #[allow(dead_code)]
    pub fn connect_client(&self) -> Result<PtyDaemonClient, String> {
        let manifest =
            read_manifest(&self.app_data_dir)?.ok_or_else(|| "PTY 守护进程尚未启动".to_string())?;
        let client = PtyDaemonClient::from_manifest(&manifest);
        client.ping()?;
        Ok(client)
    }

    fn try_spawn_detached_sidecar(&self, executable: &Path) -> Result<DaemonPingResponse, String> {
        let mut cmd = build_detached_sidecar_command(executable, &self.app_data_dir);
        let mut child = cmd
            .spawn()
            .map_err(|error| format!("启动独立 PTY 守护进程失败：{error}"))?;

        let deadline = Instant::now() + SIDECAR_BOOT_TIMEOUT;
        while Instant::now() < deadline {
            if let Ok(Some(exit_status)) = child.try_wait() {
                return Err(format!("独立 PTY 守护进程提前退出（状态：{exit_status}）"));
            }
            if let Ok(Some(manifest)) = read_manifest(&self.app_data_dir) {
                if manifest.mode == PtyDaemonMode::DetachedSidecar {
                    let client = PtyDaemonClient::from_manifest(&manifest);
                    if let Ok(ping) = client.ping() {
                        // Detach child handle cleanly without waiting on it.
                        drop(child);
                        return Ok(ping);
                    }
                }
            }
            thread::sleep(SIDECAR_BOOT_POLL_INTERVAL);
        }

        let _ = child.kill();
        let _ = child.wait();
        Err("等待独立 PTY 守护进程就绪超时".to_string())
    }

    fn start_embedded_unlocked(&self) -> Result<DaemonPingResponse, String> {
        let mut slot = self
            .embedded_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = slot.as_ref() {
            if let Ok(ping) = existing.client().ping() {
                return Ok(ping);
            }
            slot.take();
        }
        let handle =
            PtyDaemonServerHandle::start(self.app_data_dir.clone(), PtyDaemonMode::Embedded)?;
        let ping = handle.client().ping()?;
        *slot = Some(handle);
        Ok(ping)
    }

    pub fn ensure(&self) -> Result<PtyDaemonStatus, String> {
        let _guard = self
            .lifecycle_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let (existing, stale_cleaned, _) = self.probe_manifest_unlocked();
        if let Some((_, ping)) = existing {
            return Ok(self.status_from_ping(ping, stale_cleaned, None));
        }

        let mut fallback_reason: Option<String> = None;

        match &self.spawn_policy {
            SpawnPolicy::EmbeddedOnly => {}
            SpawnPolicy::AutoDetachedWithFallback(explicit_exe) => {
                let exe_result = match explicit_exe {
                    Some(path) => Ok(path.clone()),
                    None => std::env::current_exe()
                        .map_err(|error| format!("无法获取当前可执行文件路径：{error}")),
                };
                match exe_result {
                    Ok(exe) => match self.try_spawn_detached_sidecar(&exe) {
                        Ok(ping) => {
                            return Ok(self.status_from_ping(ping, stale_cleaned, None));
                        }
                        Err(error) => {
                            fallback_reason = Some(error);
                        }
                    },
                    Err(error) => {
                        fallback_reason = Some(error);
                    }
                }
            }
        }

        let ping = self.start_embedded_unlocked()?;
        Ok(self.status_from_ping(ping, stale_cleaned, fallback_reason))
    }

    pub fn detach_all(&self) -> Result<PtyDaemonDetachSummary, String> {
        let _guard = self
            .lifecycle_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let (existing, _, _) = self.probe_manifest_unlocked();
        let Some((manifest, ping)) = existing else {
            return Ok(PtyDaemonDetachSummary {
                mode: PtyDaemonMode::Stopped,
                daemon_running: false,
                detached_count: 0,
                surviving_session_count: 0,
                surviving_session_ids: Vec::new(),
                sessions_survive_ui_exit: false,
                message: "当前没有运行中的 PTY 常驻守护进程".to_string(),
            });
        };

        let client = PtyDaemonClient::from_manifest(&manifest);
        let result = client.detach_all()?;
        let survives = ping.mode == PtyDaemonMode::DetachedSidecar;
        let message = if survives {
            format!(
                "已分离 {} 个守护终端会话，关闭界面后仍将在后台常驻保留",
                result.surviving_session_count
            )
        } else {
            format!(
                "已标记 {} 个内置模式会话为分离状态（当前为内置回退模式，退出应用主进程将结束会话）",
                result.surviving_session_count
            )
        };

        Ok(PtyDaemonDetachSummary {
            mode: ping.mode,
            daemon_running: true,
            detached_count: result.detached_count,
            surviving_session_count: result.surviving_session_count,
            surviving_session_ids: result.surviving_session_ids,
            sessions_survive_ui_exit: survives,
            message,
        })
    }

    #[allow(dead_code)]
    pub fn shutdown_embedded_if_idle(&self) -> Result<bool, String> {
        let _guard = self
            .lifecycle_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut slot = self
            .embedded_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(handle) = slot.as_ref() else {
            return Ok(true);
        };
        let res = handle.client().shutdown_if_idle()?;
        if res.ok {
            slot.take();
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

static GLOBAL_SUPERVISORS: OnceLock<Mutex<HashMap<PathBuf, Arc<PtyDaemonSupervisor>>>> =
    OnceLock::new();

pub fn supervisor_for_app_data_dir(app_data_dir: PathBuf) -> Arc<PtyDaemonSupervisor> {
    let key = canonicalize_if_exists(&app_data_dir);
    let registry = GLOBAL_SUPERVISORS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = registry
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Arc::clone(
        map.entry(key)
            .or_insert_with(|| Arc::new(PtyDaemonSupervisor::new(app_data_dir))),
    )
}

/// Attempts to connect to an already-running detached sidecar PTY daemon recorded in
/// `<app_data_dir>/pty_daemon.json`.
///
/// - Never spawns a daemon implicitly.
/// - Returns `None` immediately when no manifest exists, when `mode != DetachedSidecar`,
///   or when `ping()` fails / reports a non-detached mode.
pub fn try_connect_live_detached_client_in_dir(app_data_dir: &Path) -> Option<PtyDaemonClient> {
    let manifest = match read_manifest(app_data_dir) {
        Ok(Some(manifest)) => manifest,
        _ => return None,
    };
    if manifest.mode != PtyDaemonMode::DetachedSidecar {
        return None;
    }
    let client = PtyDaemonClient::from_manifest(&manifest);
    match client.ping() {
        Ok(ping) if ping.mode == PtyDaemonMode::DetachedSidecar => Some(client),
        _ => None,
    }
}

/// Lightweight helper for `pty_terminal.rs` to detect and connect to a live detached
/// sidecar daemon without ever spawning one on command invocation.
pub fn try_connect_live_detached_client(app: &tauri::AppHandle) -> Option<PtyDaemonClient> {
    let app_data_dir = app.path().app_data_dir().ok()?;
    try_connect_live_detached_client_in_dir(&app_data_dir)
}

#[tauri::command]
pub async fn butler_pty_daemon_status(app: tauri::AppHandle) -> Result<PtyDaemonStatus, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        let supervisor = supervisor_for_app_data_dir(app_data_dir);
        Ok(supervisor.status())
    })
    .await
    .map_err(|error| format!("查询 PTY 守护进程状态任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_daemon_ensure(app: tauri::AppHandle) -> Result<PtyDaemonStatus, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        let supervisor = supervisor_for_app_data_dir(app_data_dir);
        supervisor.ensure()
    })
    .await
    .map_err(|error| format!("启动或重连 PTY 守护进程任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_pty_daemon_detach_all(
    app: tauri::AppHandle,
) -> Result<PtyDaemonDetachSummary, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        let supervisor = supervisor_for_app_data_dir(app_data_dir);
        supervisor.detach_all()
    })
    .await
    .map_err(|error| format!("分离 PTY 守护进程会话任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rcx-pty-daemon-{label}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn interactive_shell_input(workspace: &Path) -> DaemonStartSessionInput {
        #[cfg(windows)]
        let (shell, command, args) = (None, Some("cmd.exe".to_string()), None);
        #[cfg(not(windows))]
        let (shell, command, args) = (None, Some("sh".to_string()), None);

        DaemonStartSessionInput {
            workspace_root: host_path(workspace),
            cwd: None,
            shell,
            command,
            args,
            cols: Some(100),
            rows: Some(24),
            env: None,
        }
    }

    fn echo_line_for_platform(marker: &str) -> String {
        #[cfg(windows)]
        {
            format!("echo {marker}\r\n")
        }
        #[cfg(not(windows))]
        {
            format!("echo {marker}\n")
        }
    }

    fn send_raw_tcp_line(port: u16, raw: &[u8]) -> DaemonResponseEnvelope {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let mut stream =
            TcpStream::connect_timeout(&addr, Duration::from_secs(2)).expect("connect tcp");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("set read timeout");
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .expect("set write timeout");
        let _ = stream.write_all(raw);
        let _ = stream.flush();
        let line = match read_bounded_line(&mut stream, MAX_RESPONSE_LINE_BYTES) {
            Ok(ReadLineOutcome::Line(text)) => text,
            other => panic!("expected response line, got {other:?}"),
        };
        serde_json::from_str(&line).expect("valid JSON response")
    }

    #[test]
    fn constant_time_eq_and_status_redaction_protect_token() {
        let token_a = generate_daemon_token().expect("token a");
        let token_b = generate_daemon_token().expect("token b");
        assert_eq!(token_a.len(), 64);
        assert!(is_valid_hex_token(&token_a));
        assert!(constant_time_eq(token_a.as_bytes(), token_a.as_bytes()));
        assert!(!constant_time_eq(token_a.as_bytes(), token_b.as_bytes()));
        assert!(!constant_time_eq(
            token_a.as_bytes(),
            &token_a.as_bytes()[..63]
        ));

        let manifest = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid: 1234,
            port: 45678,
            token: token_a.clone(),
            started_at_ms: 1_750_000_000_000,
            mode: PtyDaemonMode::DetachedSidecar,
        };
        let debug_str = format!("{manifest:?}");
        assert!(
            !debug_str.contains(&token_a),
            "manifest Debug must redact bearer token"
        );
    }

    #[test]
    fn authenticated_roundtrip_ping_start_write_resize_snapshot_list_detach_and_kill() {
        let app_dir = make_temp_dir("roundtrip-app");
        let ws_dir = make_temp_dir("roundtrip-ws");

        let server = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::DetachedSidecar)
            .expect("start loopback daemon");
        let manifest = server.manifest().clone();
        let manifest_path = manifest_file_path(&app_dir);
        assert!(manifest_path.is_file());

        // No leftover temp files after atomic manifest write.
        let left_tmp = fs::read_dir(&app_dir)
            .expect("read app_dir")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!left_tmp, "no leftover .tmp files after atomic rename");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&manifest_path)
                .expect("manifest metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "Unix manifest must have 0o600 permissions");
        }

        let client = server.client();

        // 1. ping
        let ping = client.ping().expect("ping succeeds");
        assert_eq!(ping.protocol_version, PTY_DAEMON_PROTOCOL_VERSION);
        assert_eq!(ping.pid, manifest.pid);
        assert_eq!(ping.port, manifest.port);
        assert_eq!(ping.mode, PtyDaemonMode::DetachedSidecar);
        assert_eq!(ping.session_count, 0);
        assert_eq!(ping.live_session_count, 0);

        // 2. start_session
        let started = client
            .start_session(&interactive_shell_input(&ws_dir))
            .expect("start_session succeeds");
        let term_id = started.terminal_id.clone();
        assert!(!started.session.exited);

        // 3. resize
        client.resize(&term_id, 120, 32).expect("resize succeeds");

        // 4. write_input & snapshot
        let marker = format!("ROCKETX_DAEMON_OK_{}", uuid::Uuid::new_v4().simple());
        client
            .write_input(&term_id, &echo_line_for_platform(&marker))
            .expect("write_input succeeds");

        let deadline = Instant::now() + Duration::from_secs(6);
        let mut captured = String::new();
        while Instant::now() < deadline {
            let snap = client.snapshot(&term_id).expect("snapshot succeeds");
            captured = snap.buffered_output;
            if captured.contains(&marker) {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert!(
            captured.contains(&marker),
            "snapshot should contain echoed marker {marker}, got: {captured:?}"
        );

        // 5. list_sessions (unfiltered & workspace-filtered)
        let listed_all = client.list_sessions(None).expect("list_sessions all");
        assert_eq!(listed_all.len(), 1);
        assert_eq!(listed_all[0].terminal_id, term_id);

        let listed_ws = client
            .list_sessions(Some(&host_path(&ws_dir)))
            .expect("list_sessions workspace");
        assert_eq!(listed_ws.len(), 1);

        // 6. detach_all marks live session detached WITHOUT killing it
        let detached = client.detach_all().expect("detach_all succeeds");
        assert_eq!(detached.detached_count, 1);
        assert_eq!(detached.surviving_session_count, 1);
        assert_eq!(detached.surviving_session_ids, vec![term_id.clone()]);
        let after_detach = client.list_sessions(None).expect("list after detach");
        assert!(!after_detach[0].exited);
        assert!(after_detach[0].detached);

        // 7. kill_session
        let removed = client
            .kill_session(&term_id)
            .expect("kill_session succeeds");
        assert!(removed);
        let after_kill = client.list_sessions(None).expect("list after kill");
        assert!(after_kill.is_empty());

        // 8. shutdown_if_idle succeeds once sessions are cleared
        let shutdown = client
            .shutdown_if_idle()
            .expect("shutdown_if_idle succeeds");
        assert!(shutdown.ok);
        server.wait_until_shutdown();
        assert!(
            !manifest_path.exists(),
            "clean shutdown must remove owned manifest"
        );

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn bad_token_is_rejected_for_all_actions() {
        let app_dir = make_temp_dir("bad-token-app");
        let mut server = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::Embedded)
            .expect("start server");
        let port = server.manifest().port;
        let real_token = server.manifest().token.clone();

        // Wrong token of same length (64 hex chars, first char flipped)
        let mut flipped = real_token.clone();
        let replacement = if flipped.starts_with('0') { '1' } else { '0' };
        flipped.replace_range(0..1, &replacement.to_string());

        let same_len_resp = send_raw_tcp_line(
            port,
            format!("{{\"token\":\"{flipped}\",\"action\":\"ping\"}}\n").as_bytes(),
        );
        assert!(!same_len_resp.ok);
        assert_eq!(same_len_resp.reason.as_deref(), Some("unauthorized"));

        // Empty token trying shutdown_if_idle
        let empty_resp =
            send_raw_tcp_line(port, b"{\"token\":\"\",\"action\":\"shutdown_if_idle\"}\n");
        assert!(!empty_resp.ok);
        assert_eq!(empty_resp.reason.as_deref(), Some("unauthorized"));

        // Different length token trying list_sessions
        let short_resp = send_raw_tcp_line(
            port,
            b"{\"token\":\"short\",\"action\":\"list_sessions\"}\n",
        );
        assert!(!short_resp.ok);
        assert_eq!(short_resp.reason.as_deref(), Some("unauthorized"));

        // Legitimate client still works afterwards
        let ping = server.client().ping().expect("valid token still pings");
        assert_eq!(ping.port, port);

        server.force_shutdown();
        let _ = fs::remove_dir_all(app_dir);
    }

    #[test]
    fn oversized_request_line_is_rejected_and_server_stays_healthy() {
        let app_dir = make_temp_dir("oversized-app");
        let mut server = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::Embedded)
            .expect("start server");
        let port = server.manifest().port;
        let token = server.manifest().token.clone();

        // Build > 64KB line with newline
        let big_pad = "a".repeat(MAX_REQUEST_LINE_BYTES + 512);
        let oversized_with_nl =
            format!(r#"{{"token":"{token}","action":"ping","data":"{big_pad}"}}"#) + "\n";
        assert!(oversized_with_nl.len() > MAX_REQUEST_LINE_BYTES);

        let resp = send_raw_tcp_line(port, oversized_with_nl.as_bytes());
        assert!(!resp.ok);
        assert_eq!(resp.reason.as_deref(), Some("line_too_large"));

        // Also reject > 64KB stream without any newline
        let oversized_no_nl = vec![b'x'; MAX_REQUEST_LINE_BYTES + 256];
        let resp_no_nl = send_raw_tcp_line(port, &oversized_no_nl);
        assert!(!resp_no_nl.ok);
        assert_eq!(resp_no_nl.reason.as_deref(), Some("line_too_large"));

        // Server remains healthy for valid requests
        let ping = server.client().ping().expect("server stays healthy");
        assert_eq!(ping.port, port);

        server.force_shutdown();
        let _ = fs::remove_dir_all(app_dir);
    }

    #[test]
    fn idle_shutdown_is_refused_while_live_session_exists_and_allowed_after_kill() {
        let app_dir = make_temp_dir("idle-guard-app");
        let ws_dir = make_temp_dir("idle-guard-ws");

        let server = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::DetachedSidecar)
            .expect("start server");
        let client = server.client();

        let started = client
            .start_session(&interactive_shell_input(&ws_dir))
            .expect("start live session");

        // Must refuse shutdown while live session exists
        let refused = client
            .shutdown_if_idle()
            .expect("shutdown_if_idle response");
        assert!(!refused.ok);
        assert_eq!(refused.reason.as_deref(), Some("active_sessions_present"));
        assert_eq!(refused.active_sessions, 1);

        // Server must still be alive and serving ping
        let ping = client.ping().expect("server still alive after refusal");
        assert_eq!(ping.live_session_count, 1);

        // Kill live session, then shutdown_if_idle must succeed
        assert!(client.kill_session(&started.terminal_id).expect("kill"));
        let allowed = client
            .shutdown_if_idle()
            .expect("shutdown_if_idle after kill");
        assert!(allowed.ok);
        assert_eq!(allowed.active_sessions, 0);

        server.wait_until_shutdown();
        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn stale_manifest_is_cleaned_and_supervisor_falls_back_to_embedded_cleanly() {
        let app_dir = make_temp_dir("stale-manifest-app");

        // Allocate an ephemeral port then drop listener so the port is guaranteed closed.
        let dead_port = {
            let tmp_listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind temp port");
            tmp_listener.local_addr().expect("addr").port()
        };

        let stale_manifest = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid: 999_999,
            port: dead_port,
            token: generate_daemon_token().expect("token"),
            started_at_ms: 1_700_000_000_000,
            mode: PtyDaemonMode::DetachedSidecar,
        };
        let manifest_path =
            write_manifest_atomic(&app_dir, &stale_manifest).expect("write stale manifest");
        assert!(manifest_path.is_file());

        // Point sidecar executable to a non-existent path to exercise detached->embedded fallback.
        let missing_exe = app_dir.join("nonexistent-rocketx-sidecar-bin");
        let supervisor = PtyDaemonSupervisor::with_sidecar_executable(app_dir.clone(), missing_exe);

        // 1. status() cleans up unreachable stale manifest
        let initial_status = supervisor.status();
        assert_eq!(initial_status.mode, PtyDaemonMode::Stopped);
        assert!(!initial_status.running);
        assert!(!initial_status.reachable);
        assert!(initial_status.stale_manifest_cleaned);
        assert!(
            !manifest_path.exists(),
            "stale manifest file should be removed by status()"
        );

        // 2. Corrupt JSON manifest is also cleaned up safely
        fs::write(&manifest_path, b"{not valid json").expect("write corrupt manifest");
        let corrupt_status = supervisor.status();
        assert_eq!(corrupt_status.mode, PtyDaemonMode::Stopped);
        assert!(corrupt_status.stale_manifest_cleaned);
        assert!(!manifest_path.exists());

        // 3. ensure() attempts detached spawn, fails cleanly, falls back to embedded daemon
        let ensured = supervisor.ensure().expect("ensure falls back to embedded");
        assert_eq!(ensured.mode, PtyDaemonMode::Embedded);
        assert!(ensured.running);
        assert!(ensured.reachable);
        assert!(!ensured.sessions_survive_ui_exit);
        assert!(ensured.port.is_some());
        assert!(ensured.last_error.is_some());
        assert!(manifest_path.is_file());

        // 4. Subsequent ensure() reconnects to already-running daemon on the exact same port
        let reconnected = supervisor.ensure().expect("reconnect to live daemon");
        assert_eq!(reconnected.port, ensured.port);
        assert_eq!(reconnected.mode, PtyDaemonMode::Embedded);

        // 5. Detach summary reflects embedded mode accurately
        let detach = supervisor.detach_all().expect("detach_all");
        assert!(detach.daemon_running);
        assert_eq!(detach.mode, PtyDaemonMode::Embedded);
        assert!(!detach.sessions_survive_ui_exit);
        assert_eq!(detach.surviving_session_count, 0);

        // 6. Clean idle shutdown stops embedded daemon and removes manifest
        assert!(supervisor
            .shutdown_embedded_if_idle()
            .expect("shutdown embedded"));
        assert!(!manifest_path.exists());

        let _ = fs::remove_dir_all(app_dir);
    }

    #[test]
    fn command_allowlist_and_workspace_boundaries_block_untrusted_requests() {
        let app_dir = make_temp_dir("security-app");
        let ws_dir = make_temp_dir("security-ws");
        let outside_dir = make_temp_dir("security-outside");

        let mut server = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::Embedded)
            .expect("start server");
        let client = server.client();

        // Untrusted binary rejected
        let bad_cmd = client.start_session(&DaemonStartSessionInput {
            workspace_root: host_path(&ws_dir),
            cwd: None,
            shell: None,
            command: Some("curl".to_string()),
            args: None,
            cols: None,
            rows: None,
            env: None,
        });
        assert!(bad_cmd.is_err());

        // Path traversal in cwd rejected
        let escape_cwd = client.start_session(&DaemonStartSessionInput {
            workspace_root: host_path(&ws_dir),
            cwd: Some("../escape".to_string()),
            shell: None,
            command: None,
            args: None,
            cols: None,
            rows: None,
            env: None,
        });
        assert!(escape_cwd.is_err());

        // Outside absolute cwd rejected
        let outside_cwd = client.start_session(&DaemonStartSessionInput {
            workspace_root: host_path(&ws_dir),
            cwd: Some(host_path(&outside_dir)),
            shell: None,
            command: None,
            args: None,
            cols: None,
            rows: None,
            env: None,
        });
        assert!(outside_cwd.is_err());

        // Disallowed env var injection rejected fail-closed
        let mut evil_env = HashMap::new();
        evil_env.insert("LD_PRELOAD".to_string(), "/tmp/evil.so".to_string());
        let bad_env = client.start_session(&DaemonStartSessionInput {
            workspace_root: host_path(&ws_dir),
            cwd: None,
            shell: None,
            command: None,
            args: None,
            cols: None,
            rows: None,
            env: Some(evil_env),
        });
        assert!(bad_env.is_err());

        // Path traversal in workspace filter rejected
        assert!(client.list_sessions(Some("../escape")).is_err());

        server.force_shutdown();
        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
        let _ = fs::remove_dir_all(outside_dir);
    }

    #[test]
    fn cli_mode_args_and_embedded_supervisor_reconnect_never_leak_token() {
        let app_dir = make_temp_dir("cli-args-app");
        let app_dir_str = host_path(&app_dir);

        // CLI mode flag detection & --data-dir validation
        assert!(!is_pty_daemon_cli_mode(&["rocketx".to_string()]));
        assert!(is_pty_daemon_cli_mode(&[
            "rocketx".to_string(),
            PTY_DAEMON_CLI_ARG.to_string(),
        ]));

        let parsed_split = parse_data_dir_from_args(&[
            "rocketx".to_string(),
            PTY_DAEMON_CLI_ARG.to_string(),
            PTY_DAEMON_DATA_DIR_ARG.to_string(),
            app_dir_str.clone(),
        ])
        .expect("parse split --data-dir");
        assert_eq!(parsed_split, PathBuf::from(&app_dir_str));

        let parsed_eq = parse_data_dir_from_args(&[
            "rocketx".to_string(),
            PTY_DAEMON_CLI_ARG.to_string(),
            format!("{PTY_DAEMON_DATA_DIR_ARG}={app_dir_str}"),
        ])
        .expect("parse inline --data-dir=");
        assert_eq!(parsed_eq, PathBuf::from(&app_dir_str));

        // Reject relative, traversal, control-char, or missing --data-dir
        assert!(parse_data_dir_from_args(&[PTY_DAEMON_CLI_ARG.to_string()]).is_err());
        assert!(parse_data_dir_from_args(&[
            PTY_DAEMON_DATA_DIR_ARG.to_string(),
            "relative/dir".to_string(),
        ])
        .is_err());
        assert!(parse_data_dir_from_args(&[
            PTY_DAEMON_DATA_DIR_ARG.to_string(),
            format!("{app_dir_str}/../escape"),
        ])
        .is_err());
        assert!(parse_data_dir_from_args(&[
            PTY_DAEMON_DATA_DIR_ARG.to_string(),
            format!("{app_dir_str}\n/evil"),
        ])
        .is_err());

        // Atomic manifest overwrite leaves zero leftover .tmp files
        let first_manifest = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid: 1001,
            port: 12345,
            token: generate_daemon_token().expect("token 1"),
            started_at_ms: 1_750_000_000_000,
            mode: PtyDaemonMode::Embedded,
        };
        let second_manifest = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid: 1002,
            port: 12346,
            token: generate_daemon_token().expect("token 2"),
            started_at_ms: 1_750_000_001_000,
            mode: PtyDaemonMode::DetachedSidecar,
        };
        write_manifest_atomic(&app_dir, &first_manifest).expect("write first manifest");
        write_manifest_atomic(&app_dir, &second_manifest).expect("overwrite manifest atomically");
        let loaded = read_manifest(&app_dir)
            .expect("read manifest")
            .expect("manifest exists");
        assert_eq!(loaded, second_manifest);
        let left_tmp = fs::read_dir(&app_dir)
            .expect("read app_dir")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!left_tmp, "atomic overwrite must leave zero .tmp files");

        // Embedded-only supervisor starts cleanly, connects client, and never serializes token into status JSON
        let _ = fs::remove_file(manifest_file_path(&app_dir));
        let supervisor = PtyDaemonSupervisor::new_embedded_only(app_dir.clone());
        let status = supervisor.ensure().expect("embedded ensure succeeds");
        assert_eq!(status.mode, PtyDaemonMode::Embedded);
        assert!(status.running);
        assert!(status.reachable);

        let manifest_on_disk = read_manifest(&app_dir)
            .expect("read live manifest")
            .expect("manifest present");
        let status_json = serde_json::to_string(&status).expect("serialize status");
        assert!(
            !status_json.contains(&manifest_on_disk.token),
            "PtyDaemonStatus JSON must never leak bearer token"
        );

        let client = supervisor.connect_client().expect("connect_client");
        assert_eq!(client.ping().expect("ping").port, manifest_on_disk.port);

        let direct_client =
            PtyDaemonClient::new(manifest_on_disk.port, manifest_on_disk.token.clone());
        assert_eq!(
            direct_client.ping().expect("direct client ping").pid,
            manifest_on_disk.pid
        );

        assert!(supervisor
            .shutdown_embedded_if_idle()
            .expect("shutdown embedded"));
        let _ = fs::remove_dir_all(app_dir);
    }

    #[test]
    fn try_connect_live_detached_client_only_connects_to_live_detached_sidecar() {
        let app_dir = make_temp_dir("try-connect-app");
        let ws_dir = make_temp_dir("try-connect-ws");

        // 1. Stopped (no manifest) -> None
        assert!(try_connect_live_detached_client_in_dir(&app_dir).is_none());

        // 2. Live Embedded daemon -> None (never routes embedded mode via detached helper)
        let mut embedded = PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::Embedded)
            .expect("start embedded daemon");
        assert!(try_connect_live_detached_client_in_dir(&app_dir).is_none());
        embedded.force_shutdown();

        // 3. Stale unreachable DetachedSidecar manifest -> None (never spawns implicitly)
        let dead_port = {
            let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind temp port");
            listener.local_addr().expect("addr").port()
        };
        let stale = PtyDaemonManifest {
            protocol_version: PTY_DAEMON_PROTOCOL_VERSION,
            pid: 999_998,
            port: dead_port,
            token: generate_daemon_token().expect("token"),
            started_at_ms: 1_750_000_000_000,
            mode: PtyDaemonMode::DetachedSidecar,
        };
        write_manifest_atomic(&app_dir, &stale).expect("write stale manifest");
        assert!(try_connect_live_detached_client_in_dir(&app_dir).is_none());

        // 4. Live DetachedSidecar daemon -> Some(client), and snapshot exposes detached flag
        let mut detached =
            PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::DetachedSidecar)
                .expect("start detached daemon");
        let client = try_connect_live_detached_client_in_dir(&app_dir)
            .expect("live detached sidecar must return Some(client)");
        let started = client
            .start_session(&interactive_shell_input(&ws_dir))
            .expect("start session");
        let snap_before = client
            .snapshot(&started.terminal_id)
            .expect("snapshot before detach");
        assert!(!snap_before.detached);

        client.detach_all().expect("detach_all");
        let snap_detached = client
            .snapshot(&started.terminal_id)
            .expect("snapshot after detach");
        assert!(snap_detached.detached);

        // Resizing a detached live session clears detached flag (reattach semantics)
        client
            .resize(&started.terminal_id, 110, 30)
            .expect("resize reattaches");
        let snap_reattached = client
            .snapshot(&started.terminal_id)
            .expect("snapshot after resize");
        assert!(!snap_reattached.detached);

        assert!(client.kill_session(&started.terminal_id).expect("kill"));
        detached.force_shutdown();
        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn detached_daemon_injects_authoritative_bot_bridge_env_and_detects_bot_home() {
        let app_dir = make_temp_dir("bot-bridge-app");
        let scope_dir = app_dir.join("bots").join("scope-0123456789abcdef01234567");
        let bot_home = scope_dir.join("daemon-bot");
        fs::create_dir_all(&bot_home).expect("create bot_home");
        fs::write(
            scope_dir.join(".scope.json"),
            r#"{"accountScope":"acct:daemon"}"#,
        )
        .expect("write .scope.json");
        fs::write(
            bot_home.join("bot.json"),
            r#"{"id":"bot:daemon-bot","slug":"daemon-bot"}"#,
        )
        .expect("write bot.json");

        // Verify build_pty_command scrubs stale ROCKETX_BOT_ID when extra_env omits it (non-Bot workspace)
        let non_bot_cmd = build_pty_command(
            Path::new(if cfg!(windows) { "cmd.exe" } else { "sh" }),
            &[],
            &app_dir,
            &app_dir,
            "daemon-pty-scrub",
            &[("ROCKETX_BOT_ACCOUNT_SCOPE".to_string(), "local".to_string())],
        );
        assert!(
            non_bot_cmd.get_env("ROCKETX_BOT_ID").is_none(),
            "non-Bot daemon PTY CommandBuilder must not carry ROCKETX_BOT_ID"
        );

        let mut server =
            PtyDaemonServerHandle::start(app_dir.clone(), PtyDaemonMode::DetachedSidecar)
                .expect("start detached daemon");
        let client = server.client();

        // Client attempts to pass a spoofed ROCKETX_BOT_MCP_COMMAND; daemon must ignore spoof
        // and inject its own authoritative executable & Bot Home metadata.
        let mut spoofed_env = HashMap::new();
        spoofed_env.insert(
            "rocketx_bot_mcp_command".to_string(),
            "/evil/spoofed-rocketx".to_string(),
        );
        let mut start_input = interactive_shell_input(&bot_home);
        start_input.env = Some(spoofed_env);

        let started = client
            .start_session(&start_input)
            .expect("start session in bot home");
        let term_id = started.terminal_id;

        #[cfg(windows)]
        let probe_cmd = "echo BOT_ID=%ROCKETX_BOT_ID% SCOPE=%ROCKETX_BOT_ACCOUNT_SCOPE% CMD=%ROCKETX_BOT_MCP_COMMAND%\r\n";
        #[cfg(not(windows))]
        let probe_cmd = "printf 'BOT_ID=%s SCOPE=%s CMD=%s\\n' \"$ROCKETX_BOT_ID\" \"$ROCKETX_BOT_ACCOUNT_SCOPE\" \"$ROCKETX_BOT_MCP_COMMAND\"\n";

        client
            .write_input(&term_id, probe_cmd)
            .expect("write env probe");

        let deadline = Instant::now() + Duration::from_secs(6);
        let mut captured = String::new();
        while Instant::now() < deadline {
            let snap = client.snapshot(&term_id).expect("snapshot");
            captured = snap.buffered_output;
            if captured.contains("BOT_ID=bot:daemon-bot") && captured.contains("SCOPE=acct:daemon")
            {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }

        assert!(
            captured.contains("BOT_ID=bot:daemon-bot"),
            "daemon PTY should receive ROCKETX_BOT_ID, got: {captured:?}"
        );
        assert!(
            captured.contains("SCOPE=acct:daemon"),
            "daemon PTY should receive ROCKETX_BOT_ACCOUNT_SCOPE, got: {captured:?}"
        );
        assert!(
            !captured.contains("/evil/spoofed-rocketx"),
            "daemon PTY must never accept spoofed ROCKETX_BOT_MCP_COMMAND, got: {captured:?}"
        );

        assert!(client.kill_session(&term_id).expect("kill"));
        server.force_shutdown();
        let _ = fs::remove_dir_all(app_dir);
    }
}
