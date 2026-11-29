use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

pub const ROCKETX_MANAGED_HOOK_TAG: &str = "rocketx-managed-hook";
pub const ROCKETX_MANAGED_HOOK_TIMEOUT_SECS: u64 = 10;
pub const CLAUDE_MANAGED_EVENTS: [&str; 4] =
    ["PreToolUse", "Stop", "Notification", "PermissionRequest"];
pub const CODEX_MANAGED_EVENTS: [&str; 4] = [
    "PreToolUse",
    "Stop",
    "PermissionRequest",
    "UserPromptSubmit",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ManagedHookProvider {
    Claude,
    Codex,
}

impl ManagedHookProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex CLI",
        }
    }

    pub fn managed_events(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &CLAUDE_MANAGED_EVENTS,
            Self::Codex => &CODEX_MANAGED_EVENTS,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HookProviderStatus {
    pub provider: String,
    pub display_name: String,
    pub installed: bool,
    pub partial: bool,
    pub config_path: String,
    pub config_exists: bool,
    pub backup_path: Option<String>,
    pub installed_events: Vec<String>,
    pub expected_events: Vec<String>,
    pub workspace_trusted: Option<bool>,
    pub trust_config_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentHooksInstallStatus {
    pub workspace_root: Option<String>,
    pub providers: Vec<HookProviderStatus>,
    pub checked_at_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePretrustProviderResult {
    pub provider: String,
    pub trusted: bool,
    pub changed: bool,
    pub config_path: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePretrustResult {
    pub workspace_root: String,
    pub normalized_workspace: String,
    pub results: Vec<WorkspacePretrustProviderResult>,
    pub all_succeeded: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct HookInstallRoots {
    pub(crate) home_dir: PathBuf,
    pub(crate) claude_dir: PathBuf,
    pub(crate) claude_config_dir_override: Option<PathBuf>,
    pub(crate) codex_dir: PathBuf,
}

impl HookInstallRoots {
    pub(crate) fn from_env() -> Result<Self, String> {
        let home_dir = resolve_user_home_dir()
            .ok_or_else(|| "无法定位当前用户主目录（USERPROFILE / HOME 均未设置）".to_string())?;
        let claude_config_dir_override = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty());
        let claude_dir = claude_config_dir_override
            .clone()
            .unwrap_or_else(|| home_dir.join(".claude"));
        let codex_dir = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| home_dir.join(".codex"));

        Ok(Self {
            home_dir,
            claude_dir,
            claude_config_dir_override,
            codex_dir,
        })
    }

    pub(crate) fn hooks_config_path(&self, provider: ManagedHookProvider) -> PathBuf {
        match provider {
            ManagedHookProvider::Claude => self.claude_dir.join("settings.json"),
            ManagedHookProvider::Codex => self.codex_dir.join("hooks.json"),
        }
    }

    pub(crate) fn relay_script_path(&self, provider: ManagedHookProvider) -> PathBuf {
        let file_name = if cfg!(windows) {
            format!("{ROCKETX_MANAGED_HOOK_TAG}.ps1")
        } else {
            format!("{ROCKETX_MANAGED_HOOK_TAG}.sh")
        };
        match provider {
            ManagedHookProvider::Claude => self.claude_dir.join(file_name),
            ManagedHookProvider::Codex => self.codex_dir.join(file_name),
        }
    }

    pub(crate) fn trust_config_path(&self, provider: ManagedHookProvider) -> PathBuf {
        match provider {
            ManagedHookProvider::Claude => {
                let legacy_file = self.claude_dir.join(".config.json");
                if legacy_file.is_file() {
                    legacy_file
                } else if let Some(override_dir) = &self.claude_config_dir_override {
                    override_dir.join(".claude.json")
                } else {
                    self.home_dir.join(".claude.json")
                }
            }
            ManagedHookProvider::Codex => self.codex_dir.join("config.toml"),
        }
    }
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn resolve_user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
    }
}

fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn display_path(path: &Path) -> String {
    strip_windows_verbatim_prefix(&path.to_string_lossy())
}

fn canonicalize_workspace_path(
    raw_workspace: &str,
    require_existing_dir: bool,
) -> Result<PathBuf, String> {
    if raw_workspace.chars().any(char::is_control) {
        return Err("工作区路径包含非法控制字符".to_string());
    }
    let trimmed = raw_workspace.trim();
    if trimmed.is_empty() {
        return Err("工作区路径不能为空".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("工作区路径必须是绝对路径".to_string());
    }
    if candidate
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("工作区路径不得包含上级目录跳转（..）".to_string());
    }
    let resolved = if require_existing_dir {
        if !candidate.is_dir() {
            return Err(format!(
                "工作区目录不存在或不是目录：{}",
                display_path(&candidate)
            ));
        }
        let canonical = candidate
            .canonicalize()
            .map_err(|e| format!("无法规范化工作区目录 {}：{e}", display_path(&candidate)))?;
        if !canonical.is_dir() {
            return Err(format!("工作区路径不是目录：{}", display_path(&canonical)));
        }
        canonical
    } else if candidate.exists() {
        candidate.canonicalize().unwrap_or(candidate)
    } else {
        candidate
    };
    let cleaned = strip_windows_verbatim_prefix(&resolved.to_string_lossy());
    if cleaned.chars().any(char::is_control) {
        return Err("规范化后的工作区路径包含非法控制字符".to_string());
    }
    Ok(PathBuf::from(cleaned))
}

/// Claude Code keys project trust entries by normalized forward-slash paths.
pub(crate) fn normalize_claude_trust_key(workspace_path: &Path) -> String {
    let raw = display_path(workspace_path);
    let mut normalized = raw.replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        if normalized.len() == 3 && normalized.as_bytes()[1] == b':' {
            break;
        }
        normalized.pop();
    }
    normalized
}

fn normalize_path_for_compare(raw: &str) -> String {
    let stripped = strip_windows_verbatim_prefix(raw.trim());
    let mut normalized = stripped.replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        if normalized.len() == 3 && normalized.as_bytes()[1] == b':' {
            break;
        }
        normalized.pop();
    }
    let is_windows_drive = normalized.len() >= 2
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':';
    if cfg!(windows) || is_windows_drive || normalized.starts_with("//") {
        normalized = normalized.to_ascii_lowercase();
    }
    normalized
}

fn normalize_codex_trust_path(workspace_path: &Path) -> String {
    let mut raw = display_path(workspace_path);
    while raw.len() > 1 && (raw.ends_with('\\') || raw.ends_with('/')) {
        if raw.len() == 3 && raw.as_bytes()[1] == b':' {
            break;
        }
        raw.pop();
    }
    raw
}

fn backup_file_path(target: &Path) -> PathBuf {
    let mut name = target
        .file_name()
        .map(|s| s.to_os_string())
        .unwrap_or_else(|| "config".into());
    name.push(".rocketx.bak");
    target.with_file_name(name)
}

fn atomic_write_bytes(target: &Path, content: &[u8], create_backup: bool) -> Result<bool, String> {
    if let Ok(existing) = fs::read(target) {
        if existing == content {
            return Ok(false);
        }
    }

    let parent = target
        .parent()
        .ok_or_else(|| format!("无法确定目标目录：{}", display_path(target)))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("无法创建配置目录 {}：{e}", display_path(parent)))?;

    if create_backup && target.is_file() {
        let backup = backup_file_path(target);
        if let Ok(existing) = fs::read(target) {
            let backup_tmp = parent.join(format!(
                ".{}.{}.bak.tmp",
                target
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("config"),
                uuid::Uuid::new_v4()
            ));
            fs::write(&backup_tmp, &existing).map_err(|e| format!("写入备份临时文件失败：{e}"))?;
            if let Err(err) = rename_with_retry(&backup_tmp, &backup) {
                let _ = fs::remove_file(&backup_tmp);
                return Err(err);
            }
        }
    }

    let tmp_path = parent.join(format!(
        ".{}.{}.tmp",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("config"),
        uuid::Uuid::new_v4()
    ));
    fs::write(&tmp_path, content).map_err(|e| format!("写入临时文件失败：{e}"))?;

    if let Err(err) = rename_with_retry(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(true)
}

fn rename_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    let mut last_err = None;
    for attempt in 0..4 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(20 * (attempt as u64 + 1)));
                }
            }
        }
    }
    Err(format!(
        "原子替换文件失败（{}）：{}",
        display_path(to),
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "unknown error".to_string())
    ))
}

#[allow(dead_code)]
fn build_windows_relay_script_contents() -> &'static str {
    concat!(
        "# rocketx-managed-hook:v1\r\n",
        "param(\r\n",
        "  [string]$Provider = \"claude\",\r\n",
        "  [string]$EventName = \"StatusUpdate\"\r\n",
        ")\r\n",
        "if (-not $env:ROCKETX_HOOK_URL -or -not $env:ROCKETX_HOOK_TOKEN) {\r\n",
        "  exit 0\r\n",
        "}\r\n",
        "$stdinText = \"\"\r\n",
        "try {\r\n",
        "  if ([Console]::IsInputRedirected) {\r\n",
        "    $stdinText = [Console]::In.ReadToEnd()\r\n",
        "  }\r\n",
        "} catch {}\r\n",
        "$parsed = $null\r\n",
        "if ($stdinText -and $stdinText.Trim().StartsWith(\"{\")) {\r\n",
        "  try { $parsed = $stdinText | ConvertFrom-Json } catch {}\r\n",
        "}\r\n",
        "$workspaceRoot = if ($parsed -and $parsed.cwd) { [string]$parsed.cwd } else { $env:ROCKETX_WORKSPACE_ROOT }\r\n",
        "$body = @{\r\n",
        "  provider = $Provider\r\n",
        "  event = $EventName\r\n",
        "  terminalId = $env:ROCKETX_TERMINAL_ID\r\n",
        "  workspaceRoot = $workspaceRoot\r\n",
        "}\r\n",
        "if ($parsed -and $parsed.session_id) { $body.sessionId = [string]$parsed.session_id }\r\n",
        "if ($parsed -and $parsed.tool_name) { $body.toolName = [string]$parsed.tool_name }\r\n",
        "if ($parsed -and $parsed.message) { $body.message = [string]$parsed.message }\r\n",
        "if ($parsed -and $null -ne $parsed.active_subagents) { $body.activeSubagents = [int]$parsed.active_subagents }\r\n",
        "try {\r\n",
        "  $json = $body | ConvertTo-Json -Compress\r\n",
        "  Invoke-RestMethod -Method Post -Uri $env:ROCKETX_HOOK_URL -Headers @{ \"x-rocketx-hook-token\" = $env:ROCKETX_HOOK_TOKEN } -ContentType \"application/json\" -Body $json -TimeoutSec 3 | Out-Null\r\n",
        "} catch {}\r\n",
        "exit 0\r\n",
    )
}

#[allow(dead_code)]
fn build_posix_relay_script_contents() -> &'static str {
    concat!(
        "#!/bin/sh\n",
        "# rocketx-managed-hook:v1\n",
        "PROVIDER=\"${1:-claude}\"\n",
        "EVENT_NAME=\"${2:-StatusUpdate}\"\n",
        "if [ -z \"${ROCKETX_HOOK_URL:-}\" ] || [ -z \"${ROCKETX_HOOK_TOKEN:-}\" ]; then\n",
        "  if [ ! -t 0 ]; then\n",
        "    cat >/dev/null 2>&1 || true\n",
        "  fi\n",
        "  exit 0\n",
        "fi\n",
        "STDIN_DATA=\"\"\n",
        "if [ ! -t 0 ]; then\n",
        "  STDIN_DATA=$(cat 2>/dev/null || true)\n",
        "fi\n",
        "escape_json() {\n",
        "  printf '%s' \"$1\" | tr '\\r\\n' '  ' | sed 's/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g'\n",
        "}\n",
        "if command -v curl >/dev/null 2>&1; then\n",
        "  BODY=\"\"\n",
        "  if command -v python3 >/dev/null 2>&1; then\n",
        "    BODY=$(printf '%s' \"$STDIN_DATA\" | ROCKETX_RELAY_PROVIDER=\"$PROVIDER\" ROCKETX_RELAY_EVENT=\"$EVENT_NAME\" python3 -c 'import json, os, sys\n",
        "raw = sys.stdin.read().strip()\n",
        "d = {}\n",
        "if raw.startswith(\"{\"):\n",
        "    try:\n",
        "        p = json.loads(raw)\n",
        "        if isinstance(p, dict):\n",
        "            d = p\n",
        "    except Exception:\n",
        "        pass\n",
        "ws = d.get(\"cwd\")\n",
        "if not isinstance(ws, str) or not ws:\n",
        "    ws = os.environ.get(\"ROCKETX_WORKSPACE_ROOT\", \"\")\n",
        "body = {\n",
        "    \"provider\": os.environ.get(\"ROCKETX_RELAY_PROVIDER\", \"claude\"),\n",
        "    \"event\": os.environ.get(\"ROCKETX_RELAY_EVENT\", \"StatusUpdate\"),\n",
        "    \"terminalId\": os.environ.get(\"ROCKETX_TERMINAL_ID\", \"\"),\n",
        "    \"workspaceRoot\": ws,\n",
        "}\n",
        "for src, dst in ((\"session_id\", \"sessionId\"), (\"tool_name\", \"toolName\"), (\"message\", \"message\"), (\"working_mode\", \"workingMode\")):\n",
        "    v = d.get(src)\n",
        "    if v is None:\n",
        "        v = d.get(dst)\n",
        "    if isinstance(v, str) and v:\n",
        "        body[dst] = v\n",
        "sub = d.get(\"active_subagents\")\n",
        "if sub is None:\n",
        "    sub = d.get(\"activeSubagents\")\n",
        "if isinstance(sub, (int, float)) and not isinstance(sub, bool) and sub >= 0:\n",
        "    body[\"activeSubagents\"] = int(sub)\n",
        "elif isinstance(sub, str) and sub.isdigit():\n",
        "    body[\"activeSubagents\"] = int(sub)\n",
        "sys.stdout.write(json.dumps(body, separators=(\",\", \":\")))\n",
        "' 2>/dev/null || true)\n",
        "  fi\n",
        "  if [ -z \"$BODY\" ] && command -v node >/dev/null 2>&1; then\n",
        "    BODY=$(printf '%s' \"$STDIN_DATA\" | ROCKETX_RELAY_PROVIDER=\"$PROVIDER\" ROCKETX_RELAY_EVENT=\"$EVENT_NAME\" node -e 'const fs = require(\"fs\");\n",
        "let d = {};\n",
        "try {\n",
        "  const raw = fs.readFileSync(0, \"utf8\").trim();\n",
        "  if (raw.startsWith(\"{\")) {\n",
        "    const p = JSON.parse(raw);\n",
        "    if (p && typeof p === \"object\" && !Array.isArray(p)) d = p;\n",
        "  }\n",
        "} catch {}\n",
        "const ws = typeof d.cwd === \"string\" && d.cwd ? d.cwd : (process.env.ROCKETX_WORKSPACE_ROOT || \"\");\n",
        "const body = {\n",
        "  provider: process.env.ROCKETX_RELAY_PROVIDER || \"claude\",\n",
        "  event: process.env.ROCKETX_RELAY_EVENT || \"StatusUpdate\",\n",
        "  terminalId: process.env.ROCKETX_TERMINAL_ID || \"\",\n",
        "  workspaceRoot: ws,\n",
        "};\n",
        "for (const [src, dst] of [[\"session_id\", \"sessionId\"], [\"tool_name\", \"toolName\"], [\"message\", \"message\"], [\"working_mode\", \"workingMode\"]]) {\n",
        "  const v = d[src] != null ? d[src] : d[dst];\n",
        "  if (typeof v === \"string\" && v) body[dst] = v;\n",
        "}\n",
        "const sub = d.active_subagents !== undefined ? d.active_subagents : d.activeSubagents;\n",
        "if (typeof sub === \"number\" && Number.isFinite(sub) && sub >= 0) {\n",
        "  body.activeSubagents = Math.trunc(sub);\n",
        "} else if (typeof sub === \"string\" && /^\\d+$/.test(sub)) {\n",
        "  body.activeSubagents = Number.parseInt(sub, 10);\n",
        "}\n",
        "process.stdout.write(JSON.stringify(body));\n",
        "' 2>/dev/null || true)\n",
        "  fi\n",
        "  if [ -z \"$BODY\" ]; then\n",
        "    PROV_ESC=$(escape_json \"$PROVIDER\")\n",
        "    EVT_ESC=$(escape_json \"$EVENT_NAME\")\n",
        "    TERM_ID=$(escape_json \"${ROCKETX_TERMINAL_ID:-}\")\n",
        "    WS_ROOT=$(escape_json \"${ROCKETX_WORKSPACE_ROOT:-}\")\n",
        "    BODY=$(printf '{\"provider\":\"%s\",\"event\":\"%s\",\"terminalId\":\"%s\",\"workspaceRoot\":\"%s\"}' \"$PROV_ESC\" \"$EVT_ESC\" \"$TERM_ID\" \"$WS_ROOT\")\n",
        "  fi\n",
        "  printf '%s' \"$BODY\" | curl -sS --noproxy 127.0.0.1 --connect-timeout 1 --max-time 3 \\\n",
        "    -X POST \"$ROCKETX_HOOK_URL\" \\\n",
        "    -H \"Content-Type: application/json\" \\\n",
        "    -H \"x-rocketx-hook-token: $ROCKETX_HOOK_TOKEN\" \\\n",
        "    --data-binary @- >/dev/null 2>&1 || true\n",
        "fi\n",
        "exit 0\n",
    )
}

fn build_relay_script_contents() -> &'static str {
    if cfg!(windows) {
        build_windows_relay_script_contents()
    } else {
        build_posix_relay_script_contents()
    }
}

fn ensure_relay_script(script_path: &Path) -> Result<(), String> {
    atomic_write_bytes(script_path, build_relay_script_contents().as_bytes(), false)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(script_path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn validate_script_path_for_command(script_display: &str) -> Result<(), String> {
    if script_display.trim().is_empty() {
        return Err("Hook 中继脚本路径为空".to_string());
    }
    if script_display.chars().any(char::is_control) || script_display.contains('"') {
        return Err("Hook 中继脚本路径包含不安全字符（控制字符或双引号），已拒绝写入".to_string());
    }
    Ok(())
}

#[allow(dead_code)]
fn quote_posix_single_arg(arg: &str) -> String {
    let mut quoted = String::with_capacity(arg.len() + 2);
    quoted.push('\'');
    for ch in arg.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

#[allow(dead_code)]
fn build_windows_hook_command(
    provider: ManagedHookProvider,
    event_name: &str,
    script_display: &str,
) -> Result<String, String> {
    validate_script_path_for_command(script_display)?;
    Ok(format!(
        "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{script_display}\" -Provider {} -EventName {event_name}",
        provider.as_str()
    ))
}

#[allow(dead_code)]
fn build_posix_hook_command(
    provider: ManagedHookProvider,
    event_name: &str,
    script_display: &str,
) -> Result<String, String> {
    validate_script_path_for_command(script_display)?;
    let quoted_script = quote_posix_single_arg(script_display);
    Ok(format!(
        "/bin/sh {quoted_script} {} {event_name}",
        provider.as_str()
    ))
}

fn build_managed_hook_command(
    provider: ManagedHookProvider,
    event_name: &str,
    script_path: &Path,
) -> Result<String, String> {
    let script_display = display_path(script_path).replace('\\', "/");
    if cfg!(windows) {
        build_windows_hook_command(provider, event_name, &script_display)
    } else {
        build_posix_hook_command(provider, event_name, &script_display)
    }
}

fn build_managed_hook_definition(
    provider: ManagedHookProvider,
    event_name: &str,
    script_path: &Path,
) -> Result<Value, String> {
    let command = build_managed_hook_command(provider, event_name, script_path)?;
    let hook_entry = json!({
        "type": "command",
        "command": command,
        "timeout": ROCKETX_MANAGED_HOOK_TIMEOUT_SECS,
    });
    let needs_matcher = matches!(event_name, "PreToolUse" | "PermissionRequest");
    if needs_matcher {
        Ok(json!({
            "matcher": "*",
            "hooks": [hook_entry],
        }))
    } else {
        Ok(json!({
            "hooks": [hook_entry],
        }))
    }
}

fn is_rocketx_managed_command(cmd: &str) -> bool {
    cmd.to_ascii_lowercase().contains(ROCKETX_MANAGED_HOOK_TAG)
}

fn is_rocketx_tagged_object(obj: &Map<String, Value>) -> bool {
    if obj
        .get("rocketxManaged")
        .or_else(|| obj.get("_rocketxManaged"))
        .is_some_and(|v| v.as_bool() == Some(true) || v.as_str().is_some())
    {
        return true;
    }
    obj.get("command")
        .and_then(Value::as_str)
        .is_some_and(is_rocketx_managed_command)
}

fn definition_contains_rocketx_hook(def: &Value) -> bool {
    let Some(obj) = def.as_object() else {
        return false;
    };
    if is_rocketx_tagged_object(obj) {
        return true;
    }
    obj.get("hooks")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            items
                .iter()
                .filter_map(Value::as_object)
                .any(is_rocketx_tagged_object)
        })
}

/// Strips RocketX-managed hook items from a single hook definition object.
/// Returns `None` if the entire definition was RocketX-managed (or left empty),
/// or `Some(preserved)` if user-owned hooks remain.
fn strip_rocketx_from_definition(def: &Value) -> (Option<Value>, bool) {
    let Some(obj) = def.as_object() else {
        return (Some(def.clone()), false);
    };
    if is_rocketx_tagged_object(obj) {
        return (None, true);
    }
    let Some(hooks_arr) = obj.get("hooks").and_then(Value::as_array) else {
        return (Some(def.clone()), false);
    };
    let mut kept = Vec::with_capacity(hooks_arr.len());
    let mut removed_any = false;
    for item in hooks_arr {
        let is_managed = item.as_object().is_some_and(is_rocketx_tagged_object);
        if is_managed {
            removed_any = true;
        } else {
            kept.push(item.clone());
        }
    }
    if !removed_any {
        return (Some(def.clone()), false);
    }
    if kept.is_empty() {
        return (None, true);
    }
    let mut updated = obj.clone();
    updated.insert("hooks".to_string(), Value::Array(kept));
    (Some(Value::Object(updated)), true)
}

fn read_json_object_file(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("无法读取配置文件 {}：{e}", display_path(path)))?;
    if raw.trim().is_empty() {
        return Ok(Some(Map::new()));
    }
    let parsed: Value = serde_json::from_str(&raw).map_err(|e| {
        format!(
            "配置文件 {} 不是有效的 JSON（已中止写入以保护原配置）：{e}",
            display_path(path)
        )
    })?;
    let Some(obj) = parsed.as_object() else {
        return Err(format!(
            "配置文件 {} 顶层不是 JSON 对象（已中止写入以保护原配置）",
            display_path(path)
        ));
    };
    Ok(Some(obj.clone()))
}

fn write_json_object_file(path: &Path, root: &Map<String, Value>) -> Result<bool, String> {
    let mut serialized = serde_json::to_string_pretty(&Value::Object(root.clone()))
        .map_err(|e| format!("序列化配置文件失败：{e}"))?;
    serialized.push('\n');
    atomic_write_bytes(path, serialized.as_bytes(), true)
}

fn detect_installed_events_in_config(
    root: &Map<String, Value>,
    provider: ManagedHookProvider,
) -> Vec<String> {
    let Some(hooks_obj) = root.get("hooks").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut installed = Vec::new();
    for &event_name in provider.managed_events() {
        let has_managed = hooks_obj
            .get(event_name)
            .and_then(Value::as_array)
            .is_some_and(|defs| defs.iter().any(definition_contains_rocketx_hook));
        if has_managed {
            installed.push(event_name.to_string());
        }
    }
    installed
}

fn parse_provider_targets(raw: &str) -> Result<Vec<ManagedHookProvider>, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" => Ok(vec![ManagedHookProvider::Claude]),
        "codex" | "codex-cli" | "codex_cli" => Ok(vec![ManagedHookProvider::Codex]),
        "all" => Ok(vec![
            ManagedHookProvider::Claude,
            ManagedHookProvider::Codex,
        ]),
        other => Err(format!(
            "不支持的 CLI 工具类型：{other}（仅支持 claude、codex 或 all）"
        )),
    }
}

fn parse_provider_list(raw_providers: &[String]) -> Result<Vec<ManagedHookProvider>, String> {
    if raw_providers.is_empty() {
        return Ok(vec![
            ManagedHookProvider::Claude,
            ManagedHookProvider::Codex,
        ]);
    }
    let mut out = Vec::new();
    for item in raw_providers {
        for p in parse_provider_targets(item)? {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    Ok(out)
}

pub(crate) fn install_hooks_for_provider(
    roots: &HookInstallRoots,
    provider: ManagedHookProvider,
) -> Result<(), String> {
    let config_path = roots.hooks_config_path(provider);
    let script_path = roots.relay_script_path(provider);

    // Strictly fail closed: parse existing JSON, validate hooks schema, and build
    // all managed hook definitions BEFORE creating or mutating any files on disk.
    let mut root = read_json_object_file(&config_path)?.unwrap_or_default();
    let hooks_val = root
        .entry("hooks".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(hooks_obj) = hooks_val.as_object_mut() else {
        return Err(format!(
            "配置文件 {} 中的 hooks 字段不是 JSON 对象，已中止写入",
            display_path(&config_path)
        ));
    };

    for &event_name in provider.managed_events() {
        let existing_entries = match hooks_obj.get(event_name) {
            None => Vec::new(),
            Some(Value::Array(arr)) => arr.clone(),
            Some(_) => {
                return Err(format!(
                    "配置文件 {} 中的 hooks.{event_name} 不是数组，已中止写入",
                    display_path(&config_path)
                ));
            }
        };

        let mut merged = Vec::with_capacity(existing_entries.len() + 1);
        for def in &existing_entries {
            let (preserved, _) = strip_rocketx_from_definition(def);
            if let Some(item) = preserved {
                merged.push(item);
            }
        }
        merged.push(build_managed_hook_definition(
            provider,
            event_name,
            &script_path,
        )?);
        hooks_obj.insert(event_name.to_string(), Value::Array(merged));
    }

    ensure_relay_script(&script_path)?;
    write_json_object_file(&config_path, &root)?;
    Ok(())
}

pub(crate) fn uninstall_hooks_for_provider(
    roots: &HookInstallRoots,
    provider: ManagedHookProvider,
) -> Result<(), String> {
    let config_path = roots.hooks_config_path(provider);
    let script_path = roots.relay_script_path(provider);

    if let Some(mut root) = read_json_object_file(&config_path)? {
        let mut modified = false;
        let mut remove_empty_hooks_obj = false;

        if let Some(hooks_obj) = root.get_mut("hooks").and_then(Value::as_object_mut) {
            let keys: Vec<String> = hooks_obj.keys().cloned().collect();
            for key in keys {
                let Some(arr) = hooks_obj.get(&key).and_then(Value::as_array) else {
                    continue;
                };
                let mut kept = Vec::with_capacity(arr.len());
                let mut removed_in_event = false;
                for def in arr {
                    let (preserved, removed) = strip_rocketx_from_definition(def);
                    if removed {
                        removed_in_event = true;
                    }
                    if let Some(item) = preserved {
                        kept.push(item);
                    }
                }
                if removed_in_event {
                    modified = true;
                    if kept.is_empty() {
                        hooks_obj.remove(&key);
                    } else {
                        hooks_obj.insert(key, Value::Array(kept));
                    }
                }
            }
            if modified && hooks_obj.is_empty() {
                remove_empty_hooks_obj = true;
            }
        }

        if remove_empty_hooks_obj {
            root.remove("hooks");
        }

        if modified {
            write_json_object_file(&config_path, &root)?;
        }
    }

    if script_path.is_file() {
        let _ = fs::remove_file(&script_path);
    }
    Ok(())
}

fn is_claude_workspace_trusted(config: &Map<String, Value>, workspace_path: &Path) -> bool {
    let Some(projects) = config.get("projects").and_then(Value::as_object) else {
        return false;
    };
    let target_cmp = normalize_path_for_compare(&normalize_claude_trust_key(workspace_path));
    projects.iter().any(|(key, value)| {
        normalize_path_for_compare(key) == target_cmp
            && value
                .as_object()
                .and_then(|obj| obj.get("hasTrustDialogAccepted"))
                .and_then(Value::as_bool)
                == Some(true)
    })
}

fn pretrust_claude_workspace(
    roots: &HookInstallRoots,
    workspace_path: &Path,
) -> WorkspacePretrustProviderResult {
    let config_path = roots.trust_config_path(ManagedHookProvider::Claude);
    let config_display = display_path(&config_path);

    let mut root = match read_json_object_file(&config_path) {
        Ok(Some(obj)) => obj,
        Ok(None) => Map::new(),
        Err(err) => {
            return WorkspacePretrustProviderResult {
                provider: ManagedHookProvider::Claude.as_str().to_string(),
                trusted: false,
                changed: false,
                config_path: config_display,
                error: Some(err),
            };
        }
    };

    if root.contains_key("projects") && !root.get("projects").is_some_and(Value::is_object) {
        return WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Claude.as_str().to_string(),
            trusted: false,
            changed: false,
            config_path: config_display.clone(),
            error: Some(format!(
                "Claude 配置文件 {} 中的 projects 字段不是 JSON 对象，已中止写入",
                config_display
            )),
        };
    }

    if is_claude_workspace_trusted(&root, workspace_path) {
        return WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Claude.as_str().to_string(),
            trusted: true,
            changed: false,
            config_path: config_display,
            error: None,
        };
    }

    let trust_key = normalize_claude_trust_key(workspace_path);
    let target_cmp = normalize_path_for_compare(&trust_key);

    let projects_obj = root
        .entry("projects".to_string())
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .expect("projects verified as object");

    let existing_key = projects_obj
        .keys()
        .find(|k| normalize_path_for_compare(k) == target_cmp)
        .cloned();
    let write_key = existing_key.unwrap_or(trust_key);

    match projects_obj.get_mut(&write_key) {
        Some(Value::Object(entry)) => {
            entry.insert("hasTrustDialogAccepted".to_string(), Value::Bool(true));
        }
        Some(_) => {
            return WorkspacePretrustProviderResult {
                provider: ManagedHookProvider::Claude.as_str().to_string(),
                trusted: false,
                changed: false,
                config_path: config_display,
                error: Some(format!(
                    "Claude 配置中项目条目 {write_key} 不是 JSON 对象，已中止覆盖"
                )),
            };
        }
        None => {
            let mut entry = Map::new();
            entry.insert("hasTrustDialogAccepted".to_string(), Value::Bool(true));
            projects_obj.insert(write_key, Value::Object(entry));
        }
    }

    match write_json_object_file(&config_path, &root) {
        Ok(changed) => WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Claude.as_str().to_string(),
            trusted: true,
            changed,
            config_path: config_display,
            error: None,
        },
        Err(err) => WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Claude.as_str().to_string(),
            trusted: false,
            changed: false,
            config_path: config_display,
            error: Some(err),
        },
    }
}

fn escape_toml_basic_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str(r#"\""#),
            '\u{0008}' => out.push_str(r"\b"),
            '\u{000C}' => out.push_str(r"\f"),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            c if c.is_control() => {
                let code = c as u32;
                if code <= 0xFFFF {
                    out.push_str(&format!("\\u{code:04X}"));
                } else {
                    out.push_str(&format!("\\U{code:08X}"));
                }
            }
            c => out.push(c),
        }
    }
    out
}

fn unescape_toml_basic_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('\\') => out.push('\\'),
                Some('"') => out.push('"'),
                Some('b') => out.push('\u{0008}'),
                Some('f') => out.push('\u{000C}'),
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if hex.len() == 4 {
                        if let Some(decoded) =
                            u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32)
                        {
                            out.push(decoded);
                        } else {
                            out.push_str("\\u");
                            out.push_str(&hex);
                        }
                    } else {
                        out.push_str("\\u");
                        out.push_str(&hex);
                    }
                }
                Some('U') => {
                    let hex: String = chars.by_ref().take(8).collect();
                    if hex.len() == 8 {
                        if let Some(decoded) =
                            u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32)
                        {
                            out.push(decoded);
                        } else {
                            out.push_str("\\U");
                            out.push_str(&hex);
                        }
                    } else {
                        out.push_str("\\U");
                        out.push_str(&hex);
                    }
                }
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn parse_codex_project_table_header(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') || trimmed.starts_with("[[") {
        return None;
    }
    let without_comment = trimmed.strip_prefix('[')?.rsplit_once(']')?.0.trim();
    let rest = without_comment.strip_prefix("projects.")?.trim();
    if rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2 {
        Some(unescape_toml_basic_string(&rest[1..rest.len() - 1]))
    } else if rest.starts_with('\'') && rest.ends_with('\'') && rest.len() >= 2 {
        Some(rest[1..rest.len() - 1].to_string())
    } else {
        None
    }
}

fn is_toml_table_header(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.starts_with('[') && trimmed.contains(']')
}

fn parse_trust_level_value(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.starts_with('#') {
        return None;
    }
    let (key, val_part) = trimmed.split_once('=')?;
    if key.trim() != "trust_level" {
        return None;
    }
    let val = val_part.split('#').next().unwrap_or("").trim();
    if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
        || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
    {
        Some(val[1..val.len() - 1].to_string())
    } else {
        Some(val.to_string())
    }
}

fn is_codex_workspace_trusted_in_toml(content: &str, workspace_path: &Path) -> bool {
    let target_cmp = normalize_path_for_compare(&normalize_codex_trust_path(workspace_path));
    let mut in_matching_section = false;
    for line in content.lines() {
        if is_toml_table_header(line) {
            in_matching_section = parse_codex_project_table_header(line)
                .is_some_and(|p| normalize_path_for_compare(&p) == target_cmp);
            continue;
        }
        if in_matching_section
            && parse_trust_level_value(line).is_some_and(|v| v.eq_ignore_ascii_case("trusted"))
        {
            return true;
        }
    }
    false
}

fn upsert_codex_project_trust_toml(content: &str, workspace_path: &Path) -> (String, bool) {
    if is_codex_workspace_trusted_in_toml(content, workspace_path) {
        return (content.to_string(), false);
    }

    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let codex_path = normalize_codex_trust_path(workspace_path);
    let target_cmp = normalize_path_for_compare(&codex_path);

    let mut lines: Vec<String> = content.lines().map(ToOwned::to_owned).collect();
    let mut matching_header_idx: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate() {
        if parse_codex_project_table_header(line)
            .is_some_and(|p| normalize_path_for_compare(&p) == target_cmp)
        {
            matching_header_idx = Some(idx);
            break;
        }
    }

    if let Some(header_idx) = matching_header_idx {
        let mut section_end = lines.len();
        for (idx, line) in lines.iter().enumerate().skip(header_idx + 1) {
            if is_toml_table_header(line) {
                section_end = idx;
                break;
            }
        }
        let mut replaced = false;
        for line in &mut lines[(header_idx + 1)..section_end] {
            if parse_trust_level_value(line).is_some() {
                *line = r#"trust_level = "trusted""#.to_string();
                replaced = true;
                break;
            }
        }
        if !replaced {
            lines.insert(header_idx + 1, r#"trust_level = "trusted""#.to_string());
        }
        let mut out = lines.join(eol);
        out.push_str(eol);
        return (out, true);
    }

    let block = format!(
        "[projects.\"{}\"]{eol}trust_level = \"trusted\"{eol}",
        escape_toml_basic_string(&codex_path)
    );
    if content.trim().is_empty() {
        return (block, true);
    }
    let trimmed_end = content.trim_end_matches(['\r', '\n']);
    (format!("{trimmed_end}{eol}{eol}{block}"), true)
}

fn pretrust_codex_workspace(
    roots: &HookInstallRoots,
    workspace_path: &Path,
) -> WorkspacePretrustProviderResult {
    let config_path = roots.trust_config_path(ManagedHookProvider::Codex);
    let config_display = display_path(&config_path);

    let existing = if config_path.exists() {
        match fs::read_to_string(&config_path) {
            Ok(text) => text,
            Err(err) => {
                return WorkspacePretrustProviderResult {
                    provider: ManagedHookProvider::Codex.as_str().to_string(),
                    trusted: false,
                    changed: false,
                    config_path: config_display,
                    error: Some(format!("无法读取 Codex 配置文件：{err}")),
                };
            }
        }
    } else {
        String::new()
    };

    let (updated, needs_write) = upsert_codex_project_trust_toml(&existing, workspace_path);
    if !needs_write {
        return WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Codex.as_str().to_string(),
            trusted: true,
            changed: false,
            config_path: config_display,
            error: None,
        };
    }

    match atomic_write_bytes(&config_path, updated.as_bytes(), true) {
        Ok(changed) => WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Codex.as_str().to_string(),
            trusted: true,
            changed,
            config_path: config_display,
            error: None,
        },
        Err(err) => WorkspacePretrustProviderResult {
            provider: ManagedHookProvider::Codex.as_str().to_string(),
            trusted: false,
            changed: false,
            config_path: config_display,
            error: Some(err),
        },
    }
}

fn inspect_provider_status(
    roots: &HookInstallRoots,
    provider: ManagedHookProvider,
    workspace_path: Option<&Path>,
) -> HookProviderStatus {
    let config_path = roots.hooks_config_path(provider);
    let config_exists = config_path.is_file();
    let backup = backup_file_path(&config_path);
    let backup_path = backup.is_file().then(|| display_path(&backup));
    let expected_events: Vec<String> = provider
        .managed_events()
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let (installed_events, mut error) = match read_json_object_file(&config_path) {
        Ok(Some(root)) => (detect_installed_events_in_config(&root, provider), None),
        Ok(None) => (Vec::new(), None),
        Err(err) => (Vec::new(), Some(err)),
    };

    let installed = installed_events.len() == expected_events.len();
    let partial = !installed && !installed_events.is_empty();

    let trust_path = roots.trust_config_path(provider);
    let trust_config_path = Some(display_path(&trust_path));
    let workspace_trusted = workspace_path.map(|ws| match provider {
        ManagedHookProvider::Claude => match read_json_object_file(&trust_path) {
            Ok(Some(root)) => is_claude_workspace_trusted(&root, ws),
            Ok(None) => false,
            Err(err) => {
                if error.is_none() {
                    error = Some(err);
                }
                false
            }
        },
        ManagedHookProvider::Codex => match fs::read_to_string(&trust_path) {
            Ok(content) => is_codex_workspace_trusted_in_toml(&content, ws),
            Err(_) => false,
        },
    });

    HookProviderStatus {
        provider: provider.as_str().to_string(),
        display_name: provider.display_name().to_string(),
        installed,
        partial,
        config_path: display_path(&config_path),
        config_exists,
        backup_path,
        installed_events,
        expected_events,
        workspace_trusted,
        trust_config_path,
        error,
    }
}

pub(crate) fn inspect_all_hooks_status(
    roots: &HookInstallRoots,
    workspace_root: Option<&str>,
) -> Result<AgentHooksInstallStatus, String> {
    let cleaned_ws = workspace_root
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|ws| canonicalize_workspace_path(ws, false))
        .transpose()?;
    let ws_display = cleaned_ws.as_deref().map(display_path);

    let providers = vec![
        inspect_provider_status(roots, ManagedHookProvider::Claude, cleaned_ws.as_deref()),
        inspect_provider_status(roots, ManagedHookProvider::Codex, cleaned_ws.as_deref()),
    ];

    Ok(AgentHooksInstallStatus {
        workspace_root: ws_display,
        providers,
        checked_at_ms: now_epoch_ms(),
    })
}

pub(crate) fn pretrust_workspace_in_roots(
    roots: &HookInstallRoots,
    workspace_root: &str,
    providers: &[ManagedHookProvider],
) -> Result<WorkspacePretrustResult, String> {
    let canonical = canonicalize_workspace_path(workspace_root, true)?;
    let normalized_workspace = normalize_claude_trust_key(&canonical);

    let mut results = Vec::with_capacity(providers.len());
    for &provider in providers {
        let res = match provider {
            ManagedHookProvider::Claude => pretrust_claude_workspace(roots, &canonical),
            ManagedHookProvider::Codex => pretrust_codex_workspace(roots, &canonical),
        };
        results.push(res);
    }

    let all_succeeded = results
        .iter()
        .all(|item| item.trusted && item.error.is_none());

    Ok(WorkspacePretrustResult {
        workspace_root: display_path(&canonical),
        normalized_workspace,
        results,
        all_succeeded,
    })
}

#[tauri::command]
pub async fn butler_agent_hooks_status(
    workspace_root: Option<String>,
) -> Result<AgentHooksInstallStatus, String> {
    tokio::task::spawn_blocking(move || {
        let roots = HookInstallRoots::from_env()?;
        inspect_all_hooks_status(&roots, workspace_root.as_deref())
    })
    .await
    .map_err(|error| format!("检查外部 CLI Hook 状态失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_hooks_install(
    provider: String,
    workspace_root: Option<String>,
) -> Result<AgentHooksInstallStatus, String> {
    tokio::task::spawn_blocking(move || {
        let targets = parse_provider_targets(&provider)?;
        let roots = HookInstallRoots::from_env()?;
        for target in targets {
            install_hooks_for_provider(&roots, target)?;
        }
        inspect_all_hooks_status(&roots, workspace_root.as_deref())
    })
    .await
    .map_err(|error| format!("安装外部 CLI Hook 失败：{error}"))?
}

#[tauri::command]
pub async fn butler_agent_hooks_uninstall(
    provider: String,
) -> Result<AgentHooksInstallStatus, String> {
    tokio::task::spawn_blocking(move || {
        let targets = parse_provider_targets(&provider)?;
        let roots = HookInstallRoots::from_env()?;
        for target in targets {
            uninstall_hooks_for_provider(&roots, target)?;
        }
        inspect_all_hooks_status(&roots, None)
    })
    .await
    .map_err(|error| format!("卸载外部 CLI Hook 失败：{error}"))?
}

#[tauri::command]
pub async fn butler_workspace_pretrust(
    workspace_root: String,
    providers: Vec<String>,
) -> Result<WorkspacePretrustResult, String> {
    tokio::task::spawn_blocking(move || {
        let targets = parse_provider_list(&providers)?;
        let roots = HookInstallRoots::from_env()?;
        pretrust_workspace_in_roots(&roots, &workspace_root, &targets)
    })
    .await
    .map_err(|error| format!("写入工作区预信任配置失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempHomeGuard {
        root: PathBuf,
        install_roots: HookInstallRoots,
    }

    impl TempHomeGuard {
        fn new(label: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "rcx-hook-installer-{label}-{}",
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&root).expect("create temp home");
            let install_roots = HookInstallRoots {
                home_dir: root.clone(),
                claude_dir: root.join(".claude"),
                claude_config_dir_override: None,
                codex_dir: root.join(".codex"),
            };
            Self {
                root,
                install_roots,
            }
        }
    }

    impl Drop for TempHomeGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn claude_install_is_non_destructive_idempotent_creates_backup_and_uninstalls_cleanly() {
        let env = TempHomeGuard::new("claude-merge");
        let settings_path = env
            .install_roots
            .hooks_config_path(ManagedHookProvider::Claude);
        fs::create_dir_all(settings_path.parent().unwrap()).unwrap();

        // Pre-populate user settings with unrelated keys, another hook event, and user hooks in PreToolUse.
        let initial = json!({
            "model": "claude-sonnet-4-5",
            "permissions": { "allow": ["Read"] },
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "Bash",
                        "hooks": [
                            { "type": "command", "command": "echo user-guard" }
                        ]
                    }
                ],
                "PostToolUse": [
                    {
                        "matcher": "*",
                        "hooks": [
                            { "type": "command", "command": "echo user-post" }
                        ]
                    }
                ]
            }
        });
        fs::write(
            &settings_path,
            format!("{}\n", serde_json::to_string_pretty(&initial).unwrap()),
        )
        .unwrap();

        // 1. Install Claude hooks
        install_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
            .expect("first install succeeds");

        let status = inspect_all_hooks_status(&env.install_roots, None).unwrap();
        let claude = status
            .providers
            .iter()
            .find(|p| p.provider == "claude")
            .unwrap();
        assert!(claude.installed);
        assert!(!claude.partial);
        assert_eq!(claude.installed_events.len(), 4);
        assert!(claude.backup_path.is_some());
        assert!(env
            .install_roots
            .relay_script_path(ManagedHookProvider::Claude)
            .is_file());

        // Verify user settings and user hooks are completely intact.
        let after_install: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        assert_eq!(after_install["model"], "claude-sonnet-4-5");
        assert_eq!(after_install["permissions"]["allow"][0], "Read");
        assert_eq!(
            after_install["hooks"]["PostToolUse"][0]["hooks"][0]["command"],
            "echo user-post"
        );
        let pre_tool = after_install["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre_tool.len(), 2);
        assert_eq!(pre_tool[0]["hooks"][0]["command"], "echo user-guard");
        assert!(pre_tool[1]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .contains(ROCKETX_MANAGED_HOOK_TAG));

        // 2. Re-install must be strictly idempotent (no duplicate entries).
        let raw_before_reinstall = fs::read_to_string(&settings_path).unwrap();
        install_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
            .expect("second install succeeds");
        let raw_after_reinstall = fs::read_to_string(&settings_path).unwrap();
        assert_eq!(raw_before_reinstall, raw_after_reinstall);

        // 3. Uninstall removes ONLY RocketX-managed entries and preserves user hooks & keys.
        uninstall_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
            .expect("uninstall succeeds");
        let after_uninstall: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        assert_eq!(after_uninstall["model"], "claude-sonnet-4-5");
        assert_eq!(
            after_uninstall["hooks"]["PreToolUse"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            after_uninstall["hooks"]["PreToolUse"][0]["hooks"][0]["command"],
            "echo user-guard"
        );
        assert!(after_uninstall["hooks"].get("Stop").is_none());
        assert!(after_uninstall["hooks"].get("Notification").is_none());
        assert!(after_uninstall["hooks"].get("PermissionRequest").is_none());
        assert!(after_uninstall["hooks"].get("PostToolUse").is_some());
        assert!(!env
            .install_roots
            .relay_script_path(ManagedHookProvider::Claude)
            .exists());
    }

    #[test]
    fn codex_hooks_install_and_uninstall_preserve_clean_schema() {
        let env = TempHomeGuard::new("codex-hooks");
        let hooks_path = env
            .install_roots
            .hooks_config_path(ManagedHookProvider::Codex);

        install_hooks_for_provider(&env.install_roots, ManagedHookProvider::Codex)
            .expect("codex install succeeds");
        let parsed: Value =
            serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
        // Codex rejects unknown top-level fields: only "hooks" should exist.
        assert_eq!(parsed.as_object().unwrap().len(), 1);
        assert!(parsed.get("hooks").is_some());

        let status = inspect_all_hooks_status(&env.install_roots, None).unwrap();
        let codex = status
            .providers
            .iter()
            .find(|p| p.provider == "codex")
            .unwrap();
        assert!(codex.installed);
        assert_eq!(codex.installed_events.len(), CODEX_MANAGED_EVENTS.len());

        uninstall_hooks_for_provider(&env.install_roots, ManagedHookProvider::Codex)
            .expect("codex uninstall succeeds");
        let after_uninstall = inspect_all_hooks_status(&env.install_roots, None).unwrap();
        let codex_after = after_uninstall
            .providers
            .iter()
            .find(|p| p.provider == "codex")
            .unwrap();
        assert!(!codex_after.installed);
        assert!(codex_after.installed_events.is_empty());
    }

    #[test]
    fn malformed_json_fails_closed_without_overwriting_user_file() {
        let env = TempHomeGuard::new("malformed-json");
        let settings_path = env
            .install_roots
            .hooks_config_path(ManagedHookProvider::Claude);
        let script_path = env
            .install_roots
            .relay_script_path(ManagedHookProvider::Claude);
        fs::create_dir_all(settings_path.parent().unwrap()).unwrap();
        let broken = "{ invalid json // user comment";
        fs::write(&settings_path, broken).unwrap();

        let err = install_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
            .expect_err("must refuse to overwrite invalid JSON");
        assert!(err.contains("不是有效的 JSON"));
        assert_eq!(fs::read_to_string(&settings_path).unwrap(), broken);
        assert!(
            !script_path.exists(),
            "malformed JSON must fail closed before writing relay script to disk"
        );

        // Non-object `hooks` schema must also fail closed with zero relay script written.
        let bad_schema = r#"{"hooks": "not-an-object"}"#;
        fs::write(&settings_path, bad_schema).unwrap();
        let schema_err =
            install_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
                .expect_err("must refuse invalid hooks schema");
        assert!(schema_err.contains("不是 JSON 对象"));
        assert_eq!(fs::read_to_string(&settings_path).unwrap(), bad_schema);
        assert!(
            !script_path.exists(),
            "invalid hooks schema must fail closed before writing relay script to disk"
        );
    }

    #[test]
    fn workspace_pretrust_rejects_control_chars_relative_traversal_and_nonexistent_dirs() {
        let env = TempHomeGuard::new("reject-unsafe-ws");
        let claude_json = env
            .install_roots
            .trust_config_path(ManagedHookProvider::Claude);
        let codex_toml = env
            .install_roots
            .trust_config_path(ManagedHookProvider::Codex);

        let file_path = env.root.join("not-a-dir.txt");
        fs::write(&file_path, "hello").unwrap();
        let missing_dir = env.root.join("does-not-exist");
        let traversal_abs = format!("{}/../escaped", display_path(&env.root));

        for bad in [
            "../../evil\x00\x1b",
            "relative/workspace",
            &traversal_abs,
            &display_path(&missing_dir),
            &display_path(&file_path),
            "   ",
        ] {
            assert!(
                pretrust_workspace_in_roots(
                    &env.install_roots,
                    bad,
                    &[ManagedHookProvider::Claude, ManagedHookProvider::Codex],
                )
                .is_err(),
                "expected pretrust to reject unsafe workspace path: {bad:?}"
            );
        }

        assert!(!claude_json.exists());
        assert!(!codex_toml.exists());
    }

    #[test]
    fn escape_toml_basic_string_escapes_all_control_characters() {
        let input = "path\\with\"quote\x00\x08\x0c\x1b\x7f\n\t";
        let escaped = escape_toml_basic_string(input);
        assert!(
            !escaped.chars().any(char::is_control),
            "escaped TOML basic string must not contain raw control chars: {escaped:?}"
        );
        assert!(escaped.contains(r"\u0000"));
        assert!(escaped.contains(r"\b"));
        assert!(escaped.contains(r"\f"));
        assert!(escaped.contains(r"\u001B"));
        assert!(escaped.contains(r"\u007F"));
        assert_eq!(unescape_toml_basic_string(&escaped), input);
    }

    #[test]
    fn managed_hook_command_quotes_posix_safely_and_rejects_unsafe_script_paths() {
        let posix_cmd = build_posix_hook_command(
            ManagedHookProvider::Claude,
            "PreToolUse",
            "/Users/o'neil/$HOME/`id`/rocketx-managed-hook.sh",
        )
        .expect("posix quoting succeeds");
        assert_eq!(
            posix_cmd,
            "/bin/sh '/Users/o'\\''neil/$HOME/`id`/rocketx-managed-hook.sh' claude PreToolUse"
        );
        assert!(is_rocketx_managed_command(&posix_cmd));

        for bad_path in [
            "/tmp/evil\"quote/rocketx-managed-hook.sh",
            "/tmp/evil\nnewline/rocketx-managed-hook.sh",
            "/tmp/evil\x00nul/rocketx-managed-hook.sh",
            "C:/Users/bad\"user/rocketx-managed-hook.ps1",
        ] {
            assert!(
                build_posix_hook_command(ManagedHookProvider::Claude, "Stop", bad_path).is_err(),
                "expected POSIX builder to reject unsafe script path: {bad_path:?}"
            );
            assert!(
                build_windows_hook_command(ManagedHookProvider::Claude, "Stop", bad_path).is_err(),
                "expected Windows builder to reject unsafe script path: {bad_path:?}"
            );
        }
    }

    #[test]
    fn workspace_pretrust_merges_claude_and_codex_without_clobbering_existing_keys() {
        let env = TempHomeGuard::new("workspace-pretrust");
        let workspace = env.root.join("my-project");
        fs::create_dir_all(&workspace).unwrap();

        // Pre-existing ~/.claude.json with account metadata and an existing project entry.
        let claude_json = env
            .install_roots
            .trust_config_path(ManagedHookProvider::Claude);
        let ws_key =
            normalize_claude_trust_key(&workspace.canonicalize().unwrap_or(workspace.clone()));
        let initial_claude = json!({
            "numStartups": 42,
            "oauthAccount": { "emailAddress": "dev@example.com" },
            "projects": {
                "/other/repo": { "hasTrustDialogAccepted": true, "allowedTools": ["Bash"] },
                ws_key.clone(): { "allowedTools": ["Read", "Edit"] }
            }
        });
        fs::write(
            &claude_json,
            format!(
                "{}\n",
                serde_json::to_string_pretty(&initial_claude).unwrap()
            ),
        )
        .unwrap();

        // Pre-existing ~/.codex/config.toml with comments and model settings.
        let codex_toml = env
            .install_roots
            .trust_config_path(ManagedHookProvider::Codex);
        fs::create_dir_all(codex_toml.parent().unwrap()).unwrap();
        let initial_toml = "# user comment\nmodel = \"gpt-5.4\"\n\n[projects.\"/other/repo\"]\ntrust_level = \"trusted\"\n";
        fs::write(&codex_toml, initial_toml).unwrap();

        // Run pre-trust for both Claude and Codex.
        let res = pretrust_workspace_in_roots(
            &env.install_roots,
            &workspace.to_string_lossy(),
            &[ManagedHookProvider::Claude, ManagedHookProvider::Codex],
        )
        .expect("pretrust succeeds");
        assert!(res.all_succeeded);
        assert_eq!(res.results.len(), 2);
        assert!(res.results.iter().all(|r| r.trusted && r.changed));

        // Verify Claude config preserved existing keys AND existing project fields.
        let updated_claude: Value =
            serde_json::from_str(&fs::read_to_string(&claude_json).unwrap()).unwrap();
        assert_eq!(updated_claude["numStartups"], 42);
        assert_eq!(
            updated_claude["oauthAccount"]["emailAddress"],
            "dev@example.com"
        );
        assert_eq!(
            updated_claude["projects"]["/other/repo"]["allowedTools"][0],
            "Bash"
        );
        assert_eq!(
            updated_claude["projects"][&ws_key]["allowedTools"][0],
            "Read"
        );
        assert_eq!(
            updated_claude["projects"][&ws_key]["hasTrustDialogAccepted"],
            true
        );

        // Verify Codex config preserved comment, model, other project, and added new trust block.
        let updated_toml = fs::read_to_string(&codex_toml).unwrap();
        assert!(updated_toml.contains("# user comment"));
        assert!(updated_toml.contains("model = \"gpt-5.4\""));
        assert!(updated_toml.contains("[projects.\"/other/repo\"]"));
        assert!(is_codex_workspace_trusted_in_toml(
            &updated_toml,
            &workspace.canonicalize().unwrap_or(workspace.clone())
        ));

        // Second pre-trust call must be idempotent (changed = false).
        let second = pretrust_workspace_in_roots(
            &env.install_roots,
            &workspace.to_string_lossy(),
            &[ManagedHookProvider::Claude, ManagedHookProvider::Codex],
        )
        .expect("second pretrust succeeds");
        assert!(second.all_succeeded);
        assert!(second.results.iter().all(|r| r.trusted && !r.changed));

        // Status inspection reports workspace_trusted = Some(true) for both providers.
        let status =
            inspect_all_hooks_status(&env.install_roots, Some(&workspace.to_string_lossy()))
                .unwrap();
        assert!(status
            .providers
            .iter()
            .all(|p| p.workspace_trusted == Some(true)));
    }

    #[test]
    fn partial_install_and_mixed_hook_group_uninstall_preserve_user_hooks() {
        let env = TempHomeGuard::new("mixed-group");
        let settings_path = env
            .install_roots
            .hooks_config_path(ManagedHookProvider::Claude);
        fs::create_dir_all(settings_path.parent().unwrap()).unwrap();

        // Only PreToolUse has a RocketX hook mixed alongside a user hook inside the same matcher group.
        let partial_config = json!({
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "*",
                        "hooks": [
                            { "type": "command", "command": "echo keep-user-hook" },
                            { "type": "command", "command": "sh /tmp/rocketx-managed-hook.sh claude PreToolUse" }
                        ]
                    }
                ]
            }
        });
        fs::write(
            &settings_path,
            format!(
                "{}\n",
                serde_json::to_string_pretty(&partial_config).unwrap()
            ),
        )
        .unwrap();

        let status = inspect_all_hooks_status(&env.install_roots, None).unwrap();
        let claude = status
            .providers
            .iter()
            .find(|p| p.provider == "claude")
            .unwrap();
        assert!(!claude.installed);
        assert!(claude.partial);
        assert_eq!(claude.installed_events, vec!["PreToolUse".to_string()]);

        uninstall_hooks_for_provider(&env.install_roots, ManagedHookProvider::Claude)
            .expect("uninstall succeeds");
        let after: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        let remaining = after["hooks"]["PreToolUse"][0]["hooks"].as_array().unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["command"], "echo keep-user-hook");
    }

    #[test]
    fn posix_relay_script_reads_stdin_and_extracts_hook_fields() {
        let script = build_posix_relay_script_contents();
        assert!(script.starts_with("#!/bin/sh\n"));
        assert!(script.contains(ROCKETX_MANAGED_HOOK_TAG));
        // Reads stdin when piped instead of discarding it unconditionally.
        assert!(script.contains("STDIN_DATA=$(cat 2>/dev/null || true)"));
        // Uses lightweight python3 or node parsers with safe basic JSON fallback.
        assert!(script.contains("command -v python3"));
        assert!(script.contains("command -v node"));
        assert!(script.contains("escape_json"));
        // Extracts all parity fields matching the Windows .ps1 relay script.
        for field in [
            "cwd",
            "session_id",
            "tool_name",
            "message",
            "active_subagents",
            "workspaceRoot",
            "sessionId",
            "toolName",
            "activeSubagents",
        ] {
            assert!(
                script.contains(field),
                "POSIX relay script missing expected field {field:?}"
            );
        }
        // Fails open and uses local no-proxy curl POST with hook token header.
        assert!(script.contains("x-rocketx-hook-token: $ROCKETX_HOOK_TOKEN"));
        assert!(script.contains("--noproxy 127.0.0.1"));
        assert!(script.ends_with("exit 0\n"));

        // Verify Windows script remains in parity for the same core fields.
        let win_script = build_windows_relay_script_contents();
        for field in [
            "cwd",
            "session_id",
            "tool_name",
            "active_subagents",
            "activeSubagents",
        ] {
            assert!(
                win_script.contains(field),
                "Windows relay script missing expected field {field:?}"
            );
        }
    }
}
