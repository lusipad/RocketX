use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::native::process::{
    hidden_command, host_path, kill_and_wait, kill_owned_tree_and_wait, wait_for_exit,
};

const TRUST_STORE_FILENAME: &str = "workspace_setup_trust.json";
const TRUST_STORE_VERSION: u32 = 1;
const TRUST_HASH_DOMAIN: &[u8] = b"rocketx-workspace-setup-v1\0";
const SETUP_RUN_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT_BYTES: usize = 32 * 1024;
const MAX_CONFIG_FILE_BYTES: usize = 512 * 1024;

const ROCKETX_CONFIG_REL: &str = ".rocketx/workspace.json";
const DEVCONTAINER_CONFIG_REL: &str = ".devcontainer/devcontainer.json";
const CURSOR_ENV_CONFIG_REL: &str = ".cursor/environment.json";

static TRUST_STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetupScriptEntry {
    pub phase: String,       // "setup" | "archive"
    pub source_kind: String, // "rocketx" | "devcontainer" | "cursor"
    pub source_path: String,
    pub field: String,
    pub label: Option<String>,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSetupInspection {
    pub workspace_root: String,
    pub workspace_kind: String, // "git_repo" | "git_worktree" | "plain_folder"
    pub repo_top_level: Option<String>,
    pub branch: Option<String>,
    pub head_sha: Option<String>,
    pub execution_host: String, // "local" | "wsl:<distro>"
    pub source_paths: Vec<String>,
    pub primary_source_path: Option<String>,
    pub setup_commands: Vec<SetupScriptEntry>,
    pub archive_commands: Vec<SetupScriptEntry>,
    pub shared_directories: Vec<String>,
    pub script_sha256: Option<String>,
    pub approved_sha256: Option<String>,
    pub trusted: bool,
    pub trust_stale: bool,
    pub trusted_at: Option<i64>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSetupStepResult {
    pub command: String,
    pub source_path: String,
    pub field: String,
    pub exit_code: Option<i32>,
    pub success: bool,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSetupRunResult {
    pub workspace_root: String,
    pub phase: String,
    pub script_sha256: String,
    pub success: bool,
    pub timed_out: bool,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub output: String,
    pub output_truncated: bool,
    pub steps: Vec<WorkspaceSetupStepResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSetupTrustRecord {
    workspace_path: String,
    script_sha256: String,
    trusted_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSetupTrustStore {
    version: u32,
    records: BTreeMap<String, WorkspaceSetupTrustRecord>,
}

impl Default for WorkspaceSetupTrustStore {
    fn default() -> Self {
        Self {
            version: TRUST_STORE_VERSION,
            records: BTreeMap::new(),
        }
    }
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn trust_store_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(TRUST_STORE_FILENAME)
}

fn canonical_workspace_key(canonical_ws: &Path) -> String {
    let display = host_path(canonical_ws);
    #[cfg(windows)]
    {
        display.replace('\\', "/").to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        display
    }
}

fn normalize_windows_unc_prefix(path: &str) -> String {
    let normalized = path.trim().replace('/', "\\");
    let lower = normalized.to_ascii_lowercase();
    for verbatim_unc in [r"\\?\unc\", r"\\.\unc\"] {
        if lower.starts_with(verbatim_unc) {
            return format!(r"\\{}", &normalized[verbatim_unc.len()..]);
        }
    }
    normalized
}

fn detect_execution_host_from_path(raw_path: &str) -> String {
    let normalized = normalize_windows_unc_prefix(raw_path);
    let lower = normalized.to_ascii_lowercase();
    for prefix in [r"\\wsl$\", r"\\wsl.localhost\"] {
        if lower.starts_with(prefix) {
            let rest = &normalized[prefix.len()..];
            let distro = rest.split('\\').next().unwrap_or("").trim();
            if !distro.is_empty()
                && distro != "."
                && distro != ".."
                && !distro.chars().any(|c| c.is_control() || c.is_whitespace())
            {
                return format!("wsl:{distro}");
            }
            return "wsl:invalid".to_string();
        }
    }
    "local".to_string()
}

fn resolve_execution_host_for_paths(
    raw_path: &str,
    canonical_path: &Path,
    display_path: &str,
) -> String {
    let canonical_host = detect_execution_host_from_path(display_path);
    if canonical_host != "local" {
        return canonical_host;
    }
    let canonical_raw = canonical_path.to_string_lossy();
    let canonical_raw_host = detect_execution_host_from_path(&canonical_raw);
    if canonical_raw_host != "local" {
        return canonical_raw_host;
    }
    detect_execution_host_from_path(raw_path)
}

fn resolve_workspace_dir(workspace_root: &str) -> Result<(PathBuf, String, String), String> {
    let trimmed = workspace_root.trim();
    if trimmed.is_empty() {
        return Err("工作区路径不能为空".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("工作区路径包含非法控制字符".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_dir() {
        return Err("工作区目录不存在或不是文件夹".to_string());
    }
    let canonical = path.canonicalize().unwrap_or(path);
    let display = host_path(&canonical);
    let execution_host = resolve_execution_host_for_paths(trimmed, &canonical, &display);
    Ok((canonical, display, execution_host))
}

fn run_git_probe(cwd: &Path, args: &[&str]) -> Result<String, std::io::Error> {
    let output = hidden_command("git")
        .current_dir(cwd)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        return Err(std::io::Error::other(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn resolve_git_path(base: &Path, raw: &str) -> PathBuf {
    let p = PathBuf::from(raw.trim());
    let joined = if p.is_absolute() { p } else { base.join(p) };
    joined.canonicalize().unwrap_or(joined)
}

fn fallback_classify_dot_git(canonical_ws: &Path) -> Option<(&'static str, String)> {
    let dot_git = canonical_ws.join(".git");
    if dot_git.is_dir() {
        return Some(("git_repo", host_path(canonical_ws)));
    }
    if dot_git.is_file() {
        if let Ok(content) = fs::read_to_string(&dot_git) {
            let trimmed = content.trim();
            if let Some(target) = trimmed.strip_prefix("gitdir:") {
                let target_lower = target.trim().replace('\\', "/").to_ascii_lowercase();
                if target_lower.contains("/worktrees/") {
                    return Some(("git_worktree", host_path(canonical_ws)));
                }
                return Some(("git_repo", host_path(canonical_ws)));
            }
        }
    }
    None
}

fn inspect_workspace_kind_sync(
    canonical_ws: &Path,
) -> (String, Option<String>, Option<String>, Option<String>) {
    match run_git_probe(canonical_ws, &["rev-parse", "--show-toplevel"]) {
        Ok(top_raw) if !top_raw.is_empty() => {
            let top_path = PathBuf::from(&top_raw);
            let canonical_top = top_path.canonicalize().unwrap_or(top_path);
            let git_dir_raw =
                run_git_probe(canonical_ws, &["rev-parse", "--git-dir"]).unwrap_or_default();
            let common_dir_raw =
                run_git_probe(canonical_ws, &["rev-parse", "--git-common-dir"]).unwrap_or_default();

            let is_worktree = if !git_dir_raw.is_empty() && !common_dir_raw.is_empty() {
                let resolved_git = resolve_git_path(canonical_ws, &git_dir_raw);
                let resolved_common = resolve_git_path(canonical_ws, &common_dir_raw);
                resolved_git != resolved_common
            } else {
                false
            };

            let kind = if is_worktree {
                "git_worktree"
            } else {
                "git_repo"
            };

            let branch = run_git_probe(canonical_ws, &["symbolic-ref", "--short", "-q", "HEAD"])
                .ok()
                .filter(|value| !value.is_empty());
            let head_sha = run_git_probe(canonical_ws, &["rev-parse", "--verify", "-q", "HEAD"])
                .ok()
                .filter(|value| !value.is_empty());

            (
                kind.to_string(),
                Some(host_path(&canonical_top)),
                branch,
                head_sha,
            )
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if let Some((kind, top)) = fallback_classify_dot_git(canonical_ws) {
                (kind.to_string(), Some(top), None, None)
            } else {
                ("plain_folder".to_string(), None, None, None)
            }
        }
        _ => ("plain_folder".to_string(), None, None, None),
    }
}

/// Strip `//` line comments, `/* ... */` block comments, and trailing commas
/// outside string literals so JSONC config files (like `.devcontainer/devcontainer.json`)
/// parse cleanly with `serde_json`.
fn strip_jsonc_comments_and_trailing_commas(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut no_comments = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            no_comments.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if b == b'"' {
            in_string = true;
            no_comments.push(b);
            i += 1;
            continue;
        }

        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }

        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }

        no_comments.push(b);
        i += 1;
    }

    // Second pass: remove trailing commas immediately before `}` or `]` outside strings.
    let mut out = Vec::with_capacity(no_comments.len());
    let mut j = 0;
    in_string = false;
    escaped = false;

    while j < no_comments.len() {
        let b = no_comments[j];
        if in_string {
            out.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            j += 1;
            continue;
        }

        if b == b'"' {
            in_string = true;
            out.push(b);
            j += 1;
            continue;
        }

        if b == b',' {
            let mut lookahead = j + 1;
            while lookahead < no_comments.len()
                && matches!(no_comments[lookahead], b' ' | b'\t' | b'\r' | b'\n')
            {
                lookahead += 1;
            }
            if lookahead < no_comments.len() && matches!(no_comments[lookahead], b'}' | b']') {
                j += 1;
                continue;
            }
        }

        out.push(b);
        j += 1;
    }

    String::from_utf8_lossy(&out).into_owned()
}

fn parse_jsonc_file(path: &Path, rel_label: &str) -> Result<Option<serde_json::Value>, String> {
    let metadata = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("无法读取 {rel_label}：{err}")),
    };
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.len() as usize > MAX_CONFIG_FILE_BYTES {
        return Err(format!("{rel_label} 体积超过 512KB 上限，已跳过解析"));
    }
    let raw = fs::read_to_string(path).map_err(|err| format!("读取 {rel_label} 失败：{err}"))?;
    let cleaned = strip_jsonc_comments_and_trailing_commas(&raw);
    let parsed = serde_json::from_str::<serde_json::Value>(&cleaned)
        .map_err(|err| format!("解析 {rel_label} 失败：{err}"))?;
    Ok(Some(parsed))
}

fn push_command_list(
    value: Option<&serde_json::Value>,
    phase: &str,
    source_kind: &str,
    source_path: &str,
    field: &str,
    out: &mut Vec<SetupScriptEntry>,
) {
    let Some(val) = value else {
        return;
    };
    match val {
        serde_json::Value::String(text) => {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                out.push(SetupScriptEntry {
                    phase: phase.to_string(),
                    source_kind: source_kind.to_string(),
                    source_path: source_path.to_string(),
                    field: field.to_string(),
                    label: None,
                    command: trimmed.to_string(),
                });
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                if let Some(text) = item.as_str() {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        out.push(SetupScriptEntry {
                            phase: phase.to_string(),
                            source_kind: source_kind.to_string(),
                            source_path: source_path.to_string(),
                            field: field.to_string(),
                            label: None,
                            command: trimmed.to_string(),
                        });
                    }
                }
            }
        }
        _ => {}
    }
}

fn join_argv_as_shell_command(args: &[String]) -> Option<String> {
    let cleaned: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let formatted: Vec<String> = cleaned
        .into_iter()
        .map(|arg| {
            if arg.chars().any(|c| c.is_whitespace() || c == '"') {
                format!("\"{}\"", arg.replace('"', "\\\""))
            } else {
                arg.to_string()
            }
        })
        .collect();
    Some(formatted.join(" "))
}

/// Dev Container lifecycle commands (`postCreateCommand`, `postStartCommand`) support:
/// - string: single shell command
/// - string[]: single command argv array
/// - object: named parallel commands map (`{ "deps": "npm ci", "build": ["npm", "run", "build"] }`)
fn push_devcontainer_lifecycle_command(
    value: Option<&serde_json::Value>,
    source_path: &str,
    field: &str,
    out: &mut Vec<SetupScriptEntry>,
) {
    let Some(val) = value else {
        return;
    };
    match val {
        serde_json::Value::String(text) => {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                out.push(SetupScriptEntry {
                    phase: "setup".to_string(),
                    source_kind: "devcontainer".to_string(),
                    source_path: source_path.to_string(),
                    field: field.to_string(),
                    label: None,
                    command: trimmed.to_string(),
                });
            }
        }
        serde_json::Value::Array(items) => {
            let argv: Vec<String> = items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect();
            if let Some(cmd) = join_argv_as_shell_command(&argv) {
                out.push(SetupScriptEntry {
                    phase: "setup".to_string(),
                    source_kind: "devcontainer".to_string(),
                    source_path: source_path.to_string(),
                    field: field.to_string(),
                    label: None,
                    command: cmd,
                });
            }
        }
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for key in keys {
                let entry_val = &map[key];
                let cmd = match entry_val {
                    serde_json::Value::String(s) => {
                        let trimmed = s.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed.to_string())
                        }
                    }
                    serde_json::Value::Array(items) => {
                        let argv: Vec<String> = items
                            .iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect();
                        join_argv_as_shell_command(&argv)
                    }
                    _ => None,
                };
                if let Some(command) = cmd {
                    out.push(SetupScriptEntry {
                        phase: "setup".to_string(),
                        source_kind: "devcontainer".to_string(),
                        source_path: source_path.to_string(),
                        field: field.to_string(),
                        label: Some(key.clone()),
                        command,
                    });
                }
            }
        }
        _ => {}
    }
}

fn sanitize_shared_directory(raw: &str) -> Option<String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains('\0') {
        return None;
    }
    let path = Path::new(&trimmed);
    if path.is_absolute() {
        return None;
    }
    let mut parts = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if !s.is_empty() {
                    parts.push(s.into_owned());
                }
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

struct DiscoveredWorkspaceHooks {
    source_paths: Vec<String>,
    setup_commands: Vec<SetupScriptEntry>,
    archive_commands: Vec<SetupScriptEntry>,
    shared_directories: Vec<String>,
    warnings: Vec<String>,
}

fn discover_workspace_hooks_sync(canonical_ws: &Path) -> DiscoveredWorkspaceHooks {
    let mut source_paths = Vec::new();
    let mut setup_commands = Vec::new();
    let mut archive_commands = Vec::new();
    let mut shared_directories = Vec::new();
    let mut seen_shared = HashSet::new();
    let mut warnings = Vec::new();

    // 1. `.rocketx/workspace.json`
    let rocketx_path = canonical_ws.join(".rocketx").join("workspace.json");
    match parse_jsonc_file(&rocketx_path, ROCKETX_CONFIG_REL) {
        Ok(Some(doc)) => {
            if let Some(obj) = doc.as_object() {
                let before_setup = setup_commands.len();
                let before_archive = archive_commands.len();
                let before_shared = shared_directories.len();

                push_command_list(
                    obj.get("setupCommands")
                        .or_else(|| obj.get("setup_commands")),
                    "setup",
                    "rocketx",
                    ROCKETX_CONFIG_REL,
                    "setupCommands",
                    &mut setup_commands,
                );
                push_command_list(
                    obj.get("archiveCommands")
                        .or_else(|| obj.get("archive_commands")),
                    "archive",
                    "rocketx",
                    ROCKETX_CONFIG_REL,
                    "archiveCommands",
                    &mut archive_commands,
                );
                if let Some(shared_arr) = obj
                    .get("sharedDirectories")
                    .or_else(|| obj.get("shared_directories"))
                    .and_then(|v| v.as_array())
                {
                    for item in shared_arr {
                        if let Some(raw_dir) = item.as_str() {
                            if let Some(clean) = sanitize_shared_directory(raw_dir) {
                                if seen_shared.insert(clean.clone()) {
                                    shared_directories.push(clean);
                                }
                            } else {
                                warnings.push(format!("已忽略不安全的共享目录配置：{raw_dir}"));
                            }
                        }
                    }
                }

                if setup_commands.len() > before_setup
                    || archive_commands.len() > before_archive
                    || shared_directories.len() > before_shared
                {
                    source_paths.push(ROCKETX_CONFIG_REL.to_string());
                }
            } else {
                warnings.push(format!("{ROCKETX_CONFIG_REL} 根节点必须为 JSON 对象"));
            }
        }
        Ok(None) => {}
        Err(err) => warnings.push(err),
    }

    // 2. `.devcontainer/devcontainer.json`
    let devcontainer_path = canonical_ws.join(".devcontainer").join("devcontainer.json");
    match parse_jsonc_file(&devcontainer_path, DEVCONTAINER_CONFIG_REL) {
        Ok(Some(doc)) => {
            if let Some(obj) = doc.as_object() {
                let before = setup_commands.len();
                push_devcontainer_lifecycle_command(
                    obj.get("postCreateCommand"),
                    DEVCONTAINER_CONFIG_REL,
                    "postCreateCommand",
                    &mut setup_commands,
                );
                push_devcontainer_lifecycle_command(
                    obj.get("postStartCommand"),
                    DEVCONTAINER_CONFIG_REL,
                    "postStartCommand",
                    &mut setup_commands,
                );
                if setup_commands.len() > before {
                    source_paths.push(DEVCONTAINER_CONFIG_REL.to_string());
                }
            } else {
                warnings.push(format!("{DEVCONTAINER_CONFIG_REL} 根节点必须为 JSON 对象"));
            }
        }
        Ok(None) => {}
        Err(err) => warnings.push(err),
    }

    // 3. `.cursor/environment.json`
    let cursor_path = canonical_ws.join(".cursor").join("environment.json");
    match parse_jsonc_file(&cursor_path, CURSOR_ENV_CONFIG_REL) {
        Ok(Some(doc)) => {
            if let Some(obj) = doc.as_object() {
                let before = setup_commands.len();
                push_command_list(
                    obj.get("install"),
                    "setup",
                    "cursor",
                    CURSOR_ENV_CONFIG_REL,
                    "install",
                    &mut setup_commands,
                );
                push_command_list(
                    obj.get("start"),
                    "setup",
                    "cursor",
                    CURSOR_ENV_CONFIG_REL,
                    "start",
                    &mut setup_commands,
                );
                if setup_commands.len() > before {
                    source_paths.push(CURSOR_ENV_CONFIG_REL.to_string());
                }
            } else {
                warnings.push(format!("{CURSOR_ENV_CONFIG_REL} 根节点必须为 JSON 对象"));
            }
        }
        Ok(None) => {}
        Err(err) => warnings.push(err),
    }

    DiscoveredWorkspaceHooks {
        source_paths,
        setup_commands,
        archive_commands,
        shared_directories,
        warnings,
    }
}

fn update_len_prefixed(hasher: &mut Sha256, value: &str) {
    let bytes = value.as_bytes();
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
}

fn compute_canonical_script_sha256(
    setup_commands: &[SetupScriptEntry],
    archive_commands: &[SetupScriptEntry],
    shared_directories: &[String],
) -> Option<String> {
    if setup_commands.is_empty() && archive_commands.is_empty() {
        return None;
    }

    let mut hasher = Sha256::new();
    hasher.update(TRUST_HASH_DOMAIN);

    hasher.update(b"SETUP");
    hasher.update((setup_commands.len() as u64).to_le_bytes());
    for entry in setup_commands {
        update_len_prefixed(&mut hasher, &entry.phase);
        update_len_prefixed(&mut hasher, &entry.source_kind);
        update_len_prefixed(&mut hasher, &entry.source_path);
        update_len_prefixed(&mut hasher, &entry.field);
        update_len_prefixed(&mut hasher, entry.label.as_deref().unwrap_or(""));
        update_len_prefixed(&mut hasher, &entry.command);
    }

    hasher.update(b"ARCHIVE");
    hasher.update((archive_commands.len() as u64).to_le_bytes());
    for entry in archive_commands {
        update_len_prefixed(&mut hasher, &entry.phase);
        update_len_prefixed(&mut hasher, &entry.source_kind);
        update_len_prefixed(&mut hasher, &entry.source_path);
        update_len_prefixed(&mut hasher, &entry.field);
        update_len_prefixed(&mut hasher, entry.label.as_deref().unwrap_or(""));
        update_len_prefixed(&mut hasher, &entry.command);
    }

    hasher.update(b"SHARED_DIRS");
    hasher.update((shared_directories.len() as u64).to_le_bytes());
    for dir in shared_directories {
        update_len_prefixed(&mut hasher, dir);
    }

    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    Some(hex)
}

fn load_trust_store_unlocked(app_data_dir: &Path) -> WorkspaceSetupTrustStore {
    let path = trust_store_path(app_data_dir);
    let Ok(raw) = fs::read_to_string(path) else {
        return WorkspaceSetupTrustStore::default();
    };
    serde_json::from_str::<WorkspaceSetupTrustStore>(&raw).unwrap_or_default()
}

fn save_trust_store_unlocked(
    app_data_dir: &Path,
    store: &WorkspaceSetupTrustStore,
) -> Result<(), String> {
    let path = trust_store_path(app_data_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("无法创建信任记录目录：{err}"))?;
    }
    let content = serde_json::to_vec_pretty(store)
        .map_err(|err| format!("序列化工作区信任记录失败：{err}"))?;
    let tmp_name = format!(
        "{TRUST_STORE_FILENAME}.{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4()
    );
    let tmp_path = app_data_dir.join(tmp_name);
    fs::write(&tmp_path, content).map_err(|err| format!("写入工作区信任临时文件失败：{err}"))?;
    fs::rename(&tmp_path, &path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        format!("原子保存工作区信任记录失败：{err}")
    })?;
    Ok(())
}

fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn constant_time_str_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub(crate) fn inspect_workspace_setup_in_root(
    app_data_dir: &Path,
    workspace_root: &str,
) -> Result<WorkspaceSetupInspection, String> {
    let (canonical_ws, display_root, execution_host) = resolve_workspace_dir(workspace_root)?;
    let (workspace_kind, repo_top_level, branch, head_sha) =
        inspect_workspace_kind_sync(&canonical_ws);
    let discovered = discover_workspace_hooks_sync(&canonical_ws);
    let script_sha256 = compute_canonical_script_sha256(
        &discovered.setup_commands,
        &discovered.archive_commands,
        &discovered.shared_directories,
    );

    let key = canonical_workspace_key(&canonical_ws);
    let record = {
        let _guard = TRUST_STORE_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_trust_store_unlocked(app_data_dir).records.remove(&key)
    };

    let approved_sha256 = record.as_ref().map(|rec| rec.script_sha256.clone());
    let trusted_at = record.as_ref().map(|rec| rec.trusted_at);
    let trusted = match (&script_sha256, &approved_sha256) {
        (Some(current), Some(approved)) => constant_time_str_eq(current, approved),
        _ => false,
    };
    let trust_stale = match (&script_sha256, &approved_sha256) {
        (Some(current), Some(approved)) => !constant_time_str_eq(current, approved),
        _ => false,
    };

    let primary_source_path = discovered.source_paths.first().cloned();

    Ok(WorkspaceSetupInspection {
        workspace_root: display_root,
        workspace_kind,
        repo_top_level,
        branch,
        head_sha,
        execution_host,
        source_paths: discovered.source_paths,
        primary_source_path,
        setup_commands: discovered.setup_commands,
        archive_commands: discovered.archive_commands,
        shared_directories: discovered.shared_directories,
        script_sha256,
        approved_sha256,
        trusted,
        trust_stale,
        trusted_at,
        warnings: discovered.warnings,
    })
}

pub(crate) fn set_workspace_setup_trust_in_root(
    app_data_dir: &Path,
    workspace_root: &str,
    script_sha256: &str,
    trusted: bool,
) -> Result<WorkspaceSetupInspection, String> {
    let (canonical_ws, display_root, _) = resolve_workspace_dir(workspace_root)?;
    let key = canonical_workspace_key(&canonical_ws);
    let normalized_sha = script_sha256.trim().to_ascii_lowercase();

    {
        let _guard = TRUST_STORE_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut store = load_trust_store_unlocked(app_data_dir);

        if trusted {
            if !is_valid_sha256_hex(&normalized_sha) {
                return Err("提供的 SHA-256 指纹格式无效".to_string());
            }
            // Re-verify against current disk contents so a TOCTOU edit cannot be blindly trusted.
            let discovered = discover_workspace_hooks_sync(&canonical_ws);
            let Some(current_sha) = compute_canonical_script_sha256(
                &discovered.setup_commands,
                &discovered.archive_commands,
                &discovered.shared_directories,
            ) else {
                return Err("当前工作区未检测到可信任的初始化或归档脚本".to_string());
            };
            if !constant_time_str_eq(&current_sha, &normalized_sha) {
                return Err(
                    "工作区脚本内容已变化（SHA-256 指纹不匹配），请刷新重新核对后再确认信任"
                        .to_string(),
                );
            }
            store.records.insert(
                key,
                WorkspaceSetupTrustRecord {
                    workspace_path: display_root,
                    script_sha256: current_sha,
                    trusted_at: now_millis(),
                },
            );
        } else {
            store.records.remove(&key);
        }

        save_trust_store_unlocked(app_data_dir, &store)?;
    }

    inspect_workspace_setup_in_root(app_data_dir, workspace_root)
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

    // If truncation cut right through a multi-byte UTF-8 character at the end, back off cleanly.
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

fn build_phase_shell_command(
    cwd: &Path,
    command_str: &str,
    workspace_display: &str,
    phase: &str,
) -> std::process::Command {
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut cmd = hidden_command("cmd.exe");
        cmd.arg("/D")
            .arg("/S")
            .arg("/C")
            .raw_arg(format!("\"{command_str}\""));
        cmd
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut cmd = hidden_command("sh");
        cmd.args(["-c", command_str]);
        cmd
    };

    command
        .current_dir(cwd)
        .env("CI", "true")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("DEBIAN_FRONTEND", "noninteractive")
        .env("GCM_INTERACTIVE", "never")
        .env("ROCKETX_WORKSPACE_ROOT", workspace_display)
        .env("ROCKETX_SETUP_PHASE", phase)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn execute_single_setup_command(
    cwd: &Path,
    workspace_display: &str,
    phase: &str,
    entry: &SetupScriptEntry,
    timeout: Duration,
    byte_limit: usize,
) -> Result<WorkspaceSetupStepResult, String> {
    if entry.command.chars().any(|c| c == '\0') {
        return Err("命令包含非法空字符，已拒绝执行".to_string());
    }
    let started = Instant::now();
    let mut command = build_phase_shell_command(cwd, &entry.command, workspace_display, phase);
    let mut child = command
        .spawn()
        .map_err(|err| format!("无法启动脚本命令（{}）：{err}", entry.command))?;

    let stdout_rx = spawn_draining_capture(
        Box::new(child.stdout.take().ok_or("无法捕获命令标准输出")?),
        byte_limit,
    );
    let stderr_rx = spawn_draining_capture(
        Box::new(child.stderr.take().ok_or("无法捕获命令标准错误")?),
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
            return Err(format!("等待脚本退出失败：{err}"));
        }
    };

    let drain_wait = Duration::from_secs(2);
    let (stdout_bytes, stdout_over) = stdout_rx
        .recv_timeout(drain_wait)
        .unwrap_or_else(|_| (Vec::new(), false));
    let (stderr_bytes, stderr_over) = stderr_rx
        .recv_timeout(drain_wait)
        .unwrap_or_else(|_| (Vec::new(), false));

    let (stdout, stdout_trunc) = decode_bounded_utf8(&stdout_bytes, stdout_over, byte_limit);
    let (stderr, stderr_trunc) = decode_bounded_utf8(&stderr_bytes, stderr_over, byte_limit);

    Ok(WorkspaceSetupStepResult {
        command: entry.command.clone(),
        source_path: entry.source_path.clone(),
        field: entry.field.clone(),
        exit_code,
        success,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
        stdout,
        stderr,
        truncated: stdout_trunc || stderr_trunc,
    })
}

fn append_bounded_output(target: &mut String, chunk: &str, max_bytes: usize, truncated: &mut bool) {
    if chunk.is_empty() {
        return;
    }
    if target.len() >= max_bytes {
        *truncated = true;
        return;
    }
    let remaining = max_bytes - target.len();
    if chunk.len() <= remaining {
        target.push_str(chunk);
    } else {
        let end = floor_char_boundary(chunk, remaining);
        target.push_str(&chunk[..end]);
        *truncated = true;
    }
}

fn append_step_to_combined_output(
    step: &WorkspaceSetupStepResult,
    combined_output: &mut String,
    output_truncated: &mut bool,
) {
    if step.truncated {
        *output_truncated = true;
    }

    let header = format!("$ {}\n", step.command);
    append_bounded_output(combined_output, &header, MAX_OUTPUT_BYTES, output_truncated);
    if !step.stdout.is_empty() {
        append_bounded_output(
            combined_output,
            &step.stdout,
            MAX_OUTPUT_BYTES,
            output_truncated,
        );
        if !step.stdout.ends_with('\n') {
            append_bounded_output(combined_output, "\n", MAX_OUTPUT_BYTES, output_truncated);
        }
    }
    if !step.stderr.is_empty() {
        append_bounded_output(
            combined_output,
            &step.stderr,
            MAX_OUTPUT_BYTES,
            output_truncated,
        );
        if !step.stderr.ends_with('\n') {
            append_bounded_output(combined_output, "\n", MAX_OUTPUT_BYTES, output_truncated);
        }
    }
}

fn execute_verified_workspace_setup(
    inspection: &WorkspaceSetupInspection,
    raw_workspace_root: &str,
    normalized_phase: &str,
    timeout: Duration,
) -> Result<WorkspaceSetupRunResult, String> {
    let Some(script_sha256) = inspection.script_sha256.clone() else {
        return Err("当前工作区未检测到可执行的初始化或归档脚本".to_string());
    };

    // Strict SHA-256 trust gate MUST succeed before dispatching to local or WSL hosts.
    if !inspection.trusted {
        if inspection.trust_stale {
            return Err(
                "安全拦截：工作区脚本 SHA-256 指纹已变更，原有信任已自动失效，请重新核对并确认信任后再执行"
                    .to_string(),
            );
        }
        return Err("安全拦截：该工作区脚本尚未通过 SHA-256 信任确认，已拒绝执行".to_string());
    }

    let commands = if normalized_phase == "setup" {
        &inspection.setup_commands
    } else {
        &inspection.archive_commands
    };

    if commands.is_empty() {
        return Err(if normalized_phase == "setup" {
            "当前工作区未配置初始化阶段（setup）命令".to_string()
        } else {
            "当前工作区未配置归档阶段（archive）命令".to_string()
        });
    }

    let started = Instant::now();

    if inspection.execution_host == "local" {
        let canonical_ws = PathBuf::from(&inspection.workspace_root);
        let deadline = started + timeout;
        let mut steps = Vec::with_capacity(commands.len());
        let mut combined_output = String::new();
        let mut output_truncated = false;
        let mut overall_success = true;
        let mut overall_timed_out = false;
        let mut last_exit_code: Option<i32> = Some(0);

        for entry in commands {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                overall_success = false;
                overall_timed_out = true;
                last_exit_code = None;
                append_bounded_output(
                    &mut combined_output,
                    "\n[超时] 阶段总执行时长已达到上限，后续命令已中止。\n",
                    MAX_OUTPUT_BYTES,
                    &mut output_truncated,
                );
                break;
            }

            let step = execute_single_setup_command(
                &canonical_ws,
                &inspection.workspace_root,
                normalized_phase,
                entry,
                remaining,
                MAX_OUTPUT_BYTES,
            )?;

            append_step_to_combined_output(&step, &mut combined_output, &mut output_truncated);

            last_exit_code = step.exit_code;
            let step_failed = !step.success;
            let step_timed_out = step.timed_out;
            steps.push(step);

            if step_timed_out {
                overall_success = false;
                overall_timed_out = true;
                append_bounded_output(
                    &mut combined_output,
                    "[超时] 命令执行超过时限，已终止子进程树。\n",
                    MAX_OUTPUT_BYTES,
                    &mut output_truncated,
                );
                break;
            }
            if step_failed {
                overall_success = false;
                break;
            }
        }

        return Ok(WorkspaceSetupRunResult {
            workspace_root: inspection.workspace_root.clone(),
            phase: normalized_phase.to_string(),
            script_sha256,
            success: overall_success,
            timed_out: overall_timed_out,
            exit_code: last_exit_code,
            duration_ms: started.elapsed().as_millis() as u64,
            output: combined_output,
            output_truncated,
            steps,
        });
    }

    if let Some(expected_distro) = inspection.execution_host.strip_prefix("wsl:") {
        let translated = crate::execution_host::wsl_unc_to_posix_path(&inspection.workspace_root)
            .or_else(|| {
                if detect_execution_host_from_path(&inspection.workspace_root) == "local" {
                    crate::execution_host::wsl_unc_to_posix_path(raw_workspace_root)
                } else {
                    None
                }
            });

        let Some((translated_distro, posix_cwd)) = translated else {
            return Err(format!(
                "安全拦截：无法将 WSL 工作区路径安全转换为 POSIX 路径（{}），已拒绝回退到本机 Shell 执行",
                inspection.workspace_root
            ));
        };

        if !translated_distro.eq_ignore_ascii_case(expected_distro) {
            return Err(format!(
                "安全拦截：WSL 发行版归属不一致（预期 {expected_distro}，实际解析为 {translated_distro}），已拒绝执行"
            ));
        }

        let command_strings: Vec<String> =
            commands.iter().map(|entry| entry.command.clone()).collect();
        let timeout_secs = timeout.as_secs().max(1);
        let wsl_steps = crate::execution_host::run_wsl_setup_commands_sync(
            &translated_distro,
            &posix_cwd,
            &command_strings,
            timeout_secs,
            MAX_OUTPUT_BYTES,
        )?;

        let mut steps = Vec::with_capacity(wsl_steps.len());
        let mut combined_output = String::new();
        let mut output_truncated = false;
        let mut overall_success = true;
        let mut overall_timed_out = false;
        let mut last_exit_code: Option<i32> = Some(0);

        for (entry, raw_step) in commands.iter().zip(wsl_steps.into_iter()) {
            let step = WorkspaceSetupStepResult {
                command: raw_step.command,
                source_path: entry.source_path.clone(),
                field: entry.field.clone(),
                exit_code: raw_step.exit_code,
                success: raw_step.success,
                timed_out: raw_step.timed_out,
                duration_ms: raw_step.duration_ms,
                stdout: raw_step.stdout,
                stderr: raw_step.stderr,
                truncated: raw_step.truncated,
            };

            append_step_to_combined_output(&step, &mut combined_output, &mut output_truncated);

            last_exit_code = step.exit_code;
            let step_failed = !step.success;
            let step_timed_out = step.timed_out;
            steps.push(step);

            if step_timed_out {
                overall_success = false;
                overall_timed_out = true;
                append_bounded_output(
                    &mut combined_output,
                    "[超时] WSL 命令执行超过时限，已终止子进程树。\n",
                    MAX_OUTPUT_BYTES,
                    &mut output_truncated,
                );
                break;
            }
            if step_failed {
                overall_success = false;
                break;
            }
        }

        return Ok(WorkspaceSetupRunResult {
            workspace_root: inspection.workspace_root.clone(),
            phase: normalized_phase.to_string(),
            script_sha256,
            success: overall_success,
            timed_out: overall_timed_out,
            exit_code: last_exit_code,
            duration_ms: started.elapsed().as_millis() as u64,
            output: combined_output,
            output_truncated,
            steps,
        });
    }

    // Any other remote host (`ssh:*`, unknown) remains strictly fail-closed!
    Err(format!(
        "安全拦截：当前工作区归属非本机执行主机（{}），已拒绝回退到本机 Shell 执行",
        inspection.execution_host
    ))
}

pub(crate) fn run_workspace_setup_in_root(
    app_data_dir: &Path,
    workspace_root: &str,
    phase: &str,
    timeout: Duration,
) -> Result<WorkspaceSetupRunResult, String> {
    let normalized_phase = phase.trim().to_ascii_lowercase();
    if normalized_phase != "setup" && normalized_phase != "archive" {
        return Err("无效的执行阶段，仅支持 setup 或 archive".to_string());
    }

    let inspection = inspect_workspace_setup_in_root(app_data_dir, workspace_root)?;
    execute_verified_workspace_setup(&inspection, workspace_root, &normalized_phase, timeout)
}

fn app_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|err| format!("无法获取应用数据目录：{err}"))
}

#[tauri::command]
pub async fn butler_workspace_setup_inspect(
    app: tauri::AppHandle,
    workspace_root: String,
) -> Result<WorkspaceSetupInspection, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || inspect_workspace_setup_in_root(&base_dir, &workspace_root))
        .await
        .map_err(|err| format!("工作区环境检查任务失败：{err}"))?
}

#[tauri::command]
pub async fn butler_workspace_setup_trust(
    app: tauri::AppHandle,
    workspace_root: String,
    script_sha256: String,
    trusted: bool,
) -> Result<WorkspaceSetupInspection, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        set_workspace_setup_trust_in_root(&base_dir, &workspace_root, &script_sha256, trusted)
    })
    .await
    .map_err(|err| format!("更新工作区脚本信任状态失败：{err}"))?
}

#[tauri::command]
pub async fn butler_workspace_setup_run(
    app: tauri::AppHandle,
    workspace_root: String,
    phase: String,
) -> Result<WorkspaceSetupRunResult, String> {
    let base_dir = app_base_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        run_workspace_setup_in_root(&base_dir, &workspace_root, &phase, SETUP_RUN_TIMEOUT)
    })
    .await
    .map_err(|err| format!("执行工作区脚本任务失败：{err}"))?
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

    #[test]
    fn inspects_plain_non_git_folder_and_detects_git_init_upgrade() {
        let app_dir = TempDirGuard::new("rcx-ws-app");
        let ws = TempDirGuard::new("rcx-ws-plain");
        let ws_str = ws.path().to_string_lossy().to_string();

        let plain = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
        assert_eq!(plain.workspace_kind, "plain_folder");
        assert!(plain.repo_top_level.is_none());
        assert!(plain.script_sha256.is_none());
        assert!(!plain.trusted);
        assert!(!plain.trust_stale);

        // Upgrade plain folder to a Git repo via `git init` and verify seamless reclassification.
        let init_status = hidden_command("git")
            .current_dir(ws.path())
            .args(["init"])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output();
        if let Ok(output) = init_status {
            if output.status.success() {
                let upgraded = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
                assert_eq!(upgraded.workspace_kind, "git_repo");
                assert!(upgraded.repo_top_level.is_some());
            }
        }
    }

    #[test]
    fn parses_rocketx_devcontainer_and_cursor_configs_deterministically() {
        let app_dir = TempDirGuard::new("rcx-ws-app-parse");
        let ws = TempDirGuard::new("rcx-ws-parse");

        // 1. `.rocketx/workspace.json`
        fs::create_dir_all(ws.path().join(".rocketx")).unwrap();
        fs::write(
            ws.path().join(".rocketx").join("workspace.json"),
            r#"{
                "setupCommands": ["echo rocketx-setup"],
                "archiveCommands": ["echo rocketx-archive"],
                "sharedDirectories": ["node_modules", "../escape", "/abs/bad", ".cache/pnpm"]
            }"#,
        )
        .unwrap();

        // 2. `.devcontainer/devcontainer.json` with JSONC comments, trailing comma, array and map forms
        fs::create_dir_all(ws.path().join(".devcontainer")).unwrap();
        fs::write(
            ws.path().join(".devcontainer").join("devcontainer.json"),
            r#"{
                // line comment with "https://example.com"
                "name": "DevEnv",
                "postCreateCommand": {
                    "b_build": ["echo", "build ok"],
                    "a_deps": "echo deps ok",
                },
                /* block comment */
                "postStartCommand": "echo devcontainer-start",
            }"#,
        )
        .unwrap();

        // 3. `.cursor/environment.json`
        fs::create_dir_all(ws.path().join(".cursor")).unwrap();
        fs::write(
            ws.path().join(".cursor").join("environment.json"),
            r#"{
                "install": "echo cursor-install",
                "start": ["echo cursor-start"]
            }"#,
        )
        .unwrap();

        let ws_str = ws.path().to_string_lossy().to_string();
        let first = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
        let second = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();

        assert_eq!(
            first.source_paths,
            vec![
                ROCKETX_CONFIG_REL.to_string(),
                DEVCONTAINER_CONFIG_REL.to_string(),
                CURSOR_ENV_CONFIG_REL.to_string()
            ]
        );
        assert_eq!(
            first.primary_source_path.as_deref(),
            Some(ROCKETX_CONFIG_REL)
        );
        assert_eq!(first.setup_commands.len(), 6);
        assert_eq!(first.setup_commands[0].command, "echo rocketx-setup");
        assert_eq!(first.setup_commands[1].label.as_deref(), Some("a_deps"));
        assert_eq!(first.setup_commands[1].command, "echo deps ok");
        assert_eq!(first.setup_commands[2].label.as_deref(), Some("b_build"));
        assert_eq!(first.setup_commands[2].command, "echo \"build ok\"");
        assert_eq!(first.setup_commands[3].command, "echo devcontainer-start");
        assert_eq!(first.setup_commands[4].command, "echo cursor-install");
        assert_eq!(first.setup_commands[5].command, "echo cursor-start");

        assert_eq!(first.archive_commands.len(), 1);
        assert_eq!(first.archive_commands[0].command, "echo rocketx-archive");
        assert_eq!(
            first.shared_directories,
            vec!["node_modules".to_string(), ".cache/pnpm".to_string()]
        );
        assert_eq!(first.warnings.len(), 2);

        let sha = first.script_sha256.as_ref().expect("sha256 present");
        assert_eq!(sha.len(), 64);
        assert_eq!(first.script_sha256, second.script_sha256);
    }

    #[test]
    fn fail_closed_refuses_untrusted_and_tampered_scripts_and_runs_trusted() {
        let app_dir = TempDirGuard::new("rcx-ws-app-trust");
        let ws = TempDirGuard::new("rcx-ws-trust");
        fs::create_dir_all(ws.path().join(".rocketx")).unwrap();
        let cfg_path = ws.path().join(".rocketx").join("workspace.json");
        fs::write(
            &cfg_path,
            r#"{
                "setupCommands": ["echo setup-ran-ok"],
                "archiveCommands": ["echo archive-ran-ok"]
            }"#,
        )
        .unwrap();

        let ws_str = ws.path().to_string_lossy().to_string();

        // Untrusted run MUST fail-closed.
        let untrusted_err =
            run_workspace_setup_in_root(app_dir.path(), &ws_str, "setup", Duration::from_secs(10))
                .unwrap_err();
        assert!(untrusted_err.contains("SHA-256"));

        let inspected = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
        let sha1 = inspected.script_sha256.clone().unwrap();
        assert!(!inspected.trusted);

        // Wrong SHA approval MUST be rejected (TOCTOU guard).
        let wrong_sha = "0".repeat(64);
        assert!(
            set_workspace_setup_trust_in_root(app_dir.path(), &ws_str, &wrong_sha, true).is_err()
        );

        // Approve exact SHA-256 and persist to `<appDataDir>/workspace_setup_trust.json`.
        let trusted =
            set_workspace_setup_trust_in_root(app_dir.path(), &ws_str, &sha1, true).unwrap();
        assert!(trusted.trusted);
        assert!(!trusted.trust_stale);
        assert_eq!(trusted.approved_sha256.as_deref(), Some(sha1.as_str()));
        assert!(trust_store_path(app_dir.path()).is_file());

        // Trusted setup run succeeds and captures output.
        let run =
            run_workspace_setup_in_root(app_dir.path(), &ws_str, "setup", Duration::from_secs(10))
                .unwrap();
        assert!(run.success);
        assert!(!run.timed_out);
        assert_eq!(run.phase, "setup");
        assert_eq!(run.script_sha256, sha1);
        assert!(run.output.contains("setup-ran-ok"));

        // Tamper with the script on disk -> SHA-256 changes -> trust invalidates -> run refused!
        fs::write(
            &cfg_path,
            r#"{
                "setupCommands": ["echo tampered-command"],
                "archiveCommands": ["echo archive-ran-ok"]
            }"#,
        )
        .unwrap();

        let after_tamper = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
        assert_ne!(after_tamper.script_sha256.as_deref(), Some(sha1.as_str()));
        assert!(!after_tamper.trusted);
        assert!(after_tamper.trust_stale);
        assert_eq!(after_tamper.approved_sha256.as_deref(), Some(sha1.as_str()));

        let tamper_err =
            run_workspace_setup_in_root(app_dir.path(), &ws_str, "setup", Duration::from_secs(10))
                .unwrap_err();
        assert!(tamper_err.contains("指纹已变更"));

        // Revoking trust clears stored approval.
        let revoked =
            set_workspace_setup_trust_in_root(app_dir.path(), &ws_str, &sha1, false).unwrap();
        assert!(!revoked.trusted);
        assert!(!revoked.trust_stale);
        assert!(revoked.approved_sha256.is_none());
    }

    #[test]
    fn runs_archive_phase_injects_noninteractive_env_and_enforces_timeout() {
        let app_dir = TempDirGuard::new("rcx-ws-app-env");
        let ws = TempDirGuard::new("rcx-ws-env");
        fs::create_dir_all(ws.path().join(".rocketx")).unwrap();

        #[cfg(windows)]
        let (env_cmd, sleep_cmd) = (
            "echo ENV=%CI%:%GIT_TERMINAL_PROMPT%:%DEBIAN_FRONTEND%",
            "ping 127.0.0.1 -n 15 > nul",
        );
        #[cfg(not(windows))]
        let (env_cmd, sleep_cmd) = (
            "echo ENV=$CI:$GIT_TERMINAL_PROMPT:$DEBIAN_FRONTEND",
            "sleep 15",
        );

        let cfg = serde_json::json!({
            "setupCommands": [sleep_cmd],
            "archiveCommands": [env_cmd]
        });
        fs::write(
            ws.path().join(".rocketx").join("workspace.json"),
            serde_json::to_string_pretty(&cfg).unwrap(),
        )
        .unwrap();

        let ws_str = ws.path().to_string_lossy().to_string();
        let inspected = inspect_workspace_setup_in_root(app_dir.path(), &ws_str).unwrap();
        let sha = inspected.script_sha256.unwrap();
        set_workspace_setup_trust_in_root(app_dir.path(), &ws_str, &sha, true).unwrap();

        // Archive phase runs with non-interactive environment variables.
        let archive_res = run_workspace_setup_in_root(
            app_dir.path(),
            &ws_str,
            "archive",
            Duration::from_secs(10),
        )
        .unwrap();
        assert!(archive_res.success);
        assert!(!archive_res.timed_out);
        assert_eq!(archive_res.phase, "archive");
        assert!(
            archive_res.output.contains("ENV=true:0:noninteractive"),
            "unexpected env output: {}",
            archive_res.output
        );

        // Setup phase exceeds tight timeout and is killed cleanly.
        let started = Instant::now();
        let timeout_res = run_workspace_setup_in_root(
            app_dir.path(),
            &ws_str,
            "setup",
            Duration::from_millis(600),
        )
        .unwrap();
        assert!(!timeout_res.success);
        assert!(timeout_res.timed_out);
        assert!(started.elapsed() < Duration::from_secs(8));
    }

    #[test]
    fn classifies_git_worktree_separately_from_main_git_repo() {
        let app_dir = TempDirGuard::new("rcx-ws-app-wt");
        let main_repo = TempDirGuard::new("rcx-ws-main");
        let wt_parent = TempDirGuard::new("rcx-ws-wt-parent");
        let wt_dir = wt_parent.path().join("feature-wt");

        let init = hidden_command("git")
            .current_dir(main_repo.path())
            .args(["init"])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output();
        let Ok(init_out) = init else {
            return;
        };
        if !init_out.status.success() {
            return;
        }

        fs::write(main_repo.path().join("README.md"), "hello\n").unwrap();
        let _ = hidden_command("git")
            .current_dir(main_repo.path())
            .args(["config", "user.email", "test@rocketx.local"])
            .output();
        let _ = hidden_command("git")
            .current_dir(main_repo.path())
            .args(["config", "user.name", "RocketX Test"])
            .output();
        let _ = hidden_command("git")
            .current_dir(main_repo.path())
            .args(["add", "."])
            .output();
        let commit = hidden_command("git")
            .current_dir(main_repo.path())
            .args(["commit", "-m", "init"])
            .output()
            .unwrap();
        assert!(commit.status.success());

        let wt_add = hidden_command("git")
            .current_dir(main_repo.path())
            .args([
                "worktree",
                "add",
                "-b",
                "feat/wt-test",
                &wt_dir.to_string_lossy(),
            ])
            .output()
            .unwrap();
        assert!(wt_add.status.success());

        let main_info =
            inspect_workspace_setup_in_root(app_dir.path(), &main_repo.path().to_string_lossy())
                .unwrap();
        assert_eq!(main_info.workspace_kind, "git_repo");

        let wt_info =
            inspect_workspace_setup_in_root(app_dir.path(), &wt_dir.to_string_lossy()).unwrap();
        assert_eq!(wt_info.workspace_kind, "git_worktree");
        assert_eq!(wt_info.branch.as_deref(), Some("feat/wt-test"));
    }

    #[test]
    fn utf8_truncation_preserves_multibyte_boundaries() {
        let chinese = "你好世界".repeat(3000); // 36,000 bytes (3 bytes per char)
        let bytes = chinese.as_bytes();
        let (decoded, truncated) = decode_bounded_utf8(bytes, false, MAX_OUTPUT_BYTES);
        assert!(truncated);
        assert!(decoded.len() <= MAX_OUTPUT_BYTES);
        assert!(decoded.chars().all(|c| "你好世界".contains(c)));
    }

    #[test]
    fn detects_wsl_unc_paths_for_execution_host() {
        assert_eq!(
            detect_execution_host_from_path(r"\\wsl$\Ubuntu-24.04\home\dev\app"),
            "wsl:Ubuntu-24.04"
        );
        assert_eq!(
            detect_execution_host_from_path(r"\\wsl.localhost\Debian\srv\repo"),
            "wsl:Debian"
        );
        assert_eq!(
            detect_execution_host_from_path(r"\\?\UNC\wsl.localhost\Ubuntu-24.04\home\dev\app"),
            "wsl:Ubuntu-24.04"
        );
        assert_eq!(
            detect_execution_host_from_path(r"\\?\UNC\wsl$\Ubuntu\home\dev"),
            "wsl:Ubuntu"
        );
        assert_eq!(
            detect_execution_host_from_path(r"\\.\unc\WSL.LOCALHOST\Arch\opt\work"),
            "wsl:Arch"
        );
        assert_eq!(
            detect_execution_host_from_path("//?/UNC/wsl.localhost/Fedora/src"),
            "wsl:Fedora"
        );
        // Symlink/junction from local path resolving to a verbatim WSL UNC target must stay WSL.
        assert_eq!(
            resolve_execution_host_for_paths(
                r"D:\links\ubuntu-repo",
                Path::new(r"\\?\UNC\wsl.localhost\Ubuntu-24.04\home\dev\repo"),
                r"\\wsl.localhost\Ubuntu-24.04\home\dev\repo",
            ),
            "wsl:Ubuntu-24.04"
        );
        assert_eq!(
            detect_execution_host_from_path(r"D:\Repos\rocketchatx"),
            "local"
        );
        assert_eq!(
            detect_execution_host_from_path(r"\\?\UNC\fileserver\share\repo"),
            "local"
        );
    }

    #[test]
    fn enforces_sha256_trust_gate_and_fail_closed_host_routing_for_wsl_and_ssh() {
        let dummy_entry = SetupScriptEntry {
            phase: "setup".to_string(),
            source_kind: "rocketx".to_string(),
            source_path: ROCKETX_CONFIG_REL.to_string(),
            field: "setupCommands".to_string(),
            label: None,
            command: "echo should-not-run".to_string(),
        };
        let make_inspection =
            |root: &str, host: &str, trusted: bool, trust_stale: bool| WorkspaceSetupInspection {
                workspace_root: root.to_string(),
                workspace_kind: "git_repo".to_string(),
                repo_top_level: Some(root.to_string()),
                branch: Some("main".to_string()),
                head_sha: None,
                execution_host: host.to_string(),
                source_paths: vec![ROCKETX_CONFIG_REL.to_string()],
                primary_source_path: Some(ROCKETX_CONFIG_REL.to_string()),
                setup_commands: vec![dummy_entry.clone()],
                archive_commands: Vec::new(),
                shared_directories: Vec::new(),
                script_sha256: Some("a".repeat(64)),
                approved_sha256: if trusted || trust_stale {
                    Some("a".repeat(64))
                } else {
                    None
                },
                trusted,
                trust_stale,
                trusted_at: None,
                warnings: Vec::new(),
            };

        // Untrusted WSL workspace MUST be rejected by SHA-256 trust gate first.
        let untrusted_wsl = make_inspection(
            r"\\wsl.localhost\Ubuntu-24.04\home\dev\app",
            "wsl:Ubuntu-24.04",
            false,
            false,
        );
        let untrusted_err = execute_verified_workspace_setup(
            &untrusted_wsl,
            &untrusted_wsl.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(untrusted_err.contains("SHA-256"));

        // Stale-trust WSL workspace MUST also fail-closed before invoking WSL.
        let stale_wsl = make_inspection(
            r"\\wsl.localhost\Ubuntu-24.04\home\dev\app",
            "wsl:Ubuntu-24.04",
            false,
            true,
        );
        let stale_err = execute_verified_workspace_setup(
            &stale_wsl,
            &stale_wsl.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(stale_err.contains("指纹已变更"));

        // Trusted SSH & unknown remote hosts MUST remain strictly fail-closed.
        let ssh_ws = make_inspection("/srv/app", "ssh:prod-box", true, false);
        let ssh_err = execute_verified_workspace_setup(
            &ssh_ws,
            &ssh_ws.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(ssh_err.contains("安全拦截"));
        assert!(ssh_err.contains("ssh:prod-box"));

        let unknown_ws = make_inspection("/srv/app", "docker:dev", true, false);
        let unknown_err = execute_verified_workspace_setup(
            &unknown_ws,
            &unknown_ws.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(unknown_err.contains("安全拦截"));

        // Trusted WSL with traversal path or distro mismatch MUST fail-closed (never local shell!).
        let traversal_wsl = make_inspection(
            r"\\wsl$\Ubuntu-24.04\home\dev\..\etc",
            "wsl:Ubuntu-24.04",
            true,
            false,
        );
        let traversal_err = execute_verified_workspace_setup(
            &traversal_wsl,
            &traversal_wsl.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(traversal_err.contains("安全拦截"));

        let mismatch_wsl = make_inspection(
            r"\\wsl$\Ubuntu-24.04\home\dev\app",
            "wsl:Debian",
            true,
            false,
        );
        let mismatch_err = execute_verified_workspace_setup(
            &mismatch_wsl,
            &mismatch_wsl.workspace_root,
            "setup",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(mismatch_err.contains("归属不一致"));
    }
}
