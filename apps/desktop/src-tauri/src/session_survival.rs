use std::{
    fs::{self, File},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

pub const SLEEPING_SESSIONS_FILENAME: &str = "sleeping_sessions.json";
pub const MAX_SLEEPING_SESSIONS: usize = 50;
pub const SLEEPING_SESSION_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const STORE_VERSION: u32 = 1;
const MAX_ID_LEN: usize = 128;
const MAX_NATIVE_SESSION_ID_LEN: usize = 200;
const MAX_TITLE_LEN: usize = 160;
const MAX_COMMAND_LEN: usize = 128;
const MAX_ARG_COUNT: usize = 32;
const MAX_ARG_LEN: usize = 256;
const MAX_REASON_LEN: usize = 64;

static STORE_IO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn store_lock() -> &'static Mutex<()> {
    STORE_IO_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SleepingSessionRecord {
    pub id: String,
    pub workspace_root: String,
    pub provider: String,
    pub native_session_id: Option<String>,
    pub title: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: String,
    pub reason: String,
    pub last_active_at: i64,
    pub created_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SleepingSessionUpsertInput {
    pub id: Option<String>,
    pub workspace_root: String,
    pub provider: String,
    pub native_session_id: Option<String>,
    pub title: String,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SleepingSessionsStore {
    version: u32,
    records: Vec<SleepingSessionRecord>,
}

impl Default for SleepingSessionsStore {
    fn default() -> Self {
        Self {
            version: STORE_VERSION,
            records: Vec::new(),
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

fn store_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(SLEEPING_SESSIONS_FILENAME)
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

fn has_prefixed_secret_token(haystack: &str, prefix: &str, min_suffix_len: usize) -> bool {
    if haystack.len() < prefix.len() + min_suffix_len {
        return false;
    }
    let mut start = 0;
    while let Some(rel_idx) = haystack[start..].find(prefix) {
        let idx = start + rel_idx;
        let boundary_ok = haystack[..idx]
            .chars()
            .next_back()
            .map_or(true, |ch| !ch.is_ascii_alphanumeric());
        if boundary_ok {
            let suffix = &haystack[idx + prefix.len()..];
            let token_len = suffix
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                .count();
            if token_len >= min_suffix_len {
                return true;
            }
        }
        start = idx + prefix.len();
    }
    false
}

fn contains_suspected_secret(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    has_prefixed_secret_token(&lower, "sk-", 12)
        || has_prefixed_secret_token(&lower, "ghp_", 10)
        || has_prefixed_secret_token(&lower, "gho_", 10)
        || has_prefixed_secret_token(&lower, "github_pat_", 10)
        || has_prefixed_secret_token(&lower, "xoxb-", 10)
        || has_prefixed_secret_token(&lower, "xoxp-", 10)
        || lower.contains("bearer ")
        || lower.contains("-----begin ")
        || lower.contains("api_key=")
        || lower.contains("apikey=")
        || lower.contains("access_token=")
        || lower.contains("auth_token=")
        || lower.contains("password=")
        || lower.contains("secret=")
        || has_prefixed_secret_token(value, "AKIA", 12)
        || has_prefixed_secret_token(value, "AIza", 12)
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

fn validate_workspace_root(raw: &str) -> Result<(PathBuf, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("工作区路径不能为空".to_string());
    }
    if contains_control_chars(trimmed) {
        return Err("工作区路径包含非法控制字符".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("工作区路径安全拦截：禁止包含 .. 越界路径".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("工作区路径必须是绝对路径".to_string());
    }
    if path.parent().is_none() {
        return Err("工作区路径不能是文件系统根目录".to_string());
    }
    let resolved = canonicalize_if_exists(&path);
    if resolved.parent().is_none() {
        return Err("工作区路径不能是文件系统根目录".to_string());
    }
    let display = host_path(&resolved);
    Ok((resolved, display))
}

fn validate_cwd(workspace_canonical: &Path, raw_cwd: Option<&str>) -> Result<String, String> {
    let Some(trimmed) = raw_cwd.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(host_path(workspace_canonical));
    };
    if contains_control_chars(trimmed) {
        return Err("会话工作目录包含非法控制字符".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("会话工作目录安全拦截：禁止包含 .. 越界路径".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    let joined = if candidate.is_absolute() {
        candidate
    } else {
        workspace_canonical.join(candidate)
    };
    let resolved = canonicalize_if_exists(&joined);
    if !path_within_workspace(&resolved, workspace_canonical) {
        return Err("会话工作目录必须位于当前工作区边界内".to_string());
    }
    Ok(host_path(&resolved))
}

fn validate_provider(raw: &str) -> Result<&'static str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) {
        return Err("休眠会话提供方不能为空或包含控制字符".to_string());
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => Ok("claude"),
        "codex" | "codex-acp" => Ok("codex"),
        "pi" => Ok("pi"),
        "shell" | "terminal" => Ok("shell"),
        other => Err(format!("不支持的休眠会话提供方：{other}")),
    }
}

fn validate_record_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_ID_LEN
        || contains_control_chars(trimmed)
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
    {
        return Err("休眠会话标识无效或包含非法字符".to_string());
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
    {
        return Err("休眠会话标识仅支持英文字母、数字、点号、下划线和连字符".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_native_session_id(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_NATIVE_SESSION_ID_LEN
        || contains_control_chars(trimmed)
        || trimmed.contains("..")
        || trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
    {
        return Err("原生会话 ID 格式无效或包含不安全字符".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_title(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("休眠会话标题不能为空".to_string());
    }
    if trimmed.chars().count() > MAX_TITLE_LEN {
        return Err("休眠会话标题过长（最多 160 个字符）".to_string());
    }
    if contains_control_chars(trimmed) {
        return Err("休眠会话标题不能包含控制字符".to_string());
    }
    if contains_suspected_secret(trimmed) {
        return Err("休眠会话标题不得包含密钥或敏感凭据".to_string());
    }
    Ok(trimmed.to_string())
}

fn is_allowed_command_name(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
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

fn validate_command(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_COMMAND_LEN
        || contains_control_chars(trimmed)
        || contains_parent_traversal(trimmed)
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return Err("休眠会话命令包含非法路径或控制字符".to_string());
    }
    if !is_allowed_command_name(trimmed) {
        return Err(format!("不允许保存未受信任的休眠会话命令：{trimmed}"));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_args(raw: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let Some(items) = raw else {
        return Ok(Vec::new());
    };
    if items.len() > MAX_ARG_COUNT {
        return Err("休眠会话启动参数数量超出上限".to_string());
    }
    let mut validated = Vec::with_capacity(items.len());
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > MAX_ARG_LEN || contains_control_chars(trimmed) {
            return Err("休眠会话启动参数过长或包含非法控制字符".to_string());
        }
        if contains_parent_traversal(trimmed) {
            return Err("休眠会话启动参数禁止包含 .. 路径遍历".to_string());
        }
        if contains_suspected_secret(trimmed) {
            return Err("休眠会话启动参数不得包含密钥或敏感凭据".to_string());
        }
        validated.push(trimmed.to_string());
    }
    Ok(validated)
}

fn validate_reason(raw: Option<String>) -> Result<String, String> {
    let Some(value) = raw else {
        return Ok("manual_park".to_string());
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok("manual_park".to_string());
    }
    if trimmed.len() > MAX_REASON_LEN || contains_control_chars(trimmed) {
        return Err("休眠原因包含非法控制字符或超出长度限制".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    match lower.as_str() {
        "app_exit" | "workspace_switch" | "window_reload" | "manual_park" | "detached"
        | "idle_sleep" => Ok(lower),
        other => Err(format!("不支持的休眠原因：{other}")),
    }
}

fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析休眠会话文件的父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建休眠会话存储目录：{error}"))?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(SLEEPING_SESSIONS_FILENAME);
    let tmp_path = parent.join(format!(
        ".{file_name}.{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入休眠会话临时文件失败：{error}"));
    }

    if let Err(error) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换休眠会话文件失败：{error}"));
    }
    Ok(())
}

fn load_store_unlocked(app_data_dir: &Path) -> SleepingSessionsStore {
    let path = store_file_path(app_data_dir);
    let Ok(raw) = fs::read_to_string(path) else {
        return SleepingSessionsStore::default();
    };
    serde_json::from_str::<SleepingSessionsStore>(&raw).unwrap_or_default()
}

fn save_store_unlocked(app_data_dir: &Path, store: &SleepingSessionsStore) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(store)
        .map_err(|error| format!("序列化休眠会话数据失败：{error}"))?;
    atomic_write_bytes(&store_file_path(app_data_dir), &bytes)
}

fn prune_and_cap_records(records: &mut Vec<SleepingSessionRecord>, now_ms: i64) -> bool {
    let before_len = records.len();
    records.retain(|record| {
        record.last_active_at > 0
            && now_ms.saturating_sub(record.last_active_at) <= SLEEPING_SESSION_TTL_MS
    });
    records.sort_by(|a, b| {
        b.last_active_at
            .cmp(&a.last_active_at)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    if records.len() > MAX_SLEEPING_SESSIONS {
        records.truncate(MAX_SLEEPING_SESSIONS);
    }
    records.len() != before_len
}

fn workspace_filter_matches(record: &SleepingSessionRecord, target_workspace: &Path) -> bool {
    let record_ws_key = normalized_path_key(Path::new(&record.workspace_root));
    let target_ws_key = normalized_path_key(target_workspace);
    record_ws_key == target_ws_key
}

pub(crate) fn list_sleeping_sessions_in_dir(
    app_data_dir: &Path,
    workspace_root: Option<&str>,
    now_ms: i64,
) -> Result<Vec<SleepingSessionRecord>, String> {
    let target_ws = match workspace_root
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_workspace_root(raw)?.0),
        None => None,
    };

    let _guard = store_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut store = load_store_unlocked(app_data_dir);
    let pruned = prune_and_cap_records(&mut store.records, now_ms);
    if pruned && store_file_path(app_data_dir).exists() {
        let _ = save_store_unlocked(app_data_dir, &store);
    }

    let records = match target_ws {
        Some(ref ws) => store
            .records
            .into_iter()
            .filter(|record| workspace_filter_matches(record, ws))
            .collect(),
        None => store.records,
    };
    Ok(records)
}

pub(crate) fn upsert_sleeping_session_in_dir(
    app_data_dir: &Path,
    input: SleepingSessionUpsertInput,
    now_ms: i64,
) -> Result<Vec<SleepingSessionRecord>, String> {
    let (workspace_canonical, workspace_display) = validate_workspace_root(&input.workspace_root)?;
    let provider = validate_provider(&input.provider)?.to_string();
    let native_session_id = validate_native_session_id(input.native_session_id)?;
    let title = validate_title(&input.title)?;
    let command = validate_command(input.command)?;
    let args = validate_args(input.args)?;
    let cwd = validate_cwd(&workspace_canonical, input.cwd.as_deref())?;
    let reason = validate_reason(input.reason)?;
    let explicit_id = match input.id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(raw) => Some(validate_record_id(raw)?),
        None => None,
    };

    let _guard = store_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut store = load_store_unlocked(app_data_dir);
    store.version = STORE_VERSION;
    prune_and_cap_records(&mut store.records, now_ms);

    let target_ws_key = normalized_path_key(&workspace_canonical);
    let existing_index = store.records.iter().position(|record| {
        if let Some(ref wanted_id) = explicit_id {
            if &record.id == wanted_id {
                return true;
            }
        }
        if let Some(ref wanted_native) = native_session_id {
            return record.provider == provider
                && record.native_session_id.as_deref() == Some(wanted_native.as_str())
                && normalized_path_key(Path::new(&record.workspace_root)) == target_ws_key;
        }
        false
    });

    if let Some(index) = existing_index {
        let existing = &mut store.records[index];
        existing.workspace_root = workspace_display;
        existing.provider = provider;
        existing.native_session_id = native_session_id;
        existing.title = title;
        existing.command = command;
        existing.args = args;
        existing.cwd = cwd;
        existing.reason = reason;
        existing.last_active_at = now_ms;
    } else {
        let id = explicit_id.unwrap_or_else(|| format!("sleep-{}", uuid::Uuid::new_v4().simple()));
        store.records.push(SleepingSessionRecord {
            id,
            workspace_root: workspace_display,
            provider,
            native_session_id,
            title,
            command,
            args,
            cwd,
            reason,
            last_active_at: now_ms,
            created_at: now_ms,
        });
    }

    prune_and_cap_records(&mut store.records, now_ms);
    save_store_unlocked(app_data_dir, &store)?;
    Ok(store.records)
}

pub(crate) fn remove_sleeping_session_in_dir(
    app_data_dir: &Path,
    id: &str,
    now_ms: i64,
) -> Result<Vec<SleepingSessionRecord>, String> {
    let valid_id = validate_record_id(id)?;

    let _guard = store_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut store = load_store_unlocked(app_data_dir);
    store.version = STORE_VERSION;
    store.records.retain(|record| record.id != valid_id);
    prune_and_cap_records(&mut store.records, now_ms);
    save_store_unlocked(app_data_dir, &store)?;
    Ok(store.records)
}

#[tauri::command]
pub async fn butler_sleeping_sessions_list(
    app: tauri::AppHandle,
    workspace_root: Option<String>,
) -> Result<Vec<SleepingSessionRecord>, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        list_sleeping_sessions_in_dir(&app_data_dir, workspace_root.as_deref(), now_epoch_ms())
    })
    .await
    .map_err(|error| format!("读取休眠会话任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_sleeping_sessions_upsert(
    app: tauri::AppHandle,
    input: SleepingSessionUpsertInput,
) -> Result<Vec<SleepingSessionRecord>, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        upsert_sleeping_session_in_dir(&app_data_dir, input, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("保存休眠会话任务失败：{error}"))?
}

#[tauri::command]
pub async fn butler_sleeping_sessions_remove(
    app: tauri::AppHandle,
    id: String,
) -> Result<Vec<SleepingSessionRecord>, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
        remove_sleeping_session_in_dir(&app_data_dir, &id, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("移除休眠会话任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rcx-session-survival-{label}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn sample_input(
        workspace: &Path,
        id: Option<&str>,
        provider: &str,
    ) -> SleepingSessionUpsertInput {
        SleepingSessionUpsertInput {
            id: id.map(str::to_string),
            workspace_root: host_path(workspace),
            provider: provider.to_string(),
            native_session_id: Some("sess_abc-123".to_string()),
            title: "Fix flaky integration test".to_string(),
            command: Some("claude".to_string()),
            args: Some(vec!["--resume".to_string(), "sess_abc-123".to_string()]),
            cwd: None,
            reason: Some("app_exit".to_string()),
        }
    }

    #[test]
    fn atomic_persistence_roundtrip_and_remove_leave_no_tmp_files() {
        let app_dir = make_temp_dir("atomic-app");
        let ws_dir = make_temp_dir("atomic-ws");
        let t0 = 1_750_000_000_000_i64;

        let saved = upsert_sleeping_session_in_dir(
            &app_dir,
            sample_input(&ws_dir, Some("sleep-1"), "claude-code"),
            t0,
        )
        .expect("upsert should succeed");
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].id, "sleep-1");
        assert_eq!(saved[0].provider, "claude");
        assert_eq!(saved[0].created_at, t0);
        assert_eq!(saved[0].last_active_at, t0);

        // Verify store file exists and no stale `.tmp` files remain.
        let store_path = store_file_path(&app_dir);
        assert!(store_path.is_file());
        let left_tmp = fs::read_dir(&app_dir)
            .expect("read app_dir")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!left_tmp, "no leftover tmp files after atomic rename");

        // Update existing record preserves created_at and advances last_active_at.
        let mut updated_input = sample_input(&ws_dir, Some("sleep-1"), "claude");
        updated_input.title = "Updated session title".to_string();
        let updated = upsert_sleeping_session_in_dir(&app_dir, updated_input, t0 + 5_000)
            .expect("update should succeed");
        assert_eq!(updated.len(), 1);
        assert_eq!(updated[0].title, "Updated session title");
        assert_eq!(updated[0].created_at, t0);
        assert_eq!(updated[0].last_active_at, t0 + 5_000);

        let remaining = remove_sleeping_session_in_dir(&app_dir, "sleep-1", t0 + 10_000)
            .expect("remove should succeed");
        assert!(remaining.is_empty());

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn workspace_filtering_respects_directory_boundaries() {
        let app_dir = make_temp_dir("ws-filter-app");
        let parent = make_temp_dir("ws-filter-root");
        let ws_a = parent.join("repo");
        let ws_a_sub = ws_a.join("packages").join("web");
        let ws_sibling = parent.join("repo-other");
        fs::create_dir_all(&ws_a_sub).expect("create ws_a_sub");
        fs::create_dir_all(&ws_sibling).expect("create ws_sibling");
        let now = 1_750_000_000_000_i64;

        let mut in_a = sample_input(&ws_a, Some("sess-a"), "claude");
        in_a.cwd = Some(host_path(&ws_a_sub));
        upsert_sleeping_session_in_dir(&app_dir, in_a, now).expect("upsert A");

        let mut in_sibling = sample_input(&ws_sibling, Some("sess-sibling"), "codex");
        in_sibling.native_session_id = Some("thr_sibling".to_string());
        in_sibling.command = Some("codex".to_string());
        in_sibling.args = Some(vec!["resume".to_string(), "thr_sibling".to_string()]);
        upsert_sleeping_session_in_dir(&app_dir, in_sibling, now + 1000).expect("upsert sibling");

        let all = list_sleeping_sessions_in_dir(&app_dir, None, now + 2000).expect("list all");
        assert_eq!(all.len(), 2);

        let only_a = list_sleeping_sessions_in_dir(&app_dir, Some(&host_path(&ws_a)), now + 2000)
            .expect("list ws_a");
        assert_eq!(only_a.len(), 1);
        assert_eq!(only_a[0].id, "sess-a");

        let only_sibling =
            list_sleeping_sessions_in_dir(&app_dir, Some(&host_path(&ws_sibling)), now + 2000)
                .expect("list sibling");
        assert_eq!(only_sibling.len(), 1);
        assert_eq!(only_sibling[0].id, "sess-sibling");

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn seven_day_ttl_pruning_removes_expired_and_keeps_fresh() {
        let app_dir = make_temp_dir("ttl-app");
        let ws_dir = make_temp_dir("ttl-ws");
        let t0 = 1_750_000_000_000_i64;

        upsert_sleeping_session_in_dir(
            &app_dir,
            sample_input(&ws_dir, Some("old-session"), "claude"),
            t0,
        )
        .expect("upsert old");

        let mut fresh_input = sample_input(&ws_dir, Some("fresh-session"), "pi");
        fresh_input.native_session_id = Some("pi_fresh_1".to_string());
        fresh_input.command = Some("pi".to_string());
        fresh_input.args = Some(vec!["--session".to_string(), "pi_fresh_1".to_string()]);
        upsert_sleeping_session_in_dir(&app_dir, fresh_input, t0 + 2_000).expect("upsert fresh");

        let after_ttl = t0 + SLEEPING_SESSION_TTL_MS + 1;
        let listed =
            list_sleeping_sessions_in_dir(&app_dir, None, after_ttl).expect("list after ttl");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "fresh-session");

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn max_entry_cap_keeps_newest_fifty_sessions() {
        let app_dir = make_temp_dir("cap-app");
        let ws_dir = make_temp_dir("cap-ws");
        let base_ts = 1_750_000_000_000_i64;

        for idx in 0..60 {
            let mut input = sample_input(&ws_dir, Some(&format!("sess-{idx:03}")), "shell");
            input.native_session_id = None;
            input.command = Some("pwsh".to_string());
            input.args = Some(Vec::new());
            input.title = format!("Terminal #{idx}");
            upsert_sleeping_session_in_dir(&app_dir, input, base_ts + idx * 1_000)
                .expect("upsert within loop");
        }

        let listed =
            list_sleeping_sessions_in_dir(&app_dir, None, base_ts + 70_000).expect("list capped");
        assert_eq!(listed.len(), MAX_SLEEPING_SESSIONS);
        assert_eq!(listed[0].id, "sess-059");
        assert_eq!(listed[MAX_SLEEPING_SESSIONS - 1].id, "sess-010");

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
    }

    #[test]
    fn rejects_control_chars_traversal_invalid_provider_and_secrets() {
        let app_dir = make_temp_dir("sec-app");
        let ws_dir = make_temp_dir("sec-ws");
        let other_dir = make_temp_dir("sec-outside");
        let now = 1_750_000_000_000_i64;

        // Control character in workspace_root
        let mut bad_ctrl = sample_input(&ws_dir, Some("ctrl-1"), "claude");
        bad_ctrl.workspace_root = format!("{}\n/evil", host_path(&ws_dir));
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_ctrl, now).is_err());

        // Path traversal in workspace_root
        let mut bad_trav = sample_input(&ws_dir, Some("trav-1"), "claude");
        bad_trav.workspace_root = format!("{}/../escape", host_path(&ws_dir));
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_trav, now).is_err());

        // cwd outside workspace_root
        let mut bad_cwd = sample_input(&ws_dir, Some("cwd-1"), "claude");
        bad_cwd.cwd = Some(host_path(&other_dir));
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_cwd, now).is_err());

        // Unsupported provider
        let bad_provider = sample_input(&ws_dir, Some("prov-1"), "evil-bin");
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_provider, now).is_err());

        // Unsafe native_session_id (flag injection & traversal)
        let mut bad_flag_sid = sample_input(&ws_dir, Some("sid-1"), "claude");
        bad_flag_sid.native_session_id = Some("--eval=evil".to_string());
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_flag_sid, now).is_err());

        let mut bad_trav_sid = sample_input(&ws_dir, Some("sid-2"), "claude");
        bad_trav_sid.native_session_id = Some("../etc/passwd".to_string());
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_trav_sid, now).is_err());

        // Secret material in title or args
        let mut bad_secret_title = sample_input(&ws_dir, Some("sec-1"), "claude");
        bad_secret_title.title = "Use key sk-live-secret-12345".to_string();
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_secret_title, now).is_err());

        let mut bad_secret_inline = sample_input(&ws_dir, Some("sec-inline"), "claude");
        bad_secret_inline.title = "key=sk-proj-abcdef123456".to_string();
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_secret_inline, now).is_err());

        let mut bad_secret_arg = sample_input(&ws_dir, Some("sec-2"), "claude");
        bad_secret_arg.args = Some(vec!["token=ghp_1234567890".to_string()]);
        assert!(upsert_sleeping_session_in_dir(&app_dir, bad_secret_arg, now).is_err());

        // Benign titles & CLI args containing "sk-" inside ordinary words must succeed
        let mut benign_words = sample_input(&ws_dir, Some("benign-sk-words"), "claude");
        benign_words.title = "Fix task-123 desk-layout disk-usage flask-api".to_string();
        benign_words.args = Some(vec![
            "--ask-mode".to_string(),
            "--task-id".to_string(),
            "task-123".to_string(),
        ]);
        let saved_benign = upsert_sleeping_session_in_dir(&app_dir, benign_words, now)
            .expect("benign words containing sk- should not be rejected");
        assert_eq!(saved_benign.len(), 1);
        assert_eq!(
            saved_benign[0].title,
            "Fix task-123 desk-layout disk-usage flask-api"
        );

        // Control char or traversal in remove id
        assert!(remove_sleeping_session_in_dir(&app_dir, "../bad", now).is_err());
        assert!(remove_sleeping_session_in_dir(&app_dir, "id\x00null", now).is_err());

        let _ = fs::remove_dir_all(app_dir);
        let _ = fs::remove_dir_all(ws_dir);
        let _ = fs::remove_dir_all(other_dir);
    }
}
