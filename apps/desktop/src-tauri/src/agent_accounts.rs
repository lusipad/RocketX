use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const AGENT_PROFILES_ROOT_DIR: &str = "agent_profiles";
const PROFILES_MANIFEST_FILE: &str = "profiles.json";
const CLAUDE_POINTER_FILE: &str = "selected-host";
const CODEX_CONFIG_FILENAME: &str = "config.toml";
const CODEX_AUTH_FILENAME: &str = "auth.json";
const MAX_PROFILE_ID_LEN: usize = 64;
const MAX_PROFILE_LABEL_LEN: usize = 80;
const MAX_ACCOUNT_HINT_LEN: usize = 120;
const MAX_LOCAL_TELEMETRY_BYTES: u64 = 128 * 1024;
const STALE_QUOTA_THRESHOLD_MS: i64 = 15 * 60 * 1000;

static PROFILES_IO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn profiles_lock() -> &'static Mutex<()> {
    PROFILES_IO_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccountProfile {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub account_hint: Option<String>,
    pub config_dir: String,
    pub has_auth_state: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccountProfilesSnapshot {
    pub profiles: Vec<AgentAccountProfile>,
    pub active_claude_profile_id: Option<String>,
    pub active_codex_profile_id: Option<String>,
    pub claude_pointer_path: String,
    pub claude_pointer_target: Option<String>,
    pub profiles_root_dir: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileUpsertInput {
    pub provider: String,
    pub id: Option<String>,
    pub label: String,
    pub account_hint: Option<String>,
    pub select_after_save: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub id: String,
    pub label: String,
    pub window_minutes: Option<u32>,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub reset_at_ms: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQuotaSnapshot {
    pub provider: String,
    pub profile_id: Option<String>,
    pub profile_label: Option<String>,
    pub plan_type: Option<String>,
    pub source: String,
    pub status: String,
    pub fetched_at_ms: i64,
    pub retry_after_ms: Option<i64>,
    pub stale: bool,
    pub note: Option<String>,
    pub windows: Vec<QuotaWindow>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProfileRecord {
    id: String,
    provider: String,
    label: String,
    account_hint: Option<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProfilesManifest {
    version: u32,
    active_claude_profile_id: Option<String>,
    active_codex_profile_id: Option<String>,
    profiles: Vec<StoredProfileRecord>,
    updated_at: i64,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn app_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("无法获取应用数据目录：{error}"))
}

fn profiles_root(base_dir: &Path) -> PathBuf {
    base_dir.join(AGENT_PROFILES_ROOT_DIR)
}

fn provider_dir(base_dir: &Path, provider: &str) -> PathBuf {
    profiles_root(base_dir).join(provider)
}

fn claude_pointer_path(base_dir: &Path) -> PathBuf {
    provider_dir(base_dir, "claude").join(CLAUDE_POINTER_FILE)
}

fn manifest_path(base_dir: &Path) -> PathBuf {
    profiles_root(base_dir).join(PROFILES_MANIFEST_FILE)
}

pub(crate) fn normalize_provider(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "claude" => Ok("claude"),
        "codex" => Ok("codex"),
        other => Err(format!("不支持的 AI 账号提供方：{other}")),
    }
}

fn is_windows_reserved_name(lower: &str) -> bool {
    matches!(
        lower,
        "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    )
}

pub(crate) fn validate_profile_id(raw: &str) -> Result<String, String> {
    if raw.is_empty()
        || raw.len() > MAX_PROFILE_ID_LEN
        || raw.contains("..")
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains(':')
        || raw.chars().any(char::is_control)
    {
        return Err("账号标识包含非法路径字符或超出长度限制".to_string());
    }
    let trimmed = raw.trim();
    if trimmed != raw || trimmed.is_empty() {
        return Err("账号标识不能包含首尾空白字符".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let mut chars = lower.chars();
    let Some(first) = chars.next() else {
        return Err("账号标识不能为空".to_string());
    };
    if !first.is_ascii_alphanumeric() {
        return Err("账号标识必须以英文字母或数字开头".to_string());
    }
    if !chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_')) {
        return Err("账号标识仅支持英文字母、数字、连字符和下划线".to_string());
    }
    if lower == CLAUDE_POINTER_FILE || is_windows_reserved_name(&lower) {
        return Err("账号标识使用了系统保留名称，请换一个名称".to_string());
    }
    Ok(lower)
}

fn derive_profile_id(label: &str, existing_ids: &[String]) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in label.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if matches!(ch, ' ' | '-' | '_' | '.') && !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 32 {
            break;
        }
    }
    let base = slug.trim_matches('-').to_string();
    let seed = if base.is_empty()
        || base == CLAUDE_POINTER_FILE
        || is_windows_reserved_name(&base)
        || !base
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        let short = uuid::Uuid::new_v4().simple().to_string();
        format!("acct-{}", &short[..8])
    } else {
        base
    };
    if !existing_ids.iter().any(|id| id == &seed) {
        return seed;
    }
    for idx in 2..=999 {
        let candidate = format!("{seed}-{idx}");
        if candidate.len() <= MAX_PROFILE_ID_LEN && !existing_ids.iter().any(|id| id == &candidate)
        {
            return candidate;
        }
    }
    let short = uuid::Uuid::new_v4().simple().to_string();
    format!("acct-{}", &short[..8])
}

fn validate_label(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("账号名称不能为空".to_string());
    }
    if trimmed.chars().count() > MAX_PROFILE_LABEL_LEN {
        return Err("账号名称过长（最多 80 个字符）".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("账号名称不能包含控制字符".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_account_hint(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_ACCOUNT_HINT_LEN {
        return Err("账号备注过长（最多 120 个字符）".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("账号备注不能包含控制字符".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("sk-")
        || lower.starts_with("ghp_")
        || lower.starts_with("bearer ")
        || lower.contains("-----begin ")
    {
        return Err("账号备注仅用于记录邮箱或套餐说明，请勿填写密钥或凭据".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn resolved_profile_dir(base_dir: &Path, provider: &str, safe_id: &str) -> Result<PathBuf, String> {
    let valid_provider = normalize_provider(provider)?;
    let valid_id = validate_profile_id(safe_id)?;
    let parent = provider_dir(base_dir, valid_provider);
    let target = parent.join(&valid_id);
    if target.parent() != Some(parent.as_path()) {
        return Err("检测到越界账号目录路径，已拒绝操作".to_string());
    }
    Ok(target)
}

fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析目标文件的父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建账号配置目录：{error}"))?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(
        ".{file_name}.{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    if let Err(error) = fs::write(&tmp_path, bytes) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败：{error}"));
    }
    if let Err(error) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换文件失败：{error}"));
    }
    Ok(())
}

fn write_claude_pointer_atomic(base_dir: &Path, target_dir: Option<&Path>) -> Result<(), String> {
    let pointer = claude_pointer_path(base_dir);
    match target_dir {
        Some(dir) => {
            let normalized = crate::native::process::host_path(dir);
            atomic_write_bytes(&pointer, normalized.as_bytes())
        }
        None => match fs::remove_file(&pointer) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("移除 Claude 账号指针失败：{error}")),
        },
    }
}

fn read_claude_pointer_target(base_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(claude_pointer_path(base_dir)).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                let drive = std::env::var_os("HOMEDRIVE")?;
                let path = std::env::var_os("HOMEPATH")?;
                let mut combined = PathBuf::from(drive);
                combined.push(path);
                combined.is_absolute().then_some(combined)
            })
            .or_else(|| {
                std::env::var_os("HOME")
                    .map(PathBuf::from)
                    .filter(|p| p.is_absolute())
            })
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    }
}

fn detect_system_codex_home(base_dir: &Path) -> Option<PathBuf> {
    let managed_codex_root = provider_dir(base_dir, "codex");
    if let Some(env_home) = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
    {
        if !env_home.starts_with(&managed_codex_root) {
            return Some(env_home);
        }
    }
    user_home_dir()
        .map(|home| home.join(".codex"))
        .filter(|dir| dir.is_dir())
}

/// Mirror ONLY non-secret `config.toml` into an isolated Codex profile home.
/// Strictly NEVER reads, touches, or copies `auth.json` or any credential file.
pub(crate) fn mirror_codex_non_secret_config(
    source_codex_home: Option<&Path>,
    profile_dir: &Path,
) -> Result<bool, String> {
    fs::create_dir_all(profile_dir).map_err(|error| format!("创建 Codex 隔离目录失败：{error}"))?;
    let Some(source_home) = source_codex_home else {
        return Ok(false);
    };
    let src_config = source_home.join(CODEX_CONFIG_FILENAME);
    let dst_config = profile_dir.join(CODEX_CONFIG_FILENAME);
    if !src_config.is_file() || dst_config.exists() {
        return Ok(false);
    }
    // Defensive check: never read anything named auth.json.
    if src_config
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(CODEX_AUTH_FILENAME))
    {
        return Ok(false);
    }
    let meta = fs::metadata(&src_config)
        .map_err(|error| format!("读取系统 Codex 配置元信息失败：{error}"))?;
    if meta.len() > MAX_LOCAL_TELEMETRY_BYTES {
        return Ok(false);
    }
    let bytes = fs::read(&src_config)
        .map_err(|error| format!("读取系统 Codex config.toml 失败：{error}"))?;
    atomic_write_bytes(&dst_config, &bytes)?;
    Ok(true)
}

fn has_profile_auth_state(provider: &str, profile_dir: &Path) -> bool {
    match provider {
        "claude" => {
            profile_dir.join(".credentials.json").is_file()
                || profile_dir.join("credentials.json").is_file()
                || profile_dir.join(".claude.json").is_file()
        }
        "codex" => profile_dir.join(CODEX_AUTH_FILENAME).is_file(),
        _ => false,
    }
}

fn load_manifest(base_dir: &Path) -> Result<StoredProfilesManifest, String> {
    let path = manifest_path(base_dir);
    let raw = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(StoredProfilesManifest {
                version: 1,
                active_claude_profile_id: None,
                active_codex_profile_id: None,
                profiles: Vec::new(),
                updated_at: now_epoch_ms(),
            });
        }
        Err(error) => return Err(format!("读取账号配置清单失败：{error}")),
    };
    serde_json::from_str::<StoredProfilesManifest>(&raw)
        .map_err(|error| format!("账号配置清单格式无效：{error}"))
}

fn save_manifest(base_dir: &Path, manifest: &StoredProfilesManifest) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|error| format!("序列化账号配置清单失败：{error}"))?;
    atomic_write_bytes(&manifest_path(base_dir), &bytes)
}

fn build_snapshot(
    base_dir: &Path,
    manifest: &StoredProfilesManifest,
) -> Result<AgentAccountProfilesSnapshot, String> {
    let mut profiles = Vec::with_capacity(manifest.profiles.len());
    for item in &manifest.profiles {
        let Ok(dir) = resolved_profile_dir(base_dir, &item.provider, &item.id) else {
            continue;
        };
        profiles.push(AgentAccountProfile {
            id: item.id.clone(),
            provider: item.provider.clone(),
            label: item.label.clone(),
            account_hint: item.account_hint.clone(),
            config_dir: crate::native::process::host_path(&dir),
            has_auth_state: has_profile_auth_state(&item.provider, &dir),
            created_at: item.created_at,
            updated_at: item.updated_at,
        });
    }
    let pointer_path = claude_pointer_path(base_dir);
    Ok(AgentAccountProfilesSnapshot {
        profiles,
        active_claude_profile_id: manifest.active_claude_profile_id.clone(),
        active_codex_profile_id: manifest.active_codex_profile_id.clone(),
        claude_pointer_path: crate::native::process::host_path(&pointer_path),
        claude_pointer_target: read_claude_pointer_target(base_dir),
        profiles_root_dir: crate::native::process::host_path(&profiles_root(base_dir)),
        updated_at: manifest.updated_at,
    })
}

pub(crate) fn list_profiles_in_root(
    base_dir: &Path,
) -> Result<AgentAccountProfilesSnapshot, String> {
    let _guard = profiles_lock()
        .lock()
        .map_err(|_| "账号配置锁不可用".to_string())?;
    let manifest = load_manifest(base_dir)?;
    build_snapshot(base_dir, &manifest)
}

pub(crate) fn upsert_profile_in_root(
    base_dir: &Path,
    input: AgentProfileUpsertInput,
    system_codex_home_override: Option<&Path>,
) -> Result<AgentAccountProfilesSnapshot, String> {
    let _guard = profiles_lock()
        .lock()
        .map_err(|_| "账号配置锁不可用".to_string())?;
    let provider = normalize_provider(&input.provider)?;
    let label = validate_label(&input.label)?;
    let account_hint = validate_account_hint(input.account_hint)?;

    let mut manifest = load_manifest(base_dir)?;
    let existing_provider_ids: Vec<String> = manifest
        .profiles
        .iter()
        .filter(|item| item.provider == provider)
        .map(|item| item.id.clone())
        .collect();

    let safe_id = match input.id.as_deref() {
        Some(raw) if !raw.is_empty() => validate_profile_id(raw)?,
        _ => derive_profile_id(&label, &existing_provider_ids),
    };

    let profile_dir = resolved_profile_dir(base_dir, provider, &safe_id)?;
    fs::create_dir_all(&profile_dir).map_err(|error| format!("创建账号隔离目录失败：{error}"))?;

    if provider == "codex" {
        let detected_system = if system_codex_home_override.is_some() {
            None
        } else {
            detect_system_codex_home(base_dir)
        };
        let source_home = system_codex_home_override.or(detected_system.as_deref());
        let _ = mirror_codex_non_secret_config(source_home, &profile_dir)?;
    }

    let now = now_epoch_ms();
    if let Some(existing) = manifest
        .profiles
        .iter_mut()
        .find(|item| item.provider == provider && item.id == safe_id)
    {
        existing.label = label;
        existing.account_hint = account_hint;
        existing.updated_at = now;
    } else {
        manifest.profiles.push(StoredProfileRecord {
            id: safe_id.clone(),
            provider: provider.to_string(),
            label,
            account_hint,
            created_at: now,
            updated_at: now,
        });
    }

    let should_select = input.select_after_save.unwrap_or(false)
        || match provider {
            "claude" => manifest.active_claude_profile_id.is_none(),
            "codex" => manifest.active_codex_profile_id.is_none(),
            _ => false,
        };

    if should_select {
        match provider {
            "claude" => {
                write_claude_pointer_atomic(base_dir, Some(&profile_dir))?;
                manifest.active_claude_profile_id = Some(safe_id);
            }
            "codex" => {
                manifest.active_codex_profile_id = Some(safe_id);
            }
            _ => {}
        }
    }

    manifest.version = 1;
    manifest.updated_at = now;
    save_manifest(base_dir, &manifest)?;
    build_snapshot(base_dir, &manifest)
}

pub(crate) fn select_profile_in_root(
    base_dir: &Path,
    provider_raw: &str,
    profile_id_raw: &str,
    system_codex_home_override: Option<&Path>,
) -> Result<AgentAccountProfilesSnapshot, String> {
    let _guard = profiles_lock()
        .lock()
        .map_err(|_| "账号配置锁不可用".to_string())?;
    let provider = normalize_provider(provider_raw)?;
    let safe_id = validate_profile_id(profile_id_raw)?;

    let mut manifest = load_manifest(base_dir)?;
    let exists = manifest
        .profiles
        .iter()
        .any(|item| item.provider == provider && item.id == safe_id);
    if !exists {
        return Err("未找到指定的账号配置".to_string());
    }

    let profile_dir = resolved_profile_dir(base_dir, provider, &safe_id)?;
    fs::create_dir_all(&profile_dir).map_err(|error| format!("准备账号隔离目录失败：{error}"))?;

    if provider == "codex" {
        let detected_system = if system_codex_home_override.is_some() {
            None
        } else {
            detect_system_codex_home(base_dir)
        };
        let source_home = system_codex_home_override.or(detected_system.as_deref());
        let _ = mirror_codex_non_secret_config(source_home, &profile_dir)?;
        manifest.active_codex_profile_id = Some(safe_id);
    } else {
        write_claude_pointer_atomic(base_dir, Some(&profile_dir))?;
        manifest.active_claude_profile_id = Some(safe_id);
    }

    manifest.version = 1;
    manifest.updated_at = now_epoch_ms();
    save_manifest(base_dir, &manifest)?;
    build_snapshot(base_dir, &manifest)
}

pub(crate) fn delete_profile_in_root(
    base_dir: &Path,
    provider_raw: &str,
    profile_id_raw: &str,
) -> Result<AgentAccountProfilesSnapshot, String> {
    let _guard = profiles_lock()
        .lock()
        .map_err(|_| "账号配置锁不可用".to_string())?;
    let provider = normalize_provider(provider_raw)?;
    let safe_id = validate_profile_id(profile_id_raw)?;

    let mut manifest = load_manifest(base_dir)?;
    let prev_len = manifest.profiles.len();
    manifest
        .profiles
        .retain(|item| !(item.provider == provider && item.id == safe_id));
    if manifest.profiles.len() == prev_len {
        return Err("未找到要删除的账号配置".to_string());
    }

    let profile_dir = resolved_profile_dir(base_dir, provider, &safe_id)?;
    if profile_dir.exists() {
        fs::remove_dir_all(&profile_dir)
            .map_err(|error| format!("删除账号隔离目录失败：{error}"))?;
    }

    let fallback_id = manifest
        .profiles
        .iter()
        .find(|item| item.provider == provider)
        .map(|item| item.id.clone());

    match provider {
        "claude" => {
            if manifest.active_claude_profile_id.as_deref() == Some(safe_id.as_str()) {
                if let Some(ref next_id) = fallback_id {
                    let next_dir = resolved_profile_dir(base_dir, "claude", next_id)?;
                    fs::create_dir_all(&next_dir)
                        .map_err(|error| format!("准备回退账号目录失败：{error}"))?;
                    write_claude_pointer_atomic(base_dir, Some(&next_dir))?;
                } else {
                    write_claude_pointer_atomic(base_dir, None)?;
                }
                manifest.active_claude_profile_id = fallback_id;
            }
        }
        "codex" => {
            if manifest.active_codex_profile_id.as_deref() == Some(safe_id.as_str()) {
                manifest.active_codex_profile_id = fallback_id;
            }
        }
        _ => {}
    }

    manifest.version = 1;
    manifest.updated_at = now_epoch_ms();
    save_manifest(base_dir, &manifest)?;
    build_snapshot(base_dir, &manifest)
}

pub(crate) fn active_profile_env_in_root(base_dir: &Path) -> Vec<(String, String)> {
    let mut vars = Vec::new();
    let pointer_path = claude_pointer_path(base_dir);
    vars.push((
        "ROCKETX_CLAUDE_PROFILE_POINTER".to_string(),
        crate::native::process::host_path(&pointer_path),
    ));

    let Ok(_guard) = profiles_lock().lock() else {
        return vars;
    };
    let Ok(manifest) = load_manifest(base_dir) else {
        return vars;
    };

    if let Some(claude_id) = manifest.active_claude_profile_id.as_deref() {
        if let Ok(dir) = resolved_profile_dir(base_dir, "claude", claude_id) {
            if dir.is_dir() || fs::create_dir_all(&dir).is_ok() {
                vars.push((
                    "CLAUDE_CONFIG_DIR".to_string(),
                    crate::native::process::host_path(&dir),
                ));
            }
        }
    }

    if let Some(codex_id) = manifest.active_codex_profile_id.as_deref() {
        if let Ok(dir) = resolved_profile_dir(base_dir, "codex", codex_id) {
            if dir.is_dir() || fs::create_dir_all(&dir).is_ok() {
                vars.push((
                    "CODEX_HOME".to_string(),
                    crate::native::process::host_path(&dir),
                ));
            }
        }
    }

    vars
}

/// Export active multi-account environment variables for PTY launches (`CLAUDE_CONFIG_DIR`,
/// `ROCKETX_CLAUDE_PROFILE_POINTER`, and `CODEX_HOME`).
pub fn active_profile_env_for_pty(app: &tauri::AppHandle) -> Vec<(String, String)> {
    let Ok(base_dir) = app_base_dir(app) else {
        return Vec::new();
    };
    active_profile_env_in_root(&base_dir)
}

fn normalize_percent(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let clamped = value.clamp(0.0, 100.0);
    (clamped * 10.0).round() / 10.0
}

fn normalize_epoch_ms(raw: i64) -> Option<i64> {
    if raw <= 0 {
        return None;
    }
    if raw < 10_000_000_000 {
        // Epoch seconds -> milliseconds
        Some(raw.saturating_mul(1000))
    } else {
        Some(raw)
    }
}

fn read_json_f64(obj: &serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<f64> {
    for key in keys {
        if let Some(val) = obj.get(*key).and_then(serde_json::Value::as_f64) {
            if val.is_finite() {
                return Some(val);
            }
        }
    }
    None
}

fn read_json_i64(obj: &serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(val) = obj.get(*key) {
            if let Some(int_val) = val.as_i64() {
                return Some(int_val);
            }
            if let Some(float_val) = val.as_f64() {
                if float_val.is_finite() {
                    return Some(float_val.round() as i64);
                }
            }
        }
    }
    None
}

fn read_json_safe_short_string(
    obj: &serde_json::Map<String, serde_json::Value>,
    keys: &[&str],
    max_len: usize,
) -> Option<String> {
    for key in keys {
        if let Some(text) = obj.get(*key).and_then(serde_json::Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty()
                && trimmed.chars().count() <= max_len
                && !trimmed.chars().any(char::is_control)
            {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn default_window_label(id: &str) -> String {
    match id {
        "5h" | "session" | "fiveHour" => "5 小时窗口".to_string(),
        "7d" | "weekly" | "sevenDay" => "7 天窗口".to_string(),
        "monthly" | "30d" => "月度额度".to_string(),
        other => other.to_string(),
    }
}

fn parse_quota_window_value(
    val: &serde_json::Value,
    fallback_id: &str,
    fallback_minutes: Option<u32>,
) -> Option<QuotaWindow> {
    let obj = val.as_object()?;
    let used_opt = read_json_f64(
        obj,
        &[
            "usedPercent",
            "used_percent",
            "utilization",
            "percentUsed",
            "percent_used",
        ],
    );
    let rem_opt = read_json_f64(obj, &["remainingPercent", "remaining_percent"]);
    let used_percent = match (used_opt, rem_opt) {
        (Some(u), _) => normalize_percent(u),
        (None, Some(r)) => normalize_percent(100.0 - normalize_percent(r)),
        (None, None) => return None,
    };
    let remaining_percent = normalize_percent(100.0 - used_percent);

    let id = read_json_safe_short_string(obj, &["id", "windowId", "window_id"], 32)
        .unwrap_or_else(|| fallback_id.to_string());
    let label = read_json_safe_short_string(obj, &["label", "name"], 48)
        .unwrap_or_else(|| default_window_label(&id));
    let window_minutes = read_json_i64(obj, &["windowMinutes", "window_minutes"])
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v > 0)
        .or(fallback_minutes);
    let reset_at_ms = read_json_i64(
        obj,
        &[
            "resetAtMs",
            "reset_at_ms",
            "resetsAt",
            "resets_at",
            "resetAt",
        ],
    )
    .and_then(normalize_epoch_ms);

    Some(QuotaWindow {
        id,
        label,
        window_minutes,
        used_percent,
        remaining_percent,
        reset_at_ms,
    })
}

fn parse_local_quota_file(path: &Path) -> Option<serde_json::Map<String, serde_json::Value>> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_LOCAL_TELEMETRY_BYTES {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let parsed = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    parsed.as_object().cloned()
}

fn quota_telemetry_candidates(
    base_dir: &Path,
    provider: &str,
    active_profile_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(dir) = active_profile_dir {
        candidates.push(dir.join("quota-telemetry.json"));
        candidates.push(dir.join("rate-limits.json"));
    }
    let prov_dir = provider_dir(base_dir, provider);
    candidates.push(prov_dir.join("quota-telemetry.json"));
    candidates.push(prov_dir.join("rate-limits.json"));
    candidates
}

fn probe_single_provider_in_root(
    base_dir: &Path,
    manifest: &StoredProfilesManifest,
    provider: &str,
    now_ms: i64,
) -> ProviderQuotaSnapshot {
    let active_id = match provider {
        "claude" => manifest.active_claude_profile_id.clone(),
        "codex" => manifest.active_codex_profile_id.clone(),
        _ => None,
    };
    let active_record = active_id.as_deref().and_then(|id| {
        manifest
            .profiles
            .iter()
            .find(|item| item.provider == provider && item.id == id)
    });
    let active_dir = active_id
        .as_deref()
        .and_then(|id| resolved_profile_dir(base_dir, provider, id).ok());

    for candidate in quota_telemetry_candidates(base_dir, provider, active_dir.as_deref()) {
        let Some(obj) = parse_local_quota_file(&candidate) else {
            continue;
        };

        let mut windows = Vec::new();
        if let Some(arr) = obj.get("windows").and_then(serde_json::Value::as_array) {
            for (idx, item) in arr.iter().take(8).enumerate() {
                if let Some(w) =
                    parse_quota_window_value(item, &format!("window-{}", idx + 1), None)
                {
                    windows.push(w);
                }
            }
        } else {
            for (keys, id, default_minutes) in [
                (
                    &["session", "fiveHour", "five_hour", "5h"][..],
                    "5h",
                    Some(300u32),
                ),
                (
                    &["weekly", "sevenDay", "seven_day", "7d"][..],
                    "7d",
                    Some(10_080u32),
                ),
                (&["monthly", "30d"][..], "monthly", Some(43_200u32)),
            ] {
                for key in keys {
                    if let Some(bucket) = obj.get(*key) {
                        if let Some(w) = parse_quota_window_value(bucket, id, default_minutes) {
                            windows.push(w);
                            break;
                        }
                    }
                }
            }
        }

        let fetched_at_ms = read_json_i64(&obj, &["fetchedAtMs", "fetched_at_ms", "updatedAt"])
            .and_then(normalize_epoch_ms)
            .unwrap_or(now_ms);
        let retry_after_ms =
            read_json_i64(&obj, &["retryAfterMs", "retry_after_ms"]).filter(|v| *v > 0);
        let plan_type = read_json_safe_short_string(&obj, &["planType", "plan_type"], 40);
        let stale = now_ms.saturating_sub(fetched_at_ms) > STALE_QUOTA_THRESHOLD_MS;
        let is_rate_limited =
            retry_after_ms.is_some() || windows.iter().any(|w| w.used_percent >= 100.0);
        let status = if is_rate_limited {
            "rate_limited"
        } else if stale {
            "stale"
        } else if windows.is_empty() {
            "unavailable"
        } else {
            "ok"
        };

        return ProviderQuotaSnapshot {
            provider: provider.to_string(),
            profile_id: active_id,
            profile_label: active_record.map(|r| r.label.clone()),
            plan_type,
            source: "local_telemetry".to_string(),
            status: status.to_string(),
            fetched_at_ms,
            retry_after_ms,
            stale,
            note: if windows.is_empty() {
                Some("本地额度快照尚未包含窗口数据".to_string())
            } else if stale {
                Some("本地额度快照已超过 15 分钟未更新".to_string())
            } else {
                None
            },
            windows,
        };
    }

    ProviderQuotaSnapshot {
        provider: provider.to_string(),
        profile_id: active_id,
        profile_label: active_record.map(|r| r.label.clone()),
        plan_type: None,
        source: "unavailable".to_string(),
        status: "unavailable".to_string(),
        fetched_at_ms: now_ms,
        retry_after_ms: None,
        stale: false,
        note: Some("暂未检测到本地额度记录，使用 CLI 对话后将自动采集更新".to_string()),
        windows: Vec::new(),
    }
}

pub(crate) fn probe_quotas_in_root(
    base_dir: &Path,
    provider_filter: Option<&str>,
    now_ms: i64,
) -> Result<Vec<ProviderQuotaSnapshot>, String> {
    let _guard = profiles_lock()
        .lock()
        .map_err(|_| "账号配置锁不可用".to_string())?;
    let manifest = load_manifest(base_dir)?;
    let providers: Vec<&'static str> =
        match provider_filter.map(str::trim).filter(|v| !v.is_empty()) {
            Some(raw) => vec![normalize_provider(raw)?],
            None => vec!["claude", "codex"],
        };
    Ok(providers
        .into_iter()
        .map(|prov| probe_single_provider_in_root(base_dir, &manifest, prov, now_ms))
        .collect())
}

#[tauri::command]
pub async fn butler_agent_profiles_list(
    app: tauri::AppHandle,
) -> Result<AgentAccountProfilesSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let base_dir = app_base_dir(&app)?;
        list_profiles_in_root(&base_dir)
    })
    .await
    .map_err(|error| format!("读取 AI 账号列表失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_profile_upsert(
    app: tauri::AppHandle,
    input: AgentProfileUpsertInput,
) -> Result<AgentAccountProfilesSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let base_dir = app_base_dir(&app)?;
        upsert_profile_in_root(&base_dir, input, None)
    })
    .await
    .map_err(|error| format!("保存 AI 账号配置失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_profile_select(
    app: tauri::AppHandle,
    provider: String,
    profile_id: String,
) -> Result<AgentAccountProfilesSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let base_dir = app_base_dir(&app)?;
        select_profile_in_root(&base_dir, &provider, &profile_id, None)
    })
    .await
    .map_err(|error| format!("切换 AI 账号失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_profile_delete(
    app: tauri::AppHandle,
    provider: String,
    profile_id: String,
) -> Result<AgentAccountProfilesSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let base_dir = app_base_dir(&app)?;
        delete_profile_in_root(&base_dir, &provider, &profile_id)
    })
    .await
    .map_err(|error| format!("删除 AI 账号失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_quota_probe(
    app: tauri::AppHandle,
    provider: Option<String>,
) -> Result<Vec<ProviderQuotaSnapshot>, String> {
    tokio::task::spawn_blocking(move || {
        let base_dir = app_base_dir(&app)?;
        probe_quotas_in_root(&base_dir, provider.as_deref(), now_epoch_ms())
    })
    .await
    .map_err(|error| format!("探测 AI 配额快照失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rcx-agent-accounts-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn claude_pointer_swaps_atomically_across_profiles() {
        let root = temp_root("claude-pointer");

        let snap1 = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("work".to_string()),
                label: "工作账号".to_string(),
                account_hint: Some("work@example.com".to_string()),
                select_after_save: Some(true),
            },
            None,
        )
        .expect("upsert work");
        assert_eq!(snap1.active_claude_profile_id.as_deref(), Some("work"));
        let expected_work = crate::native::process::host_path(
            &root.join("agent_profiles").join("claude").join("work"),
        );
        assert_eq!(
            snap1.claude_pointer_target.as_deref(),
            Some(expected_work.as_str())
        );

        let snap2 = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("personal".to_string()),
                label: "个人账号".to_string(),
                account_hint: None,
                select_after_save: Some(false),
            },
            None,
        )
        .expect("upsert personal");
        assert_eq!(snap2.active_claude_profile_id.as_deref(), Some("work"));
        assert_eq!(
            snap2.claude_pointer_target.as_deref(),
            Some(expected_work.as_str())
        );

        let snap3 =
            select_profile_in_root(&root, "claude", "personal", None).expect("select personal");
        assert_eq!(snap3.active_claude_profile_id.as_deref(), Some("personal"));
        let expected_personal = crate::native::process::host_path(
            &root.join("agent_profiles").join("claude").join("personal"),
        );
        assert_eq!(
            snap3.claude_pointer_target.as_deref(),
            Some(expected_personal.as_str())
        );

        let pointer_on_disk =
            fs::read_to_string(claude_pointer_path(&root)).expect("pointer file exists");
        assert_eq!(pointer_on_disk, expected_personal);

        let env_vars = active_profile_env_in_root(&root);
        assert!(env_vars
            .iter()
            .any(|(k, v)| k == "CLAUDE_CONFIG_DIR" && v == &expected_personal));
        assert!(
            env_vars
                .iter()
                .any(|(k, v)| k == "ROCKETX_CLAUDE_PROFILE_POINTER"
                    && v == &snap3.claude_pointer_path)
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn codex_isolated_home_mirrors_config_toml_but_never_copies_auth_json() {
        let root = temp_root("codex-iso");
        let fake_system_codex = root.join("system_codex");
        fs::create_dir_all(&fake_system_codex).expect("create fake system codex");
        fs::write(
            fake_system_codex.join("config.toml"),
            "model = \"gpt-5.4\"\n",
        )
        .expect("write config.toml");
        fs::write(
            fake_system_codex.join("auth.json"),
            r#"{"OPENAI_API_KEY":"sk-super-secret-never-copy"}"#,
        )
        .expect("write auth.json");

        let snap = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "codex".to_string(),
                id: Some("team-a".to_string()),
                label: "团队 A".to_string(),
                account_hint: Some("Team Plan".to_string()),
                select_after_save: Some(true),
            },
            Some(&fake_system_codex),
        )
        .expect("upsert codex profile");

        let profile_dir = root.join("agent_profiles").join("codex").join("team-a");
        assert!(profile_dir.join("config.toml").is_file());
        assert_eq!(
            fs::read_to_string(profile_dir.join("config.toml")).unwrap(),
            "model = \"gpt-5.4\"\n"
        );
        assert!(
            !profile_dir.join("auth.json").exists(),
            "auth.json must NEVER be copied across Codex profiles"
        );
        assert_eq!(snap.active_codex_profile_id.as_deref(), Some("team-a"));
        assert!(!snap.profiles[0].has_auth_state);

        // Existing profile config.toml is preserved on subsequent updates.
        fs::write(
            profile_dir.join("config.toml"),
            "model = \"custom-override\"\n",
        )
        .expect("override profile config");
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "codex".to_string(),
                id: Some("team-a".to_string()),
                label: "团队 A（已改名）".to_string(),
                account_hint: None,
                select_after_save: Some(true),
            },
            Some(&fake_system_codex),
        )
        .expect("update codex profile");
        assert_eq!(
            fs::read_to_string(profile_dir.join("config.toml")).unwrap(),
            "model = \"custom-override\"\n"
        );

        let env_vars = active_profile_env_in_root(&root);
        let expected_codex = crate::native::process::host_path(&profile_dir);
        assert!(env_vars
            .iter()
            .any(|(k, v)| k == "CODEX_HOME" && v == &expected_codex));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_and_reserved_profile_ids() {
        let root = temp_root("traversal");
        for bad_id in [
            "../escape",
            "..\\escape",
            "a/b",
            "a\\b",
            ".hidden",
            "-leading-dash",
            "selected-host",
            "con",
            "nul",
            "has space",
            "bad:drive",
        ] {
            assert!(
                validate_profile_id(bad_id).is_err(),
                "expected rejection for profile_id={bad_id:?}"
            );
            let err = upsert_profile_in_root(
                &root,
                AgentProfileUpsertInput {
                    provider: "claude".to_string(),
                    id: Some(bad_id.to_string()),
                    label: "非法测试".to_string(),
                    account_hint: None,
                    select_after_save: Some(true),
                },
                None,
            )
            .unwrap_err();
            assert!(!err.is_empty());
        }

        // Also reject secret-looking strings in account_hint.
        assert!(upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("valid-id".to_string()),
                label: "测试".to_string(),
                account_hint: Some("sk-ant-secret-key-123".to_string()),
                select_after_save: Some(false),
            },
            None,
        )
        .is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deleting_active_profile_falls_back_or_clears_pointer() {
        let root = temp_root("delete-fallback");

        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("acct-1".to_string()),
                label: "主账号".to_string(),
                account_hint: None,
                select_after_save: Some(true),
            },
            None,
        )
        .unwrap();
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("acct-2".to_string()),
                label: "备用账号".to_string(),
                account_hint: None,
                select_after_save: Some(false),
            },
            None,
        )
        .unwrap();

        // Deleting active acct-1 falls back cleanly to acct-2 and swaps pointer.
        let after_first_delete = delete_profile_in_root(&root, "claude", "acct-1").unwrap();
        assert_eq!(
            after_first_delete.active_claude_profile_id.as_deref(),
            Some("acct-2")
        );
        let acct2_dir = crate::native::process::host_path(
            &root.join("agent_profiles").join("claude").join("acct-2"),
        );
        assert_eq!(
            after_first_delete.claude_pointer_target.as_deref(),
            Some(acct2_dir.as_str())
        );
        assert!(!root
            .join("agent_profiles")
            .join("claude")
            .join("acct-1")
            .exists());

        // Deleting the last profile clears active ID and removes selected-host pointer file.
        let after_last_delete = delete_profile_in_root(&root, "claude", "acct-2").unwrap();
        assert_eq!(after_last_delete.active_claude_profile_id, None);
        assert_eq!(after_last_delete.claude_pointer_target, None);
        assert!(!claude_pointer_path(&root).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn quota_probe_reads_local_telemetry_without_exposing_secrets() {
        let root = temp_root("quota-probe");
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("pro-main".to_string()),
                label: "Claude Max".to_string(),
                account_hint: Some("Max".to_string()),
                select_after_save: Some(true),
            },
            None,
        )
        .unwrap();

        let now = 1_800_000_000_000i64;
        let telemetry_path = root
            .join("agent_profiles")
            .join("claude")
            .join("pro-main")
            .join("quota-telemetry.json");
        fs::write(
            &telemetry_path,
            serde_json::json!({
                "planType": "Max",
                "fetchedAtMs": now - 30_000,
                "accessToken": "sk-ant-must-not-leak",
                "session": { "usedPercent": 82.5, "resetAtMs": now + 3_600_000 },
                "weekly": { "usedPercent": 41.0, "resetAtMs": now + 86_400_000 * 3 }
            })
            .to_string(),
        )
        .unwrap();

        let quotas = probe_quotas_in_root(&root, None, now).unwrap();
        assert_eq!(quotas.len(), 2);

        let claude = &quotas[0];
        assert_eq!(claude.provider, "claude");
        assert_eq!(claude.status, "ok");
        assert_eq!(claude.plan_type.as_deref(), Some("Max"));
        assert_eq!(claude.windows.len(), 2);
        assert_eq!(claude.windows[0].id, "5h");
        assert_eq!(claude.windows[0].used_percent, 82.5);
        assert_eq!(claude.windows[0].remaining_percent, 17.5);
        assert_eq!(claude.windows[1].id, "7d");
        let serialized = serde_json::to_string(&quotas).unwrap();
        assert!(!serialized.contains("sk-ant-must-not-leak"));

        let codex = &quotas[1];
        assert_eq!(codex.provider, "codex");
        assert_eq!(codex.status, "unavailable");
        assert!(codex.windows.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_profiles_and_codex_delete_fallback_and_auth_presence_check() {
        let root = temp_root("list-codex-fallback");

        let empty = list_profiles_in_root(&root).unwrap();
        assert!(empty.profiles.is_empty());
        assert_eq!(empty.active_claude_profile_id, None);
        assert_eq!(empty.active_codex_profile_id, None);

        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "codex".to_string(),
                id: Some("c1".to_string()),
                label: "Codex 主账号".to_string(),
                account_hint: None,
                select_after_save: Some(true),
            },
            None,
        )
        .unwrap();
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "codex".to_string(),
                id: Some("c2".to_string()),
                label: "Codex 备用".to_string(),
                account_hint: None,
                select_after_save: Some(false),
            },
            None,
        )
        .unwrap();

        // Presence check detects auth.json without ever reading or copying its contents.
        let c1_auth = root
            .join("agent_profiles")
            .join("codex")
            .join("c1")
            .join("auth.json");
        fs::write(&c1_auth, "{}").unwrap();

        let listed = list_profiles_in_root(&root).unwrap();
        assert_eq!(listed.profiles.len(), 2);
        let c1 = listed.profiles.iter().find(|p| p.id == "c1").unwrap();
        let c2 = listed.profiles.iter().find(|p| p.id == "c2").unwrap();
        assert!(c1.has_auth_state);
        assert!(!c2.has_auth_state);

        assert!(select_profile_in_root(&root, "codex", "../c2", None).is_err());

        let after_del = delete_profile_in_root(&root, "codex", "c1").unwrap();
        assert_eq!(after_del.active_codex_profile_id.as_deref(), Some("c2"));

        let after_all = delete_profile_in_root(&root, "codex", "c2").unwrap();
        assert_eq!(after_all.active_codex_profile_id, None);

        let _ = fs::remove_dir_all(&root);
    }
}
