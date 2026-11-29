use std::{
    collections::HashMap,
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
const CLAUDE_WRAPPER_BIN_DIR: &str = "bin";
const CLAUDE_WRAPPER_POSIX_EXEC: &str = "claude";
const CLAUDE_WRAPPER_POSIX_INIT: &str = "claude-pointer-init.sh";
const CLAUDE_WRAPPER_WIN_CMD: &str = "claude.cmd";
const CLAUDE_WRAPPER_WIN_PS1: &str = "claude-pointer-init.ps1";
const RATE_LIMIT_HEADERS_FILENAME: &str = "rate_limit_headers.json";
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

fn claude_wrapper_bin_dir(base_dir: &Path) -> PathBuf {
    provider_dir(base_dir, "claude").join(CLAUDE_WRAPPER_BIN_DIR)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ClaudeWrapperPaths {
    pub bin_dir: PathBuf,
    pub posix_exec: PathBuf,
    pub posix_init: PathBuf,
    pub win_cmd: PathBuf,
    pub win_ps1: PathBuf,
}

fn claude_wrapper_paths(base_dir: &Path) -> ClaudeWrapperPaths {
    let bin_dir = claude_wrapper_bin_dir(base_dir);
    ClaudeWrapperPaths {
        posix_exec: bin_dir.join(CLAUDE_WRAPPER_POSIX_EXEC),
        posix_init: bin_dir.join(CLAUDE_WRAPPER_POSIX_INIT),
        win_cmd: bin_dir.join(CLAUDE_WRAPPER_WIN_CMD),
        win_ps1: bin_dir.join(CLAUDE_WRAPPER_WIN_PS1),
        bin_dir,
    }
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
    if lower == CLAUDE_POINTER_FILE
        || lower == CLAUDE_WRAPPER_BIN_DIR
        || is_windows_reserved_name(&lower)
    {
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
        || base == CLAUDE_WRAPPER_BIN_DIR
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

fn is_safe_claude_pointer_target_str(raw: &str) -> Option<String> {
    let without_eol = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .or_else(|| raw.strip_suffix('\r'))
        .unwrap_or(raw);
    let trimmed = without_eol.trim_matches([' ', '\t']);
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return None;
    }
    if trimmed.chars().any(char::is_control) {
        return None;
    }
    if trimmed.chars().any(|ch| {
        matches!(
            ch,
            '"' | '&' | '|' | '<' | '>' | '^' | '%' | ';' | '`' | '$' | '*' | '?' | '!'
        )
    }) {
        return None;
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return None;
    }
    let path = Path::new(trimmed);
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return None;
    }
    if let Ok(target_meta) = fs::symlink_metadata(path) {
        if target_meta.file_type().is_symlink() || !target_meta.file_type().is_dir() {
            return None;
        }
    }
    Some(trimmed.to_string())
}

fn read_claude_pointer_target(base_dir: &Path) -> Option<String> {
    let pointer = claude_pointer_path(base_dir);
    let meta = fs::symlink_metadata(&pointer).ok()?;
    if meta.file_type().is_symlink()
        || !meta.file_type().is_file()
        || meta.len() == 0
        || meta.len() > 4096
    {
        return None;
    }
    let raw = fs::read_to_string(&pointer).ok()?;
    is_safe_claude_pointer_target_str(&raw)
}

fn quote_posix_single(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("Claude 包装器路径包含非法控制字符".to_string());
    }
    let mut quoted = String::with_capacity(raw.len() + 2);
    quoted.push('\'');
    for ch in raw.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    Ok(quoted)
}

fn build_posix_claude_wrapper_script() -> &'static str {
    concat!(
        "#!/bin/sh\n",
        "# RocketX managed Claude pointer wrapper (POSIX)\n",
        "# Reads selected-host dynamically on every invocation without restarting the terminal.\n",
        "SELF_DIR=$(CDPATH= cd -P -- \"$(dirname -- \"$0\")\" && pwd -P)\n",
        "while [ \"${SELF_DIR%/}\" != \"$SELF_DIR\" ] && [ \"$SELF_DIR\" != \"/\" ]; do\n",
        "  SELF_DIR=\"${SELF_DIR%/}\"\n",
        "done\n",
        "SELF_FILE=\"$SELF_DIR/claude\"\n",
        "\n",
        "WRAPPER_BIN_PHYS=\"\"\n",
        "if [ -n \"${ROCKETX_CLAUDE_WRAPPER_BIN:-}\" ]; then\n",
        "  WRAPPER_BIN_PHYS=$(CDPATH= cd -P -- \"$ROCKETX_CLAUDE_WRAPPER_BIN\" 2>/dev/null && pwd -P || printf '%s' \"$ROCKETX_CLAUDE_WRAPPER_BIN\")\n",
        "  while [ \"${WRAPPER_BIN_PHYS%/}\" != \"$WRAPPER_BIN_PHYS\" ] && [ \"$WRAPPER_BIN_PHYS\" != \"/\" ]; do\n",
        "    WRAPPER_BIN_PHYS=\"${WRAPPER_BIN_PHYS%/}\"\n",
        "  done\n",
        "fi\n",
        "\n",
        "POINTER_FILE=\"${ROCKETX_CLAUDE_PROFILE_POINTER:-$(dirname -- \"$SELF_DIR\")/selected-host}\"\n",
        "POINTER_SAFE=0\n",
        "case \"$POINTER_FILE\" in\n",
        "  /*)\n",
        "    case \"/$POINTER_FILE/\" in\n",
        "      */../*) ;;\n",
        "      *) POINTER_SAFE=1 ;;\n",
        "    esac\n",
        "    ;;\n",
        "esac\n",
        "\n",
        "if [ \"$POINTER_SAFE\" -eq 1 ] && [ -f \"$POINTER_FILE\" ] && [ ! -L \"$POINTER_FILE\" ]; then\n",
        "  RAW_LINES=$(wc -l < \"$POINTER_FILE\" 2>/dev/null | tr -dc '0-9')\n",
        "  NONEMPTY_LINES=$(awk 'NF { c++ } END { print c + 0 }' \"$POINTER_FILE\" 2>/dev/null || printf '2')\n",
        "  if [ \"${NONEMPTY_LINES:-2}\" -eq 1 ] && [ \"${RAW_LINES:-99}\" -le 1 ]; then\n",
        "    RAW_TARGET=$(awk 'NF { print; exit }' \"$POINTER_FILE\" | tr -d '\\r')\n",
        "    TRIMMED_TARGET=$(printf '%s' \"$RAW_TARGET\" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')\n",
        "    case \"$TRIMMED_TARGET\" in\n",
        "      /*)\n",
        "        case \"/$TRIMMED_TARGET/\" in\n",
        "          */../*) ;;\n",
        "          *)\n",
        "            if ! printf '%s' \"$TRIMMED_TARGET\" | LC_ALL=C grep -q '[[:cntrl:]]'; then\n",
        "              if [ -d \"$TRIMMED_TARGET\" ] && [ ! -L \"$TRIMMED_TARGET\" ]; then\n",
        "                export CLAUDE_CONFIG_DIR=\"$TRIMMED_TARGET\"\n",
        "              fi\n",
        "            fi\n",
        "            ;;\n",
        "        esac\n",
        "        ;;\n",
        "    esac\n",
        "  fi\n",
        "elif [ -n \"${CLAUDE_CONFIG_DIR:-}\" ] && { [ ! -d \"$CLAUDE_CONFIG_DIR\" ] || [ -L \"$CLAUDE_CONFIG_DIR\" ]; }; then\n",
        "  unset CLAUDE_CONFIG_DIR\n",
        "fi\n",
        "\n",
        "CLEAN_PATH=\"\"\n",
        "REST_PATH=\"${PATH:-}\"\n",
        "while [ -n \"$REST_PATH\" ]; do\n",
        "  case \"$REST_PATH\" in\n",
        "    *:*)\n",
        "      ENTRY=\"${REST_PATH%%:*}\"\n",
        "      REST_PATH=\"${REST_PATH#*:}\"\n",
        "      ;;\n",
        "    *)\n",
        "      ENTRY=\"$REST_PATH\"\n",
        "      REST_PATH=\"\"\n",
        "      ;;\n",
        "  esac\n",
        "  [ -z \"$ENTRY\" ] && continue\n",
        "  ENTRY_TRIM=\"$ENTRY\"\n",
        "  while [ \"${ENTRY_TRIM%/}\" != \"$ENTRY_TRIM\" ] && [ \"$ENTRY_TRIM\" != \"/\" ]; do\n",
        "    ENTRY_TRIM=\"${ENTRY_TRIM%/}\"\n",
        "  done\n",
        "  ENTRY_PHYS=$(CDPATH= cd -P -- \"$ENTRY\" 2>/dev/null && pwd -P || printf '%s' \"$ENTRY_TRIM\")\n",
        "  while [ \"${ENTRY_PHYS%/}\" != \"$ENTRY_PHYS\" ] && [ \"$ENTRY_PHYS\" != \"/\" ]; do\n",
        "    ENTRY_PHYS=\"${ENTRY_PHYS%/}\"\n",
        "  done\n",
        "  if [ \"$ENTRY_PHYS\" = \"$SELF_DIR\" ]; then\n",
        "    continue\n",
        "  fi\n",
        "  if [ -n \"$WRAPPER_BIN_PHYS\" ] && [ \"$ENTRY_PHYS\" = \"$WRAPPER_BIN_PHYS\" ]; then\n",
        "    continue\n",
        "  fi\n",
        "  if [ -z \"$CLEAN_PATH\" ]; then\n",
        "    CLEAN_PATH=\"$ENTRY\"\n",
        "  else\n",
        "    CLEAN_PATH=\"$CLEAN_PATH:$ENTRY\"\n",
        "  fi\n",
        "done\n",
        "\n",
        "REAL_CLAUDE=\"\"\n",
        "SCAN_PATH=\"$CLEAN_PATH\"\n",
        "while [ -n \"$SCAN_PATH\" ]; do\n",
        "  case \"$SCAN_PATH\" in\n",
        "    *:*)\n",
        "      SCAN_DIR=\"${SCAN_PATH%%:*}\"\n",
        "      SCAN_PATH=\"${SCAN_PATH#*:}\"\n",
        "      ;;\n",
        "    *)\n",
        "      SCAN_DIR=\"$SCAN_PATH\"\n",
        "      SCAN_PATH=\"\"\n",
        "      ;;\n",
        "  esac\n",
        "  [ -z \"$SCAN_DIR\" ] && continue\n",
        "  SCAN_PHYS=$(CDPATH= cd -P -- \"$SCAN_DIR\" 2>/dev/null && pwd -P || printf '%s' \"$SCAN_DIR\")\n",
        "  while [ \"${SCAN_PHYS%/}\" != \"$SCAN_PHYS\" ] && [ \"$SCAN_PHYS\" != \"/\" ]; do\n",
        "    SCAN_PHYS=\"${SCAN_PHYS%/}\"\n",
        "  done\n",
        "  if [ \"$SCAN_PHYS\" = \"$SELF_DIR\" ]; then\n",
        "    continue\n",
        "  fi\n",
        "  if [ -n \"$WRAPPER_BIN_PHYS\" ] && [ \"$SCAN_PHYS\" = \"$WRAPPER_BIN_PHYS\" ]; then\n",
        "    continue\n",
        "  fi\n",
        "  CANDIDATE=\"$SCAN_DIR/claude\"\n",
        "  if [ -f \"$CANDIDATE\" ] && [ -x \"$CANDIDATE\" ]; then\n",
        "    if [ \"$CANDIDATE\" -ef \"$SELF_FILE\" ] 2>/dev/null; then\n",
        "      continue\n",
        "    fi\n",
        "    if [ -n \"$WRAPPER_BIN_PHYS\" ] && [ \"$CANDIDATE\" -ef \"$WRAPPER_BIN_PHYS/claude\" ] 2>/dev/null; then\n",
        "      continue\n",
        "    fi\n",
        "    REAL_CLAUDE=\"$CANDIDATE\"\n",
        "    break\n",
        "  fi\n",
        "done\n",
        "\n",
        "if [ -z \"$REAL_CLAUDE\" ]; then\n",
        "  printf '%s\\n' \"rocketx claude wrapper: unable to locate real 'claude' binary on PATH\" >&2\n",
        "  exit 127\n",
        "fi\n",
        "\n",
        "export PATH=\"$CLEAN_PATH\"\n",
        "exec \"$REAL_CLAUDE\" \"$@\"\n",
    )
}

fn build_posix_claude_init_script(bin_dir: &Path, pointer_path: &Path) -> Result<String, String> {
    let bin_quoted = quote_posix_single(&crate::native::process::host_path(bin_dir))?;
    let pointer_quoted = quote_posix_single(&crate::native::process::host_path(pointer_path))?;
    Ok(format!(
        concat!(
            "# RocketX managed Claude pointer shell init (POSIX sh/bash/zsh)\n",
            "# Source this file or prepend ROCKETX_CLAUDE_WRAPPER_BIN to PATH for zero-restart switching.\n",
            "if [ -z \"${{ROCKETX_CLAUDE_WRAPPER_BIN:-}}\" ]; then\n",
            "  export ROCKETX_CLAUDE_WRAPPER_BIN={bin_quoted}\n",
            "fi\n",
            "if [ -z \"${{ROCKETX_CLAUDE_PROFILE_POINTER:-}}\" ]; then\n",
            "  export ROCKETX_CLAUDE_PROFILE_POINTER={pointer_quoted}\n",
            "fi\n",
            "\n",
            "case \":${{PATH:-}}:\" in\n",
            "  *\":${{ROCKETX_CLAUDE_WRAPPER_BIN}}:\"*) ;;\n",
            "  *) export PATH=\"${{ROCKETX_CLAUDE_WRAPPER_BIN}}${{PATH:+:$PATH}}\" ;;\n",
            "esac\n",
            "\n",
            "claude() {{\n",
            "  _rx_bin=$(CDPATH= cd -P -- \"${{ROCKETX_CLAUDE_WRAPPER_BIN:-}}\" 2>/dev/null && pwd -P || printf '%s' \"${{ROCKETX_CLAUDE_WRAPPER_BIN:-}}\")\n",
            "  while [ \"${{_rx_bin%/}}\" != \"$_rx_bin\" ] && [ \"$_rx_bin\" != \"/\" ]; do\n",
            "    _rx_bin=\"${{_rx_bin%/}}\"\n",
            "  done\n",
            "  _rx_ptr=\"${{ROCKETX_CLAUDE_PROFILE_POINTER:-$(dirname -- \"$_rx_bin\")/selected-host}}\"\n",
            "  _rx_ptr_safe=0\n",
            "  case \"$_rx_ptr\" in\n",
            "    /*)\n",
            "      case \"/$_rx_ptr/\" in\n",
            "        */../*) ;;\n",
            "        *) _rx_ptr_safe=1 ;;\n",
            "      esac\n",
            "      ;;\n",
            "  esac\n",
            "  if [ \"$_rx_ptr_safe\" -eq 1 ] && [ -f \"$_rx_ptr\" ] && [ ! -L \"$_rx_ptr\" ]; then\n",
            "    _rx_lines=$(wc -l < \"$_rx_ptr\" 2>/dev/null | tr -dc '0-9')\n",
            "    _rx_nonempty=$(awk 'NF {{ c++ }} END {{ print c + 0 }}' \"$_rx_ptr\" 2>/dev/null || printf '2')\n",
            "    if [ \"${{_rx_nonempty:-2}}\" -eq 1 ] && [ \"${{_rx_lines:-99}}\" -le 1 ]; then\n",
            "      _rx_raw=$(awk 'NF {{ print; exit }}' \"$_rx_ptr\" | tr -d '\\r')\n",
            "      _rx_target=$(printf '%s' \"$_rx_raw\" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')\n",
            "      case \"$_rx_target\" in\n",
            "        /*)\n",
            "          case \"/$_rx_target/\" in\n",
            "            */../*) ;;\n",
            "            *)\n",
            "              if ! printf '%s' \"$_rx_target\" | LC_ALL=C grep -q '[[:cntrl:]]'; then\n",
            "                if [ -d \"$_rx_target\" ] && [ ! -L \"$_rx_target\" ]; then\n",
            "                  export CLAUDE_CONFIG_DIR=\"$_rx_target\"\n",
            "                fi\n",
            "              fi\n",
            "              ;;\n",
            "          esac\n",
            "          ;;\n",
            "      esac\n",
            "    fi\n",
            "  elif [ -n \"${{CLAUDE_CONFIG_DIR:-}}\" ] && {{ [ ! -d \"$CLAUDE_CONFIG_DIR\" ] || [ -L \"$CLAUDE_CONFIG_DIR\" ]; }}; then\n",
            "    unset CLAUDE_CONFIG_DIR\n",
            "  fi\n",
            "\n",
            "  _rx_clean_path=\"\"\n",
            "  _rx_rest=\"${{PATH:-}}\"\n",
            "  while [ -n \"$_rx_rest\" ]; do\n",
            "    case \"$_rx_rest\" in\n",
            "      *:*)\n",
            "        _rx_entry=\"${{_rx_rest%%:*}}\"\n",
            "        _rx_rest=\"${{_rx_rest#*:}}\"\n",
            "        ;;\n",
            "      *)\n",
            "        _rx_entry=\"$_rx_rest\"\n",
            "        _rx_rest=\"\"\n",
            "        ;;\n",
            "    esac\n",
            "    [ -z \"$_rx_entry\" ] && continue\n",
            "    _rx_entry_trim=\"$_rx_entry\"\n",
            "    while [ \"${{_rx_entry_trim%/}}\" != \"$_rx_entry_trim\" ] && [ \"$_rx_entry_trim\" != \"/\" ]; do\n",
            "      _rx_entry_trim=\"${{_rx_entry_trim%/}}\"\n",
            "    done\n",
            "    _rx_entry_phys=$(CDPATH= cd -P -- \"$_rx_entry\" 2>/dev/null && pwd -P || printf '%s' \"$_rx_entry_trim\")\n",
            "    while [ \"${{_rx_entry_phys%/}}\" != \"$_rx_entry_phys\" ] && [ \"$_rx_entry_phys\" != \"/\" ]; do\n",
            "      _rx_entry_phys=\"${{_rx_entry_phys%/}}\"\n",
            "    done\n",
            "    if [ \"$_rx_entry_phys\" = \"$_rx_bin\" ]; then\n",
            "      continue\n",
            "    fi\n",
            "    if [ -z \"$_rx_clean_path\" ]; then\n",
            "      _rx_clean_path=\"$_rx_entry\"\n",
            "    else\n",
            "      _rx_clean_path=\"$_rx_clean_path:$_rx_entry\"\n",
            "    fi\n",
            "  done\n",
            "\n",
            "  _rx_real=\"\"\n",
            "  _rx_scan=\"$_rx_clean_path\"\n",
            "  while [ -n \"$_rx_scan\" ]; do\n",
            "    case \"$_rx_scan\" in\n",
            "      *:*)\n",
            "        _rx_dir=\"${{_rx_scan%%:*}}\"\n",
            "        _rx_scan=\"${{_rx_scan#*:}}\"\n",
            "        ;;\n",
            "      *)\n",
            "        _rx_dir=\"$_rx_scan\"\n",
            "        _rx_scan=\"\"\n",
            "        ;;\n",
            "    esac\n",
            "    [ -z \"$_rx_dir\" ] && continue\n",
            "    _rx_dir_phys=$(CDPATH= cd -P -- \"$_rx_dir\" 2>/dev/null && pwd -P || printf '%s' \"$_rx_dir\")\n",
            "    while [ \"${{_rx_dir_phys%/}}\" != \"$_rx_dir_phys\" ] && [ \"$_rx_dir_phys\" != \"/\" ]; do\n",
            "      _rx_dir_phys=\"${{_rx_dir_phys%/}}\"\n",
            "    done\n",
            "    if [ \"$_rx_dir_phys\" = \"$_rx_bin\" ]; then\n",
            "      continue\n",
            "    fi\n",
            "    _rx_cand=\"$_rx_dir/claude\"\n",
            "    if [ -f \"$_rx_cand\" ] && [ -x \"$_rx_cand\" ]; then\n",
            "      if [ \"$_rx_cand\" -ef \"$_rx_bin/claude\" ] 2>/dev/null; then\n",
            "        continue\n",
            "      fi\n",
            "      _rx_real=\"$_rx_cand\"\n",
            "      break\n",
            "    fi\n",
            "  done\n",
            "\n",
            "  if [ -z \"$_rx_real\" ]; then\n",
            "    printf '%s\\n' \"rocketx claude wrapper: unable to locate real 'claude' binary on PATH\" >&2\n",
            "    return 127\n",
            "  fi\n",
            "\n",
            "  PATH=\"$_rx_clean_path\" \"$_rx_real\" \"$@\"\n",
            "}}\n",
        ),
        bin_quoted = bin_quoted,
        pointer_quoted = pointer_quoted,
    ))
}

fn build_windows_claude_cmd_script() -> String {
    let body = r#"@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "ROCKETX_SELF_FILE=%~f0"
set "ROCKETX_SELF_DIR=%~dp0"

rem --- Block 1a: Resolve and validate selected-host pointer path under EnableDelayedExpansion ---
set "ROCKETX_PTR_PATH="
set "ROCKETX_PTR_ABSENT=0"
setlocal EnableDelayedExpansion
set "ROCKETX_SELF_NORM=!ROCKETX_SELF_DIR:/=\!"
call :strip_trailing_slashes ROCKETX_SELF_NORM
set "ROCKETX_PTR=!ROCKETX_CLAUDE_PROFILE_POINTER!"
if not defined ROCKETX_PTR (
  for %%I in ("!ROCKETX_SELF_NORM!\..") do set "ROCKETX_PTR=%%~fI\selected-host"
)
call :is_safe_path ROCKETX_PTR ROCKETX_PTR_OK
set "ROCKETX_PTR_EXPORT="
set "ROCKETX_PTR_MISSING=0"
if "!ROCKETX_PTR_OK!"=="1" (
  if not exist "!ROCKETX_PTR!" (
    set "ROCKETX_PTR_MISSING=1"
  ) else (
    for %%F in ("!ROCKETX_PTR!") do (
      set "ROCKETX_PTR_ATTR=%%~aF"
      set "ROCKETX_PTR_SIZE=%%~zF"
    )
    if defined ROCKETX_PTR_ATTR (
      if /i not "!ROCKETX_PTR_ATTR:~0,1!"=="d" (
        set "ROCKETX_ATTR_NOL=!ROCKETX_PTR_ATTR:l=!"
        if "!ROCKETX_ATTR_NOL!"=="!ROCKETX_PTR_ATTR!" (
          if defined ROCKETX_PTR_SIZE if !ROCKETX_PTR_SIZE! GEQ 1 if !ROCKETX_PTR_SIZE! LEQ 4096 (
            set "ROCKETX_PTR_EXPORT=!ROCKETX_PTR!"
          )
        )
      )
    )
  )
)
if defined ROCKETX_PTR_EXPORT (
  for /f "delims=" %%P in ("!ROCKETX_PTR_EXPORT!") do endlocal & set "ROCKETX_PTR_PATH=%%P"
) else if "!ROCKETX_PTR_MISSING!"=="1" (
  endlocal & set "ROCKETX_PTR_ABSENT=1"
) else (
  endlocal
)

rem --- Block 1b: Reject '!' and read selected-host with DisableDelayedExpansion (<nul avoids stdin hang) ---
set "ROCKETX_RAW_LINE="
set "ROCKETX_LINE_COUNT=0"
if not defined ROCKETX_PTR_PATH goto :after_ptr_read
set "ROCKETX_FINDSTR=%SystemRoot%\System32\findstr.exe"
if not exist "%ROCKETX_FINDSTR%" set "ROCKETX_FINDSTR=findstr.exe"
"%ROCKETX_FINDSTR%" /L /C:"!" "%ROCKETX_PTR_PATH%" <nul >nul 2>&1
if not errorlevel 1 goto :after_ptr_read
for /f "usebackq delims=" %%L in ("%ROCKETX_PTR_PATH%") do (
  set /a ROCKETX_LINE_COUNT+=1
  if not defined ROCKETX_RAW_LINE set "ROCKETX_RAW_LINE=%%L"
)
:after_ptr_read

rem --- Block 1c: Validate trimmed target under EnableDelayedExpansion (zero immediate %VAR% expansion) ---
setlocal EnableDelayedExpansion
set "ROCKETX_VALID_CFG="
set "ROCKETX_UNSET_CFG=0"
if "!ROCKETX_PTR_ABSENT!"=="1" (
  if defined CLAUDE_CONFIG_DIR (
    set "ROCKETX_CUR_CFG=!CLAUDE_CONFIG_DIR!"
    call :is_safe_path ROCKETX_CUR_CFG ROCKETX_CUR_OK
    if not "!ROCKETX_CUR_OK!"=="1" (
      set "ROCKETX_UNSET_CFG=1"
    ) else (
      set "ROCKETX_CUR_ATTR="
      for %%D in ("!ROCKETX_CUR_CFG!") do set "ROCKETX_CUR_ATTR=%%~aD"
      if not defined ROCKETX_CUR_ATTR (
        set "ROCKETX_UNSET_CFG=1"
      ) else if /i not "!ROCKETX_CUR_ATTR:~0,1!"=="d" (
        set "ROCKETX_UNSET_CFG=1"
      ) else (
        set "ROCKETX_CUR_NOL=!ROCKETX_CUR_ATTR:l=!"
        if not "!ROCKETX_CUR_NOL!"=="!ROCKETX_CUR_ATTR!" set "ROCKETX_UNSET_CFG=1"
      )
    )
  )
) else if "!ROCKETX_LINE_COUNT!"=="1" if defined ROCKETX_RAW_LINE (
  set "ROCKETX_TARGET=!ROCKETX_RAW_LINE!"
  rem Prove zero '"' before trimming spaces/tabs.
  set "ROCKETX_NOQ=!ROCKETX_TARGET:"=!"
  set "ROCKETX_SENT=@!ROCKETX_TARGET!#"
  set "ROCKETX_SENT=!ROCKETX_SENT:*"=!"
  set "ROCKETX_SENT=!ROCKETX_SENT:"=!"
  if "!ROCKETX_SENT!"=="@!ROCKETX_NOQ!#" (
    call :trim_spaces_tabs ROCKETX_TARGET
    call :is_safe_path ROCKETX_TARGET ROCKETX_TARGET_OK
    if "!ROCKETX_TARGET_OK!"=="1" (
      set "ROCKETX_DIR_ATTR="
      for %%D in ("!ROCKETX_TARGET!") do set "ROCKETX_DIR_ATTR=%%~aD"
      if defined ROCKETX_DIR_ATTR (
        if /i "!ROCKETX_DIR_ATTR:~0,1!"=="d" (
          set "ROCKETX_DIR_NOL=!ROCKETX_DIR_ATTR:l=!"
          if "!ROCKETX_DIR_NOL!"=="!ROCKETX_DIR_ATTR!" (
            set "ROCKETX_VALID_CFG=!ROCKETX_TARGET!"
          )
        )
      )
    )
  )
)
if defined ROCKETX_VALID_CFG (
  for /f "delims=" %%T in ("!ROCKETX_VALID_CFG!") do endlocal & set "CLAUDE_CONFIG_DIR=%%T"
) else if "!ROCKETX_UNSET_CFG!"=="1" (
  endlocal & set "CLAUDE_CONFIG_DIR="
) else (
  endlocal
)

rem --- Block 2: Strip wrapper bin from PATH canonically under EnableDelayedExpansion ---
setlocal EnableDelayedExpansion
set "ROCKETX_SELF_NORM=!ROCKETX_SELF_DIR:/=\!"
for %%D in ("!ROCKETX_SELF_NORM!\.") do set "ROCKETX_SELF_NORM=%%~fD"
call :strip_trailing_slashes ROCKETX_SELF_NORM

set "ROCKETX_BIN_NORM="
if defined ROCKETX_CLAUDE_WRAPPER_BIN (
  set "ROCKETX_BIN_RAW=!ROCKETX_CLAUDE_WRAPPER_BIN:"=!"
  if defined ROCKETX_BIN_RAW (
    set "ROCKETX_BIN_NORM=!ROCKETX_BIN_RAW:/=\!"
    call :has_wildcards ROCKETX_BIN_NORM ROCKETX_BIN_WILD
    if "!ROCKETX_BIN_WILD!"=="0" (
      for %%D in ("!ROCKETX_BIN_NORM!\.") do set "ROCKETX_BIN_NORM=%%~fD"
    )
    call :strip_trailing_slashes ROCKETX_BIN_NORM
  )
)

set "ROCKETX_CLEAN_PATH="
if not defined PATH goto :path_done
set "ROCKETX_REMAIN=!PATH:"=!"
:path_loop
if not defined ROCKETX_REMAIN goto :path_done
set "ROCKETX_ENTRY="
set "ROCKETX_NEXT="
for /f "tokens=1* delims=;" %%A in ("!ROCKETX_REMAIN!") do (
  set "ROCKETX_ENTRY=%%A"
  set "ROCKETX_NEXT=%%B"
)
set "ROCKETX_REMAIN=!ROCKETX_NEXT!"
if not defined ROCKETX_ENTRY goto :path_done
set "ROCKETX_ENTRY_NORM=!ROCKETX_ENTRY:/=\!"
call :has_wildcards ROCKETX_ENTRY_NORM ROCKETX_ENTRY_WILD
if "!ROCKETX_ENTRY_WILD!"=="0" (
  for %%D in ("!ROCKETX_ENTRY_NORM!\.") do set "ROCKETX_ENTRY_NORM=%%~fD"
)
call :strip_trailing_slashes ROCKETX_ENTRY_NORM
if /i "!ROCKETX_ENTRY_NORM!"=="!ROCKETX_SELF_NORM!" goto :path_loop
if defined ROCKETX_BIN_NORM if /i "!ROCKETX_ENTRY_NORM!"=="!ROCKETX_BIN_NORM!" goto :path_loop
if not defined ROCKETX_CLEAN_PATH (
  set "ROCKETX_CLEAN_PATH=!ROCKETX_ENTRY!"
) else (
  set "ROCKETX_CLEAN_PATH=!ROCKETX_CLEAN_PATH!;!ROCKETX_ENTRY!"
)
goto :path_loop

:path_done
if defined ROCKETX_CLEAN_PATH (
  for /f "delims=" %%P in ("!ROCKETX_CLEAN_PATH!") do endlocal & set "PATH=%%P"
) else (
  endlocal & set "PATH="
)

rem --- Block 3: Locate next real Windows executable claude (.exe/.cmd/.bat/.com) ---
set "ROCKETX_REAL_CLAUDE="
setlocal EnableDelayedExpansion
set "ROCKETX_SELF_NORM=!ROCKETX_SELF_DIR:/=\!"
for %%D in ("!ROCKETX_SELF_NORM!\.") do set "ROCKETX_SELF_NORM=%%~fD"
call :strip_trailing_slashes ROCKETX_SELF_NORM

set "ROCKETX_BIN_NORM="
if defined ROCKETX_CLAUDE_WRAPPER_BIN (
  set "ROCKETX_BIN_RAW=!ROCKETX_CLAUDE_WRAPPER_BIN:"=!"
  if defined ROCKETX_BIN_RAW (
    set "ROCKETX_BIN_NORM=!ROCKETX_BIN_RAW:/=\!"
    call :has_wildcards ROCKETX_BIN_NORM ROCKETX_BIN_WILD
    if "!ROCKETX_BIN_WILD!"=="0" (
      for %%D in ("!ROCKETX_BIN_NORM!\.") do set "ROCKETX_BIN_NORM=%%~fD"
    )
    call :strip_trailing_slashes ROCKETX_BIN_NORM
  )
)

set "ROCKETX_WHERE=%SystemRoot%\System32\where.exe"
if not exist "!ROCKETX_WHERE!" set "ROCKETX_WHERE=where.exe"
set "ROCKETX_FOUND="
for /f "usebackq delims=" %%C in (`"!ROCKETX_WHERE!" $PATH:claude 2^>nul`) do call :pick_claude "%%~fC"
if defined ROCKETX_FOUND (
  for /f "delims=" %%R in ("!ROCKETX_FOUND!") do endlocal & set "ROCKETX_REAL_CLAUDE=%%R"
) else (
  endlocal
)

if not defined ROCKETX_REAL_CLAUDE goto :missing_claude
"%ROCKETX_REAL_CLAUDE%" %*
exit /b %ERRORLEVEL%

:missing_claude
>&2 echo rocketx claude wrapper: unable to locate real 'claude' binary on PATH
exit /b 127

:pick_claude
if defined ROCKETX_FOUND exit /b 0
set "ROCKETX_CAND=%~1"
set "ROCKETX_CAND_EXT=%~x1"
set "ROCKETX_CAND_DIR=%~dp1"
if not defined ROCKETX_CAND exit /b 0
if /i "!ROCKETX_CAND!"=="!ROCKETX_SELF_FILE!" exit /b 0
if exist "!ROCKETX_CAND!\*" exit /b 0
set "ROCKETX_EXT_OK=0"
if /i "!ROCKETX_CAND_EXT!"==".exe" set "ROCKETX_EXT_OK=1"
if /i "!ROCKETX_CAND_EXT!"==".cmd" set "ROCKETX_EXT_OK=1"
if /i "!ROCKETX_CAND_EXT!"==".bat" set "ROCKETX_EXT_OK=1"
if /i "!ROCKETX_CAND_EXT!"==".com" set "ROCKETX_EXT_OK=1"
if not "!ROCKETX_EXT_OK!"=="1" exit /b 0
for %%D in ("!ROCKETX_CAND_DIR!.") do set "ROCKETX_CAND_DIR=%%~fD"
call :strip_trailing_slashes ROCKETX_CAND_DIR
if /i "!ROCKETX_CAND_DIR!"=="!ROCKETX_SELF_NORM!" exit /b 0
if defined ROCKETX_BIN_NORM if /i "!ROCKETX_CAND_DIR!"=="!ROCKETX_BIN_NORM!" exit /b 0
set "ROCKETX_FOUND=!ROCKETX_CAND!"
exit /b 0

:strip_trailing_slashes
set "ROCKETX_ST=!%~1!"
:strip_trailing_loop
if not defined ROCKETX_ST goto :strip_trailing_done
if "!ROCKETX_ST:~-1!"=="\" if not "!ROCKETX_ST:~1!"==":" (
  set "ROCKETX_ST=!ROCKETX_ST:~0,-1!"
  goto :strip_trailing_loop
)
:strip_trailing_done
set "%~1=!ROCKETX_ST!"
exit /b 0

:trim_spaces_tabs
set "ROCKETX_TR=!%~1!"
:trim_left_loop
if not defined ROCKETX_TR goto :trim_done
if "!ROCKETX_TR:~0,1!"==" " (
  set "ROCKETX_TR=!ROCKETX_TR:~1!"
  goto :trim_left_loop
)
if "!ROCKETX_TR:~0,1!"=="	" (
  set "ROCKETX_TR=!ROCKETX_TR:~1!"
  goto :trim_left_loop
)
:trim_right_loop
if not defined ROCKETX_TR goto :trim_done
if "!ROCKETX_TR:~-1!"==" " (
  set "ROCKETX_TR=!ROCKETX_TR:~0,-1!"
  goto :trim_right_loop
)
if "!ROCKETX_TR:~-1!"=="	" (
  set "ROCKETX_TR=!ROCKETX_TR:~0,-1!"
  goto :trim_right_loop
)
:trim_done
set "%~1=!ROCKETX_TR!"
exit /b 0

:has_wildcards
set "%~2=0"
set "ROCKETX_WV=!%~1!"
if not defined ROCKETX_WV exit /b 0
set "ROCKETX_WQ=!ROCKETX_WV:?=!"
if not "!ROCKETX_WQ!"=="!ROCKETX_WV!" (
  set "%~2=1"
  exit /b 0
)
for /f "tokens=1* delims=*" %%X in ("@!ROCKETX_WV!#") do if not "%%Y"=="" set "%~2=1"
exit /b 0

:is_safe_path
set "%~2=0"
set "ROCKETX_VAL=!%~1!"
if not defined ROCKETX_VAL exit /b 0
set "ROCKETX_NOQ=!ROCKETX_VAL:"=!"
set "ROCKETX_SENT=@!ROCKETX_VAL!#"
set "ROCKETX_SENT=!ROCKETX_SENT:*"=!"
set "ROCKETX_SENT=!ROCKETX_SENT:"=!"
if not "!ROCKETX_SENT!"=="@!ROCKETX_NOQ!#" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:&=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:|=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:<=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:>=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:^=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:%%=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
set "ROCKETX_CHK=!ROCKETX_VAL:;=!"
if not "!ROCKETX_CHK!"=="!ROCKETX_VAL!" exit /b 0
call :has_wildcards ROCKETX_VAL ROCKETX_HAS_WILD
if "!ROCKETX_HAS_WILD!"=="1" exit /b 0
set "ROCKETX_PN=!ROCKETX_VAL:/=\!"
set "ROCKETX_PAD=\!ROCKETX_PN!\"
set "ROCKETX_NODOT=!ROCKETX_PAD:\..\=!"
if not "!ROCKETX_NODOT!"=="!ROCKETX_PAD!" exit /b 0
set "ROCKETX_IS_ABS=0"
if "!ROCKETX_PN:~0,2!"=="\\" set "ROCKETX_IS_ABS=1"
if "!ROCKETX_PN:~1,2!"==":\" (
  for %%L in (A B C D E F G H I J K L M N O P Q R S T U V W X Y Z) do (
    if /i "!ROCKETX_PN:~0,1!"=="%%L" set "ROCKETX_IS_ABS=1"
  )
)
if not "!ROCKETX_IS_ABS!"=="1" exit /b 0
set "%~2=1"
exit /b 0
"#;
    body.replace("\r\n", "\n").replace('\n', "\r\n")
}

fn build_windows_claude_ps1_init_script() -> String {
    let body = r#"# RocketX managed Claude pointer wrapper (Windows PowerShell)
# Dynamically reads selected-host on every invocation without restarting the terminal.
function script:Normalize-RocketxDir([string]$PathValue) {
    if (-not $PathValue) { return '' }
    $trimmed = $PathValue.Trim().Trim('"')
    if (-not $trimmed) { return '' }
    try {
        return [System.IO.Path]::GetFullPath($trimmed).Replace('/', '\').TrimEnd('\')
    } catch {
        return $trimmed.Replace('/', '\').TrimEnd('\')
    }
}

function script:Test-RocketxSafePath([string]$Candidate) {
    if (-not $Candidate) { return $false }
    if ($Candidate.Length -gt 1024) { return $false }
    if ($Candidate -match '[\x00-\x1F\x7F"&|<>^%;*?`!]') { return $false }
    if (($Candidate -split '[\\/]') -contains '..') { return $false }
    if (-not [System.IO.Path]::IsPathRooted($Candidate)) { return $false }
    if ($Candidate -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)') { return $false }
    return $true
}

$script:RocketxClaudeWrapperBin = if ($env:ROCKETX_CLAUDE_WRAPPER_BIN -and (Test-Path -LiteralPath $env:ROCKETX_CLAUDE_WRAPPER_BIN -PathType Container)) {
    $env:ROCKETX_CLAUDE_WRAPPER_BIN
} elseif ($PSScriptRoot) {
    $PSScriptRoot
} else {
    ''
}

if ($script:RocketxClaudeWrapperBin) {
    $env:ROCKETX_CLAUDE_WRAPPER_BIN = $script:RocketxClaudeWrapperBin
    if (-not $env:ROCKETX_CLAUDE_PROFILE_POINTER) {
        $parentDir = Split-Path -Parent $script:RocketxClaudeWrapperBin
        if ($parentDir) {
            $env:ROCKETX_CLAUDE_PROFILE_POINTER = Join-Path $parentDir 'selected-host'
        }
    }

    $normBin = Normalize-RocketxDir $script:RocketxClaudeWrapperBin
    $existingParts = @()
    if ($env:PATH) {
        $existingParts = @($env:PATH.Split(';') | Where-Object { $_ -and $_.Trim() -ne '' })
    }
    $alreadyFirst = ($existingParts.Count -gt 0) -and ((Normalize-RocketxDir $existingParts[0]) -ieq $normBin)
    if (-not $alreadyFirst) {
        $filtered = @($existingParts | Where-Object {
            (Normalize-RocketxDir $_) -ine $normBin
        })
        $env:PATH = (@($script:RocketxClaudeWrapperBin) + $filtered) -join ';'
    }
}

function global:claude {
    $wrapperBin = if ($env:ROCKETX_CLAUDE_WRAPPER_BIN) { $env:ROCKETX_CLAUDE_WRAPPER_BIN } else { $script:RocketxClaudeWrapperBin }
    $pointerFile = $env:ROCKETX_CLAUDE_PROFILE_POINTER
    if (-not $pointerFile -and $wrapperBin) {
        $parentDir = Split-Path -Parent $wrapperBin
        if ($parentDir) {
            $pointerFile = Join-Path $parentDir 'selected-host'
        }
    }

    $pointerExists = $false
    if ($pointerFile -and (Test-RocketxSafePath $pointerFile) -and (Test-Path -LiteralPath $pointerFile -PathType Leaf)) {
        $pointerExists = $true
        $ptrItem = Get-Item -LiteralPath $pointerFile -Force -ErrorAction SilentlyContinue
        if ($ptrItem -and (($ptrItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) -and ($ptrItem.Length -gt 0) -and ($ptrItem.Length -le 4096)) {
            $rawTarget = [System.IO.File]::ReadAllText($pointerFile)
            if ($null -ne $rawTarget) {
                $withoutEol = $rawTarget -replace '(\r\n|\n|\r)$', ''
                if ($withoutEol -notmatch '[\r\n]') {
                    $targetDir = $withoutEol.Trim(' ', "`t")
                    if ((Test-RocketxSafePath $targetDir) -and (Test-Path -LiteralPath $targetDir -PathType Container)) {
                        $dirItem = Get-Item -LiteralPath $targetDir -Force -ErrorAction SilentlyContinue
                        if ($dirItem -and $dirItem.PSIsContainer -and (($dirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {
                            $env:CLAUDE_CONFIG_DIR = $targetDir
                        }
                    }
                }
            }
        }
    }
    if (-not $pointerExists -and $env:CLAUDE_CONFIG_DIR) {
        $curItem = Get-Item -LiteralPath $env:CLAUDE_CONFIG_DIR -Force -ErrorAction SilentlyContinue
        if (-not $curItem -or -not $curItem.PSIsContainer -or (($curItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
            Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue
        }
    }

    $normWrapper = Normalize-RocketxDir $wrapperBin
    $savedPath = $env:PATH
    $cleanEntries = @()
    if ($savedPath) {
        foreach ($entry in $savedPath.Split(';')) {
            if (-not $entry -or $entry.Trim() -eq '') { continue }
            $entryNorm = Normalize-RocketxDir $entry
            if ($normWrapper -and ($entryNorm -ieq $normWrapper)) { continue }
            $cleanEntries += $entry
        }
    }
    $cleanPath = $cleanEntries -join ';'

    try {
        $env:PATH = $cleanPath
        $realCmd = $null
        $allowedExts = @('.exe', '.cmd', '.bat', '.com')
        $candidates = @(Get-Command -Name 'claude' -CommandType Application -All -ErrorAction SilentlyContinue)
        foreach ($cand in $candidates) {
            $src = $cand.Source
            if (-not $src -or -not (Test-Path -LiteralPath $src -PathType Leaf)) { continue }
            $ext = [System.IO.Path]::GetExtension($src).ToLowerInvariant()
            if ($allowedExts -notcontains $ext) { continue }
            $candDir = Normalize-RocketxDir (Split-Path -Parent $src)
            if ($normWrapper -and ($candDir -ieq $normWrapper)) { continue }
            $realCmd = $src
            break
        }
        if (-not $realCmd) {
            [Console]::Error.WriteLine("rocketx claude wrapper: unable to locate real 'claude' binary on PATH")
            $global:LASTEXITCODE = 127
            return
        }
        & $realCmd @args
    } finally {
        $env:PATH = $savedPath
    }
}
"#;
    body.replace("\r\n", "\n").replace('\n', "\r\n")
}

fn atomic_write_script_if_changed(
    path: &Path,
    bytes: &[u8],
    #[allow(unused_variables)] executable: bool,
) -> Result<(), String> {
    let already_matches = match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() && !meta.file_type().is_symlink() => fs::read(path)
            .map(|existing| existing == bytes)
            .unwrap_or(false),
        _ => false,
    };
    if !already_matches {
        atomic_write_bytes(path, bytes)?;
    }
    #[cfg(unix)]
    if executable {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Generate and atomically maintain POSIX + Windows Claude pointer wrapper shims under
/// `<appDataDir>/agent_profiles/claude/bin/` so already-open terminals pick up `selected-host`
/// switches with zero restart.
pub(crate) fn ensure_claude_pointer_wrappers_in_root(
    base_dir: &Path,
) -> Result<ClaudeWrapperPaths, String> {
    let paths = claude_wrapper_paths(base_dir);
    let pointer_path = claude_pointer_path(base_dir);
    fs::create_dir_all(&paths.bin_dir)
        .map_err(|error| format!("创建 Claude 指针包装器目录失败：{error}"))?;

    let posix_exec = build_posix_claude_wrapper_script();
    let posix_init = build_posix_claude_init_script(&paths.bin_dir, &pointer_path)?;
    let win_cmd = build_windows_claude_cmd_script();
    let win_ps1 = build_windows_claude_ps1_init_script();

    atomic_write_script_if_changed(&paths.posix_exec, posix_exec.as_bytes(), true)?;
    atomic_write_script_if_changed(&paths.posix_init, posix_init.as_bytes(), false)?;
    atomic_write_script_if_changed(&paths.win_cmd, win_cmd.as_bytes(), false)?;
    atomic_write_script_if_changed(&paths.win_ps1, win_ps1.as_bytes(), false)?;

    Ok(paths)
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

fn is_codex_auth_filename(path: &Path) -> bool {
    path.file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(CODEX_AUTH_FILENAME))
}

/// Validates that `src_config` is a real regular file (never a symlink) and does not
/// resolve to `auth.json` (case-insensitive) before mirroring non-secret Codex config.
fn is_safe_codex_config_source(src_config: &Path) -> Result<Option<PathBuf>, String> {
    let sym_meta = match fs::symlink_metadata(src_config) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取系统 Codex 配置元信息失败：{error}")),
    };
    // Strictly refuse symlinks (e.g. `config.toml -> auth.json`) and non-regular files.
    if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
        return Ok(None);
    }
    if is_codex_auth_filename(src_config) {
        return Ok(None);
    }
    let canonical = fs::canonicalize(src_config)
        .map_err(|error| format!("规范化系统 Codex 配置路径失败：{error}"))?;
    if is_codex_auth_filename(&canonical) {
        return Ok(None);
    }
    if sym_meta.len() > MAX_LOCAL_TELEMETRY_BYTES {
        return Ok(None);
    }
    Ok(Some(canonical))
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
    if dst_config.exists() || fs::symlink_metadata(&dst_config).is_ok() {
        return Ok(false);
    }
    let Some(safe_src) = is_safe_codex_config_source(&src_config)? else {
        return Ok(false);
    };
    let bytes =
        fs::read(&safe_src).map_err(|error| format!("读取系统 Codex config.toml 失败：{error}"))?;
    if bytes.len() as u64 > MAX_LOCAL_TELEMETRY_BYTES {
        return Ok(false);
    }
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
                let _ = ensure_claude_pointer_wrappers_in_root(base_dir);
                manifest.active_claude_profile_id = Some(safe_id);
            }
            "codex" => {
                manifest.active_codex_profile_id = Some(safe_id);
            }
            _ => {}
        }
    } else if provider == "claude" {
        let _ = ensure_claude_pointer_wrappers_in_root(base_dir);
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
        let _ = ensure_claude_pointer_wrappers_in_root(base_dir);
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

    if let Ok(wrapper_paths) = ensure_claude_pointer_wrappers_in_root(base_dir) {
        vars.push((
            "ROCKETX_CLAUDE_WRAPPER_BIN".to_string(),
            crate::native::process::host_path(&wrapper_paths.bin_dir),
        ));
        vars.push((
            "ROCKETX_CLAUDE_WRAPPER_SH".to_string(),
            crate::native::process::host_path(&wrapper_paths.posix_init),
        ));
        vars.push((
            "ROCKETX_CLAUDE_WRAPPER_PS1".to_string(),
            crate::native::process::host_path(&wrapper_paths.win_ps1),
        ));
    }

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
/// `ROCKETX_CLAUDE_PROFILE_POINTER`, `ROCKETX_CLAUDE_WRAPPER_BIN`, `ROCKETX_CLAUDE_WRAPPER_SH`,
/// `ROCKETX_CLAUDE_WRAPPER_PS1`, and `CODEX_HOME`).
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

fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || day == 0 {
        return None;
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if day > max_day {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe as i64 - 719_468)
}

fn parse_rfc3339_epoch_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    // Minimum: YYYY-MM-DDTHH:MM:SSZ (20 bytes)
    if s.len() < 20 || !s.is_ascii() {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || !matches!(bytes[10], b'T' | b't' | b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: u32 = s[11..13].parse().ok()?;
    let minute: u32 = s[14..16].parse().ok()?;
    let second: u32 = s[17..19].parse().ok()?;
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let days = days_from_civil(year, month, day)?;

    let mut rest = &s[19..];
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let frac_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
        if frac_len == 0 {
            return None;
        }
        let frac_str = &after_dot[..frac_len];
        let mut padded = [b'0'; 3];
        for (idx, b) in frac_str.bytes().take(3).enumerate() {
            padded[idx] = b;
        }
        millis = std::str::from_utf8(&padded).ok()?.parse::<i64>().ok()?;
        rest = &after_dot[frac_len..];
    }

    let tz_offset_secs: i64 = if rest.eq_ignore_ascii_case("z") {
        0
    } else if rest.len() == 6
        && matches!(rest.as_bytes()[0], b'+' | b'-')
        && rest.as_bytes()[3] == b':'
    {
        let sign: i64 = if rest.as_bytes()[0] == b'+' { 1 } else { -1 };
        let tz_h: i64 = rest[1..3].parse().ok()?;
        let tz_m: i64 = rest[4..6].parse().ok()?;
        if tz_h > 23 || tz_m > 59 {
            return None;
        }
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };

    let total_secs = days
        .checked_mul(86_400)?
        .checked_add(i64::from(hour) * 3600 + i64::from(minute) * 60 + i64::from(second))?
        .checked_sub(tz_offset_secs)?;
    total_secs.checked_mul(1000)?.checked_add(millis)
}

fn parse_relative_duration_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 32 || !s.is_ascii() {
        return None;
    }
    let bytes = s.as_bytes();
    let mut idx = 0;
    let mut total_ms: f64 = 0.0;
    let mut parsed_any = false;

    while idx < bytes.len() {
        let num_start = idx;
        let mut seen_dot = false;
        while idx < bytes.len() {
            let b = bytes[idx];
            if b.is_ascii_digit() {
                idx += 1;
            } else if b == b'.' && !seen_dot {
                seen_dot = true;
                idx += 1;
            } else {
                break;
            }
        }
        if idx == num_start {
            return None;
        }
        let val: f64 = s[num_start..idx].parse().ok()?;
        if !val.is_finite() || val < 0.0 {
            return None;
        }

        let unit_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_alphabetic() {
            idx += 1;
        }
        let unit = &s[unit_start..idx];
        let multiplier = match unit {
            "ms" => 1.0,
            "s" => 1_000.0,
            "m" => 60_000.0,
            "h" => 3_600_000.0,
            "d" => 86_400_000.0,
            _ => return None,
        };
        total_ms += val * multiplier;
        parsed_any = true;
    }

    if !parsed_any || !total_ms.is_finite() || total_ms <= 0.0 {
        return None;
    }
    let clamped = total_ms.round().min(365.0 * 86_400_000.0) as i64;
    (clamped > 0).then_some(clamped)
}

fn is_allowed_rate_limit_header_key(lower: &str) -> bool {
    lower.starts_with("anthropic-ratelimit-")
        || lower.starts_with("x-ratelimit-")
        || lower == "retry-after"
        || lower == "retry-after-ms"
}

fn collect_safe_rate_limit_headers(
    obj: &serde_json::Map<String, serde_json::Value>,
) -> HashMap<String, serde_json::Value> {
    let mut out = HashMap::new();
    let mut ingest_map = |map: &serde_json::Map<String, serde_json::Value>| {
        for (raw_key, val) in map {
            let lower = raw_key.trim().to_ascii_lowercase();
            if !is_allowed_rate_limit_header_key(&lower) {
                continue;
            }
            match val {
                serde_json::Value::Number(num) => {
                    if num.as_f64().is_some_and(f64::is_finite) {
                        out.insert(lower, val.clone());
                    }
                }
                serde_json::Value::String(text) => {
                    let trimmed = text.trim();
                    if !trimmed.is_empty()
                        && trimmed.len() <= 64
                        && !trimmed.chars().any(char::is_control)
                    {
                        out.insert(lower, serde_json::Value::String(trimmed.to_string()));
                    }
                }
                _ => {}
            }
        }
    };

    ingest_map(obj);
    if let Some(nested) = obj.get("headers").and_then(serde_json::Value::as_object) {
        ingest_map(nested);
    }
    out
}

fn header_f64(headers: &HashMap<String, serde_json::Value>, keys: &[&str]) -> Option<f64> {
    for key in keys {
        let Some(val) = headers.get(*key) else {
            continue;
        };
        if let Some(num) = val.as_f64() {
            if num.is_finite() {
                return Some(num);
            }
        } else if let Some(text) = val.as_str() {
            if let Ok(parsed) = text.trim().parse::<f64>() {
                if parsed.is_finite() {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

fn header_str<'a>(
    headers: &'a HashMap<String, serde_json::Value>,
    keys: &[&str],
) -> Option<&'a str> {
    for key in keys {
        if let Some(text) = headers.get(*key).and_then(serde_json::Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn header_utilization_percent(
    headers: &HashMap<String, serde_json::Value>,
    utilization_keys: &[&str],
    percent_keys: &[&str],
) -> Option<f64> {
    if let Some(raw_pct) = header_f64(headers, percent_keys) {
        return Some(normalize_percent(raw_pct));
    }
    if let Some(raw_util) = header_f64(headers, utilization_keys) {
        if raw_util < 0.0 {
            return Some(0.0);
        }
        // Anthropic unified utilization headers report a 0.0..=1.0 ratio.
        let pct = if raw_util <= 1.0 {
            raw_util * 100.0
        } else {
            raw_util
        };
        return Some(normalize_percent(pct));
    }
    None
}

fn header_reset_epoch_ms(
    headers: &HashMap<String, serde_json::Value>,
    keys: &[&str],
    reference_ms: i64,
) -> Option<i64> {
    for key in keys {
        let Some(val) = headers.get(*key) else {
            continue;
        };
        if let Some(num) = val.as_i64() {
            if let Some(epoch) = normalize_epoch_ms(num) {
                return Some(epoch);
            }
        } else if let Some(num) = val.as_f64() {
            if num.is_finite() && num > 0.0 {
                if let Some(epoch) = normalize_epoch_ms(num.round() as i64) {
                    return Some(epoch);
                }
            }
        } else if let Some(text) = val.as_str() {
            let trimmed = text.trim();
            if let Ok(num) = trimmed.parse::<f64>() {
                if num.is_finite() && num > 0.0 {
                    if let Some(epoch) = normalize_epoch_ms(num.round() as i64) {
                        return Some(epoch);
                    }
                }
            }
            if let Some(epoch) = parse_rfc3339_epoch_ms(trimmed) {
                return Some(epoch);
            }
            if let Some(delta_ms) = parse_relative_duration_ms(trimmed) {
                return Some(reference_ms.saturating_add(delta_ms));
            }
        }
    }
    None
}

fn header_retry_after_ms(headers: &HashMap<String, serde_json::Value>, now_ms: i64) -> Option<i64> {
    if let Some(ms) = header_f64(headers, &["retry-after-ms"]) {
        if ms > 0.0 {
            return Some((ms.round() as i64).clamp(1, 86_400_000));
        }
    }
    if let Some(secs) = header_f64(headers, &["retry-after"]) {
        if secs > 0.0 {
            let ms = (secs * 1000.0).round() as i64;
            return Some(ms.clamp(1_000, 86_400_000));
        }
    }
    if let Some(raw) = header_str(headers, &["retry-after"]) {
        if let Some(target_ms) = parse_rfc3339_epoch_ms(raw) {
            let delta = target_ms.saturating_sub(now_ms);
            if delta > 0 {
                return Some(delta.clamp(1_000, 86_400_000));
            }
        }
    }
    None
}

fn build_limit_remaining_window(
    headers: &HashMap<String, serde_json::Value>,
    id: &str,
    label: &str,
    limit_keys: &[&str],
    remaining_keys: &[&str],
    reset_keys: &[&str],
    reference_ms: i64,
) -> Option<QuotaWindow> {
    let limit = header_f64(headers, limit_keys)?;
    let remaining = header_f64(headers, remaining_keys)?;
    if limit <= 0.0 || remaining < 0.0 {
        return None;
    }
    let used = (limit - remaining).clamp(0.0, limit);
    let used_percent = normalize_percent((used / limit) * 100.0);
    let remaining_percent = normalize_percent(100.0 - used_percent);
    let reset_at_ms = header_reset_epoch_ms(headers, reset_keys, reference_ms);
    Some(QuotaWindow {
        id: id.to_string(),
        label: label.to_string(),
        window_minutes: None,
        used_percent,
        remaining_percent,
        reset_at_ms,
    })
}

struct ParsedRateLimitHeaders {
    windows: Vec<QuotaWindow>,
    retry_after_ms: Option<i64>,
    explicit_rejected: bool,
}

fn parse_rate_limit_headers(
    obj: &serde_json::Map<String, serde_json::Value>,
    reference_ms: i64,
    now_ms: i64,
) -> Option<ParsedRateLimitHeaders> {
    let headers = collect_safe_rate_limit_headers(obj);
    if headers.is_empty() {
        return None;
    }

    let mut windows: Vec<QuotaWindow> = Vec::new();
    let push_unique = |list: &mut Vec<QuotaWindow>, window: QuotaWindow| {
        if !list.iter().any(|existing| existing.id == window.id) {
            list.push(window);
        }
    };

    // 1. Anthropic unified subscription windows (5h / 7d)
    if let Some(used_5h) = header_utilization_percent(
        &headers,
        &["anthropic-ratelimit-unified-5h-utilization"],
        &["anthropic-ratelimit-unified-5h-used-percent"],
    ) {
        let reset_at_ms = header_reset_epoch_ms(
            &headers,
            &["anthropic-ratelimit-unified-5h-reset"],
            reference_ms,
        );
        push_unique(
            &mut windows,
            QuotaWindow {
                id: "5h".to_string(),
                label: default_window_label("5h"),
                window_minutes: Some(300),
                used_percent: used_5h,
                remaining_percent: normalize_percent(100.0 - used_5h),
                reset_at_ms,
            },
        );
    }

    if let Some(used_7d) = header_utilization_percent(
        &headers,
        &["anthropic-ratelimit-unified-7d-utilization"],
        &["anthropic-ratelimit-unified-7d-used-percent"],
    ) {
        let reset_at_ms = header_reset_epoch_ms(
            &headers,
            &["anthropic-ratelimit-unified-7d-reset"],
            reference_ms,
        );
        push_unique(
            &mut windows,
            QuotaWindow {
                id: "7d".to_string(),
                label: default_window_label("7d"),
                window_minutes: Some(10_080),
                used_percent: used_7d,
                remaining_percent: normalize_percent(100.0 - used_7d),
                reset_at_ms,
            },
        );
    } else if let Some(used_7d_sonnet) = header_utilization_percent(
        &headers,
        &["anthropic-ratelimit-unified-7d-sonnet-utilization"],
        &["anthropic-ratelimit-unified-7d-sonnet-used-percent"],
    ) {
        let reset_at_ms = header_reset_epoch_ms(
            &headers,
            &["anthropic-ratelimit-unified-7d-sonnet-reset"],
            reference_ms,
        );
        push_unique(
            &mut windows,
            QuotaWindow {
                id: "7d".to_string(),
                label: default_window_label("7d"),
                window_minutes: Some(10_080),
                used_percent: used_7d_sonnet,
                remaining_percent: normalize_percent(100.0 - used_7d_sonnet),
                reset_at_ms,
            },
        );
    }

    // 2. OpenAI / Codex primary & secondary windows via x-ratelimit-*
    if let Some(used_primary) = header_utilization_percent(
        &headers,
        &[
            "x-ratelimit-primary-utilization",
            "x-ratelimit-5h-utilization",
        ],
        &[
            "x-ratelimit-primary-used-percent",
            "x-ratelimit-5h-used-percent",
        ],
    ) {
        let window_minutes = header_f64(&headers, &["x-ratelimit-primary-window-minutes"])
            .and_then(|v| (v > 0.0).then_some(v.round() as u32))
            .or(Some(300));
        let reset_at_ms = header_reset_epoch_ms(
            &headers,
            &[
                "x-ratelimit-primary-reset",
                "x-ratelimit-primary-reset-at",
                "x-ratelimit-5h-reset",
            ],
            reference_ms,
        );
        push_unique(
            &mut windows,
            QuotaWindow {
                id: "5h".to_string(),
                label: default_window_label("5h"),
                window_minutes,
                used_percent: used_primary,
                remaining_percent: normalize_percent(100.0 - used_primary),
                reset_at_ms,
            },
        );
    }

    if let Some(used_secondary) = header_utilization_percent(
        &headers,
        &[
            "x-ratelimit-secondary-utilization",
            "x-ratelimit-7d-utilization",
        ],
        &[
            "x-ratelimit-secondary-used-percent",
            "x-ratelimit-7d-used-percent",
        ],
    ) {
        let window_minutes = header_f64(&headers, &["x-ratelimit-secondary-window-minutes"])
            .and_then(|v| (v > 0.0).then_some(v.round() as u32))
            .or(Some(10_080));
        let reset_at_ms = header_reset_epoch_ms(
            &headers,
            &[
                "x-ratelimit-secondary-reset",
                "x-ratelimit-secondary-reset-at",
                "x-ratelimit-7d-reset",
            ],
            reference_ms,
        );
        push_unique(
            &mut windows,
            QuotaWindow {
                id: "7d".to_string(),
                label: default_window_label("7d"),
                window_minutes,
                used_percent: used_secondary,
                remaining_percent: normalize_percent(100.0 - used_secondary),
                reset_at_ms,
            },
        );
    }

    // 3. Standard Anthropic & OpenAI token/request limit + remaining pairs
    if let Some(w) = build_limit_remaining_window(
        &headers,
        "tokens",
        "Token 配额",
        &[
            "anthropic-ratelimit-tokens-limit",
            "x-ratelimit-limit-tokens",
            "x-ratelimit-tokens-limit",
        ],
        &[
            "anthropic-ratelimit-tokens-remaining",
            "x-ratelimit-remaining-tokens",
            "x-ratelimit-tokens-remaining",
        ],
        &[
            "anthropic-ratelimit-tokens-reset",
            "x-ratelimit-reset-tokens",
            "x-ratelimit-tokens-reset",
        ],
        reference_ms,
    ) {
        push_unique(&mut windows, w);
    } else {
        if let Some(w) = build_limit_remaining_window(
            &headers,
            "input-tokens",
            "输入 Token",
            &["anthropic-ratelimit-input-tokens-limit"],
            &["anthropic-ratelimit-input-tokens-remaining"],
            &["anthropic-ratelimit-input-tokens-reset"],
            reference_ms,
        ) {
            push_unique(&mut windows, w);
        }
        if let Some(w) = build_limit_remaining_window(
            &headers,
            "output-tokens",
            "输出 Token",
            &["anthropic-ratelimit-output-tokens-limit"],
            &["anthropic-ratelimit-output-tokens-remaining"],
            &["anthropic-ratelimit-output-tokens-reset"],
            reference_ms,
        ) {
            push_unique(&mut windows, w);
        }
    }

    if let Some(w) = build_limit_remaining_window(
        &headers,
        "requests",
        "请求配额",
        &[
            "anthropic-ratelimit-requests-limit",
            "x-ratelimit-limit-requests",
            "x-ratelimit-requests-limit",
        ],
        &[
            "anthropic-ratelimit-requests-remaining",
            "x-ratelimit-remaining-requests",
            "x-ratelimit-requests-remaining",
        ],
        &[
            "anthropic-ratelimit-requests-reset",
            "x-ratelimit-reset-requests",
            "x-ratelimit-requests-reset",
        ],
        reference_ms,
    ) {
        push_unique(&mut windows, w);
    }

    if windows.is_empty() {
        if let Some(w) = build_limit_remaining_window(
            &headers,
            "rate-limit",
            "速率配额",
            &["x-ratelimit-limit"],
            &["x-ratelimit-remaining"],
            &["x-ratelimit-reset"],
            reference_ms,
        ) {
            push_unique(&mut windows, w);
        }
    }

    let retry_after_ms = header_retry_after_ms(&headers, now_ms);
    let explicit_rejected = header_str(&headers, &["anthropic-ratelimit-unified-status"])
        .is_some_and(|status| status.eq_ignore_ascii_case("rejected"));

    Some(ParsedRateLimitHeaders {
        windows,
        retry_after_ms,
        explicit_rejected,
    })
}

fn parse_local_quota_file(
    path: &Path,
) -> Option<(serde_json::Map<String, serde_json::Value>, Option<i64>)> {
    // Refuse symlinks and oversized/non-regular files to prevent credential redirection.
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink()
        || !meta.file_type().is_file()
        || meta.len() == 0
        || meta.len() > MAX_LOCAL_TELEMETRY_BYTES
    {
        return None;
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .filter(|ms| *ms > 0);
    let raw = fs::read_to_string(path).ok()?;
    let parsed = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    Some((parsed.as_object()?.clone(), mtime_ms))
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
        candidates.push(dir.join(RATE_LIMIT_HEADERS_FILENAME));
    }
    let prov_dir = provider_dir(base_dir, provider);
    candidates.push(prov_dir.join("quota-telemetry.json"));
    candidates.push(prov_dir.join("rate-limits.json"));
    candidates.push(prov_dir.join(RATE_LIMIT_HEADERS_FILENAME));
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

    let mut fallback_empty_snapshot: Option<ProviderQuotaSnapshot> = None;

    for candidate in quota_telemetry_candidates(base_dir, provider, active_dir.as_deref()) {
        let Some((obj, file_mtime_ms)) = parse_local_quota_file(&candidate) else {
            continue;
        };

        let fetched_at_ms = read_json_i64(
            &obj,
            &[
                "fetchedAtMs",
                "fetched_at_ms",
                "updatedAt",
                "updated_at",
                "timestamp",
            ],
        )
        .and_then(normalize_epoch_ms)
        .or(file_mtime_ms)
        .unwrap_or(now_ms);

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

        let mut retry_after_ms =
            read_json_i64(&obj, &["retryAfterMs", "retry_after_ms"]).filter(|v| *v > 0);
        let mut explicit_rejected = false;

        if let Some(parsed_headers) = parse_rate_limit_headers(&obj, fetched_at_ms, now_ms) {
            if windows.is_empty() {
                windows = parsed_headers.windows;
            }
            if retry_after_ms.is_none() {
                retry_after_ms = parsed_headers.retry_after_ms;
            }
            explicit_rejected = parsed_headers.explicit_rejected;
        }

        let plan_type = read_json_safe_short_string(&obj, &["planType", "plan_type"], 40);
        let stale = now_ms.saturating_sub(fetched_at_ms) > STALE_QUOTA_THRESHOLD_MS;
        let is_rate_limited = explicit_rejected
            || retry_after_ms.is_some()
            || windows.iter().any(|w| w.used_percent >= 100.0);
        let status = if is_rate_limited {
            "rate_limited"
        } else if stale {
            "stale"
        } else if windows.is_empty() {
            "unavailable"
        } else {
            "ok"
        };

        let snapshot = ProviderQuotaSnapshot {
            provider: provider.to_string(),
            profile_id: active_id.clone(),
            profile_label: active_record.map(|r| r.label.clone()),
            plan_type,
            source: "local_telemetry".to_string(),
            status: status.to_string(),
            fetched_at_ms,
            retry_after_ms,
            stale,
            note: if windows.is_empty() && !is_rate_limited {
                Some("本地额度快照尚未包含窗口数据".to_string())
            } else if stale {
                Some("本地额度快照已超过 15 分钟未更新".to_string())
            } else {
                None
            },
            windows,
        };

        if !snapshot.windows.is_empty() || is_rate_limited {
            return snapshot;
        }
        if fallback_empty_snapshot.is_none() {
            fallback_empty_snapshot = Some(snapshot);
        }
    }

    if let Some(empty_snap) = fallback_empty_snapshot {
        return empty_snap;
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

    #[test]
    fn codex_mirror_refuses_symlinks_and_auth_json_targets() {
        let root = temp_root("codex-symlink-guard");
        let fake_system_codex = root.join("system_codex");
        let profile_dir = root.join("profile_out");
        fs::create_dir_all(&fake_system_codex).expect("create fake system codex");

        let auth_file = fake_system_codex.join("auth.json");
        fs::write(&auth_file, r#"{"OPENAI_API_KEY":"sk-must-never-leak"}"#)
            .expect("write auth.json");
        let harmless_file = fake_system_codex.join("other.toml");
        fs::write(&harmless_file, "model = \"gpt-5.4\"\n").expect("write harmless file");

        // Direct filename checks block auth.json regardless of ASCII case.
        assert!(is_codex_auth_filename(Path::new("/tmp/auth.json")));
        assert!(is_codex_auth_filename(Path::new("/tmp/AUTH.JSON")));
        assert!(is_codex_auth_filename(Path::new("/tmp/Auth.Json")));
        assert!(!is_codex_auth_filename(Path::new("/tmp/config.toml")));
        assert_eq!(
            is_safe_codex_config_source(&auth_file).expect("auth check"),
            None
        );

        // Attempt to create a symlink `config.toml -> auth.json` and verify mirror refuses it.
        let symlink_config = fake_system_codex.join("config.toml");
        #[cfg(unix)]
        let symlink_result = std::os::unix::fs::symlink(&auth_file, &symlink_config);
        #[cfg(windows)]
        let symlink_result = std::os::windows::fs::symlink_file(&auth_file, &symlink_config);

        if symlink_result.is_ok() {
            assert!(
                fs::symlink_metadata(&symlink_config)
                    .expect("symlink metadata")
                    .file_type()
                    .is_symlink(),
                "test fixture must be a real symlink"
            );
            assert_eq!(
                is_safe_codex_config_source(&symlink_config).expect("symlink guard"),
                None,
                "symlink config.toml -> auth.json must be rejected"
            );
            let copied = mirror_codex_non_secret_config(Some(&fake_system_codex), &profile_dir)
                .expect("mirror returns Ok(false) on symlink");
            assert!(
                !copied,
                "mirror must refuse symlink config.toml -> auth.json"
            );
            assert!(
                !profile_dir.join("config.toml").exists(),
                "profile config.toml must never be created from a symlink"
            );

            // Even a symlink to a non-secret file must be refused.
            let _ = fs::remove_file(&symlink_config);
            #[cfg(unix)]
            let harmless_link = std::os::unix::fs::symlink(&harmless_file, &symlink_config);
            #[cfg(windows)]
            let harmless_link = std::os::windows::fs::symlink_file(&harmless_file, &symlink_config);
            assert!(harmless_link.is_ok());
            let copied_harmless =
                mirror_codex_non_secret_config(Some(&fake_system_codex), &profile_dir)
                    .expect("mirror returns Ok(false) on harmless symlink");
            assert!(!copied_harmless, "mirror must refuse any symlink source");
            assert!(!profile_dir.join("config.toml").exists());
            let _ = fs::remove_file(&symlink_config);
        }

        // Regular non-symlink config.toml still mirrors cleanly.
        fs::write(&symlink_config, "model = \"gpt-5.4\"\n").expect("write regular config.toml");
        let copied_regular = mirror_codex_non_secret_config(Some(&fake_system_codex), &profile_dir)
            .expect("mirror regular config");
        assert!(copied_regular);
        assert_eq!(
            fs::read_to_string(profile_dir.join("config.toml")).unwrap(),
            "model = \"gpt-5.4\"\n"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn claude_pointer_wrappers_generate_posix_and_windows_shims_without_recursion() {
        let root = temp_root("claude-wrappers");

        // Reserve "bin" so profiles can never collide with <appDataDir>/agent_profiles/claude/bin/.
        assert!(validate_profile_id("bin").is_err());

        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("acct-a".to_string()),
                label: "Account A".to_string(),
                account_hint: None,
                select_after_save: Some(true),
            },
            None,
        )
        .expect("upsert acct-a");
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("acct-b".to_string()),
                label: "Account B".to_string(),
                account_hint: None,
                select_after_save: Some(false),
            },
            None,
        )
        .expect("upsert acct-b");

        let env_vars = active_profile_env_in_root(&root);
        let wrapper_bin = root.join("agent_profiles").join("claude").join("bin");
        let expected_bin = crate::native::process::host_path(&wrapper_bin);
        let expected_sh =
            crate::native::process::host_path(&wrapper_bin.join("claude-pointer-init.sh"));
        let expected_ps1 =
            crate::native::process::host_path(&wrapper_bin.join("claude-pointer-init.ps1"));

        assert!(env_vars
            .iter()
            .any(|(k, v)| k == "ROCKETX_CLAUDE_WRAPPER_BIN" && v == &expected_bin));
        assert!(env_vars
            .iter()
            .any(|(k, v)| k == "ROCKETX_CLAUDE_WRAPPER_SH" && v == &expected_sh));
        assert!(env_vars
            .iter()
            .any(|(k, v)| k == "ROCKETX_CLAUDE_WRAPPER_PS1" && v == &expected_ps1));

        // Verify all 4 shim files exist and contain dynamic selected-host + non-recursive PATH filtering.
        let posix_exec = fs::read_to_string(wrapper_bin.join("claude")).expect("posix claude");
        let posix_init =
            fs::read_to_string(wrapper_bin.join("claude-pointer-init.sh")).expect("posix init");
        let win_cmd = fs::read_to_string(wrapper_bin.join("claude.cmd")).expect("win cmd");
        let win_ps1 =
            fs::read_to_string(wrapper_bin.join("claude-pointer-init.ps1")).expect("win ps1");

        assert!(posix_exec.starts_with("#!/bin/sh\n"));
        assert!(posix_exec.contains("selected-host"));
        assert!(posix_exec.contains("CLAUDE_CONFIG_DIR"));
        assert!(posix_exec.contains("cd -P"));
        assert!(posix_exec.contains("pwd -P"));
        assert!(posix_exec.contains("[ ! -L"));
        assert!(posix_exec.contains("*/../*"));
        assert!(posix_exec.contains("-ef"));
        assert!(posix_exec.contains("exec \"$REAL_CLAUDE\" \"$@\""));
        assert!(posix_init.contains("ROCKETX_CLAUDE_WRAPPER_BIN"));
        assert!(posix_init.contains("claude() {"));
        assert!(posix_init.contains("selected-host"));
        assert!(posix_init.contains("CLAUDE_CONFIG_DIR"));
        assert!(posix_init.contains("cd -P"));
        assert!(posix_init.contains("[ ! -L"));
        assert!(win_cmd.contains("selected-host"));
        assert!(win_cmd.contains("CLAUDE_CONFIG_DIR"));
        assert!(win_cmd.contains("ROCKETX_CLEAN_PATH"));
        assert!(win_cmd.contains("$PATH:claude"));
        assert!(win_cmd.contains("ROCKETX_EXT_OK"));
        assert!(win_ps1.contains("function global:claude"));
        assert!(win_ps1.contains("selected-host"));
        assert!(win_ps1.contains("CLAUDE_CONFIG_DIR"));
        assert!(win_ps1.contains("$cleanPath"));
        assert!(win_ps1.contains("ReparsePoint"));
        assert!(win_ps1.contains("GetFullPath"));

        let acct_a_dir = root.join("agent_profiles").join("claude").join("acct-a");
        let acct_b_dir = root.join("agent_profiles").join("claude").join("acct-b");
        let acct_a_host = crate::native::process::host_path(&acct_a_dir);
        let acct_b_host = crate::native::process::host_path(&acct_b_dir);

        // Live execution test: verify dynamic hot-switch + stripped PATH (no infinite recursion).
        #[cfg(windows)]
        {
            let mock_bin = root.join("mock_real_bin");
            fs::create_dir_all(&mock_bin).expect("create mock bin");
            fs::write(
                mock_bin.join("claude.cmd"),
                "@echo off\r\necho CFG=%CLAUDE_CONFIG_DIR%\r\necho PATH_HAS_WRAPPER=%PATH%\r\necho ARGS=%*\r\n",
            )
            .expect("write mock real claude.cmd");

            let sys_root =
                std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
            let test_path = format!(
                "{};{};{}\\System32",
                expected_bin,
                crate::native::process::host_path(&mock_bin),
                sys_root
            );

            // Pad selected-host with whitespace/newlines to verify trimming.
            fs::write(claude_pointer_path(&root), format!("  {acct_a_host} \r\n"))
                .expect("write padded pointer A");

            let out_a = std::process::Command::new("cmd.exe")
                .args(["/C", "claude", "--model", "opus"])
                .env("PATH", &test_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&claude_pointer_path(&root)),
                )
                .env("CLAUDE_CONFIG_DIR", &acct_a_host)
                .output()
                .expect("run claude.cmd for A");
            assert!(
                out_a.status.success(),
                "claude.cmd A failed: stderr={}",
                String::from_utf8_lossy(&out_a.stderr)
            );
            let stdout_a = String::from_utf8_lossy(&out_a.stdout);
            assert!(
                stdout_a.contains(&format!("CFG={acct_a_host}")),
                "unexpected stdout A: {stdout_a}"
            );
            assert!(stdout_a.contains("ARGS=--model opus"));
            let path_line_a = stdout_a
                .lines()
                .find(|l| l.starts_with("PATH_HAS_WRAPPER="))
                .unwrap_or("");
            assert!(
                !path_line_a
                    .to_ascii_lowercase()
                    .contains(&expected_bin.to_ascii_lowercase()),
                "wrapper bin must be stripped from child PATH to prevent recursion: {path_line_a}"
            );

            // Swap selected-host to acct-b WITHOUT changing parent CLAUDE_CONFIG_DIR!
            let _ = select_profile_in_root(&root, "claude", "acct-b", None).expect("select acct-b");
            let out_b = std::process::Command::new("cmd.exe")
                .args(["/C", "claude", "--status"])
                .env("PATH", &test_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&claude_pointer_path(&root)),
                )
                .env("CLAUDE_CONFIG_DIR", &acct_a_host)
                .output()
                .expect("run claude.cmd for B");
            assert!(
                out_b.status.success(),
                "claude.cmd B failed: stderr={}",
                String::from_utf8_lossy(&out_b.stderr)
            );
            let stdout_b = String::from_utf8_lossy(&out_b.stdout);
            assert!(
                stdout_b.contains(&format!("CFG={acct_b_host}")),
                "claude.cmd should dynamically pick up acct-b without restart: {stdout_b}"
            );
            assert!(stdout_b.contains("ARGS=--status"));

            // Also verify claude-pointer-init.ps1 dynamically hot-switches inside ONE PowerShell session.
            let ps_script = format!(
                ". '{}'; claude --first; [System.IO.File]::WriteAllText('{}', '{}'); claude --second; Write-Output ('AFTER_PATH=' + $env:PATH)",
                expected_ps1.replace('\'', "''"),
                crate::native::process::host_path(&claude_pointer_path(&root)).replace('\'', "''"),
                acct_a_host.replace('\'', "''"),
            );
            let ps_exe = if std::process::Command::new("pwsh")
                .arg("-Version")
                .output()
                .is_ok()
            {
                "pwsh"
            } else {
                "powershell.exe"
            };
            let ps_out = std::process::Command::new(ps_exe)
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    &ps_script,
                ])
                .env("PATH", &test_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&claude_pointer_path(&root)),
                )
                .output()
                .expect("run claude-pointer-init.ps1");
            assert!(
                ps_out.status.success(),
                "ps1 test failed: stderr={}",
                String::from_utf8_lossy(&ps_out.stderr)
            );
            let ps_stdout = String::from_utf8_lossy(&ps_out.stdout);
            assert!(
                ps_stdout.contains(&format!("CFG={acct_b_host}"))
                    && ps_stdout.contains(&format!("CFG={acct_a_host}")),
                "ps1 session must dynamically pick up pointer switch: {ps_stdout}"
            );
            let ps_after_path = ps_stdout
                .lines()
                .find(|l| l.starts_with("AFTER_PATH="))
                .unwrap_or("");
            assert!(
                ps_after_path
                    .to_ascii_lowercase()
                    .contains(&expected_bin.to_ascii_lowercase()),
                "ps1 must restore wrapper bin in interactive PATH after call: {ps_after_path}"
            );
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mock_bin = root.join("mock_real_bin");
            fs::create_dir_all(&mock_bin).expect("create mock bin");
            let mock_claude = mock_bin.join("claude");
            fs::write(
                &mock_claude,
                "#!/bin/sh\nprintf 'CFG=%s\\nPATH_VAL=%s\\nARGS=%s\\n' \"$CLAUDE_CONFIG_DIR\" \"$PATH\" \"$*\"\n",
            )
            .expect("write mock claude");
            fs::set_permissions(&mock_claude, fs::Permissions::from_mode(0o700))
                .expect("chmod mock claude");

            let base_path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string());
            let test_path = format!(
                "{}:{}:{}",
                expected_bin,
                crate::native::process::host_path(&mock_bin),
                base_path
            );

            fs::write(claude_pointer_path(&root), format!("  {acct_a_host}\n"))
                .expect("write pointer A");
            let out_a = std::process::Command::new(wrapper_bin.join("claude"))
                .args(["--model", "opus"])
                .env("PATH", &test_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&claude_pointer_path(&root)),
                )
                .output()
                .expect("run posix claude A");
            assert!(out_a.status.success());
            let stdout_a = String::from_utf8_lossy(&out_a.stdout);
            assert!(stdout_a.contains(&format!("CFG={acct_a_host}")));
            let path_line_a = stdout_a
                .lines()
                .find(|l| l.starts_with("PATH_VAL="))
                .unwrap_or("");
            assert!(!path_line_a.contains(&expected_bin));

            let _ = select_profile_in_root(&root, "claude", "acct-b", None).expect("select acct-b");
            let out_b = std::process::Command::new(wrapper_bin.join("claude"))
                .args(["--status"])
                .env("PATH", &test_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&claude_pointer_path(&root)),
                )
                .env("CLAUDE_CONFIG_DIR", &acct_a_host)
                .output()
                .expect("run posix claude B");
            assert!(out_b.status.success());
            let stdout_b = String::from_utf8_lossy(&out_b.stdout);
            assert!(stdout_b.contains(&format!("CFG={acct_b_host}")));
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn quota_probe_ingests_rate_limit_headers_safely_without_leaking_secrets() {
        let root = temp_root("quota-headers");
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("work-max".to_string()),
                label: "Claude Work".to_string(),
                account_hint: Some("Max".to_string()),
                select_after_save: Some(true),
            },
            None,
        )
        .expect("upsert claude");
        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "codex".to_string(),
                id: Some("codex-pro".to_string()),
                label: "Codex Pro".to_string(),
                account_hint: Some("Team".to_string()),
                select_after_save: Some(true),
            },
            None,
        )
        .expect("upsert codex");

        let now = 1_800_000_000_000i64;

        // 1. Anthropic unified rate_limit_headers.json (flat format + poisoned secrets + retry-after)
        let claude_headers = root
            .join("agent_profiles")
            .join("claude")
            .join("work-max")
            .join("rate_limit_headers.json");
        fs::write(
            &claude_headers,
            serde_json::json!({
                "fetchedAtMs": now - 15_000,
                "planType": "Max",
                "authorization": "Bearer sk-ant-secret-header-token",
                "x-api-key": "sk-ant-api03-never-read",
                "cookie": "sessionKey=super-secret-cookie",
                "Anthropic-Ratelimit-Unified-5h-Utilization": "0.84",
                "Anthropic-Ratelimit-Unified-5h-Reset": "1800003600",
                "anthropic-ratelimit-unified-7d-utilization": 0.375,
                "anthropic-ratelimit-unified-7d-reset": "1800259200",
                "Retry-After": "45"
            })
            .to_string(),
        )
        .expect("write claude rate_limit_headers.json");

        // 2. OpenAI/Codex nested headers format with x-ratelimit-* + relative & RFC3339 resets
        let codex_headers = root
            .join("agent_profiles")
            .join("codex")
            .join("codex-pro")
            .join("rate_limit_headers.json");
        fs::write(
            &codex_headers,
            serde_json::json!({
                "fetchedAtMs": now - 10_000,
                "planType": "Team",
                "headers": {
                    "Authorization": "Bearer sk-openai-secret-never-leak",
                    "X-RateLimit-Limit-Tokens": "200000",
                    "X-RateLimit-Remaining-Tokens": "40000",
                    "X-RateLimit-Reset-Tokens": "5m30s",
                    "X-RateLimit-Limit-Requests": "100",
                    "X-RateLimit-Remaining-Requests": "25",
                    "X-RateLimit-Reset-Requests": "2027-01-15T12:00:00Z"
                }
            })
            .to_string(),
        )
        .expect("write codex rate_limit_headers.json");

        let quotas = probe_quotas_in_root(&root, None, now).expect("probe quotas");
        assert_eq!(quotas.len(), 2);

        let claude = &quotas[0];
        assert_eq!(claude.provider, "claude");
        assert_eq!(claude.source, "local_telemetry");
        assert_eq!(claude.status, "rate_limited");
        assert_eq!(claude.plan_type.as_deref(), Some("Max"));
        assert_eq!(claude.retry_after_ms, Some(45_000));
        assert_eq!(claude.windows.len(), 2);
        assert_eq!(claude.windows[0].id, "5h");
        assert_eq!(claude.windows[0].used_percent, 84.0);
        assert_eq!(claude.windows[0].remaining_percent, 16.0);
        assert_eq!(claude.windows[0].reset_at_ms, Some(1_800_003_600_000));
        assert_eq!(claude.windows[1].id, "7d");
        assert_eq!(claude.windows[1].used_percent, 37.5);
        assert_eq!(claude.windows[1].remaining_percent, 62.5);
        assert_eq!(claude.windows[1].reset_at_ms, Some(1_800_259_200_000));

        let codex = &quotas[1];
        assert_eq!(codex.provider, "codex");
        assert_eq!(codex.source, "local_telemetry");
        assert_eq!(codex.status, "ok");
        assert_eq!(codex.plan_type.as_deref(), Some("Team"));
        assert_eq!(codex.retry_after_ms, None);
        assert_eq!(codex.windows.len(), 2);
        assert_eq!(codex.windows[0].id, "tokens");
        assert_eq!(codex.windows[0].used_percent, 80.0);
        assert_eq!(codex.windows[0].remaining_percent, 20.0);
        assert_eq!(codex.windows[0].reset_at_ms, Some((now - 10_000) + 330_000));
        assert_eq!(codex.windows[1].id, "requests");
        assert_eq!(codex.windows[1].used_percent, 75.0);
        assert_eq!(codex.windows[1].remaining_percent, 25.0);
        assert_eq!(
            codex.windows[1].reset_at_ms,
            parse_rfc3339_epoch_ms("2027-01-15T12:00:00Z")
        );

        let serialized = serde_json::to_string(&quotas).expect("serialize quotas");
        for secret in [
            "sk-ant-secret-header-token",
            "sk-ant-api03-never-read",
            "super-secret-cookie",
            "sk-openai-secret-never-leak",
        ] {
            assert!(
                !serialized.contains(secret),
                "quota snapshot leaked secret: {secret}"
            );
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn claude_pointer_wrappers_block_injection_symlinks_and_resolve_windows_npm_shims() {
        let root = temp_root("claude-security-qa");

        let _ = upsert_profile_in_root(
            &root,
            AgentProfileUpsertInput {
                provider: "claude".to_string(),
                id: Some("safe-acct".to_string()),
                label: "Safe Account".to_string(),
                account_hint: None,
                select_after_save: Some(true),
            },
            None,
        )
        .expect("upsert safe-acct");

        let safe_dir = root.join("agent_profiles").join("claude").join("safe-acct");
        let safe_host = crate::native::process::host_path(&safe_dir);
        let pointer_file = claude_pointer_path(&root);
        let wrapper_paths =
            ensure_claude_pointer_wrappers_in_root(&root).expect("generate wrappers");

        // 1. read_claude_pointer_target must reject symlinks, oversized files, traversal,
        //    relative paths, multiline payloads, control chars, and shell metacharacters.
        let secret_file = root.join("auth.json");
        fs::write(
            &secret_file,
            r#"{"OPENAI_API_KEY":"sk-pointer-secret-never-leak"}"#,
        )
        .expect("write secret file");

        for malicious in [
            r#"x") do echo INJECTED_QA_POC & rem ("#,
            r#"" & echo PWNED & ""#,
            r"relative\acct",
            r"C:\foo\..\bar",
            "/tmp/../etc",
            "C:\\valid\nC:\\second",
            "C:\\valid\x07evil",
            r"C:\foo%COMSPEC%",
            r"C:\foo^&bar",
            r"C:\foo|bar",
            r"C:\foo!bar",
            r#"{"OPENAI_API_KEY":"sk-pointer-secret-never-leak"}"#,
        ] {
            fs::write(&pointer_file, malicious).expect("write malicious pointer");
            assert_eq!(
                read_claude_pointer_target(&root),
                None,
                "read_claude_pointer_target must reject malicious content: {malicious:?}"
            );
        }

        // Oversized selected-host (> 4096 bytes) must be rejected.
        fs::write(&pointer_file, "A".repeat(5000)).expect("write oversized pointer");
        assert_eq!(read_claude_pointer_target(&root), None);

        // Symlink selected-host -> auth.json must NEVER leak file contents via list_profiles_in_root.
        let _ = fs::remove_file(&pointer_file);
        #[cfg(unix)]
        let sym_res = std::os::unix::fs::symlink(&secret_file, &pointer_file);
        #[cfg(windows)]
        let sym_res = std::os::windows::fs::symlink_file(&secret_file, &pointer_file);
        if sym_res.is_ok() {
            let listed = list_profiles_in_root(&root).expect("list profiles");
            assert_eq!(listed.claude_pointer_target, None);
            let serialized = serde_json::to_string(&listed).expect("serialize snapshot");
            assert!(!serialized.contains("sk-pointer-secret-never-leak"));
            let _ = fs::remove_file(&pointer_file);
        }

        // Restore valid pointer and confirm read_claude_pointer_target accepts clean absolute dir.
        fs::write(&pointer_file, format!("  {safe_host} \r\n")).expect("restore pointer");
        assert_eq!(
            read_claude_pointer_target(&root).as_deref(),
            Some(safe_host.as_str())
        );

        // 2. Live Windows tests: shell injection PoC, npm extensionless shim skip, canonical PATH
        //    dedup (`bin\\`, `bin/.`), parens/ampersand in PATH, and '!' preserved in user args.
        #[cfg(windows)]
        {
            let mock_npm = root.join("mock_npm");
            fs::create_dir_all(&mock_npm).expect("create mock_npm");
            // Extensionless POSIX shim like %APPDATA%\npm\claude (must be skipped on Windows!).
            fs::write(
                mock_npm.join("claude"),
                "#!/bin/sh\necho WRONG_EXTENSIONLESS_POSIX_SHIM\n",
            )
            .expect("write extensionless npm claude");
            // Real Windows npm launcher claude.cmd (must be picked!).
            fs::write(
                mock_npm.join("claude.cmd"),
                "@echo off\r\necho NPM_WIN_OK=1\r\necho CFG=%CLAUDE_CONFIG_DIR%\r\necho PATH_OUT=%PATH%\r\necho ARGS=%*\r\n",
            )
            .expect("write mock npm claude.cmd");

            let expected_bin = crate::native::process::host_path(&wrapper_paths.bin_dir);
            let expected_ps1 = crate::native::process::host_path(&wrapper_paths.win_ps1);
            let sys_root =
                std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
            let tricky_path = format!(
                "{}\\\\{};{}/.;{};{}\\System32",
                expected_bin,
                "",
                expected_bin.replace('\\', "/"),
                crate::native::process::host_path(&mock_npm),
                sys_root
            );

            // Live PoC payload from QA audit: must NOT execute INJECTED_QA_POC or overwrite CFG!
            fs::write(&pointer_file, r#"x") do echo INJECTED_QA_POC & rem ("#)
                .expect("write injection poc");

            let poc_out = std::process::Command::new("cmd.exe")
                .args(["/C", "claude", "--note", "Hello!"])
                .env("PATH", &tricky_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&pointer_file),
                )
                .env("CLAUDE_CONFIG_DIR", &safe_host)
                .output()
                .expect("run claude.cmd with injection poc");
            let poc_stdout = String::from_utf8_lossy(&poc_out.stdout);
            let poc_stderr = String::from_utf8_lossy(&poc_out.stderr);
            assert!(
                poc_out.status.success(),
                "claude.cmd must still resolve npm claude.cmd cleanly; stderr={poc_stderr}"
            );
            assert!(
                !poc_stdout.contains("INJECTED_QA_POC") && !poc_stderr.contains("INJECTED_QA_POC"),
                "shell injection executed! stdout={poc_stdout} stderr={poc_stderr}"
            );
            assert!(
                poc_stdout.contains("NPM_WIN_OK=1"),
                "claude.cmd must skip extensionless npm/claude and run npm/claude.cmd: {poc_stdout}"
            );
            assert!(
                poc_stdout.contains(&format!("CFG={safe_host}")),
                "malicious pointer must not overwrite valid CLAUDE_CONFIG_DIR: {poc_stdout}"
            );
            assert!(
                poc_stdout.contains("ARGS=--note Hello!"),
                "user arguments containing '!' must be preserved verbatim: {poc_stdout}"
            );
            let path_out = poc_stdout
                .lines()
                .find(|l| l.starts_with("PATH_OUT="))
                .unwrap_or("");
            assert!(
                !path_out
                    .to_ascii_lowercase()
                    .contains(&expected_bin.to_ascii_lowercase()),
                "all trailing-slash/dot variants of wrapper bin must be stripped: {path_out}"
            );

            // Also verify claude-pointer-init.ps1 skips extensionless npm/claude and rejects malicious pointer.
            let ps_exe = if std::process::Command::new("pwsh")
                .arg("-Version")
                .output()
                .is_ok()
            {
                "pwsh"
            } else {
                "powershell.exe"
            };
            let ps_cmd = format!(
                ". '{}'; $env:CLAUDE_CONFIG_DIR = '{}'; claude --ps-check",
                expected_ps1.replace('\'', "''"),
                safe_host.replace('\'', "''"),
            );
            let ps_out = std::process::Command::new(ps_exe)
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    &ps_cmd,
                ])
                .env("PATH", &tricky_path)
                .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                .env(
                    "ROCKETX_CLAUDE_PROFILE_POINTER",
                    crate::native::process::host_path(&pointer_file),
                )
                .output()
                .expect("run ps1 with npm layout and malicious pointer");
            let ps_stdout = String::from_utf8_lossy(&ps_out.stdout);
            let ps_stderr = String::from_utf8_lossy(&ps_out.stderr);
            assert!(
                ps_out.status.success(),
                "ps1 npm resolution failed: stderr={ps_stderr}"
            );
            assert!(!ps_stdout.contains("INJECTED_QA_POC"));
            assert!(
                ps_stdout.contains("NPM_WIN_OK=1"),
                "ps1 must skip extensionless npm/claude and invoke npm/claude.cmd: {ps_stdout}"
            );
            assert!(
                ps_stdout.contains(&format!("CFG={safe_host}")),
                "ps1 must reject malicious pointer: {ps_stdout}"
            );

            // Open-stdin regression tests (simulates real interactive ConPTY where stdin stays open):
            // 1) valid hot-switch, 2) real directory containing '!', 3) injection PoC.
            let run_with_open_stdin =
                |args: &[&str], initial_cfg: &str| -> (bool, String, String) {
                    use std::io::Read;
                    use std::process::Stdio;
                    let mut child = std::process::Command::new("cmd.exe")
                        .args(args)
                        .env("PATH", &tricky_path)
                        .env("ROCKETX_CLAUDE_WRAPPER_BIN", &expected_bin)
                        .env(
                            "ROCKETX_CLAUDE_PROFILE_POINTER",
                            crate::native::process::host_path(&pointer_file),
                        )
                        .env("CLAUDE_CONFIG_DIR", initial_cfg)
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::piped())
                        .spawn()
                        .expect("spawn cmd.exe with open stdin");
                    // Intentionally hold stdin pipe open until process exits (or timeout).
                    let _open_stdin = child.stdin.take();
                    let mut stdout_pipe = child.stdout.take().expect("stdout pipe");
                    let mut stderr_pipe = child.stderr.take().expect("stderr pipe");
                    let out_reader = std::thread::spawn(move || {
                        let mut buf = String::new();
                        let _ = stdout_pipe.read_to_string(&mut buf);
                        buf
                    });
                    let err_reader = std::thread::spawn(move || {
                        let mut buf = String::new();
                        let _ = stderr_pipe.read_to_string(&mut buf);
                        buf
                    });
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                    let status = loop {
                        if let Some(status) = child.try_wait().expect("try_wait") {
                            break status;
                        }
                        if std::time::Instant::now() >= deadline {
                            let _ = child.kill();
                            let _ = child.wait();
                            panic!("claude.cmd hung waiting on open STDIN! args={args:?}");
                        }
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    };
                    drop(_open_stdin);
                    let out = out_reader.join().expect("join stdout");
                    let err = err_reader.join().expect("join stderr");
                    (status.success(), out, err)
                };

            // (a) Valid pointer hot-switch with open stdin
            let safe_dir_2 = root
                .join("agent_profiles")
                .join("claude")
                .join("safe-acct-2");
            fs::create_dir_all(&safe_dir_2).expect("create safe-acct-2");
            let safe_host_2 = crate::native::process::host_path(&safe_dir_2);
            fs::write(&pointer_file, format!(" {safe_host_2}\r\n")).expect("write valid pointer 2");
            let (ok_valid, out_valid, err_valid) =
                run_with_open_stdin(&["/C", "claude", "--open-stdin"], &safe_host);
            assert!(
                ok_valid,
                "open-stdin valid pointer failed: stderr={err_valid}"
            );
            assert!(
                out_valid.contains(&format!("CFG={safe_host_2}")),
                "open-stdin valid pointer did not hot-switch: {out_valid}"
            );

            // (b) Real existing directory containing '!' must be rejected without hanging
            let bang_dir = root.join("bang!dir");
            fs::create_dir_all(&bang_dir).expect("create bang!dir");
            let bang_host = crate::native::process::host_path(&bang_dir);
            fs::write(&pointer_file, format!("{bang_host}\r\n")).expect("write bang!dir pointer");
            let (ok_bang, out_bang, err_bang) =
                run_with_open_stdin(&["/C", "claude", "--bang-check"], &safe_host);
            assert!(ok_bang, "open-stdin bang!dir failed: stderr={err_bang}");
            assert!(
                out_bang.contains(&format!("CFG={safe_host}")) && !out_bang.contains("bang!dir"),
                "directory containing '!' must be rejected: {out_bang}"
            );

            // (c) Shell injection PoC with open stdin must exit promptly and never execute payload
            fs::write(&pointer_file, r#"x") do echo INJECTED_QA_POC & rem ("#)
                .expect("write poc for open-stdin");
            let (ok_poc, out_poc, err_poc) =
                run_with_open_stdin(&["/C", "claude", "--poc-open-stdin"], &safe_host);
            assert!(ok_poc, "open-stdin PoC run failed: stderr={err_poc}");
            assert!(
                !out_poc.contains("INJECTED_QA_POC") && !err_poc.contains("INJECTED_QA_POC"),
                "open-stdin injection executed! stdout={out_poc} stderr={err_poc}"
            );
        }

        let _ = fs::remove_dir_all(&root);
    }
}
