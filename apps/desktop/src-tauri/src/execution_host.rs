use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::native::process::{
    hidden_command, kill_and_wait, kill_owned_tree_and_wait, wait_for_exit,
};

const EXECUTION_HOSTS_FILENAME: &str = "execution_hosts.json";
const EXECUTION_HOSTS_STORE_VERSION: u32 = 1;
const DEFAULT_SSH_PORT: u16 = 22;
const MAX_HOST_ID_LEN: usize = 48;
const MAX_HOST_LABEL_LEN: usize = 80;
const MAX_SSH_TARGET_LEN: usize = 255;
const MAX_PATH_FIELD_LEN: usize = 512;
const MAX_WSL_DISTRO_LEN: usize = 64;
#[cfg(windows)]
const WSL_LIST_TIMEOUT: Duration = Duration::from_secs(5);
#[cfg(windows)]
const WSL_LIST_OUTPUT_LIMIT: usize = 64 * 1024;
const LOCAL_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
#[cfg(windows)]
const WSL_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const SSH_PROBE_CONNECT_TIMEOUT_SECS: u64 = 8;
const SSH_PROBE_PROCESS_TIMEOUT: Duration = Duration::from_secs(12);
const PROBE_OUTPUT_LIMIT_BYTES: usize = 16 * 1024;
const REMOTE_PROBE_COMMAND: &str = "git --version && pwd";

static EXECUTION_HOSTS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshHostProfile {
    pub id: String,
    pub label: String,
    pub ssh_target: String,
    pub port: u16,
    pub identity_file: Option<String>,
    pub remote_workspace_root: Option<String>,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshHostUpsertInput {
    pub id: Option<String>,
    pub label: String,
    pub ssh_target: String,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub remote_workspace_root: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionHostDescriptor {
    pub id: String,
    pub kind: String, // "local" | "wsl" | "ssh"
    pub label: String,
    pub available: bool,
    pub enabled: bool,
    pub target: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub remote_workspace_root: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionHostsSnapshot {
    pub local_host_id: String,
    pub wsl_available: bool,
    pub wsl_distros: Vec<String>,
    pub ssh_hosts: Vec<SshHostProfile>,
    pub hosts: Vec<ExecutionHostDescriptor>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionHostProbeResult {
    pub host_id: String,
    pub kind: String, // "local" | "wsl" | "ssh"
    pub reachable: bool,
    pub latency_ms: u64,
    pub git_version: Option<String>,
    pub remote_pwd: Option<String>,
    pub checked_at: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WslCommandStepOutput {
    pub command: String,
    pub exit_code: Option<i32>,
    pub success: bool,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecutionHostsStore {
    version: u32,
    ssh_hosts: Vec<SshHostProfile>,
}

impl Default for ExecutionHostsStore {
    fn default() -> Self {
        Self {
            version: EXECUTION_HOSTS_STORE_VERSION,
            ssh_hosts: Vec::new(),
        }
    }
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn store_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(EXECUTION_HOSTS_FILENAME)
}

fn is_shell_metachar(ch: char) -> bool {
    matches!(
        ch,
        ';' | '&'
            | '|'
            | '$'
            | '`'
            | '\''
            | '"'
            | '<'
            | '>'
            | '('
            | ')'
            | '{'
            | '}'
            | '*'
            | '?'
            | '!'
            | '\n'
            | '\r'
            | '\0'
    )
}

pub fn validate_wsl_distro_name(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_WSL_DISTRO_LEN {
        return Err("无效的 WSL 发行版名称：长度必须在 1 到 64 个字符之间".to_string());
    }
    if trimmed == "." || trimmed == ".." || trimmed.starts_with('-') {
        return Err(format!("无效的 WSL 发行版名称：{trimmed}"));
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!(
            "无效的 WSL 发行版名称（仅允许字母、数字、点、下划线和连字符）：{trimmed}"
        ));
    }
    Ok(trimmed)
}

pub(crate) fn validate_posix_cwd(raw: &str) -> Result<&str, String> {
    if raw.is_empty() || raw.len() > MAX_PATH_FIELD_LEN * 4 {
        return Err("无效的 WSL POSIX 工作目录路径".to_string());
    }
    if raw.chars().any(char::is_control) {
        return Err("WSL 工作目录包含非法控制字符".to_string());
    }
    if !raw.starts_with('/') {
        return Err("WSL 工作目录必须为绝对 POSIX 路径".to_string());
    }
    if raw.split('/').any(|seg| seg == "..") {
        return Err("WSL 工作目录包含非法路径穿越（..），已拒绝执行".to_string());
    }
    Ok(raw)
}

pub fn validate_ssh_host_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_HOST_ID_LEN {
        return Err("SSH 主机标识长度必须在 1 到 48 个字符之间".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    {
        return Err("SSH 主机标识仅支持小写字母、数字、下划线和连字符（[a-z0-9_-]）".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_ssh_label(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("SSH 主机名称不能为空".to_string());
    }
    if trimmed.chars().count() > MAX_HOST_LABEL_LEN {
        return Err("SSH 主机名称过长（最多 80 个字符）".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("SSH 主机名称不能包含控制字符".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_ssh_port(port: u16) -> Result<u16, String> {
    if !(1..=65535).contains(&port) {
        return Err("SSH 端口号必须在 1 到 65535 之间".to_string());
    }
    Ok(port)
}

pub fn validate_ssh_target(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("SSH 目标地址不能包含控制字符或换行符".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_SSH_TARGET_LEN {
        return Err("SSH 目标地址不能为空且长度不能超过 255 个字符".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("SSH 目标地址不能以连字符（-）开头，已拦截潜在参数注入".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("SSH 目标地址不能包含空白字符".to_string());
    }
    if trimmed
        .chars()
        .any(|ch| is_shell_metachar(ch) || matches!(ch, '/' | '\\' | '%' | '='))
    {
        return Err("SSH 目标地址包含非法或危险字符，已拒绝保存".to_string());
    }
    if !trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@' | b':' | b'[' | b']')
    }) {
        return Err("SSH 目标地址仅允许主机名、IP 或 user@host 格式".to_string());
    }

    let mut at_parts = trimmed.split('@');
    let first = at_parts.next().unwrap_or("");
    if let Some(host_part) = at_parts.next() {
        if at_parts.next().is_some() || first.is_empty() || host_part.is_empty() {
            return Err("SSH 目标地址格式无效（请使用 host 或 user@host）".to_string());
        }
        if first.starts_with('-') || host_part.starts_with('-') {
            return Err("SSH 用户名或主机名不能以连字符（-）开头".to_string());
        }
    }

    Ok(trimmed.to_string())
}

pub fn validate_identity_file(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.chars().any(char::is_control) {
        return Err("SSH 密钥文件路径不能包含控制字符或换行符".to_string());
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_PATH_FIELD_LEN {
        return Err("SSH 密钥文件路径过长（最多 512 个字符）".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("SSH 密钥文件路径不能以连字符（-）开头，已拦截潜在参数注入".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("SSH 密钥文件路径不能包含空白字符".to_string());
    }
    if trimmed.chars().any(is_shell_metachar) {
        return Err("SSH 密钥文件路径包含非法 Shell 特殊字符".to_string());
    }
    if trimmed.contains("..")
        || trimmed.split(['/', '\\']).any(|seg| seg == "..")
        || Path::new(trimmed)
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("SSH 密钥文件路径不允许包含上级目录穿越（..）".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_remote_workspace_root(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.chars().any(char::is_control) {
        return Err("远程工作区根目录不能包含控制字符或换行符".to_string());
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_PATH_FIELD_LEN {
        return Err("远程工作区根目录过长（最多 512 个字符）".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("远程工作区根目录不能以连字符（-）开头".to_string());
    }
    if trimmed.chars().any(is_shell_metachar) {
        return Err("远程工作区根目录包含非法 Shell 特殊字符".to_string());
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err("远程工作区根目录不允许包含上级目录穿越（..）".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn derive_ssh_host_id(label: &str, ssh_target: &str, existing_ids: &[String]) -> String {
    let seed_source = if label.chars().any(|c| c.is_ascii_alphanumeric()) {
        label
    } else {
        ssh_target
    };
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in seed_source.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() || lower == '_' {
            slug.push(lower);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 32 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    let base = if trimmed.is_empty() {
        let short = uuid::Uuid::new_v4().simple().to_string();
        format!("ssh-{}", &short[..8])
    } else {
        trimmed
    };
    if !existing_ids.iter().any(|existing| existing == &base) {
        return base;
    }
    for idx in 2..=999 {
        let candidate = format!("{base}-{idx}");
        if candidate.len() <= MAX_HOST_ID_LEN
            && !existing_ids.iter().any(|existing| existing == &candidate)
        {
            return candidate;
        }
    }
    let short = uuid::Uuid::new_v4().simple().to_string();
    format!("ssh-{}", &short[..8])
}

/// Parse Windows `wsl.exe -l -q` raw stdout bytes into validated WSL distro names.
/// Handles UTF-16LE (with or without BOM), UTF-16BE (with BOM or even-index NULs),
/// and UTF-8 (with or without BOM) cleanly.
#[allow(dead_code)]
pub fn parse_wsl_list_output(bytes: &[u8]) -> Vec<String> {
    if bytes.is_empty() {
        return Vec::new();
    }

    let decoded = if bytes.starts_with(&[0xFF, 0xFE]) {
        decode_utf16_le(&bytes[2..])
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        decode_utf16_be(&bytes[2..])
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).into_owned()
    } else if bytes.len() >= 2 && bytes.contains(&0) {
        let mut odd_zeros = 0usize;
        let mut even_zeros = 0usize;
        for pair in bytes.chunks_exact(2) {
            if pair[1] == 0 {
                odd_zeros += 1;
            }
            if pair[0] == 0 {
                even_zeros += 1;
            }
        }
        if odd_zeros > 0 && odd_zeros >= even_zeros {
            decode_utf16_le(bytes)
        } else if even_zeros > odd_zeros {
            decode_utf16_be(bytes)
        } else {
            String::from_utf8_lossy(bytes).into_owned()
        }
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };

    let mut seen_lower = HashSet::new();
    let mut distros = Vec::new();

    for raw_line in decoded.split(['\n', '\r']) {
        let cleaned = raw_line
            .trim_start_matches('\u{feff}')
            .replace('\0', "")
            .trim()
            .to_string();
        if cleaned.is_empty() {
            continue;
        }
        if let Ok(valid) = validate_wsl_distro_name(&cleaned) {
            let key = valid.to_ascii_lowercase();
            if seen_lower.insert(key) {
                distros.push(valid.to_string());
            }
        }
    }

    distros
}

#[allow(dead_code)]
fn decode_utf16_le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

#[allow(dead_code)]
fn decode_utf16_be(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

/// Translate Windows WSL UNC paths (`\\wsl$\<distro>\path`, `\\wsl.localhost\<distro>\path`,
/// `\\?\UNC\wsl.localhost\<distro>\path`, `\\?\UNC\wsl$\<distro>\path`, `\\.\UNC\...`,
/// and forward-slash equivalents) into `(distro, "/path")`.
/// Rejects control characters, invalid distro names, and `..` traversal segments.
pub fn wsl_unc_to_posix_path(raw: &str) -> Option<(String, String)> {
    if raw.chars().any(char::is_control) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut normalized = trimmed.replace('/', "\\");
    let mut lower = normalized.to_ascii_lowercase();
    for verbatim_unc in [r"\\?\unc\", r"\\.\unc\"] {
        if lower.starts_with(verbatim_unc) {
            normalized = format!(r"\\{}", &normalized[verbatim_unc.len()..]);
            lower = normalized.to_ascii_lowercase();
            break;
        }
    }

    let rest = if lower.starts_with(r"\\wsl$\") {
        &normalized[r"\\wsl$\".len()..]
    } else if lower.starts_with(r"\\wsl.localhost\") {
        &normalized[r"\\wsl.localhost\".len()..]
    } else {
        return None;
    };

    let mut parts = rest.split('\\');
    let raw_distro = parts.next()?.trim();
    let distro = validate_wsl_distro_name(raw_distro).ok()?;

    let mut posix_segments = Vec::new();
    for seg in parts {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return None;
        }
        posix_segments.push(seg);
    }

    let posix_path = if posix_segments.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", posix_segments.join("/"))
    };

    Some((distro.to_string(), posix_path))
}

/// Detect whether a raw path targets a WSL UNC mount (`\\wsl$\...`, `\\wsl.localhost\...`,
/// `\\?\UNC\wsl$\...`, `\\?\UNC\wsl.localhost\...`, `\\.\UNC\...`, or forward-slash variants),
/// even if the distro or subpath is malformed, so callers can fail-closed instead of falling
/// back to local host execution.
pub(crate) fn is_wsl_unc_path(raw: &str) -> bool {
    let trimmed = raw.trim_matches(|ch: char| ch.is_whitespace() || ch.is_control());
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.replace('/', "\\").to_ascii_lowercase();
    let stripped = normalized
        .strip_prefix(r"\\?\unc\")
        .or_else(|| normalized.strip_prefix(r"\\.\unc\"))
        .map(|rest| format!(r"\\{rest}"))
        .unwrap_or(normalized);
    for host in [r"\\wsl$", r"\\wsl.localhost", r"\\wsl.localhost."] {
        if let Some(rest) = stripped.strip_prefix(host) {
            if rest.is_empty()
                || rest.starts_with('\\')
                || rest
                    .chars()
                    .next()
                    .is_some_and(|ch| ch.is_whitespace() || ch.is_control())
            {
                return true;
            }
        }
    }
    false
}

/// Resolve a verified WSL UNC workspace root into a direct `wsl.exe` PTY shell command
/// (`wsl.exe -d <distro> --cd <posix_path>`).
/// Strictly fail-closed: returns `None` for local paths or invalid/traversal WSL paths.
#[allow(dead_code)]
pub fn build_wsl_pty_shell_command(workspace_root: &str) -> Option<(String, Vec<String>)> {
    let (distro, posix_path) = wsl_unc_to_posix_path(workspace_root)?;
    let valid_distro = validate_wsl_distro_name(&distro).ok()?;
    let valid_posix = validate_posix_cwd(&posix_path).ok()?;
    Some((
        "wsl.exe".to_string(),
        vec![
            "-d".to_string(),
            valid_distro.to_string(),
            "--cd".to_string(),
            valid_posix.to_string(),
        ],
    ))
}

#[cfg(any(windows, test))]
pub(crate) fn build_wslenv_value_with_extra(
    existing: Option<&str>,
    extra_entries: &[String],
) -> String {
    const REQUIRED_VARS: [&str; 4] = [
        "CI",
        "GIT_TERMINAL_PROMPT",
        "DEBIAN_FRONTEND",
        "GCM_INTERACTIVE",
    ];
    let mut entries: Vec<String> = existing
        .unwrap_or("")
        .split(':')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    for var in REQUIRED_VARS {
        let already_present = entries.iter().any(|item| {
            let name = item.split('/').next().unwrap_or("");
            name.eq_ignore_ascii_case(var)
        });
        if !already_present {
            entries.push(var.to_string());
        }
    }
    for extra in extra_entries {
        let trimmed = extra.trim();
        let extra_name = trimmed.split('/').next().unwrap_or("");
        if trimmed.is_empty() || extra_name.is_empty() {
            continue;
        }
        let already_present = entries.iter().any(|item| {
            let name = item.split('/').next().unwrap_or("");
            name.eq_ignore_ascii_case(extra_name)
        });
        if !already_present {
            entries.push(trimmed.to_string());
        }
    }
    entries.join(":")
}

#[cfg(any(windows, test))]
fn build_wslenv_value(existing: Option<&str>) -> String {
    build_wslenv_value_with_extra(existing, &[])
}

#[cfg(windows)]
pub(crate) fn resolve_wsl_executable() -> PathBuf {
    if let Some(sys_root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(sys_root).join("System32").join("wsl.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("wsl.exe")
}

pub(crate) fn build_wsl_exec_args(
    distro: &str,
    posix_cwd: &str,
    command_str: &str,
) -> Result<Vec<String>, String> {
    let valid_distro = validate_wsl_distro_name(distro)?;
    let valid_cwd = validate_posix_cwd(posix_cwd)?;
    if command_str.chars().any(|ch| ch == '\0') {
        return Err("WSL 命令包含非法空字符，已拒绝执行".to_string());
    }
    let trimmed_cmd = command_str.trim();
    if trimmed_cmd.is_empty() {
        return Err("WSL 执行命令不能为空".to_string());
    }
    Ok(vec![
        "-d".to_string(),
        valid_distro.to_string(),
        "--cd".to_string(),
        valid_cwd.to_string(),
        "--".to_string(),
        "sh".to_string(),
        "-lc".to_string(),
        trimmed_cmd.to_string(),
    ])
}

#[allow(dead_code)]
pub(crate) fn build_wsl_git_args(
    distro: &str,
    posix_cwd: &str,
    git_args: &[&str],
) -> Result<Vec<String>, String> {
    let valid_distro = validate_wsl_distro_name(distro)?;
    let valid_cwd = validate_posix_cwd(posix_cwd)?;
    if git_args.is_empty() {
        return Err("WSL Git 命令参数不能为空".to_string());
    }
    let mut args = Vec::with_capacity(git_args.len() + 6);
    args.push("-d".to_string());
    args.push(valid_distro.to_string());
    args.push("--cd".to_string());
    args.push(valid_cwd.to_string());
    args.push("--".to_string());
    args.push("git".to_string());
    for arg in git_args {
        if arg.trim().is_empty() {
            return Err("WSL Git 命令参数不能包含空参数".to_string());
        }
        if arg.chars().any(char::is_control) {
            return Err("WSL Git 命令参数包含非法控制字符，已拒绝执行".to_string());
        }
        args.push((*arg).to_string());
    }
    Ok(args)
}

pub(crate) fn build_ssh_probe_args(profile: &SshHostProfile) -> Result<Vec<String>, String> {
    let valid_target = validate_ssh_target(&profile.ssh_target)?;
    let valid_port = validate_ssh_port(profile.port)?;
    let valid_identity = validate_identity_file(profile.identity_file.as_deref())?;

    let mut args = vec![
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        format!("ConnectTimeout={SSH_PROBE_CONNECT_TIMEOUT_SECS}"),
        "-o".to_string(),
        "StrictHostKeyChecking=accept-new".to_string(),
        "-p".to_string(),
        valid_port.to_string(),
    ];
    if let Some(identity) = valid_identity {
        args.push("-i".to_string());
        args.push(identity);
    }
    args.push("--".to_string());
    args.push(valid_target);
    args.push(REMOTE_PROBE_COMMAND.to_string());
    Ok(args)
}

fn floor_char_boundary(s: &str, mut index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    while index > 0 && !s.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn truncate_utf8_string(input: &str, max_bytes: usize) -> (String, bool) {
    if input.len() <= max_bytes {
        return (input.to_string(), false);
    }
    let end = floor_char_boundary(input, max_bytes);
    (input[..end].to_string(), true)
}

fn decode_bounded_utf8(bytes: &[u8], overflowed: bool, max_bytes: usize) -> (String, bool) {
    let mut truncated = overflowed;
    let slice = if bytes.len() > max_bytes {
        truncated = true;
        &bytes[..max_bytes]
    } else {
        bytes
    };

    let safe_slice = match std::str::from_utf8(slice) {
        Ok(valid) => return (valid.to_string(), truncated),
        Err(err) => {
            if err.error_len().is_none() && truncated {
                &slice[..err.valid_up_to()]
            } else {
                slice
            }
        }
    };

    let decoded = String::from_utf8_lossy(safe_slice).into_owned();
    let (capped, extra_trunc) = truncate_utf8_string(&decoded, max_bytes);
    (capped, truncated || extra_trunc)
}

fn spawn_draining_capture(
    mut reader: Box<dyn Read + Send>,
    byte_limit: usize,
) -> std::sync::mpsc::Receiver<(Vec<u8>, bool)> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut captured = Vec::new();
        let mut overflowed = false;
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if captured.len() < byte_limit {
                        let remaining = byte_limit - captured.len();
                        let take = n.min(remaining);
                        captured.extend_from_slice(&buf[..take]);
                        if n > take {
                            overflowed = true;
                        }
                    } else {
                        overflowed = true;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = tx.send((captured, overflowed));
    });
    rx
}

struct CapturedProcessRun {
    exit_code: Option<i32>,
    success: bool,
    timed_out: bool,
    duration_ms: u64,
    stdout_bytes: Vec<u8>,
    stdout_overflowed: bool,
    stderr_bytes: Vec<u8>,
    stderr_overflowed: bool,
}

fn run_command_bounded_raw(
    mut command: std::process::Command,
    timeout: Duration,
    byte_limit: usize,
) -> Result<CapturedProcessRun, std::io::Error> {
    let started = Instant::now();
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    let stdout_rx = spawn_draining_capture(
        Box::new(
            child
                .stdout
                .take()
                .ok_or_else(|| std::io::Error::other("无法捕获子进程标准输出"))?,
        ),
        byte_limit,
    );
    let stderr_rx = spawn_draining_capture(
        Box::new(
            child
                .stderr
                .take()
                .ok_or_else(|| std::io::Error::other("无法捕获子进程标准错误"))?,
        ),
        byte_limit,
    );

    let wait_outcome = wait_for_exit(&mut child, timeout, Duration::from_millis(20));
    let (exit_code, success, timed_out) = match wait_outcome {
        Ok(Some(status)) => (status.code(), status.success(), false),
        Ok(None) => {
            if kill_owned_tree_and_wait(&mut child, Duration::from_secs(5)).is_err() {
                let _ = kill_and_wait(&mut child);
            }
            (None, false, true)
        }
        Err(err) => {
            let _ = kill_and_wait(&mut child);
            return Err(err);
        }
    };

    let drain_wait = Duration::from_secs(2);
    let (stdout_bytes, stdout_overflowed) = stdout_rx
        .recv_timeout(drain_wait)
        .unwrap_or_else(|_| (Vec::new(), false));
    let (stderr_bytes, stderr_overflowed) = stderr_rx
        .recv_timeout(drain_wait)
        .unwrap_or_else(|_| (Vec::new(), false));

    Ok(CapturedProcessRun {
        exit_code,
        success,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
        stdout_bytes,
        stdout_overflowed,
        stderr_bytes,
        stderr_overflowed,
    })
}

/// Execute workspace setup/archive commands natively inside a validated WSL distribution
/// via `wsl.exe -d <distro> --cd <posix_cwd> -- sh -lc <cmd>`.
/// Strictly fail-closed: NEVER falls back to the Windows host shell.
pub fn run_wsl_setup_commands_sync(
    distro: &str,
    posix_cwd: &str,
    commands: &[String],
    timeout_secs: u64,
    output_limit_bytes: usize,
) -> Result<Vec<WslCommandStepOutput>, String> {
    let valid_distro = validate_wsl_distro_name(distro)?;
    let valid_cwd = validate_posix_cwd(posix_cwd)?;
    if timeout_secs == 0 {
        return Err("WSL 命令超时时间必须大于 0 秒".to_string());
    }
    if commands.is_empty() {
        return Ok(Vec::new());
    }

    let mut prepared_args = Vec::with_capacity(commands.len());
    for cmd in commands {
        prepared_args.push((
            cmd.clone(),
            build_wsl_exec_args(valid_distro, valid_cwd, cmd)?,
        ));
    }

    #[cfg(not(windows))]
    {
        let _ = (prepared_args, output_limit_bytes);
        Err(format!(
            "安全拦截：当前操作系统不支持通过 wsl.exe 执行 WSL 发行版「{valid_distro}」命令，已拒绝回退到本机 Shell"
        ))
    }

    #[cfg(windows)]
    {
        let wsl_exe = resolve_wsl_executable();
        let wslenv = build_wslenv_value(std::env::var("WSLENV").ok().as_deref());
        let deadline = Instant::now() + Duration::from_secs(timeout_secs);
        let mut results = Vec::with_capacity(prepared_args.len());

        for (raw_cmd, args) in prepared_args {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                results.push(WslCommandStepOutput {
                    command: raw_cmd,
                    exit_code: None,
                    success: false,
                    timed_out: true,
                    duration_ms: 0,
                    stdout: String::new(),
                    stderr: "WSL 阶段总执行时长已达到上限，命令已中止。".to_string(),
                    truncated: false,
                });
                break;
            }

            let mut command = hidden_command(&wsl_exe);
            command
                .args(&args)
                .env("CI", "true")
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("DEBIAN_FRONTEND", "noninteractive")
                .env("GCM_INTERACTIVE", "never")
                .env("WSLENV", &wslenv);

            let run = run_command_bounded_raw(command, remaining, output_limit_bytes).map_err(
                |err| {
                    format!(
                        "安全拦截：无法通过 wsl.exe -d {valid_distro} 启动命令，已拒绝回退到本机 Shell：{err}"
                    )
                },
            )?;

            let (stdout, stdout_trunc) =
                decode_bounded_utf8(&run.stdout_bytes, run.stdout_overflowed, output_limit_bytes);
            let (stderr, stderr_trunc) =
                decode_bounded_utf8(&run.stderr_bytes, run.stderr_overflowed, output_limit_bytes);

            let step_failed = !run.success;
            let step_timed_out = run.timed_out;

            results.push(WslCommandStepOutput {
                command: raw_cmd,
                exit_code: run.exit_code,
                success: run.success,
                timed_out: run.timed_out,
                duration_ms: run.duration_ms,
                stdout,
                stderr,
                truncated: stdout_trunc || stderr_trunc,
            });

            if step_timed_out || step_failed {
                break;
            }
        }

        Ok(results)
    }
}

/// Execute a Git command natively inside a validated WSL distribution directly via argv:
/// `wsl.exe -d <distro> --cd <posix_cwd> -- git <git_args...>` (ZERO shell interpolation).
/// Strictly fail-closed: validates distro/cwd/args, requires the target WSL distro to be
/// installed, enforces `GIT_TERMINAL_PROMPT=0`, bounded timeout + tree kill, and UTF-8 safe cap.
#[allow(dead_code)]
pub fn run_wsl_git_sync(
    distro: &str,
    posix_cwd: &str,
    git_args: &[&str],
    timeout_secs: u64,
    output_limit_bytes: usize,
) -> Result<WslCommandStepOutput, String> {
    let valid_distro = validate_wsl_distro_name(distro)?;
    let valid_cwd = validate_posix_cwd(posix_cwd)?;
    let _validated_args = build_wsl_git_args(valid_distro, valid_cwd, git_args)?;
    if timeout_secs == 0 {
        return Err("WSL Git 命令超时时间必须大于 0 秒".to_string());
    }

    #[cfg(not(windows))]
    {
        let _ = output_limit_bytes;
        Err(format!(
            "安全拦截：当前操作系统不支持通过 wsl.exe 执行 WSL 发行版「{valid_distro}」Git 命令，已拒绝回退到本机 Git"
        ))
    }

    #[cfg(windows)]
    {
        let (wsl_available, distros) = discover_wsl_distros_sync();
        if !wsl_available {
            return Err(format!(
                "安全拦截：未检测到可用的 WSL 环境，无法在「wsl:{valid_distro}」执行 Git 命令（已拒绝回退到本机 Git）"
            ));
        }
        let Some(canonical_distro) = distros
            .iter()
            .find(|candidate| candidate.eq_ignore_ascii_case(valid_distro))
            .cloned()
        else {
            return Err(format!(
                "安全拦截：未发现已安装的 WSL 发行版「{valid_distro}」，已拒绝回退到本机 Git"
            ));
        };

        let args = build_wsl_git_args(&canonical_distro, valid_cwd, git_args)?;
        let wsl_exe = resolve_wsl_executable();
        let wslenv = build_wslenv_value(std::env::var("WSLENV").ok().as_deref());
        let mut command = hidden_command(&wsl_exe);
        command
            .args(&args)
            .env("CI", "true")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("DEBIAN_FRONTEND", "noninteractive")
            .env("GCM_INTERACTIVE", "never")
            .env("WSLENV", &wslenv);

        let run = run_command_bounded_raw(
            command,
            Duration::from_secs(timeout_secs),
            output_limit_bytes,
        )
        .map_err(|err| {
            format!(
                "安全拦截：无法通过 wsl.exe -d {canonical_distro} 启动 Git 命令，已拒绝回退到本机 Git：{err}"
            )
        })?;

        let (stdout, stdout_trunc) =
            decode_bounded_utf8(&run.stdout_bytes, run.stdout_overflowed, output_limit_bytes);
        let (stderr, stderr_trunc) =
            decode_bounded_utf8(&run.stderr_bytes, run.stderr_overflowed, output_limit_bytes);

        Ok(WslCommandStepOutput {
            command: format!("git {}", git_args.join(" ")),
            exit_code: run.exit_code,
            success: run.success,
            timed_out: run.timed_out,
            duration_ms: run.duration_ms,
            stdout,
            stderr,
            truncated: stdout_trunc || stderr_trunc,
        })
    }
}

fn discover_wsl_distros_sync() -> (bool, Vec<String>) {
    #[cfg(not(windows))]
    {
        (false, Vec::new())
    }

    #[cfg(windows)]
    {
        let wsl_exe = resolve_wsl_executable();
        let mut command = hidden_command(wsl_exe);
        command.args(["-l", "-q"]);
        match run_command_bounded_raw(command, WSL_LIST_TIMEOUT, WSL_LIST_OUTPUT_LIMIT) {
            Ok(run) if run.success && !run.timed_out => {
                (true, parse_wsl_list_output(&run.stdout_bytes))
            }
            _ => (false, Vec::new()),
        }
    }
}

fn load_store_unlocked(app_data_dir: &Path) -> Result<ExecutionHostsStore, String> {
    let path = store_path(app_data_dir);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ExecutionHostsStore::default());
        }
        Err(err) => return Err(format!("无法读取执行主机配置文件元数据：{err}")),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err("安全拦截：执行主机配置文件必须为常规文件，禁止符号链接".to_string());
    }
    let raw = fs::read_to_string(&path).map_err(|err| format!("读取执行主机配置失败：{err}"))?;
    let store = serde_json::from_str::<ExecutionHostsStore>(&raw)
        .map_err(|err| format!("解析执行主机配置 JSON 失败：{err}"))?;
    Ok(store)
}

fn save_store_atomic_unlocked(
    app_data_dir: &Path,
    store: &ExecutionHostsStore,
) -> Result<(), String> {
    let path = store_path(app_data_dir);
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if meta.file_type().is_symlink() {
            return Err("安全拦截：执行主机配置文件为符号链接，已拒绝覆盖写入".to_string());
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("无法创建执行主机配置目录：{err}"))?;
    }
    let content =
        serde_json::to_vec_pretty(store).map_err(|err| format!("序列化执行主机配置失败：{err}"))?;
    let tmp_name = format!(
        ".{EXECUTION_HOSTS_FILENAME}.{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    );
    let tmp_path = app_data_dir.join(tmp_name);

    let write_res: Result<(), std::io::Error> = (|| {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp_path)?
        };
        #[cfg(not(unix))]
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))?;
        }

        file.write_all(&content)?;
        let _ = file.sync_all();
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入执行主机临时配置文件失败：{err}"));
    }

    if let Err(err) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子保存执行主机配置文件失败：{err}"));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }

    Ok(())
}

fn build_snapshot(
    wsl_available: bool,
    wsl_distros: Vec<String>,
    ssh_hosts: Vec<SshHostProfile>,
) -> ExecutionHostsSnapshot {
    let mut hosts = Vec::with_capacity(1 + wsl_distros.len() + ssh_hosts.len());
    hosts.push(ExecutionHostDescriptor {
        id: "local".to_string(),
        kind: "local".to_string(),
        label: "Local".to_string(),
        available: true,
        enabled: true,
        target: None,
        port: None,
        identity_file: None,
        remote_workspace_root: None,
    });
    for distro in &wsl_distros {
        hosts.push(ExecutionHostDescriptor {
            id: format!("wsl:{distro}"),
            kind: "wsl".to_string(),
            label: format!("WSL ({distro})"),
            available: true,
            enabled: true,
            target: Some(distro.clone()),
            port: None,
            identity_file: None,
            remote_workspace_root: None,
        });
    }
    for profile in &ssh_hosts {
        hosts.push(ExecutionHostDescriptor {
            id: format!("ssh:{}", profile.id),
            kind: "ssh".to_string(),
            label: profile.label.clone(),
            available: profile.enabled,
            enabled: profile.enabled,
            target: Some(profile.ssh_target.clone()),
            port: Some(profile.port),
            identity_file: profile.identity_file.clone(),
            remote_workspace_root: profile.remote_workspace_root.clone(),
        });
    }

    ExecutionHostsSnapshot {
        local_host_id: "local".to_string(),
        wsl_available,
        wsl_distros,
        ssh_hosts,
        hosts,
        updated_at: now_millis(),
    }
}

pub(crate) fn list_execution_hosts_in_root(
    app_data_dir: &Path,
) -> Result<ExecutionHostsSnapshot, String> {
    let ssh_hosts = {
        let _guard = EXECUTION_HOSTS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_store_unlocked(app_data_dir)?.ssh_hosts
    };
    let (wsl_available, wsl_distros) = discover_wsl_distros_sync();
    Ok(build_snapshot(wsl_available, wsl_distros, ssh_hosts))
}

pub(crate) fn upsert_ssh_host_in_root(
    app_data_dir: &Path,
    input: SshHostUpsertInput,
) -> Result<ExecutionHostsSnapshot, String> {
    let label = validate_ssh_label(&input.label)?;
    let ssh_target = validate_ssh_target(&input.ssh_target)?;
    let port = validate_ssh_port(input.port.unwrap_or(DEFAULT_SSH_PORT))?;
    let identity_file = validate_identity_file(input.identity_file.as_deref())?;
    let remote_workspace_root =
        validate_remote_workspace_root(input.remote_workspace_root.as_deref())?;
    let enabled = input.enabled.unwrap_or(true);
    let explicit_id = match input.id {
        Some(raw_id) => Some(validate_ssh_host_id(&raw_id)?),
        None => None,
    };

    let ssh_hosts = {
        let _guard = EXECUTION_HOSTS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut store = load_store_unlocked(app_data_dir)?;
        let now = now_millis();

        let id = match explicit_id {
            Some(valid_id) => valid_id,
            None => {
                let existing_ids: Vec<String> =
                    store.ssh_hosts.iter().map(|h| h.id.clone()).collect();
                derive_ssh_host_id(&label, &ssh_target, &existing_ids)
            }
        };

        if let Some(existing) = store.ssh_hosts.iter_mut().find(|item| item.id == id) {
            existing.label = label;
            existing.ssh_target = ssh_target;
            existing.port = port;
            existing.identity_file = identity_file;
            existing.remote_workspace_root = remote_workspace_root;
            existing.enabled = enabled;
            existing.updated_at = now;
        } else {
            store.ssh_hosts.push(SshHostProfile {
                id,
                label,
                ssh_target,
                port,
                identity_file,
                remote_workspace_root,
                enabled,
                created_at: now,
                updated_at: now,
            });
        }

        store.version = EXECUTION_HOSTS_STORE_VERSION;
        save_store_atomic_unlocked(app_data_dir, &store)?;
        store.ssh_hosts
    };

    let (wsl_available, wsl_distros) = discover_wsl_distros_sync();
    Ok(build_snapshot(wsl_available, wsl_distros, ssh_hosts))
}

fn extract_ssh_profile_id_for_delete(raw_host_id: &str) -> Result<String, String> {
    let trimmed = raw_host_id.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err("无效的 SSH 主机标识".to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("ssh:") {
        return validate_ssh_host_id(rest);
    }
    if trimmed.contains(':') {
        return Err("仅支持删除已保存的 SSH 远程执行主机".to_string());
    }
    validate_ssh_host_id(trimmed)
}

pub(crate) fn delete_ssh_host_in_root(
    app_data_dir: &Path,
    host_id: &str,
) -> Result<ExecutionHostsSnapshot, String> {
    let profile_id = extract_ssh_profile_id_for_delete(host_id)?;

    let ssh_hosts = {
        let _guard = EXECUTION_HOSTS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut store = load_store_unlocked(app_data_dir)?;
        let before = store.ssh_hosts.len();
        store.ssh_hosts.retain(|item| item.id != profile_id);
        if store.ssh_hosts.len() == before {
            return Err(format!("未找到已配置的 SSH 执行主机：{profile_id}"));
        }
        store.version = EXECUTION_HOSTS_STORE_VERSION;
        save_store_atomic_unlocked(app_data_dir, &store)?;
        store.ssh_hosts
    };

    let (wsl_available, wsl_distros) = discover_wsl_distros_sync();
    Ok(build_snapshot(wsl_available, wsl_distros, ssh_hosts))
}

fn parse_probe_stdout(stdout: &str) -> (Option<String>, Option<String>) {
    let mut git_version = None;
    let mut remote_pwd = None;
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if git_version.is_none() && trimmed.to_ascii_lowercase().starts_with("git version") {
            git_version = Some(trimmed.to_string());
            continue;
        }
        if git_version.is_some() && trimmed.starts_with('/') {
            remote_pwd = Some(trimmed.to_string());
        }
    }
    (git_version, remote_pwd)
}

fn summarize_probe_error(run: &CapturedProcessRun, fallback_label: &str) -> String {
    if run.timed_out {
        return format!("{fallback_label}探测超时");
    }
    let (stderr_str, _) = decode_bounded_utf8(
        &run.stderr_bytes,
        run.stderr_overflowed,
        PROBE_OUTPUT_LIMIT_BYTES,
    );
    let trimmed_err = stderr_str.trim();
    if !trimmed_err.is_empty() {
        let first_line = trimmed_err.lines().next().unwrap_or(trimmed_err).trim();
        let (capped, _) = truncate_utf8_string(first_line, 240);
        return capped;
    }
    match run.exit_code {
        Some(code) => format!("{fallback_label}退出码 {code}"),
        None => format!("{fallback_label}探测失败"),
    }
}

fn probe_local_host_sync() -> ExecutionHostProbeResult {
    let started = Instant::now();
    let mut command = hidden_command("git");
    command
        .arg("--version")
        .env("CI", "true")
        .env("GIT_TERMINAL_PROMPT", "0");

    let local_pwd = std::env::current_dir()
        .ok()
        .map(|p| crate::native::process::host_path(&p));

    match run_command_bounded_raw(command, LOCAL_PROBE_TIMEOUT, PROBE_OUTPUT_LIMIT_BYTES) {
        Ok(run) => {
            let (stdout, _) = decode_bounded_utf8(
                &run.stdout_bytes,
                run.stdout_overflowed,
                PROBE_OUTPUT_LIMIT_BYTES,
            );
            let git_version = stdout
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(str::to_string);
            let error = if run.success && !run.timed_out {
                None
            } else {
                Some(summarize_probe_error(&run, "本机 Git "))
            };
            ExecutionHostProbeResult {
                host_id: "local".to_string(),
                kind: "local".to_string(),
                reachable: run.success && !run.timed_out,
                latency_ms: run.duration_ms,
                git_version,
                remote_pwd: local_pwd,
                checked_at: now_millis(),
                error,
            }
        }
        Err(err) => ExecutionHostProbeResult {
            host_id: "local".to_string(),
            kind: "local".to_string(),
            reachable: false,
            latency_ms: started.elapsed().as_millis() as u64,
            git_version: None,
            remote_pwd: local_pwd,
            checked_at: now_millis(),
            error: Some(format!("无法调用本机 git：{err}")),
        },
    }
}

fn probe_wsl_host_sync(requested_distro: &str) -> Result<ExecutionHostProbeResult, String> {
    let valid_distro = validate_wsl_distro_name(requested_distro)?;

    #[cfg(not(windows))]
    {
        Err(format!(
            "安全拦截：当前操作系统不支持 WSL 执行主机「wsl:{valid_distro}」，已拒绝回退到本机"
        ))
    }

    #[cfg(windows)]
    {
        let (wsl_available, distros) = discover_wsl_distros_sync();
        if !wsl_available {
            return Err(format!(
                "安全拦截：未检测到可用的 WSL 环境，无法探测「wsl:{valid_distro}」（已拒绝回退到本机）"
            ));
        }
        let Some(canonical_distro) = distros
            .iter()
            .find(|candidate| candidate.eq_ignore_ascii_case(valid_distro))
            .cloned()
        else {
            return Err(format!(
                "安全拦截：未发现已安装的 WSL 发行版「{valid_distro}」，已拒绝回退到本机探测"
            ));
        };

        let started = Instant::now();
        let wsl_exe = resolve_wsl_executable();
        let wslenv = build_wslenv_value(std::env::var("WSLENV").ok().as_deref());
        let mut command = hidden_command(wsl_exe);
        command
            .args([
                "-d",
                &canonical_distro,
                "--",
                "sh",
                "-lc",
                REMOTE_PROBE_COMMAND,
            ])
            .env("CI", "true")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("DEBIAN_FRONTEND", "noninteractive")
            .env("GCM_INTERACTIVE", "never")
            .env("WSLENV", &wslenv);

        let host_id = format!("wsl:{canonical_distro}");
        match run_command_bounded_raw(command, WSL_PROBE_TIMEOUT, PROBE_OUTPUT_LIMIT_BYTES) {
            Ok(run) => {
                let (stdout, _) = decode_bounded_utf8(
                    &run.stdout_bytes,
                    run.stdout_overflowed,
                    PROBE_OUTPUT_LIMIT_BYTES,
                );
                let (git_version, remote_pwd) = parse_probe_stdout(&stdout);
                let reachable = run.success && !run.timed_out;
                let error = if reachable {
                    None
                } else {
                    Some(summarize_probe_error(&run, "WSL "))
                };
                Ok(ExecutionHostProbeResult {
                    host_id,
                    kind: "wsl".to_string(),
                    reachable,
                    latency_ms: run.duration_ms,
                    git_version,
                    remote_pwd,
                    checked_at: now_millis(),
                    error,
                })
            }
            Err(err) => Ok(ExecutionHostProbeResult {
                host_id,
                kind: "wsl".to_string(),
                reachable: false,
                latency_ms: started.elapsed().as_millis() as u64,
                git_version: None,
                remote_pwd: None,
                checked_at: now_millis(),
                error: Some(format!("无法启动 wsl.exe 探测：{err}")),
            }),
        }
    }
}

fn probe_ssh_profile_sync(profile: &SshHostProfile) -> Result<ExecutionHostProbeResult, String> {
    if !profile.enabled {
        return Err(format!(
            "安全拦截：SSH 执行主机「ssh:{}」已停用，已拒绝探测",
            profile.id
        ));
    }
    let args = build_ssh_probe_args(profile)?;
    let host_id = format!("ssh:{}", profile.id);
    let started = Instant::now();

    let mut command = hidden_command("ssh");
    command
        .args(&args)
        .env("CI", "true")
        .env("GIT_TERMINAL_PROMPT", "0");

    match run_command_bounded_raw(command, SSH_PROBE_PROCESS_TIMEOUT, PROBE_OUTPUT_LIMIT_BYTES) {
        Ok(run) => {
            let (stdout, _) = decode_bounded_utf8(
                &run.stdout_bytes,
                run.stdout_overflowed,
                PROBE_OUTPUT_LIMIT_BYTES,
            );
            let (git_version, remote_pwd) = parse_probe_stdout(&stdout);
            let reachable = run.success && !run.timed_out;
            let error = if reachable {
                None
            } else {
                Some(summarize_probe_error(&run, "SSH "))
            };
            Ok(ExecutionHostProbeResult {
                host_id,
                kind: "ssh".to_string(),
                reachable,
                latency_ms: run.duration_ms,
                git_version,
                remote_pwd,
                checked_at: now_millis(),
                error,
            })
        }
        Err(err) => Ok(ExecutionHostProbeResult {
            host_id,
            kind: "ssh".to_string(),
            reachable: false,
            latency_ms: started.elapsed().as_millis() as u64,
            git_version: None,
            remote_pwd: None,
            checked_at: now_millis(),
            error: Some(format!("无法启动 ssh 客户端进行探测：{err}")),
        }),
    }
}

pub(crate) fn probe_execution_host_in_root(
    app_data_dir: &Path,
    raw_host_id: &str,
) -> Result<ExecutionHostProbeResult, String> {
    if raw_host_id.chars().any(char::is_control) {
        return Err("安全拦截：执行主机标识包含非法控制字符，已拒绝探测".to_string());
    }
    let host_id = raw_host_id.trim();
    if host_id.is_empty() {
        return Err("安全拦截：执行主机标识不能为空".to_string());
    }
    if host_id == "local" {
        return Ok(probe_local_host_sync());
    }
    if let Some(distro) = host_id.strip_prefix("wsl:") {
        return probe_wsl_host_sync(distro);
    }
    if let Some(profile_id_raw) = host_id.strip_prefix("ssh:") {
        let profile_id = validate_ssh_host_id(profile_id_raw)?;
        let profile = {
            let _guard = EXECUTION_HOSTS_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let store = load_store_unlocked(app_data_dir)?;
            store
                .ssh_hosts
                .into_iter()
                .find(|item| item.id == profile_id)
        };
        let Some(profile) = profile else {
            return Err(format!(
                "安全拦截：未找到已配置的 SSH 执行主机「ssh:{profile_id}」，已拒绝探测"
            ));
        };
        return probe_ssh_profile_sync(&profile);
    }

    Err(format!(
        "安全拦截：未知或不支持的执行主机「{host_id}」，已拒绝回退到本机执行"
    ))
}

fn app_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|err| format!("无法获取应用数据目录：{err}"))
}

#[tauri::command]
pub async fn butler_execution_hosts_list(
    app: tauri::AppHandle,
) -> Result<ExecutionHostsSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || list_execution_hosts_in_root(&base_dir))
        .await
        .map_err(|err| format!("读取执行主机列表任务失败：{err}"))?
}

#[tauri::command]
pub async fn butler_execution_host_ssh_upsert(
    app: tauri::AppHandle,
    input: SshHostUpsertInput,
) -> Result<ExecutionHostsSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || upsert_ssh_host_in_root(&base_dir, input))
        .await
        .map_err(|err| format!("保存 SSH 执行主机任务失败：{err}"))?
}

#[tauri::command]
pub async fn butler_execution_host_ssh_delete(
    app: tauri::AppHandle,
    host_id: String,
) -> Result<ExecutionHostsSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || delete_ssh_host_in_root(&base_dir, &host_id))
        .await
        .map_err(|err| format!("删除 SSH 执行主机任务失败：{err}"))?
}

#[tauri::command]
pub async fn butler_execution_host_probe(
    app: tauri::AppHandle,
    host_id: String,
) -> Result<ExecutionHostProbeResult, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || probe_execution_host_in_root(&base_dir, &host_id))
        .await
        .map_err(|err| format!("探测执行主机任务失败：{err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn encode_utf16_le(text: &str, with_bom: bool) -> Vec<u8> {
        let mut out = Vec::new();
        if with_bom {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
        for unit in text.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out
    }

    #[test]
    fn parses_wsl_list_output_utf16le_with_and_without_bom_and_utf8() {
        let utf16_no_bom =
            encode_utf16_le("Ubuntu-24.04\r\nDebian\r\ndocker-desktop\r\n\r\n", false);
        assert_eq!(
            parse_wsl_list_output(&utf16_no_bom),
            vec!["Ubuntu-24.04", "Debian", "docker-desktop"]
        );

        let utf16_bom = encode_utf16_le("Ubuntu-24.04\r\nubuntu-24.04\r\nArch_Linux\r\n", true);
        assert_eq!(
            parse_wsl_list_output(&utf16_bom),
            vec!["Ubuntu-24.04", "Arch_Linux"]
        );

        let utf8_plain = b"Ubuntu-22.04\nFedora-41\n\n";
        assert_eq!(
            parse_wsl_list_output(utf8_plain),
            vec!["Ubuntu-22.04", "Fedora-41"]
        );

        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice(b"Debian\r\nKali\r\n");
        assert_eq!(parse_wsl_list_output(&utf8_bom), vec!["Debian", "Kali"]);

        // Error/prose lines containing spaces or invalid chars are filtered out safely.
        let prose_utf16 = encode_utf16_le(
            "Windows Subsystem for Linux has no installed distributions.\r\n",
            false,
        );
        assert!(parse_wsl_list_output(&prose_utf16).is_empty());
        assert!(parse_wsl_list_output(&[]).is_empty());
    }

    #[test]
    fn translates_wsl_unc_paths_to_posix_and_rejects_traversal_and_control_chars() {
        assert_eq!(
            wsl_unc_to_posix_path(r"\\wsl$\Ubuntu-24.04\home\dev\app"),
            Some(("Ubuntu-24.04".to_string(), "/home/dev/app".to_string()))
        );
        assert_eq!(
            wsl_unc_to_posix_path(r"\\wsl.localhost\Debian\srv\repo\"),
            Some(("Debian".to_string(), "/srv/repo".to_string()))
        );
        assert_eq!(
            wsl_unc_to_posix_path(r"\\?\UNC\wsl.localhost\Ubuntu-24.04\home\dev\app"),
            Some(("Ubuntu-24.04".to_string(), "/home/dev/app".to_string()))
        );
        assert_eq!(
            wsl_unc_to_posix_path(r"\\?\UNC\wsl$\Ubuntu\"),
            Some(("Ubuntu".to_string(), "/".to_string()))
        );
        assert_eq!(
            wsl_unc_to_posix_path(r"\\.\unc\WSL.LOCALHOST\Arch\opt\work"),
            Some(("Arch".to_string(), "/opt/work".to_string()))
        );
        assert_eq!(
            wsl_unc_to_posix_path("//?/UNC/wsl.localhost/Fedora/src/lib"),
            Some(("Fedora".to_string(), "/src/lib".to_string()))
        );

        // Traversal rejection
        assert_eq!(
            wsl_unc_to_posix_path(r"\\wsl$\Ubuntu-24.04\home\dev\..\etc\passwd"),
            None
        );
        assert_eq!(wsl_unc_to_posix_path(r"\\wsl.localhost\Debian\.."), None);
        assert_eq!(
            wsl_unc_to_posix_path(r"\\?\UNC\wsl.localhost\Ubuntu\a\b\..\c"),
            None
        );

        // Control chars, invalid distro names, and non-WSL paths
        assert_eq!(wsl_unc_to_posix_path("\\wsl$\\Ubuntu\\home\nwhoami"), None);
        assert_eq!(wsl_unc_to_posix_path("\\wsl$\\Ubuntu\\home\0bad"), None);
        assert_eq!(wsl_unc_to_posix_path(r"\\wsl$\-evil\home"), None);
        assert_eq!(wsl_unc_to_posix_path(r"D:\Repos\rocketchatx"), None);
        assert_eq!(
            wsl_unc_to_posix_path(r"\\?\UNC\fileserver\share\repo"),
            None
        );
    }

    #[test]
    fn rejects_ssh_option_injection_metachars_traversal_and_invalid_ports_or_ids() {
        // Option injection in ssh_target
        assert!(validate_ssh_target("-oProxyCommand=calc.exe").is_err());
        assert!(validate_ssh_target("--option").is_err());
        assert!(validate_ssh_target("alice@-oProxyCommand=id").is_err());
        assert!(validate_ssh_target("-alice@example.com").is_err());

        // Whitespace, control chars, shell metachars in ssh_target
        assert!(validate_ssh_target("user@host;rm -rf /").is_err());
        assert!(validate_ssh_target("user@host && id").is_err());
        assert!(validate_ssh_target("user@host|cat").is_err());
        assert!(validate_ssh_target("user@$(whoami)").is_err());
        assert!(validate_ssh_target("user@`id`").is_err());
        assert!(validate_ssh_target("user@host\nid").is_err());
        assert!(validate_ssh_target("user@host'quote").is_err());
        assert!(validate_ssh_target("user@host\"quote").is_err());
        assert!(validate_ssh_target("user@host extra").is_err());

        // Valid ssh_target formats
        assert_eq!(
            validate_ssh_target("dev@10.0.0.12").unwrap(),
            "dev@10.0.0.12"
        );
        assert_eq!(validate_ssh_target("prod-bastion").unwrap(), "prod-bastion");
        assert_eq!(
            validate_ssh_target("deploy@[2001:db8::1]").unwrap(),
            "deploy@[2001:db8::1]"
        );

        // Identity file validation
        assert!(validate_identity_file(Some("-oProxyCommand=id")).is_err());
        assert!(validate_identity_file(Some("~/.ssh/../etc/passwd")).is_err());
        assert!(validate_identity_file(Some(r"C:\Users\dev\..\secret.key")).is_err());
        assert!(validate_identity_file(Some("/tmp/key with space")).is_err());
        assert!(validate_identity_file(Some("/tmp/key;whoami")).is_err());
        assert!(validate_identity_file(Some("/tmp/key`id`")).is_err());
        assert!(validate_identity_file(Some("/tmp/key\nnext")).is_err());
        assert_eq!(
            validate_identity_file(Some(r"C:\Users\dev\.ssh\id_ed25519")).unwrap(),
            Some(r"C:\Users\dev\.ssh\id_ed25519".to_string())
        );
        assert_eq!(
            validate_identity_file(Some("~/.ssh/id_ed25519")).unwrap(),
            Some("~/.ssh/id_ed25519".to_string())
        );
        assert_eq!(validate_identity_file(Some("   ")).unwrap(), None);

        // ID validation: [a-z0-9_-]{1,48}
        assert!(validate_ssh_host_id("prod_box-01").is_ok());
        assert!(validate_ssh_host_id("").is_err());
        assert!(validate_ssh_host_id("ProdBox").is_err());
        assert!(validate_ssh_host_id("a b").is_err());
        assert!(validate_ssh_host_id("a/b").is_err());
        assert!(validate_ssh_host_id(&"a".repeat(49)).is_err());

        // Port validation: 1..=65535
        assert!(validate_ssh_port(0).is_err());
        assert_eq!(validate_ssh_port(22).unwrap(), 22);
        assert_eq!(validate_ssh_port(65535).unwrap(), 65535);
    }

    #[test]
    fn builds_safe_ssh_probe_args_with_double_dash_and_rejects_tampered_profiles() {
        let profile = SshHostProfile {
            id: "prod-1".to_string(),
            label: "Prod Box".to_string(),
            ssh_target: "deploy@10.20.30.40".to_string(),
            port: 2222,
            identity_file: Some("~/.ssh/id_ed25519".to_string()),
            remote_workspace_root: Some("/srv/repos".to_string()),
            enabled: true,
            created_at: 1,
            updated_at: 1,
        };
        let args = build_ssh_probe_args(&profile).unwrap();
        assert_eq!(
            args,
            vec![
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=8",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-p",
                "2222",
                "-i",
                "~/.ssh/id_ed25519",
                "--",
                "deploy@10.20.30.40",
                "git --version && pwd",
            ]
        );

        let mut tampered = profile.clone();
        tampered.ssh_target = "-oProxyCommand=evil".to_string();
        assert!(build_ssh_probe_args(&tampered).is_err());
    }

    #[test]
    fn persists_ssh_hosts_atomically_and_supports_upsert_update_and_delete() {
        let app_dir = TempDirGuard::new("rcx-exec-host-store");

        let saved = upsert_ssh_host_in_root(
            app_dir.path(),
            SshHostUpsertInput {
                id: Some("build-box".to_string()),
                label: "Build Server".to_string(),
                ssh_target: "ci@10.1.2.3".to_string(),
                port: Some(2200),
                identity_file: Some("~/.ssh/build_ed25519".to_string()),
                remote_workspace_root: Some("/srv/builds".to_string()),
                enabled: Some(true),
            },
        )
        .unwrap();

        assert_eq!(saved.ssh_hosts.len(), 1);
        assert_eq!(saved.ssh_hosts[0].id, "build-box");
        assert_eq!(saved.ssh_hosts[0].port, 2200);
        assert!(store_path(app_dir.path()).is_file());

        // Verify no leftover temp files remain after atomic rename.
        let temp_files: Vec<_> = fs::read_dir(app_dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(temp_files.is_empty());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(store_path(app_dir.path()))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Update existing record preserves created_at and updates fields cleanly.
        let created_at = saved.ssh_hosts[0].created_at;
        let updated = upsert_ssh_host_in_root(
            app_dir.path(),
            SshHostUpsertInput {
                id: Some("build-box".to_string()),
                label: "Build Server (Disabled)".to_string(),
                ssh_target: "ci@10.1.2.4".to_string(),
                port: None,
                identity_file: None,
                remote_workspace_root: None,
                enabled: Some(false),
            },
        )
        .unwrap();
        assert_eq!(updated.ssh_hosts.len(), 1);
        assert_eq!(updated.ssh_hosts[0].created_at, created_at);
        assert_eq!(updated.ssh_hosts[0].port, 22);
        assert!(!updated.ssh_hosts[0].enabled);

        // Disabled SSH host MUST fail-closed on probe!
        let disabled_err =
            probe_execution_host_in_root(app_dir.path(), "ssh:build-box").unwrap_err();
        assert!(disabled_err.contains("已停用"));

        // Delete accepts both "ssh:<id>" and "<id>" forms.
        let after_delete = delete_ssh_host_in_root(app_dir.path(), "ssh:build-box").unwrap();
        assert!(after_delete.ssh_hosts.is_empty());
        assert!(delete_ssh_host_in_root(app_dir.path(), "build-box").is_err());
    }

    #[test]
    fn fail_closed_refuses_unknown_or_malformed_execution_host_probes() {
        let app_dir = TempDirGuard::new("rcx-exec-host-probe");

        assert!(probe_execution_host_in_root(app_dir.path(), "").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "docker:ubuntu").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "ssh:nonexistent").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "ssh:-oProxyCommand=id").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "wsl:../escape").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "wsl:-bad").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "local\nwhoami").is_err());
        assert!(probe_execution_host_in_root(app_dir.path(), "wsl:NoSuchDistro_9f8e7d6c").is_err());
    }

    #[test]
    fn validates_wsl_exec_args_and_wslenv_forwarding() {
        let args = build_wsl_exec_args("Ubuntu-24.04", "/home/dev/repo", "npm ci").unwrap();
        assert_eq!(
            args,
            vec![
                "-d",
                "Ubuntu-24.04",
                "--cd",
                "/home/dev/repo",
                "--",
                "sh",
                "-lc",
                "npm ci"
            ]
        );
        assert!(build_wsl_exec_args("-evil", "/home/dev", "echo hi").is_err());
        assert!(build_wsl_exec_args("Ubuntu", "relative/path", "echo hi").is_err());
        assert!(build_wsl_exec_args("Ubuntu", "/home/../etc", "echo hi").is_err());
        assert!(build_wsl_exec_args("Ubuntu", "/home/dev", "echo \0bad").is_err());

        let wslenv = build_wslenv_value(Some("USERPROFILE/p:CI"));
        assert!(wslenv.contains("USERPROFILE/p"));
        assert!(wslenv.contains("CI"));
        assert!(wslenv.contains("GIT_TERMINAL_PROMPT"));
        assert!(wslenv.contains("DEBIAN_FRONTEND"));
        assert!(wslenv.contains("GCM_INTERACTIVE"));

        // Direct call to run_wsl_setup_commands_sync rejects invalid distro/cwd/nul fail-closed.
        assert!(
            run_wsl_setup_commands_sync("-evil", "/home/dev", &["echo hi".into()], 10, 4096)
                .is_err()
        );
        assert!(run_wsl_setup_commands_sync(
            "Ubuntu",
            "/home/../etc",
            &["echo hi".into()],
            10,
            4096
        )
        .is_err());
        assert!(
            run_wsl_setup_commands_sync("Ubuntu", "/home/dev", &["echo hi".into()], 0, 4096)
                .is_err()
        );
    }

    #[test]
    fn probes_local_host_and_parses_probe_stdout_ignoring_motd_banners() {
        let app_dir = TempDirGuard::new("rcx-exec-host-local");
        let local = probe_execution_host_in_root(app_dir.path(), "local").unwrap();
        assert_eq!(local.host_id, "local");
        assert_eq!(local.kind, "local");
        assert!(local.checked_at > 0);
        if local.reachable {
            assert!(local
                .git_version
                .as_deref()
                .is_some_and(|v| v.to_ascii_lowercase().starts_with("git version")));
            assert!(local.error.is_none());
        }

        let (git_ver, pwd) = parse_probe_stdout(
            "Welcome to Ubuntu 24.04 LTS\nLast login: Sun Nov 29\ngit version 2.43.0\n/home/deploy/repos\n",
        );
        assert_eq!(git_ver.as_deref(), Some("git version 2.43.0"));
        assert_eq!(pwd.as_deref(), Some("/home/deploy/repos"));
    }

    #[test]
    fn builds_wsl_pty_shell_command_and_rejects_local_or_malformed_paths() {
        assert_eq!(
            build_wsl_pty_shell_command(r"\\wsl$\Ubuntu-24.04\home\dev\app"),
            Some((
                "wsl.exe".to_string(),
                vec![
                    "-d".to_string(),
                    "Ubuntu-24.04".to_string(),
                    "--cd".to_string(),
                    "/home/dev/app".to_string(),
                ]
            ))
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\wsl.localhost\Debian\srv\repo\"),
            Some((
                "wsl.exe".to_string(),
                vec![
                    "-d".to_string(),
                    "Debian".to_string(),
                    "--cd".to_string(),
                    "/srv/repo".to_string(),
                ]
            ))
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\?\UNC\wsl.localhost\Ubuntu-24.04\home\dev\app"),
            Some((
                "wsl.exe".to_string(),
                vec![
                    "-d".to_string(),
                    "Ubuntu-24.04".to_string(),
                    "--cd".to_string(),
                    "/home/dev/app".to_string(),
                ]
            ))
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\?\UNC\wsl$\Ubuntu\"),
            Some((
                "wsl.exe".to_string(),
                vec![
                    "-d".to_string(),
                    "Ubuntu".to_string(),
                    "--cd".to_string(),
                    "/".to_string(),
                ]
            ))
        );
        assert_eq!(
            build_wsl_pty_shell_command("//wsl.localhost/Fedora/src/lib"),
            Some((
                "wsl.exe".to_string(),
                vec![
                    "-d".to_string(),
                    "Fedora".to_string(),
                    "--cd".to_string(),
                    "/src/lib".to_string(),
                ]
            ))
        );

        // Traversal, control chars, and invalid distro names MUST fail-closed (None).
        assert_eq!(
            build_wsl_pty_shell_command(r"\\wsl$\Ubuntu-24.04\home\dev\..\etc"),
            None
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\wsl.localhost\Debian\.."),
            None
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\?\UNC\wsl.localhost\Ubuntu\a\b\..\c"),
            None
        );
        assert_eq!(build_wsl_pty_shell_command(r"\\wsl$\-evil\home"), None);
        assert_eq!(build_wsl_pty_shell_command(r"\\wsl$\Ubuntu;id\home"), None);
        assert_eq!(build_wsl_pty_shell_command(r"\\wsl$\"), None);
        assert_eq!(
            build_wsl_pty_shell_command("\\\\wsl$\\Ubuntu\\home\nwhoami"),
            None
        );
        assert_eq!(
            build_wsl_pty_shell_command("\\\\wsl$\\Ubuntu\\home\0bad"),
            None
        );

        // Local and non-WSL UNC paths MUST return None.
        assert_eq!(build_wsl_pty_shell_command(r"D:\Repos\rocketchatx"), None);
        assert_eq!(
            build_wsl_pty_shell_command(r"\\fileserver\share\repo"),
            None
        );
        assert_eq!(
            build_wsl_pty_shell_command(r"\\?\UNC\fileserver\share\repo"),
            None
        );
        assert_eq!(build_wsl_pty_shell_command("/home/dev/repo"), None);
        assert_eq!(build_wsl_pty_shell_command(""), None);

        // Malformed WSL UNC paths are still recognized as WSL mounts so callers fail-closed.
        assert!(is_wsl_unc_path(r"\\wsl$\-evil\home"));
        assert!(is_wsl_unc_path(r"\\wsl.localhost\Ubuntu\home\..\etc"));
        assert!(is_wsl_unc_path(r"\\?\UNC\wsl.localhost\Ubuntu\.."));
        assert!(is_wsl_unc_path("\0\\\\wsl$\\Ubuntu\\home"));
        assert!(is_wsl_unc_path("\\\\wsl$\0\\Ubuntu\\home"));
        assert!(is_wsl_unc_path("\\\\wsl$\n\\Ubuntu"));
        assert!(is_wsl_unc_path("\\\\wsl$ \\Ubuntu\\home"));
        assert!(is_wsl_unc_path("\\\\wsl.localhost\0\\Ubuntu\\home"));
        assert!(is_wsl_unc_path("\\\\?\\UNC\\wsl$\0\\Ubuntu"));
        assert!(is_wsl_unc_path(r"\\wsl.localhost.\Ubuntu\home"));
        assert!(!is_wsl_unc_path(r"D:\Repos\rocketchatx"));
        assert!(!is_wsl_unc_path(r"\\fileserver\share\repo"));
        assert!(!is_wsl_unc_path(r"\\wsl.localhost.example.com\share\repo"));
    }

    #[test]
    fn validates_wsl_git_args_and_fails_closed_on_invalid_or_missing_distro() {
        let args = build_wsl_git_args("Ubuntu-24.04", "/home/dev/repo", &["status", "--porcelain"])
            .unwrap();
        assert_eq!(
            args,
            vec![
                "-d",
                "Ubuntu-24.04",
                "--cd",
                "/home/dev/repo",
                "--",
                "git",
                "status",
                "--porcelain",
            ]
        );
        // Literal argv forwarding allows git format placeholders without shell interpolation.
        let log_args = build_wsl_git_args(
            "Ubuntu-24.04",
            "/home/dev/repo",
            &["log", "-n", "5", "--pretty=format:%h %s"],
        )
        .unwrap();
        assert_eq!(log_args[5], "git");
        assert_eq!(log_args[9], "--pretty=format:%h %s");

        // Reject invalid distro names
        assert!(build_wsl_git_args("-evil", "/home/dev/repo", &["status"]).is_err());
        assert!(build_wsl_git_args("Ubuntu;id", "/home/dev/repo", &["status"]).is_err());
        assert!(build_wsl_git_args("", "/home/dev/repo", &["status"]).is_err());

        // Reject invalid/traversal/control-char posix_cwd
        assert!(build_wsl_git_args("Ubuntu", "relative/path", &["status"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/../etc", &["status"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev\nwhoami", &["status"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev\0bad", &["status"]).is_err());

        // Reject empty args and control chars in git_args
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &[]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &[""]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &["status", "   "]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &["status\nwhoami"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &["status\0bad"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &["status\r"]).is_err());
        assert!(build_wsl_git_args("Ubuntu", "/home/dev", &["status\x1b"]).is_err());

        // Direct run_wsl_git_sync validation & fail-closed missing distro
        assert!(run_wsl_git_sync("-evil", "/home/dev", &["status"], 10, 4096).is_err());
        assert!(run_wsl_git_sync("Ubuntu", "/home/dev\nid", &["status"], 10, 4096).is_err());
        assert!(run_wsl_git_sync("Ubuntu", "/home/dev", &["status\nid"], 10, 4096).is_err());
        assert!(run_wsl_git_sync("Ubuntu", "/home/dev", &[], 10, 4096).is_err());
        assert!(run_wsl_git_sync("Ubuntu", "/home/dev", &[""], 10, 4096).is_err());
        assert!(run_wsl_git_sync("Ubuntu", "/home/dev", &["status"], 0, 4096).is_err());
        assert!(
            run_wsl_git_sync("NoSuchDistro_9f8e7d6c", "/home/dev", &["status"], 10, 4096).is_err()
        );
    }
}
