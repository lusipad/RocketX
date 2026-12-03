//! Engine-agnostic Unified Bot MCP Server (`--bot-mcp`) and One-Shot CLI (`--bot-cli`).
//!
//! Enables ANY external agent runtime (Claude Code, Codex CLI, Antigravity, DSH,
//! native ACP, or interactive PTY shells) to act as a first-class RocketX Bot by
//! exposing the exact 8 `rocketx_bot_*` tools over JSON-RPC 2.0 stdio or one-shot
//! CLI subcommands backed directly by `bot_registry` and SQLite WAL `dispatch_mailbox`.
//!
//! Security invariants:
//! - Bounded stdio line reader (`MAX_STDIO_LINE_BYTES = 512 KiB`) prevents OOM on malformed frames.
//! - Rejects NUL/control characters, `..` traversal segments, relative `--data-dir`, and symlinked
//!   or Windows reparse-point `--data-dir` paths.
//! - `rocketx_bot_memory_append` strictly preserves `SOUL.md`, enforces single-line <= 2000 chars,
//!   and refuses secret patterns detected by `bot_registry::detect_secret_pattern`.
//! - `rocketx_bot_mailbox_send` / `rocketx_bot_delegate_worker` / `rocketx_bot_handover_workspace`
//!   refuse paused or missing Bots, refuse self-loops, enforce `MAX_BOT_HOPS = 4`, and cap worker
//!   `autonomyMode` by the originating Bot's `permissionMode` ceiling.
//! - `rocketx_bot_propose_create` validates normalized slugs (refusing `"butler"`), refuses secrets,
//!   NEVER creates Bots directly, and queues a `propose_create` envelope for owner confirmation.

use std::{
    collections::BTreeMap,
    fs,
    io::{self, BufRead, Write},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::Manager;

use crate::{bot_registry, dispatch_mailbox, mcp};

pub const BOT_MCP_SERVER_NAME: &str = "rocketx_bot";
pub const BOT_MCP_CLI_FLAG: &str = "--bot-mcp";
pub const BOT_CLI_FLAG: &str = "--bot-cli";
pub const MAX_BOT_HOPS: u64 = 4;
pub const MAX_STDIO_LINE_BYTES: usize = 512 * 1024;

pub const BOT_MCP_TOOL_NAMES: [&str; 8] = [
    "rocketx_bot_list",
    "rocketx_bot_home_read",
    "rocketx_bot_memory_append",
    "rocketx_bot_mailbox_list",
    "rocketx_bot_mailbox_send",
    "rocketx_bot_delegate_worker",
    "rocketx_bot_handover_workspace",
    "rocketx_bot_propose_create",
];

const DEFAULT_ACCOUNT_SCOPE: &str = "local";
const ENV_BOT_DATA_DIR: &str = "ROCKETX_BOT_DATA_DIR";
const ENV_BOT_ACCOUNT_SCOPE: &str = "ROCKETX_BOT_ACCOUNT_SCOPE";
const ENV_BOT_ID: &str = "ROCKETX_BOT_ID";
const ENV_BOT_MCP_COMMAND: &str = "ROCKETX_BOT_MCP_COMMAND";
const ENV_BOT_MCP_ARGS_JSON: &str = "ROCKETX_BOT_MCP_ARGS_JSON";
const ENV_BOT_CLI_COMMAND: &str = "ROCKETX_BOT_CLI_COMMAND";

const MAX_ACCOUNT_SCOPE_CHARS: usize = 256;
const MAX_IDENTIFIER_CHARS: usize = 256;
const MAX_DATA_DIR_BYTES: usize = 4096;
const MAX_WORKSPACE_PATH_CHARS: usize = 512;
const MAX_MEMORY_LINE_CHARS: usize = 2000;
const MAX_MEMORY_SOURCE_CHARS: usize = 128;
const MAX_SUBJECT_CHARS: usize = 256;
const MAX_SUMMARY_CHARS: usize = 1000;
const MAX_TITLE_CHARS: usize = 256;
const MAX_NAME_CHARS: usize = 80;
const MAX_PURPOSE_CHARS: usize = 512;
const MAX_TEMPLATE_ID_CHARS: usize = 128;
const MAX_ACCEPTANCE_ITEMS: usize = 32;
const MAX_ACCEPTANCE_ITEM_CHARS: usize = 512;
const MAX_PROMPT_BYTES: usize = 60 * 1024;
const MAX_MAILBOX_BODY_TEXT_BYTES: usize = 48 * 1024;
const DEFAULT_MAILBOX_LIST_LIMIT: u32 = 50;
const MAX_MAILBOX_LIST_LIMIT: u32 = 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeSource {
    BotMcp,
    BotCli,
}

impl BridgeSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::BotMcp => "bot_mcp",
            Self::BotCli => "bot_cli",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BotRuntimeContext {
    pub data_dir: PathBuf,
    pub account_scope: String,
    pub bot_id: String,
    pub bridge_source: BridgeSource,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotBridgeLaunchConfig {
    pub server_name: String,
    pub command: String,
    pub mcp_args: Vec<String>,
    pub cli_args: Vec<String>,
    pub data_dir: String,
    pub account_scope: String,
    pub bot_id: Option<String>,
    pub env: BTreeMap<String, String>,
    pub tool_names: Vec<String>,
}

#[derive(Debug)]
struct ToolFailure {
    reason: &'static str,
    retryable: bool,
    message: String,
}

impl ToolFailure {
    fn new(reason: &'static str, retryable: bool, message: impl Into<String>) -> Self {
        Self {
            reason,
            retryable,
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_argument", false, message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new("not_found", false, message)
    }

    fn paused(message: impl Into<String>) -> Self {
        Self::new("bot_paused", false, message)
    }

    fn secret_rejected(message: impl Into<String>) -> Self {
        Self::new("secret_rejected", false, message)
    }

    fn hop_limit(message: impl Into<String>) -> Self {
        Self::new("hop_limit_exceeded", false, message)
    }

    fn self_loop(message: impl Into<String>) -> Self {
        Self::new("self_loop", false, message)
    }

    fn storage(message: impl Into<String>) -> Self {
        Self::new("storage_error", false, message)
    }

    fn to_mcp_result(self) -> Value {
        let structured = json!({
            "status": "error",
            "reason": self.reason,
            "retryable": self.retryable,
            "message": self.message,
        });
        json!({
            "content": [{"type": "text", "text": structured.to_string()}],
            "structuredContent": structured,
            "isError": true
        })
    }
}

fn success_mcp_result(value: Value) -> Value {
    json!({
        "content": [{"type": "text", "text": value.to_string()}],
        "structuredContent": value,
        "isError": false
    })
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn utc_date_ymd_from_epoch_secs(epoch_secs: i64) -> String {
    // Howard Hinnant's civil-from-days algorithm (Gregorian calendar, zero deps).
    let days = epoch_secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02}")
}

fn today_utc_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    utc_date_ymd_from_epoch_secs(secs)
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

fn contains_parent_traversal(raw: &str) -> bool {
    raw.split(['/', '\\']).any(|segment| segment == "..")
        || Path::new(raw)
            .components()
            .any(|component| matches!(component, Component::ParentDir))
}

fn contains_disallowed_multiline_control(raw: &str) -> bool {
    raw.chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

fn strip_trailing_separators(raw: &str) -> &str {
    let mut s = raw;
    while s.len() > 1 && (s.ends_with('/') || s.ends_with('\\')) {
        let bytes = s.as_bytes();
        // Preserve Windows drive roots such as "C:\" or "C:/".
        if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            break;
        }
        s = &s[..s.len() - 1];
    }
    s
}

fn validate_data_dir(raw: &str) -> Result<PathBuf, String> {
    if raw.chars().any(char::is_control) {
        return Err("--data-dir must not contain control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DATA_DIR_BYTES {
        return Err("--data-dir must be a non-empty path".to_string());
    }
    if contains_parent_traversal(trimmed) {
        return Err("--data-dir must not contain parent directory traversal ('..')".to_string());
    }
    let normalized = strip_trailing_separators(trimmed);
    let path = PathBuf::from(normalized);
    if !path.is_absolute() {
        return Err("--data-dir must be an absolute path".to_string());
    }
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if is_symlink_or_reparse(&meta) {
                return Err("Refusing symlinked or reparse-point --data-dir".to_string());
            }
            if !meta.file_type().is_dir() {
                return Err("--data-dir must point to a directory".to_string());
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(format!("Failed to inspect --data-dir metadata: {err}"));
        }
    }
    Ok(path)
}

fn validate_account_scope(raw: &str, allow_empty_default: bool) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("--account-scope must not contain control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        if allow_empty_default {
            return Ok(DEFAULT_ACCOUNT_SCOPE.to_string());
        }
        return Err("--account-scope must not be empty".to_string());
    }
    if trimmed.chars().count() > MAX_ACCOUNT_SCOPE_CHARS {
        return Err(format!(
            "--account-scope exceeds maximum length ({MAX_ACCOUNT_SCOPE_CHARS} chars)"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_bot_id(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("--bot-id must not contain control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_IDENTIFIER_CHARS {
        return Err(format!(
            "--bot-id must be 1..={MAX_IDENTIFIER_CHARS} characters"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_workspace_root(raw: &str) -> Result<String, ToolFailure> {
    if raw.chars().any(char::is_control) {
        return Err(ToolFailure::invalid(
            "workspaceRoot must not contain NUL or control characters",
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ToolFailure::invalid("workspaceRoot must not be empty"));
    }
    if trimmed.chars().count() > MAX_WORKSPACE_PATH_CHARS {
        return Err(ToolFailure::invalid(format!(
            "workspaceRoot exceeds maximum length ({MAX_WORKSPACE_PATH_CHARS} chars)"
        )));
    }
    if contains_parent_traversal(trimmed) {
        return Err(ToolFailure::invalid(
            "workspaceRoot must not contain parent directory traversal ('..')",
        ));
    }
    Ok(trimmed.to_string())
}

fn first_bot_mode_flag(args: &[String]) -> Option<&str> {
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if arg == BOT_MCP_CLI_FLAG {
            return Some(BOT_MCP_CLI_FLAG);
        }
        if arg == BOT_CLI_FLAG {
            return Some(BOT_CLI_FLAG);
        }
        if matches!(
            arg.as_str(),
            "--data-dir"
                | "--account-scope"
                | "--bot-id"
                | "--line"
                | "--source"
                | "--dispatch-id"
                | "--status"
                | "--limit"
                | "--body"
                | "--to-bot"
                | "--kind"
                | "--subject"
                | "--hop-count"
                | "--title"
                | "--prompt"
                | "--workspace-root"
                | "--autonomy"
                | "--autonomy-mode"
                | "--agent-id"
                | "--runtime"
                | "--todo-id"
                | "--acceptance"
                | "--target-bot"
                | "--summary"
                | "--worker-session-key"
                | "--native-session-id"
                | "--name"
                | "--purpose"
                | "--slug"
                | "--template-id"
                | "--engine-kind"
                | "--permission-mode"
        ) {
            skip_next = true;
        }
    }
    None
}

/// Returns `true` when CLI arguments invoke RocketX's Unified Bot MCP stdio server (`--bot-mcp`).
pub fn is_bot_mcp_cli_mode(args: &[String]) -> bool {
    first_bot_mode_flag(args) == Some(BOT_MCP_CLI_FLAG)
}

/// Returns `true` when CLI arguments invoke RocketX's Unified Bot one-shot CLI (`--bot-cli`).
pub fn is_bot_cli_mode(args: &[String]) -> bool {
    first_bot_mode_flag(args) == Some(BOT_CLI_FLAG)
}

fn parse_mcp_runtime_context<F>(args: &[String], env_lookup: F) -> Result<BotRuntimeContext, String>
where
    F: Fn(&str) -> Option<String>,
{
    let mut cli_data_dir: Option<String> = None;
    let mut cli_scope: Option<String> = None;
    let mut cli_bot_id: Option<String> = None;

    let mut i = 0;
    // Skip argv[0] if it is not a flag (e.g. executable path).
    if args.first().is_some_and(|arg| !arg.starts_with('-')) {
        i = 1;
    }

    while i < args.len() {
        let arg = args[i].as_str();
        if arg == BOT_MCP_CLI_FLAG {
            i += 1;
            continue;
        }
        if arg == "--data-dir" {
            let val = args
                .get(i + 1)
                .ok_or_else(|| "Missing value for --data-dir".to_string())?;
            cli_data_dir = Some(val.clone());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--data-dir=") {
            cli_data_dir = Some(val.to_string());
            i += 1;
            continue;
        }
        if arg == "--account-scope" {
            let val = args
                .get(i + 1)
                .ok_or_else(|| "Missing value for --account-scope".to_string())?;
            cli_scope = Some(val.clone());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--account-scope=") {
            cli_scope = Some(val.to_string());
            i += 1;
            continue;
        }
        if arg == "--bot-id" {
            let val = args
                .get(i + 1)
                .ok_or_else(|| "Missing value for --bot-id".to_string())?;
            cli_bot_id = Some(val.clone());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--bot-id=") {
            cli_bot_id = Some(val.to_string());
            i += 1;
            continue;
        }
        return Err(format!("Unknown argument for --bot-mcp: {arg}"));
    }

    build_runtime_context(
        cli_data_dir,
        cli_scope,
        cli_bot_id,
        env_lookup,
        BridgeSource::BotMcp,
    )
}

fn build_runtime_context<F>(
    cli_data_dir: Option<String>,
    cli_scope: Option<String>,
    cli_bot_id: Option<String>,
    env_lookup: F,
    bridge_source: BridgeSource,
) -> Result<BotRuntimeContext, String>
where
    F: Fn(&str) -> Option<String>,
{
    let raw_data_dir = match cli_data_dir {
        Some(value) => value,
        None => env_lookup(ENV_BOT_DATA_DIR).ok_or_else(|| {
            format!("Missing required --data-dir (or {ENV_BOT_DATA_DIR} environment variable)")
        })?,
    };
    let data_dir = validate_data_dir(&raw_data_dir)?;

    let account_scope = match cli_scope {
        Some(value) => validate_account_scope(&value, false)?,
        None => match env_lookup(ENV_BOT_ACCOUNT_SCOPE) {
            Some(env_val) if !env_val.trim().is_empty() => validate_account_scope(&env_val, false)?,
            Some(env_val) if env_val.chars().any(char::is_control) => {
                return Err(format!(
                    "{ENV_BOT_ACCOUNT_SCOPE} must not contain control characters"
                ));
            }
            _ => DEFAULT_ACCOUNT_SCOPE.to_string(),
        },
    };

    let bot_id = match cli_bot_id {
        Some(value) => validate_bot_id(&value)?,
        None => match env_lookup(ENV_BOT_ID) {
            Some(env_val) if !env_val.trim().is_empty() => validate_bot_id(&env_val)?,
            Some(env_val) if env_val.chars().any(char::is_control) => {
                return Err(format!("{ENV_BOT_ID} must not contain control characters"));
            }
            _ => bot_registry::BUILTIN_BUTLER_ID.to_string(),
        },
    };

    Ok(BotRuntimeContext {
        data_dir,
        account_scope,
        bot_id,
        bridge_source,
    })
}

/// Pure, unit-testable builder for the Tauri `butler_bot_bridge_config` launch payload.
pub fn build_bot_bridge_launch_config(
    exe_path: &Path,
    data_dir: &Path,
    account_scope: &str,
    bot_id: Option<&str>,
) -> Result<BotBridgeLaunchConfig, String> {
    let command = crate::native::process::host_path(exe_path);
    if command.trim().is_empty() || command.chars().any(char::is_control) {
        return Err("Invalid RocketX executable path".to_string());
    }

    let normalized_data_dir = crate::native::process::host_path(data_dir);
    let _validated_dir = validate_data_dir(&normalized_data_dir)?;
    let normalized_scope = validate_account_scope(account_scope, true)?;
    let normalized_bot_id = match bot_id {
        None => None,
        Some(raw) => {
            if raw.chars().any(char::is_control) {
                return Err("botId must not contain control characters".to_string());
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(validate_bot_id(trimmed)?)
            }
        }
    };

    let mut mcp_args = vec![
        BOT_MCP_CLI_FLAG.to_string(),
        "--data-dir".to_string(),
        normalized_data_dir.clone(),
        "--account-scope".to_string(),
        normalized_scope.clone(),
    ];
    let mut cli_args = vec![
        BOT_CLI_FLAG.to_string(),
        "--data-dir".to_string(),
        normalized_data_dir.clone(),
        "--account-scope".to_string(),
        normalized_scope.clone(),
    ];
    if let Some(ref bid) = normalized_bot_id {
        mcp_args.push("--bot-id".to_string());
        mcp_args.push(bid.clone());
        cli_args.push("--bot-id".to_string());
        cli_args.push(bid.clone());
    }

    let mcp_args_json = serde_json::to_string(&mcp_args)
        .map_err(|error| format!("Failed to encode Bot MCP args JSON: {error}"))?;

    let mut env = BTreeMap::new();
    env.insert(ENV_BOT_MCP_COMMAND.to_string(), command.clone());
    env.insert(ENV_BOT_MCP_ARGS_JSON.to_string(), mcp_args_json);
    env.insert(ENV_BOT_CLI_COMMAND.to_string(), command.clone());
    env.insert(ENV_BOT_DATA_DIR.to_string(), normalized_data_dir.clone());
    env.insert(ENV_BOT_ACCOUNT_SCOPE.to_string(), normalized_scope.clone());
    if let Some(ref bid) = normalized_bot_id {
        env.insert(ENV_BOT_ID.to_string(), bid.clone());
    }

    Ok(BotBridgeLaunchConfig {
        server_name: BOT_MCP_SERVER_NAME.to_string(),
        command,
        mcp_args,
        cli_args,
        data_dir: normalized_data_dir,
        account_scope: normalized_scope,
        bot_id: normalized_bot_id,
        env,
        tool_names: BOT_MCP_TOOL_NAMES
            .iter()
            .map(|name| (*name).to_string())
            .collect(),
    })
}

#[tauri::command]
pub async fn butler_bot_bridge_config(
    app: tauri::AppHandle,
    account_scope: String,
    bot_id: Option<String>,
) -> Result<BotBridgeLaunchConfig, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法获取应用数据目录：{error}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let exe_path = std::env::current_exe()
            .map_err(|error| format!("无法定位 RocketX 可执行文件：{error}"))?;
        build_bot_bridge_launch_config(&exe_path, &data_dir, &account_scope, bot_id.as_deref())
    })
    .await
    .map_err(|error| format!("生成 Bot Bridge 启动配置失败：{error}"))?
}

// ---- Tool Schema Definitions ----

fn tools_schema() -> Value {
    let read_only = json!({"readOnlyHint": true, "destructiveHint": false, "openWorldHint": false});
    let mutating = json!({"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false});

    json!({
        "tools": [
            {
                "name": "rocketx_bot_list",
                "title": "List RocketX Bots",
                "description": "List sanitized Bot profiles configured in the active RocketX account scope.",
                "inputSchema": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                },
                "annotations": read_only
            },
            {
                "name": "rocketx_bot_home_read",
                "title": "Read Bot Home Snapshot",
                "description": "Read SOUL.md, MEMORY.md, topic files, and skills for the bound or specified RocketX Bot.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "botId": {
                            "type": "string",
                            "description": "Optional Bot ID, slug, or name (defaults to the bound --bot-id / bot:butler)."
                        }
                    },
                    "additionalProperties": false
                },
                "annotations": read_only
            },
            {
                "name": "rocketx_bot_memory_append",
                "title": "Append Durable Bot Memory",
                "description": "Append a single dated markdown bullet to MEMORY.md while leaving SOUL.md strictly untouched. Refuses secrets and control characters.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "botId": {
                            "type": "string",
                            "description": "Optional target Bot ID, slug, or name (defaults to the bound --bot-id)."
                        },
                        "line": {
                            "type": "string",
                            "description": "Single-line note to append (1..=2000 chars, no secrets or control characters)."
                        },
                        "source": {
                            "type": "string",
                            "description": "Optional provenance label appended as ' · from: <source>'."
                        }
                    },
                    "required": ["line"],
                    "additionalProperties": false
                },
                "annotations": mutating
            },
            {
                "name": "rocketx_bot_mailbox_list",
                "title": "List DispatchMailbox Messages",
                "description": "Read DispatchMailbox messages from RocketX's local SQLite WAL database.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "dispatchId": { "type": "string" },
                        "status": {
                            "type": "string",
                            "enum": ["pending", "delivered", "resolved", "rejected_stale"]
                        },
                        "limit": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 1000,
                            "default": 50
                        }
                    },
                    "additionalProperties": false
                },
                "annotations": read_only
            },
            {
                "name": "rocketx_bot_mailbox_send",
                "title": "Send DispatchMailbox Message",
                "description": "Send a loop-bounded message via RocketX's SQLite WAL DispatchMailbox to another Bot or the coordinator.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "dispatchId": { "type": "string" },
                        "toBot": {
                            "type": "string",
                            "description": "Optional target Bot ID, slug, or case-insensitive name."
                        },
                        "kind": {
                            "type": "string",
                            "enum": ["question", "handoff", "status", "ask", "reply", "worker_done", "escalation", "gate"],
                            "default": "ask"
                        },
                        "subject": { "type": "string" },
                        "body": { "type": "string" },
                        "hopCount": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 4
                        }
                    },
                    "required": ["body"],
                    "additionalProperties": false
                },
                "annotations": mutating
            },
            {
                "name": "rocketx_bot_delegate_worker",
                "title": "Delegate Isolated Worker",
                "description": "Queue a worker delegation request for RocketX's BotWakeupBridge. Caps autonomyMode by the origin Bot's permissionMode.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "prompt": { "type": "string" },
                        "workspaceRoot": { "type": "string" },
                        "agentId": { "type": "string" },
                        "runtime": { "type": "string", "enum": ["acp", "codex"] },
                        "autonomyMode": { "type": "string", "enum": ["readonly", "confirm", "autonomous"] },
                        "isolateWorktree": { "type": "boolean" },
                        "todoId": { "type": "string" },
                        "acceptance": {
                            "type": "array",
                            "items": { "type": "string" },
                            "maxItems": 32
                        },
                        "hopCount": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 4
                        }
                    },
                    "required": ["title", "prompt", "workspaceRoot"],
                    "additionalProperties": false
                },
                "annotations": mutating
            },
            {
                "name": "rocketx_bot_handover_workspace",
                "title": "Handover Workspace to Peer Bot",
                "description": "Queue a workspace/worker handover request to another active RocketX Bot via DispatchMailbox.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "targetBot": { "type": "string" },
                        "workspaceRoot": { "type": "string" },
                        "workerSessionKey": { "type": "string" },
                        "nativeSessionId": { "type": "string" },
                        "todoId": { "type": "string" },
                        "summary": { "type": "string" },
                        "hopCount": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 4
                        }
                    },
                    "required": ["targetBot", "workspaceRoot"],
                    "additionalProperties": false
                },
                "annotations": mutating
            },
            {
                "name": "rocketx_bot_propose_create",
                "title": "Propose Creating a New Bot",
                "description": "Validate and queue a new Bot creation proposal for owner confirmation. Never creates a Bot directly.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "purpose": { "type": "string" },
                        "slug": { "type": "string" },
                        "templateId": { "type": "string" },
                        "engineKind": { "type": "string", "enum": ["pi_butler", "codex", "acp"] },
                        "permissionMode": { "type": "string", "enum": ["readonly", "confirm", "autonomous"] }
                    },
                    "required": ["name", "purpose"],
                    "additionalProperties": false
                },
                "annotations": mutating
            }
        ]
    })
}

// ---- Tool Argument Helpers ----

fn require_object(args: &Value) -> Result<&Map<String, Value>, ToolFailure> {
    args.as_object()
        .ok_or_else(|| ToolFailure::invalid("Tool arguments must be a JSON object"))
}

fn require_single_line_string(
    args: &Map<String, Value>,
    key: &str,
    max_chars: usize,
) -> Result<String, ToolFailure> {
    let raw = args
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolFailure::invalid(format!("{key} must be a non-empty string")))?;
    if raw.chars().any(char::is_control) {
        return Err(ToolFailure::invalid(format!(
            "{key} must not contain control characters"
        )));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ToolFailure::invalid(format!("{key} must not be empty")));
    }
    if trimmed.chars().count() > max_chars {
        return Err(ToolFailure::invalid(format!(
            "{key} exceeds maximum length ({max_chars} chars)"
        )));
    }
    Ok(trimmed.to_string())
}

fn optional_single_line_string(
    args: &Map<String, Value>,
    key: &str,
    max_chars: usize,
) -> Result<Option<String>, ToolFailure> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            if raw.chars().any(char::is_control) {
                return Err(ToolFailure::invalid(format!(
                    "{key} must not contain control characters"
                )));
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > max_chars {
                return Err(ToolFailure::invalid(format!(
                    "{key} exceeds maximum length ({max_chars} chars)"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(ToolFailure::invalid(format!("{key} must be a string"))),
    }
}

fn require_multiline_string(
    args: &Map<String, Value>,
    key: &str,
    max_bytes: usize,
) -> Result<String, ToolFailure> {
    let raw = args
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolFailure::invalid(format!("{key} must be a non-empty string")))?;
    if contains_disallowed_multiline_control(raw) {
        return Err(ToolFailure::invalid(format!(
            "{key} must not contain NUL or disallowed control characters"
        )));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ToolFailure::invalid(format!("{key} must not be empty")));
    }
    if trimmed.len() > max_bytes {
        return Err(ToolFailure::invalid(format!(
            "{key} exceeds maximum size ({max_bytes} bytes)"
        )));
    }
    Ok(trimmed.to_string())
}

fn optional_multiline_string(
    args: &Map<String, Value>,
    key: &str,
    max_chars: usize,
) -> Result<Option<String>, ToolFailure> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            if contains_disallowed_multiline_control(raw) {
                return Err(ToolFailure::invalid(format!(
                    "{key} must not contain NUL or disallowed control characters"
                )));
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > max_chars {
                return Err(ToolFailure::invalid(format!(
                    "{key} exceeds maximum length ({max_chars} chars)"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(ToolFailure::invalid(format!("{key} must be a string"))),
    }
}

fn optional_bool_arg(args: &Map<String, Value>, key: &str) -> Result<Option<bool>, ToolFailure> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_bool()
            .map(Some)
            .ok_or_else(|| ToolFailure::invalid(format!("{key} must be a boolean"))),
    }
}

fn optional_u32_arg(
    args: &Map<String, Value>,
    key: &str,
    min: u32,
    max: u32,
) -> Result<Option<u32>, ToolFailure> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => {
            let num = value
                .as_u64()
                .ok_or_else(|| ToolFailure::invalid(format!("{key} must be a positive integer")))?;
            if num < u64::from(min) || num > u64::from(max) {
                return Err(ToolFailure::invalid(format!(
                    "{key} must be between {min} and {max}"
                )));
            }
            Ok(Some(num as u32))
        }
    }
}

fn parse_hop_count(args: &Map<String, Value>, default: u64) -> Result<u64, ToolFailure> {
    let hop_count = match args.get("hopCount") {
        None | Some(Value::Null) => default,
        Some(value) => value
            .as_u64()
            .ok_or_else(|| ToolFailure::invalid("hopCount must be a non-negative integer"))?,
    };
    if hop_count > MAX_BOT_HOPS {
        return Err(ToolFailure::hop_limit(format!(
            "hopCount {hop_count} exceeds maximum allowed hops ({MAX_BOT_HOPS}); blocked to prevent loops"
        )));
    }
    Ok(hop_count)
}

fn optional_acceptance_arg(args: &Map<String, Value>) -> Result<Option<Vec<String>>, ToolFailure> {
    match args.get("acceptance") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => {
            if items.len() > MAX_ACCEPTANCE_ITEMS {
                return Err(ToolFailure::invalid(format!(
                    "acceptance exceeds maximum count ({MAX_ACCEPTANCE_ITEMS})"
                )));
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let raw = item
                    .as_str()
                    .ok_or_else(|| ToolFailure::invalid("acceptance items must be strings"))?;
                if raw.chars().any(char::is_control) {
                    return Err(ToolFailure::invalid(
                        "acceptance items must not contain control characters",
                    ));
                }
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if trimmed.chars().count() > MAX_ACCEPTANCE_ITEM_CHARS {
                    return Err(ToolFailure::invalid(format!(
                        "acceptance item exceeds maximum length ({MAX_ACCEPTANCE_ITEM_CHARS} chars)"
                    )));
                }
                out.push(trimmed.to_string());
            }
            if out.is_empty() {
                Ok(None)
            } else {
                Ok(Some(out))
            }
        }
        Some(_) => Err(ToolFailure::invalid(
            "acceptance must be an array of strings",
        )),
    }
}

// ---- Domain Helpers ----

fn resolve_bot_by_ref<'a>(
    bots: &'a [bot_registry::BotProfileRecord],
    raw_ref: &str,
) -> Option<&'a bot_registry::BotProfileRecord> {
    let trimmed = raw_ref.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let stripped = lower.strip_prefix("bot:").unwrap_or(&lower);

    if let Some(bot) = bots.iter().find(|bot| bot.id.to_lowercase() == lower) {
        return Some(bot);
    }
    if let Some(bot) = bots.iter().find(|bot| bot.slug.to_lowercase() == stripped) {
        return Some(bot);
    }
    bots.iter()
        .find(|bot| bot.name.trim().to_lowercase() == lower)
}

fn resolve_active_origin_bot<'a>(
    bots: &'a [bot_registry::BotProfileRecord],
    bot_ref: &str,
) -> Result<&'a bot_registry::BotProfileRecord, ToolFailure> {
    let bot = resolve_bot_by_ref(bots, bot_ref)
        .ok_or_else(|| ToolFailure::not_found(format!("Origin Bot not found: '{bot_ref}'")))?;
    if bot.paused {
        return Err(ToolFailure::paused(format!(
            "Origin Bot '{}' ({}) is paused and cannot perform this action",
            bot.name, bot.id
        )));
    }
    Ok(bot)
}

fn autonomy_rank(mode: &str) -> Option<u8> {
    match mode {
        "readonly" => Some(0),
        "confirm" => Some(1),
        "autonomous" => Some(2),
        _ => None,
    }
}

fn cap_autonomy_mode(requested: Option<&str>, parent_permission_mode: &str) -> &'static str {
    let ceiling = match parent_permission_mode.trim() {
        "readonly" => "readonly",
        "confirm" => "confirm",
        "autonomous" => "autonomous",
        _ => "readonly",
    };
    let effective_req = match requested {
        Some("readonly") => "readonly",
        Some("confirm") => "confirm",
        Some("autonomous") => "autonomous",
        _ => ceiling,
    };
    if autonomy_rank(effective_req).unwrap_or(0) < autonomy_rank(ceiling).unwrap_or(0) {
        effective_req
    } else {
        ceiling
    }
}

fn normalize_proposed_slug(name: &str, explicit_slug: Option<&str>) -> Result<String, ToolFailure> {
    if let Some(raw_slug) = explicit_slug {
        if raw_slug.contains('/')
            || raw_slug.contains('\\')
            || raw_slug.contains("..")
            || raw_slug.chars().any(char::is_control)
        {
            return Err(ToolFailure::invalid(
                "slug contains invalid characters or path traversal",
            ));
        }
        let normalized = raw_slug.trim().to_ascii_lowercase();
        let validated =
            bot_registry::validate_bot_slug(&normalized).map_err(ToolFailure::invalid)?;
        if validated == bot_registry::BUILTIN_BUTLER_SLUG {
            return Err(ToolFailure::invalid(
                "Bot slug 'butler' is reserved for the built-in Butler",
            ));
        }
        return Ok(validated);
    }

    let mut ascii_slug = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            ascii_slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !ascii_slug.is_empty() && !prev_dash {
            ascii_slug.push('-');
            prev_dash = true;
        }
        if ascii_slug.len() >= 48 {
            break;
        }
    }
    let trimmed = ascii_slug.trim_matches('-').to_string();
    let candidate = if trimmed.is_empty() {
        if name.chars().any(char::is_alphanumeric) {
            "custom-bot".to_string()
        } else {
            return Err(ToolFailure::invalid(
                "Cannot derive a valid bot slug from name",
            ));
        }
    } else {
        trimmed
    };

    let validated = bot_registry::validate_bot_slug(&candidate).map_err(ToolFailure::invalid)?;
    if validated == bot_registry::BUILTIN_BUTLER_SLUG {
        return Err(ToolFailure::invalid(
            "Bot slug 'butler' is reserved for the built-in Butler",
        ));
    }
    Ok(validated)
}

fn truncate_summary(raw: &str, max_chars: usize) -> String {
    let single_line: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let collapsed = single_line.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let truncated: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{truncated}…")
    } else {
        truncated
    }
}

fn mailbox_db_path(data_dir: &Path) -> PathBuf {
    data_dir.join(dispatch_mailbox::DISPATCH_MAILBOX_DB_FILENAME)
}

struct ResolvedDispatchAuthority {
    dispatch_id: String,
    task_id: String,
    incarnation: String,
    session_id: Option<String>,
    pane_key: Option<String>,
}

fn ensure_bridge_dispatch_authority(
    db_path: &Path,
    requested_dispatch_id: Option<String>,
    default_task_id: String,
    id_prefix: &str,
    now_ms: i64,
) -> Result<ResolvedDispatchAuthority, ToolFailure> {
    if let Some(dispatch_id) = requested_dispatch_id {
        let existing = {
            let connection =
                dispatch_mailbox::open_mailbox_connection(db_path).map_err(ToolFailure::storage)?;
            connection
                .query_row(
                    "SELECT task_id, expected_incarnation, expected_session_id, expected_pane_key
                     FROM dispatch_authorities
                     WHERE dispatch_id = ?1",
                    params![&dispatch_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                )
                .optional()
                .map_err(|err| {
                    ToolFailure::storage(format!("Failed to query dispatch authority: {err}"))
                })?
        };
        if let Some((task_id, incarnation, session_id, pane_key)) = existing {
            return Ok(ResolvedDispatchAuthority {
                dispatch_id,
                task_id,
                incarnation,
                session_id,
                pane_key,
            });
        }
        let incarnation = format!("inc-bridge-{}", uuid::Uuid::new_v4().simple());
        dispatch_mailbox::register_dispatch_at(
            db_path,
            dispatch_mailbox::RegisterDispatchAuthorityInput {
                dispatch_id: dispatch_id.clone(),
                task_id: default_task_id.clone(),
                expected_incarnation: incarnation.clone(),
                expected_session_id: None,
                expected_pane_key: None,
                depth: 0,
            },
            now_ms,
        )
        .map_err(ToolFailure::storage)?;
        return Ok(ResolvedDispatchAuthority {
            dispatch_id,
            task_id: default_task_id,
            incarnation,
            session_id: None,
            pane_key: None,
        });
    }

    let dispatch_id = format!("{id_prefix}-{}", uuid::Uuid::new_v4().simple());
    let incarnation = format!("inc-bridge-{}", uuid::Uuid::new_v4().simple());
    dispatch_mailbox::register_dispatch_at(
        db_path,
        dispatch_mailbox::RegisterDispatchAuthorityInput {
            dispatch_id: dispatch_id.clone(),
            task_id: default_task_id.clone(),
            expected_incarnation: incarnation.clone(),
            expected_session_id: None,
            expected_pane_key: None,
            depth: 0,
        },
        now_ms,
    )
    .map_err(ToolFailure::storage)?;
    Ok(ResolvedDispatchAuthority {
        dispatch_id,
        task_id: default_task_id,
        incarnation,
        session_id: None,
        pane_key: None,
    })
}

fn map_mailbox_send_kind(
    raw: Option<&str>,
) -> Result<(&'static str, Option<&'static str>), ToolFailure> {
    match raw.unwrap_or("ask") {
        "question" => Ok(("ask", Some("question"))),
        "handoff" => Ok(("gate", Some("handoff"))),
        "status" => Ok(("reply", Some("status"))),
        "ask" => Ok(("ask", None)),
        "reply" => Ok(("reply", None)),
        "worker_done" => Ok(("worker_done", None)),
        "escalation" => Ok(("escalation", None)),
        "gate" => Ok(("gate", None)),
        other => Err(ToolFailure::invalid(format!(
            "Unsupported mailbox kind '{other}' (expected question|handoff|status|ask|reply|worker_done|escalation|gate)"
        ))),
    }
}

// ---- Tool Implementations ----

fn tool_bot_list(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let _ = require_object(args)?;
    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let summaries: Vec<Value> = bots
        .into_iter()
        .map(|bot| {
            json!({
                "id": bot.id,
                "slug": bot.slug,
                "name": bot.name,
                "purpose": bot.purpose,
                "engineKind": bot.engine_kind,
                "permissionMode": bot.permission_mode,
                "paused": bot.paused,
                "isBuiltin": bot.is_builtin,
                "linkedWorkspaces": bot.linked_workspaces,
                "roomBindings": bot.room_bindings,
                "activeChatThreadId": bot.active_chat_thread_id,
                "activeAcpSessionKey": bot.active_acp_session_key,
            })
        })
        .collect();
    Ok(json!({
        "accountScope": ctx.account_scope,
        "boundBotId": ctx.bot_id,
        "count": summaries.len(),
        "bots": summaries,
    }))
}

fn tool_bot_home_read(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let requested = optional_single_line_string(map, "botId", MAX_IDENTIFIER_CHARS)?
        .unwrap_or_else(|| ctx.bot_id.clone());
    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let target = resolve_bot_by_ref(&bots, &requested)
        .ok_or_else(|| ToolFailure::not_found(format!("Bot not found: '{requested}'")))?;
    let snapshot =
        bot_registry::read_bot_home_in_root(&ctx.data_dir, &ctx.account_scope, &target.id)
            .map_err(ToolFailure::storage)?;
    serde_json::to_value(snapshot)
        .map_err(|err| ToolFailure::storage(format!("Failed to serialize BotHomeSnapshot: {err}")))
}

fn tool_bot_memory_append(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let requested_bot = optional_single_line_string(map, "botId", MAX_IDENTIFIER_CHARS)?
        .unwrap_or_else(|| ctx.bot_id.clone());
    let line = require_single_line_string(map, "line", MAX_MEMORY_LINE_CHARS)?;
    let source = optional_single_line_string(map, "source", MAX_MEMORY_SOURCE_CHARS)?;

    if let Some(secret_kind) = bot_registry::detect_secret_pattern(&line) {
        return Err(ToolFailure::secret_rejected(format!(
            "Refused to append secret pattern ({secret_kind}) to MEMORY.md"
        )));
    }
    if let Some(ref src) = source {
        if let Some(secret_kind) = bot_registry::detect_secret_pattern(src) {
            return Err(ToolFailure::secret_rejected(format!(
                "Refused to append secret pattern ({secret_kind}) in source field"
            )));
        }
    }

    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let target = resolve_bot_by_ref(&bots, &requested_bot)
        .ok_or_else(|| ToolFailure::not_found(format!("Bot not found: '{requested_bot}'")))?;

    let snapshot =
        bot_registry::read_bot_home_in_root(&ctx.data_dir, &ctx.account_scope, &target.id)
            .map_err(ToolFailure::storage)?;

    let date = today_utc_ymd();
    let bullet = match source {
        Some(ref src) => format!("- {date} {line} · from: {src}"),
        None => format!("- {date} {line}"),
    };

    let next_memory = if snapshot.memory_content.is_empty() {
        format!("{bullet}\n")
    } else if snapshot.memory_content.ends_with('\n') {
        format!("{}{bullet}\n", snapshot.memory_content)
    } else {
        format!("{}\n{bullet}\n", snapshot.memory_content)
    };

    let updated = bot_registry::write_bot_home_in_root(
        &ctx.data_dir,
        bot_registry::BotHomeWriteInput {
            account_scope: ctx.account_scope.clone(),
            bot_id: target.id.clone(),
            soul_content: None, // Strictly preserve SOUL.md untouched.
            memory_content: Some(next_memory),
            reason: Some(format!("{}:memory_append", ctx.bridge_source.as_str())),
        },
    )
    .map_err(ToolFailure::storage)?;

    Ok(json!({
        "ok": true,
        "botId": updated.bot_id,
        "slug": updated.slug,
        "appendedLine": bullet,
        "memoryPath": updated.memory_path,
        "undoCount": updated.undo_count,
        "lastUpdatedAt": updated.last_updated_at,
    }))
}

fn tool_bot_mailbox_list(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let dispatch_id = optional_single_line_string(map, "dispatchId", MAX_IDENTIFIER_CHARS)?;
    let status = optional_single_line_string(map, "status", 32)?;
    if let Some(ref st) = status {
        if !matches!(
            st.as_str(),
            "pending" | "delivered" | "resolved" | "rejected_stale"
        ) {
            return Err(ToolFailure::invalid(format!(
                "Unsupported mailbox status '{st}' (expected pending|delivered|resolved|rejected_stale)"
            )));
        }
    }
    let limit = optional_u32_arg(map, "limit", 1, MAX_MAILBOX_LIST_LIMIT)?
        .unwrap_or(DEFAULT_MAILBOX_LIST_LIMIT);

    let db_path = mailbox_db_path(&ctx.data_dir);
    let messages = dispatch_mailbox::list_mailbox_messages_at(
        &db_path,
        Some(dispatch_mailbox::MailboxListFilter {
            dispatch_id,
            status,
            limit: Some(limit),
            ..Default::default()
        }),
    )
    .map_err(ToolFailure::storage)?;

    Ok(json!({
        "count": messages.len(),
        "messages": messages,
    }))
}

fn tool_bot_mailbox_send(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let requested_dispatch_id =
        optional_single_line_string(map, "dispatchId", MAX_IDENTIFIER_CHARS)?;
    let to_bot_ref = optional_single_line_string(map, "toBot", MAX_IDENTIFIER_CHARS)?;
    let raw_kind = optional_single_line_string(map, "kind", 32)?;
    let (sqlite_kind, collaboration_kind) = map_mailbox_send_kind(raw_kind.as_deref())?;
    let subject = optional_single_line_string(map, "subject", MAX_SUBJECT_CHARS)?;
    let body = require_multiline_string(map, "body", MAX_MAILBOX_BODY_TEXT_BYTES)?;
    let default_hops = if to_bot_ref.is_some() { 1 } else { 0 };
    let hop_count = parse_hop_count(map, default_hops)?;

    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let origin_bot = resolve_active_origin_bot(&bots, &ctx.bot_id)?;

    let target_bot = match to_bot_ref {
        Some(ref raw_target) => {
            let resolved = resolve_bot_by_ref(&bots, raw_target).ok_or_else(|| {
                ToolFailure::not_found(format!("Target Bot not found: '{raw_target}'"))
            })?;
            if resolved.paused {
                return Err(ToolFailure::paused(format!(
                    "Target Bot '{}' ({}) is paused and cannot receive messages",
                    resolved.name, resolved.id
                )));
            }
            if resolved.id == origin_bot.id {
                return Err(ToolFailure::self_loop(format!(
                    "Bot '{}' cannot send a mailbox message to itself",
                    origin_bot.id
                )));
            }
            Some(resolved)
        }
        None => None,
    };

    let recipient_id = target_bot
        .map(|bot| bot.id.clone())
        .unwrap_or_else(|| "coordinator".to_string());
    let summary = subject
        .clone()
        .unwrap_or_else(|| truncate_summary(&body, 200));

    let mut body_obj = Map::new();
    body_obj.insert("summary".to_string(), Value::String(summary));
    if let Some(ref subj) = subject {
        body_obj.insert("subject".to_string(), Value::String(subj.clone()));
    }
    body_obj.insert("detail".to_string(), Value::String(body.clone()));
    body_obj.insert("body".to_string(), Value::String(body));
    body_obj.insert(
        "bridgeSource".to_string(),
        Value::String(ctx.bridge_source.as_str().to_string()),
    );
    if let Some(collab) = collaboration_kind {
        body_obj.insert(
            "collaborationKind".to_string(),
            Value::String(collab.to_string()),
        );
    }
    body_obj.insert(
        "botRouting".to_string(),
        json!({
            "originBotId": origin_bot.id,
            "targetBotId": target_bot.map(|b| b.id.as_str()),
            "originThreadId": origin_bot.active_chat_thread_id,
            "originAcpSessionKey": origin_bot.active_acp_session_key,
            "hopCount": hop_count,
            "handoffKind": if target_bot.is_some() { Value::String("bot_to_bot".to_string()) } else { Value::Null },
            "workspaceRoot": Value::Null,
        }),
    );

    let body_json = serde_json::to_string(&Value::Object(body_obj))
        .map_err(|err| ToolFailure::storage(format!("Failed to encode mailbox body: {err}")))?;
    if body_json.len() > dispatch_mailbox::MAILBOX_MAX_BODY_BYTES {
        return Err(ToolFailure::invalid(format!(
            "Encoded mailbox body exceeds maximum size ({} bytes)",
            dispatch_mailbox::MAILBOX_MAX_BODY_BYTES
        )));
    }

    let now_ms = now_epoch_ms();
    let db_path = mailbox_db_path(&ctx.data_dir);
    let default_task_id = match target_bot {
        Some(target) => format!("bot-collab:{}:{}", origin_bot.slug, target.slug),
        None => format!("bot-bridge:{}", origin_bot.slug),
    };
    let authority = ensure_bridge_dispatch_authority(
        &db_path,
        requested_dispatch_id,
        default_task_id,
        "bot-bridge",
        now_ms,
    )?;

    let record = dispatch_mailbox::send_mailbox_message_at(
        &db_path,
        dispatch_mailbox::MailboxSendInput {
            id: None,
            thread_id: None,
            task_id: authority.task_id,
            dispatch_id: authority.dispatch_id,
            kind: sqlite_kind.to_string(),
            sender_id: origin_bot.id.clone(),
            recipient_id,
            incarnation: Some(authority.incarnation),
            session_id: authority.session_id,
            pane_key: authority.pane_key,
            body_json,
            reply_to_id: None,
        },
        now_ms,
    )
    .map_err(ToolFailure::storage)?;

    Ok(json!({
        "ok": true,
        "messageId": record.id,
        "threadId": record.thread_id,
        "taskId": record.task_id,
        "dispatchId": record.dispatch_id,
        "kind": record.kind,
        "collaborationKind": collaboration_kind,
        "fromBotId": origin_bot.id,
        "toBotId": target_bot.map(|b| b.id.as_str()),
        "recipientId": record.recipient_id,
        "hopCount": hop_count,
        "status": record.status,
        "createdAt": record.created_at,
    }))
}

fn tool_bot_delegate_worker(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let title = require_single_line_string(map, "title", MAX_TITLE_CHARS)?;
    let prompt = require_multiline_string(map, "prompt", MAX_PROMPT_BYTES)?;
    let raw_workspace = require_single_line_string(map, "workspaceRoot", MAX_WORKSPACE_PATH_CHARS)?;
    let workspace_root = validate_workspace_root(&raw_workspace)?;
    let agent_id = optional_single_line_string(map, "agentId", MAX_IDENTIFIER_CHARS)?;
    let runtime = optional_single_line_string(map, "runtime", 16)?;
    if let Some(ref rt) = runtime {
        if !matches!(rt.as_str(), "acp" | "codex") {
            return Err(ToolFailure::invalid(format!(
                "Unsupported runtime '{rt}' (expected acp|codex)"
            )));
        }
    }
    let requested_autonomy = optional_single_line_string(map, "autonomyMode", 32)?;
    if let Some(ref mode) = requested_autonomy {
        if autonomy_rank(mode).is_none() {
            return Err(ToolFailure::invalid(format!(
                "Unsupported autonomyMode '{mode}' (expected readonly|confirm|autonomous)"
            )));
        }
    }
    let isolate_worktree = optional_bool_arg(map, "isolateWorktree")?;
    let todo_id = optional_single_line_string(map, "todoId", MAX_IDENTIFIER_CHARS)?;
    let acceptance = optional_acceptance_arg(map)?;
    let hop_count = parse_hop_count(map, 0)?;

    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let origin_bot = resolve_active_origin_bot(&bots, &ctx.bot_id)?;
    let effective_autonomy =
        cap_autonomy_mode(requested_autonomy.as_deref(), &origin_bot.permission_mode);

    let mut payload = Map::new();
    payload.insert("title".to_string(), Value::String(title.clone()));
    payload.insert("prompt".to_string(), Value::String(prompt));
    payload.insert(
        "workspaceRoot".to_string(),
        Value::String(workspace_root.clone()),
    );
    payload.insert(
        "autonomyMode".to_string(),
        Value::String(effective_autonomy.to_string()),
    );
    if let Some(ref aid) = agent_id {
        payload.insert("agentId".to_string(), Value::String(aid.clone()));
    }
    if let Some(ref rt) = runtime {
        payload.insert("runtime".to_string(), Value::String(rt.clone()));
    }
    if let Some(isolate) = isolate_worktree {
        payload.insert("isolateWorktree".to_string(), Value::Bool(isolate));
    }
    if let Some(ref tid) = todo_id {
        payload.insert("todoId".to_string(), Value::String(tid.clone()));
    }
    if let Some(ref acc) = acceptance {
        payload.insert(
            "acceptance".to_string(),
            Value::Array(acc.iter().cloned().map(Value::String).collect()),
        );
    }

    let envelope = json!({
        "summary": format!("Delegate worker: {title}"),
        "toRole": "coordinator",
        "accountScope": ctx.account_scope,
        "bridgeAction": "delegate_worker",
        "bridgeSource": ctx.bridge_source.as_str(),
        "originBotId": origin_bot.id,
        "hopCount": hop_count,
        "payload": Value::Object(payload),
    });
    let body_json = serde_json::to_string(&envelope).map_err(|err| {
        ToolFailure::storage(format!("Failed to encode delegate envelope: {err}"))
    })?;
    if body_json.len() > dispatch_mailbox::MAILBOX_MAX_BODY_BYTES {
        return Err(ToolFailure::invalid(format!(
            "Worker delegation envelope exceeds maximum size ({} bytes)",
            dispatch_mailbox::MAILBOX_MAX_BODY_BYTES
        )));
    }

    let now_ms = now_epoch_ms();
    let db_path = mailbox_db_path(&ctx.data_dir);
    let task_id = todo_id
        .clone()
        .unwrap_or_else(|| format!("bridge-delegate:{}", origin_bot.slug));
    let authority =
        ensure_bridge_dispatch_authority(&db_path, None, task_id, "bridge-delegate", now_ms)?;

    let record = dispatch_mailbox::send_mailbox_message_at(
        &db_path,
        dispatch_mailbox::MailboxSendInput {
            id: None,
            thread_id: None,
            task_id: authority.task_id,
            dispatch_id: authority.dispatch_id,
            kind: "gate".to_string(),
            sender_id: origin_bot.id.clone(),
            recipient_id: "coordinator".to_string(),
            incarnation: Some(authority.incarnation),
            session_id: authority.session_id,
            pane_key: authority.pane_key,
            body_json,
            reply_to_id: None,
        },
        now_ms,
    )
    .map_err(ToolFailure::storage)?;

    let capped = requested_autonomy
        .as_deref()
        .is_some_and(|req| req != effective_autonomy);

    Ok(json!({
        "ok": true,
        "queued": true,
        "bridgeAction": "delegate_worker",
        "messageId": record.id,
        "dispatchId": record.dispatch_id,
        "originBotId": origin_bot.id,
        "autonomyMode": effective_autonomy,
        "requestedAutonomyMode": requested_autonomy,
        "cappedByPermissionMode": capped,
        "workspaceRoot": workspace_root,
        "hopCount": hop_count,
        "status": record.status,
    }))
}

fn tool_bot_handover_workspace(
    ctx: &BotRuntimeContext,
    args: &Value,
) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let target_bot_ref = require_single_line_string(map, "targetBot", MAX_IDENTIFIER_CHARS)?;
    let raw_workspace = require_single_line_string(map, "workspaceRoot", MAX_WORKSPACE_PATH_CHARS)?;
    let workspace_root = validate_workspace_root(&raw_workspace)?;
    let worker_session_key =
        optional_single_line_string(map, "workerSessionKey", MAX_IDENTIFIER_CHARS)?;
    let native_session_id =
        optional_single_line_string(map, "nativeSessionId", MAX_IDENTIFIER_CHARS)?;
    let todo_id = optional_single_line_string(map, "todoId", MAX_IDENTIFIER_CHARS)?;
    let summary = optional_multiline_string(map, "summary", MAX_SUMMARY_CHARS)?;
    let hop_count = parse_hop_count(map, 0)?;

    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let origin_bot = resolve_active_origin_bot(&bots, &ctx.bot_id)?;
    let target_bot = resolve_bot_by_ref(&bots, &target_bot_ref).ok_or_else(|| {
        ToolFailure::not_found(format!("Target Bot not found: '{target_bot_ref}'"))
    })?;
    if target_bot.paused {
        return Err(ToolFailure::paused(format!(
            "Target Bot '{}' ({}) is paused and cannot accept workspace handover",
            target_bot.name, target_bot.id
        )));
    }
    if target_bot.id == origin_bot.id {
        return Err(ToolFailure::self_loop(format!(
            "Bot '{}' cannot hand over a workspace to itself",
            origin_bot.id
        )));
    }

    let effective_summary = summary.clone().unwrap_or_else(|| {
        format!(
            "Handover workspace {workspace_root} from {} to {}",
            origin_bot.name, target_bot.name
        )
    });

    let mut payload = Map::new();
    payload.insert(
        "targetBot".to_string(),
        Value::String(target_bot.id.clone()),
    );
    payload.insert(
        "targetBotSlug".to_string(),
        Value::String(target_bot.slug.clone()),
    );
    payload.insert(
        "workspaceRoot".to_string(),
        Value::String(workspace_root.clone()),
    );
    if let Some(ref wsk) = worker_session_key {
        payload.insert("workerSessionKey".to_string(), Value::String(wsk.clone()));
    }
    if let Some(ref nsid) = native_session_id {
        payload.insert("nativeSessionId".to_string(), Value::String(nsid.clone()));
    }
    if let Some(ref tid) = todo_id {
        payload.insert("todoId".to_string(), Value::String(tid.clone()));
    }
    if let Some(ref sum) = summary {
        payload.insert("summary".to_string(), Value::String(sum.clone()));
    }

    let envelope = json!({
        "summary": effective_summary,
        "toRole": "coordinator",
        "accountScope": ctx.account_scope,
        "bridgeAction": "handover_workspace",
        "bridgeSource": ctx.bridge_source.as_str(),
        "originBotId": origin_bot.id,
        "hopCount": hop_count,
        "payload": Value::Object(payload),
    });
    let body_json = serde_json::to_string(&envelope).map_err(|err| {
        ToolFailure::storage(format!("Failed to encode handover envelope: {err}"))
    })?;

    let now_ms = now_epoch_ms();
    let db_path = mailbox_db_path(&ctx.data_dir);
    let task_id = todo_id
        .clone()
        .unwrap_or_else(|| format!("bridge-handover:{}", target_bot.slug));
    let authority =
        ensure_bridge_dispatch_authority(&db_path, None, task_id, "bridge-handover", now_ms)?;

    let record = dispatch_mailbox::send_mailbox_message_at(
        &db_path,
        dispatch_mailbox::MailboxSendInput {
            id: None,
            thread_id: None,
            task_id: authority.task_id,
            dispatch_id: authority.dispatch_id,
            kind: "gate".to_string(),
            sender_id: origin_bot.id.clone(),
            recipient_id: "coordinator".to_string(),
            incarnation: Some(authority.incarnation),
            session_id: authority.session_id,
            pane_key: authority.pane_key,
            body_json,
            reply_to_id: None,
        },
        now_ms,
    )
    .map_err(ToolFailure::storage)?;

    Ok(json!({
        "ok": true,
        "queued": true,
        "bridgeAction": "handover_workspace",
        "messageId": record.id,
        "dispatchId": record.dispatch_id,
        "originBotId": origin_bot.id,
        "targetBotId": target_bot.id,
        "targetBotSlug": target_bot.slug,
        "targetBotName": target_bot.name,
        "workspaceRoot": workspace_root,
        "hopCount": hop_count,
        "status": record.status,
    }))
}

fn tool_bot_propose_create(ctx: &BotRuntimeContext, args: &Value) -> Result<Value, ToolFailure> {
    let map = require_object(args)?;
    let name = require_single_line_string(map, "name", MAX_NAME_CHARS)?;
    let purpose = require_multiline_string(map, "purpose", MAX_PURPOSE_CHARS * 4)?;
    if purpose.chars().count() > MAX_PURPOSE_CHARS {
        return Err(ToolFailure::invalid(format!(
            "purpose exceeds maximum length ({MAX_PURPOSE_CHARS} chars)"
        )));
    }
    let explicit_slug = optional_single_line_string(map, "slug", 64)?;
    let template_id = optional_single_line_string(map, "templateId", MAX_TEMPLATE_ID_CHARS)?;
    let engine_kind = optional_single_line_string(map, "engineKind", 32)?
        .unwrap_or_else(|| "pi_butler".to_string());
    if !matches!(engine_kind.as_str(), "pi_butler" | "codex" | "acp") {
        return Err(ToolFailure::invalid(format!(
            "Unsupported engineKind '{engine_kind}' (expected pi_butler|codex|acp)"
        )));
    }
    let permission_mode = optional_single_line_string(map, "permissionMode", 32)?
        .unwrap_or_else(|| "confirm".to_string());
    if autonomy_rank(&permission_mode).is_none() {
        return Err(ToolFailure::invalid(format!(
            "Unsupported permissionMode '{permission_mode}' (expected readonly|confirm|autonomous)"
        )));
    }

    if let Some(secret_kind) = bot_registry::detect_secret_pattern(&name) {
        return Err(ToolFailure::secret_rejected(format!(
            "Refused Bot creation proposal: secret pattern ({secret_kind}) detected in name"
        )));
    }
    if let Some(secret_kind) = bot_registry::detect_secret_pattern(&purpose) {
        return Err(ToolFailure::secret_rejected(format!(
            "Refused Bot creation proposal: secret pattern ({secret_kind}) detected in purpose"
        )));
    }
    if let Some(ref raw_slug) = explicit_slug {
        if let Some(secret_kind) = bot_registry::detect_secret_pattern(raw_slug) {
            return Err(ToolFailure::secret_rejected(format!(
                "Refused Bot creation proposal: secret pattern ({secret_kind}) detected in slug"
            )));
        }
    }
    if let Some(ref tid) = template_id {
        if let Some(secret_kind) = bot_registry::detect_secret_pattern(tid) {
            return Err(ToolFailure::secret_rejected(format!(
                "Refused Bot creation proposal: secret pattern ({secret_kind}) detected in templateId"
            )));
        }
    }

    let slug = normalize_proposed_slug(&name, explicit_slug.as_deref())?;
    if let Some(secret_kind) = bot_registry::detect_secret_pattern(&slug) {
        return Err(ToolFailure::secret_rejected(format!(
            "Refused Bot creation proposal: secret pattern ({secret_kind}) detected in normalized slug"
        )));
    }

    let bots = bot_registry::list_bots_in_root(&ctx.data_dir, &ctx.account_scope)
        .map_err(ToolFailure::storage)?;
    let origin_bot = resolve_active_origin_bot(&bots, &ctx.bot_id)?;

    let proposal = json!({
        "name": name,
        "slug": slug,
        "purpose": purpose,
        "templateId": template_id,
        "engineKind": engine_kind,
        "permissionMode": permission_mode,
    });

    let envelope = json!({
        "summary": format!("Propose creating Bot \"{name}\" ({slug})"),
        "toRole": "coordinator",
        "accountScope": ctx.account_scope,
        "bridgeAction": "propose_create",
        "bridgeSource": ctx.bridge_source.as_str(),
        "originBotId": origin_bot.id,
        "hopCount": 0,
        "payload": proposal,
    });
    let body_json = serde_json::to_string(&envelope).map_err(|err| {
        ToolFailure::storage(format!("Failed to encode proposal envelope: {err}"))
    })?;

    let now_ms = now_epoch_ms();
    let db_path = mailbox_db_path(&ctx.data_dir);
    let authority = ensure_bridge_dispatch_authority(
        &db_path,
        None,
        format!("bridge-propose:{slug}"),
        "bridge-propose",
        now_ms,
    )?;

    let record = dispatch_mailbox::send_mailbox_message_at(
        &db_path,
        dispatch_mailbox::MailboxSendInput {
            id: None,
            thread_id: None,
            task_id: authority.task_id,
            dispatch_id: authority.dispatch_id,
            kind: "gate".to_string(),
            sender_id: origin_bot.id.clone(),
            recipient_id: "coordinator".to_string(),
            incarnation: Some(authority.incarnation),
            session_id: authority.session_id,
            pane_key: authority.pane_key,
            body_json,
            reply_to_id: None,
        },
        now_ms,
    )
    .map_err(ToolFailure::storage)?;

    Ok(json!({
        "accepted": true,
        "requiresOwnerConfirmation": true,
        "messageId": record.id,
        "dispatchId": record.dispatch_id,
        "proposal": proposal,
    }))
}

fn call_tool(ctx: &BotRuntimeContext, name: &str, args: &Value) -> Result<Value, ToolFailure> {
    match name {
        "rocketx_bot_list" => tool_bot_list(ctx, args),
        "rocketx_bot_home_read" => tool_bot_home_read(ctx, args),
        "rocketx_bot_memory_append" => tool_bot_memory_append(ctx, args),
        "rocketx_bot_mailbox_list" => tool_bot_mailbox_list(ctx, args),
        "rocketx_bot_mailbox_send" => tool_bot_mailbox_send(ctx, args),
        "rocketx_bot_delegate_worker" => tool_bot_delegate_worker(ctx, args),
        "rocketx_bot_handover_workspace" => tool_bot_handover_workspace(ctx, args),
        "rocketx_bot_propose_create" => tool_bot_propose_create(ctx, args),
        _ => Err(ToolFailure::invalid(format!(
            "Unknown Bot MCP tool: {name}"
        ))),
    }
}

// ---- JSON-RPC 2.0 MCP Handler & Bounded Stdio Transport ----

fn handle_jsonrpc(ctx: &BotRuntimeContext, message: Value) -> Option<Value> {
    if !message.is_object() {
        return Some(mcp::error(Value::Null, -32600, "Invalid Request"));
    }
    let id_opt = message.get("id");
    let method_opt = message.get("method");
    let Some(id) = id_opt.cloned() else {
        return match method_opt.and_then(Value::as_str) {
            Some(m) if !m.is_empty() => None,
            _ => Some(mcp::error(Value::Null, -32600, "Invalid Request")),
        };
    };
    let method = match method_opt.and_then(Value::as_str) {
        Some(m) if !m.is_empty() => m,
        _ => return Some(mcp::error(id, -32600, "Invalid Request")),
    };
    if method == "notifications/initialized" {
        return None;
    }
    match method {
        "initialize" => Some(mcp::response(
            id,
            json!({
                "protocolVersion": mcp::MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {
                    "name": BOT_MCP_SERVER_NAME,
                    "title": "RocketX Unified Bot Bridge",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Engine-agnostic RocketX Bot coordination, Bot Home memory, DispatchMailbox, and Worker delegation tools."
            }),
        )),
        "ping" => Some(mcp::response(id, json!({}))),
        "tools/list" => Some(mcp::response(id, tools_schema())),
        "tools/call" => {
            let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(val) => val.clone(),
            };
            Some(mcp::response(
                id,
                match call_tool(ctx, name, &args) {
                    Ok(value) => success_mcp_result(value),
                    Err(failure) => failure.to_mcp_result(),
                },
            ))
        }
        _ => Some(mcp::error(
            id,
            -32601,
            format!("Method not found: {method}"),
        )),
    }
}

enum BoundedLine {
    Eof,
    Line(String),
    TooLong,
    InvalidUtf8,
}

fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<BoundedLine> {
    let mut collected = Vec::new();
    let mut saw_any_byte = false;
    let mut exceeded = false;

    loop {
        let buf = match reader.fill_buf() {
            Ok(buf) => buf,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if buf.is_empty() {
            if !saw_any_byte {
                return Ok(BoundedLine::Eof);
            }
            break;
        }
        saw_any_byte = true;

        if let Some(newline_pos) = buf.iter().position(|&b| b == b'\n') {
            if !exceeded {
                let chunk = &buf[..newline_pos];
                if collected.len() + chunk.len() > max_bytes {
                    exceeded = true;
                    collected.clear();
                } else {
                    collected.extend_from_slice(chunk);
                }
            }
            reader.consume(newline_pos + 1);
            break;
        }

        let len = buf.len();
        if !exceeded {
            if collected.len() + len > max_bytes {
                exceeded = true;
                collected.clear();
            } else {
                collected.extend_from_slice(buf);
            }
        }
        reader.consume(len);
    }

    if exceeded {
        return Ok(BoundedLine::TooLong);
    }
    if collected.last() == Some(&b'\r') {
        collected.pop();
    }
    match String::from_utf8(collected) {
        Ok(line) => Ok(BoundedLine::Line(line)),
        Err(_) => Ok(BoundedLine::InvalidUtf8),
    }
}

fn run_stdio_io<R: BufRead, W: Write>(
    ctx: &BotRuntimeContext,
    mut reader: R,
    mut writer: W,
) -> Result<(), String> {
    loop {
        match read_bounded_line(&mut reader, MAX_STDIO_LINE_BYTES)
            .map_err(|err| format!("Failed to read Bot MCP stdio frame: {err}"))?
        {
            BoundedLine::Eof => break,
            BoundedLine::TooLong => {
                let err = mcp::error(
                    Value::Null,
                    -32600,
                    format!(
                        "Request line exceeds {} KiB limit",
                        MAX_STDIO_LINE_BYTES / 1024
                    ),
                );
                writeln!(writer, "{err}").map_err(|e| e.to_string())?;
                writer.flush().map_err(|e| e.to_string())?;
            }
            BoundedLine::InvalidUtf8 => {
                let err = mcp::error(Value::Null, -32700, "Parse error: invalid UTF-8");
                writeln!(writer, "{err}").map_err(|e| e.to_string())?;
                writer.flush().map_err(|e| e.to_string())?;
            }
            BoundedLine::Line(line) => {
                if line.trim().is_empty() {
                    continue;
                }
                let message: Value = match serde_json::from_str(&line) {
                    Ok(val) => val,
                    Err(_) => {
                        let err = mcp::error(Value::Null, -32700, "Parse error");
                        writeln!(writer, "{err}").map_err(|e| e.to_string())?;
                        writer.flush().map_err(|e| e.to_string())?;
                        continue;
                    }
                };
                if let Some(reply) = handle_jsonrpc(ctx, message) {
                    writeln!(writer, "{reply}").map_err(|e| e.to_string())?;
                    writer.flush().map_err(|e| e.to_string())?;
                }
            }
        }
    }
    Ok(())
}

/// Entry point invoked from `main.rs` when `--bot-mcp` is present.
pub fn run_stdio(args: &[String]) -> Result<(), String> {
    let ctx = parse_mcp_runtime_context(args, |key| std::env::var(key).ok())?;
    let stdin = io::stdin();
    let stdout = io::stdout();
    run_stdio_io(&ctx, stdin.lock(), stdout.lock())
}

// ---- One-Shot CLI (`--bot-cli`) ----

fn take_flag_value<'a>(
    tokens: &'a [String],
    index: &mut usize,
    flag: &str,
) -> Result<Option<String>, String> {
    let token = &tokens[*index];
    if token == flag {
        let value = tokens
            .get(*index + 1)
            .ok_or_else(|| format!("Missing value for {flag}"))?;
        *index += 2;
        return Ok(Some(value.clone()));
    }
    let prefix = format!("{flag}=");
    if let Some(rest) = token.strip_prefix(&prefix) {
        *index += 1;
        return Ok(Some(rest.to_string()));
    }
    Ok(None)
}

fn parse_u64_cli(flag: &str, raw: &str) -> Result<u64, String> {
    raw.trim()
        .parse::<u64>()
        .map_err(|_| format!("Invalid non-negative integer for {flag}: '{raw}'"))
}

fn parse_bool_cli(flag: &str, raw: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Ok(true),
        "false" | "0" | "no" => Ok(false),
        _ => Err(format!("Invalid boolean for {flag}: '{raw}'")),
    }
}

fn is_value_taking_sub_flag(flag: &str) -> bool {
    matches!(
        flag,
        "--bot-id"
            | "--line"
            | "--source"
            | "--dispatch-id"
            | "--status"
            | "--limit"
            | "--body"
            | "--to-bot"
            | "--kind"
            | "--subject"
            | "--hop-count"
            | "--title"
            | "--prompt"
            | "--workspace-root"
            | "--autonomy"
            | "--autonomy-mode"
            | "--agent-id"
            | "--runtime"
            | "--todo-id"
            | "--acceptance"
            | "--target-bot"
            | "--summary"
            | "--worker-session-key"
            | "--native-session-id"
            | "--name"
            | "--purpose"
            | "--slug"
            | "--template-id"
            | "--engine-kind"
            | "--permission-mode"
    )
}

fn execute_cli_from<F>(args: &[String], env_lookup: F) -> Result<Value, String>
where
    F: Fn(&str) -> Option<String>,
{
    let mut cli_data_dir: Option<String> = None;
    let mut cli_scope: Option<String> = None;
    let mut global_bot_id: Option<String> = None;
    let mut subcommand: Option<String> = None;
    let mut sub_tokens: Vec<String> = Vec::new();
    let mut expect_sub_value = false;

    let mut i = 0;
    if args.first().is_some_and(|arg| !arg.starts_with('-')) {
        i = 1;
    }

    while i < args.len() {
        let token = args[i].as_str();
        if subcommand.is_none() {
            if token == BOT_CLI_FLAG {
                i += 1;
                continue;
            }
            if let Some(val) = take_flag_value(args, &mut i, "--data-dir")? {
                cli_data_dir = Some(val);
                continue;
            }
            if let Some(val) = take_flag_value(args, &mut i, "--account-scope")? {
                cli_scope = Some(val);
                continue;
            }
            if let Some(val) = take_flag_value(args, &mut i, "--bot-id")? {
                global_bot_id = Some(val);
                continue;
            }
            if token.starts_with('-') {
                return Err(format!("Unknown global flag for --bot-cli: {token}"));
            }
            subcommand = Some(token.to_string());
            i += 1;
        } else {
            if expect_sub_value {
                sub_tokens.push(args[i].clone());
                expect_sub_value = false;
                i += 1;
                continue;
            }
            // Also allow global --data-dir / --account-scope after subcommand for ergonomics,
            // except when immediately following a value-taking subcommand flag.
            if let Some(val) = take_flag_value(args, &mut i, "--data-dir")? {
                cli_data_dir = Some(val);
                continue;
            }
            if let Some(val) = take_flag_value(args, &mut i, "--account-scope")? {
                cli_scope = Some(val);
                continue;
            }
            expect_sub_value = is_value_taking_sub_flag(token);
            sub_tokens.push(args[i].clone());
            i += 1;
        }
    }

    let sub = subcommand.ok_or_else(|| {
        "Missing --bot-cli subcommand (expected list|home-read|memory-append|mailbox-list|mailbox-send|delegate-worker|handover-workspace|propose-create)".to_string()
    })?;

    let ctx = build_runtime_context(
        cli_data_dir,
        cli_scope,
        global_bot_id,
        env_lookup,
        BridgeSource::BotCli,
    )?;

    let (tool_name, tool_args) = parse_cli_subcommand(&sub, &sub_tokens)?;
    call_tool(&ctx, tool_name, &tool_args).map_err(|failure| failure.message)
}

fn parse_cli_subcommand(sub: &str, tokens: &[String]) -> Result<(&'static str, Value), String> {
    let mut obj = Map::new();
    let mut i = 0;

    match sub {
        "list" => {
            if !tokens.is_empty() {
                return Err(format!("Unexpected arguments for 'list': {}", tokens[0]));
            }
            Ok(("rocketx_bot_list", Value::Object(obj)))
        }
        "home-read" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--bot-id")? {
                    obj.insert("botId".to_string(), Value::String(val));
                    continue;
                }
                return Err(format!("Unknown argument for 'home-read': {}", tokens[i]));
            }
            Ok(("rocketx_bot_home_read", Value::Object(obj)))
        }
        "memory-append" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--line")? {
                    obj.insert("line".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--source")? {
                    obj.insert("source".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--bot-id")? {
                    obj.insert("botId".to_string(), Value::String(val));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'memory-append': {}",
                    tokens[i]
                ));
            }
            Ok(("rocketx_bot_memory_append", Value::Object(obj)))
        }
        "mailbox-list" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--dispatch-id")? {
                    obj.insert("dispatchId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--status")? {
                    obj.insert("status".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--limit")? {
                    let num = parse_u64_cli("--limit", &val)?;
                    obj.insert("limit".to_string(), Value::Number(num.into()));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'mailbox-list': {}",
                    tokens[i]
                ));
            }
            Ok(("rocketx_bot_mailbox_list", Value::Object(obj)))
        }
        "mailbox-send" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--body")? {
                    obj.insert("body".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--to-bot")? {
                    obj.insert("toBot".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--kind")? {
                    obj.insert("kind".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--subject")? {
                    obj.insert("subject".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--dispatch-id")? {
                    obj.insert("dispatchId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--hop-count")? {
                    let num = parse_u64_cli("--hop-count", &val)?;
                    obj.insert("hopCount".to_string(), Value::Number(num.into()));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'mailbox-send': {}",
                    tokens[i]
                ));
            }
            Ok(("rocketx_bot_mailbox_send", Value::Object(obj)))
        }
        "delegate-worker" => {
            let mut acceptance: Vec<Value> = Vec::new();
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--title")? {
                    obj.insert("title".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--prompt")? {
                    obj.insert("prompt".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--workspace-root")? {
                    obj.insert("workspaceRoot".to_string(), Value::String(val));
                    continue;
                }
                if tokens[i] == "--isolate-worktree" {
                    obj.insert("isolateWorktree".to_string(), Value::Bool(true));
                    i += 1;
                    continue;
                }
                if let Some(rest) = tokens[i].strip_prefix("--isolate-worktree=") {
                    let flag = parse_bool_cli("--isolate-worktree", rest)?;
                    obj.insert("isolateWorktree".to_string(), Value::Bool(flag));
                    i += 1;
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--autonomy")? {
                    obj.insert("autonomyMode".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--autonomy-mode")? {
                    obj.insert("autonomyMode".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--agent-id")? {
                    obj.insert("agentId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--runtime")? {
                    obj.insert("runtime".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--todo-id")? {
                    obj.insert("todoId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--acceptance")? {
                    acceptance.push(Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--hop-count")? {
                    let num = parse_u64_cli("--hop-count", &val)?;
                    obj.insert("hopCount".to_string(), Value::Number(num.into()));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'delegate-worker': {}",
                    tokens[i]
                ));
            }
            if !acceptance.is_empty() {
                obj.insert("acceptance".to_string(), Value::Array(acceptance));
            }
            Ok(("rocketx_bot_delegate_worker", Value::Object(obj)))
        }
        "handover-workspace" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--target-bot")? {
                    obj.insert("targetBot".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--workspace-root")? {
                    obj.insert("workspaceRoot".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--summary")? {
                    obj.insert("summary".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--worker-session-key")? {
                    obj.insert("workerSessionKey".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--native-session-id")? {
                    obj.insert("nativeSessionId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--todo-id")? {
                    obj.insert("todoId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--hop-count")? {
                    let num = parse_u64_cli("--hop-count", &val)?;
                    obj.insert("hopCount".to_string(), Value::Number(num.into()));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'handover-workspace': {}",
                    tokens[i]
                ));
            }
            Ok(("rocketx_bot_handover_workspace", Value::Object(obj)))
        }
        "propose-create" => {
            while i < tokens.len() {
                if let Some(val) = take_flag_value(tokens, &mut i, "--name")? {
                    obj.insert("name".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--purpose")? {
                    obj.insert("purpose".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--slug")? {
                    obj.insert("slug".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--template-id")? {
                    obj.insert("templateId".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--engine-kind")? {
                    obj.insert("engineKind".to_string(), Value::String(val));
                    continue;
                }
                if let Some(val) = take_flag_value(tokens, &mut i, "--permission-mode")? {
                    obj.insert("permissionMode".to_string(), Value::String(val));
                    continue;
                }
                return Err(format!(
                    "Unknown argument for 'propose-create': {}",
                    tokens[i]
                ));
            }
            Ok(("rocketx_bot_propose_create", Value::Object(obj)))
        }
        other => Err(format!(
            "Unknown --bot-cli subcommand '{other}' (expected list|home-read|memory-append|mailbox-list|mailbox-send|delegate-worker|handover-workspace|propose-create)"
        )),
    }
}

/// Entry point invoked from `main.rs` when `--bot-cli` is present.
pub fn run_cli(args: &[String]) -> Result<(), String> {
    let result = execute_cli_from(args, |key| std::env::var(key).ok())?;
    let encoded = serde_json::to_string_pretty(&result)
        .map_err(|err| format!("Failed to encode CLI JSON output: {err}"))?;
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{encoded}").map_err(|err| err.to_string())?;
    stdout.flush().map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::Cursor;

    struct TempDataDir(PathBuf);

    impl TempDataDir {
        fn new(label: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("rcx-bot-mcp-{label}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("create temp data dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn str(&self) -> String {
            crate::native::process::host_path(&self.0)
        }
    }

    impl Drop for TempDataDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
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
            crate::native::process::hidden_command("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        }
    }

    fn make_ctx(dir: &TempDataDir, scope: &str, bot_id: &str) -> BotRuntimeContext {
        BotRuntimeContext {
            data_dir: dir.path().to_path_buf(),
            account_scope: scope.to_string(),
            bot_id: bot_id.to_string(),
            bridge_source: BridgeSource::BotMcp,
        }
    }

    fn create_peer_bot(
        dir: &TempDataDir,
        scope: &str,
        name: &str,
        slug: &str,
        permission_mode: &str,
    ) -> bot_registry::BotProfileRecord {
        bot_registry::create_bot_in_root(
            dir.path(),
            bot_registry::BotCreateInput {
                account_scope: scope.to_string(),
                name: name.to_string(),
                slug: Some(slug.to_string()),
                purpose: Some(format!("Purpose for {name}")),
                avatar_emoji: None,
                avatar_color: None,
                engine_kind: Some("acp".to_string()),
                engine_agent_id: None,
                model_override: None,
                permission_mode: Some(permission_mode.to_string()),
                room_bindings: None,
                mcp_servers: None,
                routine_ids: None,
                linked_workspaces: None,
                template_id: None,
                soul_content: None,
                memory_content: None,
            },
        )
        .expect("create peer bot")
    }

    fn pause_bot(dir: &TempDataDir, scope: &str, bot_id: &str) {
        bot_registry::update_bot_in_root(
            dir.path(),
            bot_registry::BotUpdateInput {
                account_scope: scope.to_string(),
                bot_id: bot_id.to_string(),
                name: None,
                purpose: None,
                avatar_emoji: None,
                avatar_color: None,
                engine_kind: None,
                engine_agent_id: None,
                model_override: None,
                permission_mode: None,
                paused: Some(true),
                room_bindings: None,
                mcp_servers: None,
                routine_ids: None,
                linked_workspaces: None,
                active_chat_thread_id: None,
                active_acp_session_key: None,
                template_id: None,
            },
        )
        .expect("pause bot");
    }

    fn svec(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn utc_date_conversion_handles_epoch_and_leap_years() {
        assert_eq!(utc_date_ymd_from_epoch_secs(0), "1970-01-01");
        // 2000-02-29 00:00:00 UTC = 11016 days * 86400
        assert_eq!(utc_date_ymd_from_epoch_secs(11_016 * 86_400), "2000-02-29");
        // 2024-02-29 12:00:00 UTC = 19782 days * 86400 + 43200
        assert_eq!(
            utc_date_ymd_from_epoch_secs(19_782 * 86_400 + 43_200),
            "2024-02-29"
        );
    }

    #[test]
    fn mode_detection_distinguishes_mcp_cli_and_flag_values() {
        assert!(is_bot_mcp_cli_mode(&svec(&[
            "rocketx",
            "--bot-mcp",
            "--data-dir",
            "/tmp/d"
        ])));
        assert!(!is_bot_cli_mode(&svec(&[
            "rocketx",
            "--bot-mcp",
            "--data-dir",
            "/tmp/d"
        ])));
        assert!(is_bot_cli_mode(&svec(&[
            "rocketx",
            "--bot-cli",
            "memory-append",
            "--line",
            "--bot-mcp"
        ])));
        assert!(!is_bot_mcp_cli_mode(&svec(&[
            "rocketx",
            "--bot-cli",
            "memory-append",
            "--line",
            "--bot-mcp"
        ])));
        assert!(!is_bot_mcp_cli_mode(&svec(&["rocketx"])));
        assert!(!is_bot_cli_mode(&svec(&["rocketx"])));
    }

    #[test]
    fn runtime_context_validates_args_env_fallbacks_and_symlink_data_dir() {
        let dir = TempDataDir::new("ctx");
        let empty_env = |_: &str| None;

        // Explicit flags
        let ctx = parse_mcp_runtime_context(
            &svec(&[
                "rocketx",
                "--bot-mcp",
                "--data-dir",
                &dir.str(),
                "--account-scope",
                "alice@rc.local",
                "--bot-id",
                "bot:ops",
            ]),
            empty_env,
        )
        .unwrap();
        assert_eq!(ctx.data_dir, dir.path());
        assert_eq!(ctx.account_scope, "alice@rc.local");
        assert_eq!(ctx.bot_id, "bot:ops");

        // Env fallbacks + defaults
        let mut env_map = HashMap::new();
        env_map.insert(ENV_BOT_DATA_DIR, dir.str());
        let env_ctx = parse_mcp_runtime_context(&svec(&["rocketx", "--bot-mcp"]), |k| {
            env_map.get(k).cloned()
        })
        .unwrap();
        assert_eq!(env_ctx.account_scope, "local");
        assert_eq!(env_ctx.bot_id, bot_registry::BUILTIN_BUTLER_ID);

        // Traversal, control chars, relative path rejected
        let parent_escape = format!("{}/../escape", dir.str());
        assert!(validate_data_dir(&parent_escape).is_err());
        assert!(validate_data_dir(&format!("{}\0bad", dir.str())).is_err());
        assert!(validate_data_dir("relative/path").is_err());
        assert!(validate_account_scope("bad\nscope", false).is_err());
        assert!(validate_account_scope(&"a".repeat(257), false).is_err());

        // Symlinked/junctioned data-dir must be rejected
        let link_parent = TempDataDir::new("ctx-link");
        let link_path = link_parent.path().join("linked-data");
        if create_test_dir_link(dir.path(), &link_path) {
            let link_str = crate::native::process::host_path(&link_path);
            let err = validate_data_dir(&link_str).unwrap_err();
            assert!(
                err.to_lowercase().contains("symlink") || err.to_lowercase().contains("reparse"),
                "expected symlink rejection, got: {err}"
            );
        }
    }

    #[test]
    fn mcp_initialize_ping_notification_tools_list_and_bounded_stdio() {
        let dir = TempDataDir::new("mcp-proto");
        let ctx = make_ctx(&dir, "alice@local", bot_registry::BUILTIN_BUTLER_ID);

        let init = handle_jsonrpc(
            &ctx,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
        )
        .unwrap();
        assert_eq!(init["result"]["protocolVersion"], mcp::MCP_PROTOCOL_VERSION);
        assert_eq!(init["result"]["serverInfo"]["name"], "rocketx_bot");

        // notifications/initialized produces no response
        assert!(handle_jsonrpc(
            &ctx,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .is_none());

        let ping = handle_jsonrpc(&ctx, json!({"jsonrpc":"2.0","id":2,"method":"ping"})).unwrap();
        assert_eq!(ping["result"], json!({}));

        let listed =
            handle_jsonrpc(&ctx, json!({"jsonrpc":"2.0","id":3,"method":"tools/list"})).unwrap();
        let tools = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 8);
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, BOT_MCP_TOOL_NAMES.to_vec());

        // Bounded stdio stream: valid request + notification + oversized line (> 512 KiB) + next valid request
        let huge_line = "x".repeat(MAX_STDIO_LINE_BYTES + 1024);
        let input = format!(
            "{}\n{}\n{huge_line}\n{}\n",
            json!({"jsonrpc":"2.0","id":10,"method":"ping"}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":11,"method":"ping"}),
        );
        let mut output = Vec::new();
        run_stdio_io(&ctx, Cursor::new(input.into_bytes()), &mut output).unwrap();
        let out_str = String::from_utf8(output).unwrap();
        let lines: Vec<Value> = out_str
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 3, "expected 2 pings + 1 oversized error");
        assert_eq!(lines[0]["id"], 10);
        assert_eq!(lines[1]["error"]["code"], -32600);
        assert_eq!(lines[2]["id"], 11);
    }

    #[test]
    fn mcp_all_eight_tools_roundtrip_against_real_temp_data_dir() {
        let dir = TempDataDir::new("all-8");
        let scope = "team@rocketx.local";
        let reviewer = create_peer_bot(&dir, scope, "Code Reviewer", "reviewer", "confirm");
        let ctx = make_ctx(&dir, scope, bot_registry::BUILTIN_BUTLER_ID);

        let invoke = |name: &str, arguments: Value| -> Value {
            let res = handle_jsonrpc(
                &ctx,
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": { "name": name, "arguments": arguments }
                }),
            )
            .unwrap();
            assert_eq!(
                res["result"]["isError"], false,
                "tool {name} failed: {}",
                res["result"]["structuredContent"]
            );
            res["result"]["structuredContent"].clone()
        };

        // 1. rocketx_bot_list
        let list = invoke("rocketx_bot_list", json!({}));
        assert_eq!(list["count"], 2);
        let bots = list["bots"].as_array().unwrap();
        assert!(bots
            .iter()
            .any(|b| b["id"] == "bot:butler" && b["isBuiltin"] == true));
        assert!(bots
            .iter()
            .any(|b| b["slug"] == "reviewer" && b["engineKind"] == "acp"));
        assert!(
            bots[0].get("homeDir").is_none(),
            "summary must be sanitized"
        );

        // 2. rocketx_bot_home_read
        let home_before = invoke("rocketx_bot_home_read", json!({}));
        assert_eq!(home_before["botId"], "bot:butler");
        let original_soul = home_before["soulContent"].as_str().unwrap().to_string();
        assert!(!original_soul.is_empty());

        // 3. rocketx_bot_memory_append (preserves SOUL.md untouched)
        let appended = invoke(
            "rocketx_bot_memory_append",
            json!({ "line": "Prefer cargo check --locked before merge", "source": "claude-code" }),
        );
        assert_eq!(appended["ok"], true);
        let appended_line = appended["appendedLine"].as_str().unwrap();
        assert!(appended_line.starts_with("- "));
        assert!(
            appended_line.contains("Prefer cargo check --locked before merge · from: claude-code")
        );
        let home_after = invoke("rocketx_bot_home_read", json!({}));
        assert_eq!(
            home_after["soulContent"].as_str().unwrap(),
            original_soul,
            "SOUL.md must remain untouched"
        );
        assert!(home_after["memoryContent"]
            .as_str()
            .unwrap()
            .contains(appended_line));

        // 5. rocketx_bot_mailbox_send (auto-registers synthetic bridge dispatch)
        let sent = invoke(
            "rocketx_bot_mailbox_send",
            json!({
                "toBot": "Code Reviewer",
                "kind": "handoff",
                "subject": "Review PR #42",
                "body": "Please audit bot_mcp.rs changes",
                "hopCount": 1
            }),
        );
        assert_eq!(sent["ok"], true);
        assert_eq!(sent["kind"], "gate");
        assert_eq!(sent["collaborationKind"], "handoff");
        assert_eq!(sent["toBotId"], reviewer.id);
        let sent_dispatch_id = sent["dispatchId"].as_str().unwrap().to_string();

        // 4. rocketx_bot_mailbox_list
        let mailbox = invoke(
            "rocketx_bot_mailbox_list",
            json!({ "dispatchId": sent_dispatch_id, "status": "pending", "limit": 10 }),
        );
        assert_eq!(mailbox["count"], 1);
        assert_eq!(mailbox["messages"][0]["recipientId"], reviewer.id);

        // 6. rocketx_bot_delegate_worker
        let delegated = invoke(
            "rocketx_bot_delegate_worker",
            json!({
                "title": "Run verification suite",
                "prompt": "Run cargo test and summarize results",
                "workspaceRoot": "/workspace/rocketx",
                "runtime": "acp",
                "agentId": "claude-code",
                "autonomyMode": "autonomous",
                "isolateWorktree": true,
                "acceptance": ["All tests pass"]
            }),
        );
        assert_eq!(delegated["ok"], true);
        assert_eq!(delegated["queued"], true);
        // Built-in Butler default permissionMode is "confirm", so "autonomous" must be capped!
        assert_eq!(delegated["autonomyMode"], "confirm");
        assert_eq!(delegated["cappedByPermissionMode"], true);

        // Verify DispatchMailbox envelope structure for delegate_worker
        let del_msgs = invoke(
            "rocketx_bot_mailbox_list",
            json!({ "dispatchId": delegated["dispatchId"] }),
        );
        assert_eq!(del_msgs["count"], 1);
        assert_eq!(del_msgs["messages"][0]["kind"], "gate");
        assert_eq!(del_msgs["messages"][0]["recipientId"], "coordinator");
        let del_body: Value =
            serde_json::from_str(del_msgs["messages"][0]["bodyJson"].as_str().unwrap()).unwrap();
        assert_eq!(del_body["bridgeAction"], "delegate_worker");
        assert_eq!(del_body["bridgeSource"], "bot_mcp");
        assert_eq!(del_body["originBotId"], "bot:butler");
        assert_eq!(del_body["hopCount"], 0);
        assert_eq!(del_body["payload"]["autonomyMode"], "confirm");
        assert_eq!(del_body["payload"]["isolateWorktree"], true);

        // 7. rocketx_bot_handover_workspace
        let handover = invoke(
            "rocketx_bot_handover_workspace",
            json!({
                "targetBot": "reviewer",
                "workspaceRoot": "/workspace/rocketx",
                "workerSessionKey": "acp-sess-1",
                "todoId": "todo-99",
                "summary": "Ready for security review"
            }),
        );
        assert_eq!(handover["ok"], true);
        assert_eq!(handover["targetBotId"], reviewer.id);
        let ho_msgs = invoke(
            "rocketx_bot_mailbox_list",
            json!({ "dispatchId": handover["dispatchId"] }),
        );
        let ho_body: Value =
            serde_json::from_str(ho_msgs["messages"][0]["bodyJson"].as_str().unwrap()).unwrap();
        assert_eq!(ho_body["bridgeAction"], "handover_workspace");
        assert_eq!(ho_body["payload"]["targetBot"], reviewer.id);
        assert_eq!(ho_body["payload"]["workerSessionKey"], "acp-sess-1");

        // 8. rocketx_bot_propose_create (never creates a Bot directly)
        let proposed = invoke(
            "rocketx_bot_propose_create",
            json!({
                "name": "Release Ops",
                "purpose": "Track release checklists and CI health",
                "templateId": "release-manager",
                "engineKind": "codex",
                "permissionMode": "readonly"
            }),
        );
        assert_eq!(proposed["accepted"], true);
        assert_eq!(proposed["requiresOwnerConfirmation"], true);
        assert_eq!(proposed["proposal"]["slug"], "release-ops");
        assert_eq!(proposed["proposal"]["engineKind"], "codex");
        assert_eq!(proposed["proposal"]["permissionMode"], "readonly");

        // Confirm bot count did NOT increase (proposal only)
        let list_after = invoke("rocketx_bot_list", json!({}));
        assert_eq!(list_after["count"], 2);
    }

    #[test]
    fn secret_refusal_in_memory_append_and_propose_create() {
        let dir = TempDataDir::new("secrets");
        let scope = "sec@local";
        let ctx = make_ctx(&dir, scope, bot_registry::BUILTIN_BUTLER_ID);

        for secret in [
            "token sk-1234567890abcdef",
            "ghp_1234567890abcdef",
            "Bearer supersecrettoken123",
            "-----BEGIN PRIVATE KEY-----",
        ] {
            let err = call_tool(
                &ctx,
                "rocketx_bot_memory_append",
                &json!({ "line": secret }),
            )
            .unwrap_err();
            assert_eq!(err.reason, "secret_rejected");
        }

        // Control chars and > 2000 chars refused in memory_append
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_memory_append",
                &json!({ "line": "line1\nline2" })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_memory_append",
                &json!({ "line": "a".repeat(2001) })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );

        // Secret in propose_create name or purpose refused; reserved slug "butler" refused
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "Key sk-1234567890abcdef", "purpose": "Helper" })
            )
            .unwrap_err()
            .reason,
            "secret_rejected"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "Ops Helper", "purpose": "Uses ghp_1234567890abcdef" })
            )
            .unwrap_err()
            .reason,
            "secret_rejected"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "Butler", "purpose": "Attempt to hijack builtin slug" })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );
    }

    #[test]
    fn paused_bot_self_loop_hop_cap_and_autonomy_capping_enforced() {
        let dir = TempDataDir::new("guards");
        let scope = "guards@local";
        let peer = create_peer_bot(&dir, scope, "Paused Peer", "paused-peer", "readonly");
        pause_bot(&dir, scope, &peer.id);
        let readonly_bot = create_peer_bot(&dir, scope, "Audit Bot", "audit-bot", "readonly");

        let butler_ctx = make_ctx(&dir, scope, bot_registry::BUILTIN_BUTLER_ID);
        let paused_ctx = make_ctx(&dir, scope, &peer.id);
        let readonly_ctx = make_ctx(&dir, scope, &readonly_bot.id);

        // Paused target refused in mailbox_send & handover_workspace
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_mailbox_send",
                &json!({ "toBot": "paused-peer", "body": "ping" })
            )
            .unwrap_err()
            .reason,
            "bot_paused"
        );
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_handover_workspace",
                &json!({ "targetBot": "paused-peer", "workspaceRoot": "/repo" })
            )
            .unwrap_err()
            .reason,
            "bot_paused"
        );

        // Paused origin refused in delegate_worker, mailbox_send, handover_workspace
        assert_eq!(
            call_tool(
                &paused_ctx,
                "rocketx_bot_delegate_worker",
                &json!({ "title": "t", "prompt": "p", "workspaceRoot": "/repo" })
            )
            .unwrap_err()
            .reason,
            "bot_paused"
        );
        assert_eq!(
            call_tool(
                &paused_ctx,
                "rocketx_bot_mailbox_send",
                &json!({ "toBot": "butler", "body": "hi" })
            )
            .unwrap_err()
            .reason,
            "bot_paused"
        );

        // Self-loop refused
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_mailbox_send",
                &json!({ "toBot": "butler", "body": "self" })
            )
            .unwrap_err()
            .reason,
            "self_loop"
        );
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_handover_workspace",
                &json!({ "targetBot": "butler", "workspaceRoot": "/repo" })
            )
            .unwrap_err()
            .reason,
            "self_loop"
        );

        // Hop cap (> 4) refused across mailbox_send, delegate_worker, handover_workspace
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_mailbox_send",
                &json!({ "toBot": "audit-bot", "body": "too deep", "hopCount": 5 })
            )
            .unwrap_err()
            .reason,
            "hop_limit_exceeded"
        );
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_delegate_worker",
                &json!({ "title": "t", "prompt": "p", "workspaceRoot": "/repo", "hopCount": 5 })
            )
            .unwrap_err()
            .reason,
            "hop_limit_exceeded"
        );
        assert_eq!(
            call_tool(
                &butler_ctx,
                "rocketx_bot_handover_workspace",
                &json!({ "targetBot": "audit-bot", "workspaceRoot": "/repo", "hopCount": 5 })
            )
            .unwrap_err()
            .reason,
            "hop_limit_exceeded"
        );

        // Autonomy capping: readonly origin requesting autonomous -> capped to readonly
        let capped = call_tool(
            &readonly_ctx,
            "rocketx_bot_delegate_worker",
            &json!({
                "title": "Inspect logs",
                "prompt": "Read test output",
                "workspaceRoot": "/repo",
                "autonomyMode": "autonomous"
            }),
        )
        .unwrap();
        assert_eq!(capped["autonomyMode"], "readonly");
        assert_eq!(capped["cappedByPermissionMode"], true);
    }

    #[test]
    fn cli_subcommands_execute_end_to_end_and_tag_bot_cli_source() {
        let dir = TempDataDir::new("cli");
        let scope = "cli@local";
        let peer = create_peer_bot(&dir, scope, "QA Bot", "qa-bot", "confirm");
        let d = dir.str();
        let no_env = |_: &str| None;

        let list = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "list",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(list["count"], 2);

        let home = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "home-read",
                "--bot-id",
                "qa-bot",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(home["botId"], peer.id);

        let mem = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "memory-append",
                "--line",
                "CLI note recorded",
                "--source",
                "pty",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(mem["ok"], true);

        let sent = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "mailbox-send",
                "--to-bot",
                "qa-bot",
                "--kind",
                "question",
                "--subject",
                "Smoke check",
                "--body",
                "Run checks",
                "--hop-count",
                "1",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(sent["toBotId"], peer.id);

        let listed_mbx = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "mailbox-list",
                "--dispatch-id",
                sent["dispatchId"].as_str().unwrap(),
                "--status",
                "pending",
                "--limit",
                "5",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(listed_mbx["count"], 1);

        let delegated = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "delegate-worker",
                "--title",
                "Fix bug",
                "--prompt",
                "Patch parser",
                "--workspace-root",
                "/repo/app",
                "--isolate-worktree",
                "--autonomy",
                "autonomous",
                "--agent-id",
                "codex",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(delegated["autonomyMode"], "confirm");
        let del_mbx = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "mailbox-list",
                "--dispatch-id",
                delegated["dispatchId"].as_str().unwrap(),
            ]),
            no_env,
        )
        .unwrap();
        let del_body: Value =
            serde_json::from_str(del_mbx["messages"][0]["bodyJson"].as_str().unwrap()).unwrap();
        assert_eq!(del_body["bridgeSource"], "bot_cli");

        let handover = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "handover-workspace",
                "--target-bot",
                "qa-bot",
                "--workspace-root",
                "/repo/app",
                "--summary",
                "Ready for QA",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(handover["targetBotId"], peer.id);

        let proposed = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "propose-create",
                "--name",
                "Docs Writer",
                "--purpose",
                "Maintain API docs",
                "--template-id",
                "docs-curator",
            ]),
            no_env,
        )
        .unwrap();
        assert_eq!(proposed["accepted"], true);
        assert_eq!(proposed["requiresOwnerConfirmation"], true);
        assert_eq!(proposed["proposal"]["slug"], "docs-writer");
    }

    #[test]
    fn build_bot_bridge_launch_config_matches_exact_contract() {
        let dir = TempDataDir::new("launch-cfg");
        let exe = std::env::current_exe().unwrap();

        let with_bot =
            build_bot_bridge_launch_config(&exe, dir.path(), "user@rc.local", Some("bot:ops"))
                .unwrap();
        assert_eq!(with_bot.server_name, "rocketx_bot");
        assert_eq!(with_bot.account_scope, "user@rc.local");
        assert_eq!(with_bot.bot_id.as_deref(), Some("bot:ops"));
        assert_eq!(with_bot.tool_names.len(), 8);
        assert_eq!(
            with_bot.mcp_args,
            vec![
                "--bot-mcp".to_string(),
                "--data-dir".to_string(),
                dir.str(),
                "--account-scope".to_string(),
                "user@rc.local".to_string(),
                "--bot-id".to_string(),
                "bot:ops".to_string(),
            ]
        );
        assert_eq!(with_bot.cli_args[0], "--bot-cli");
        assert_eq!(
            with_bot.env.get(ENV_BOT_MCP_COMMAND).map(String::as_str),
            Some(with_bot.command.as_str())
        );
        assert_eq!(
            with_bot.env.get(ENV_BOT_CLI_COMMAND).map(String::as_str),
            Some(with_bot.command.as_str())
        );
        assert_eq!(
            with_bot.env.get(ENV_BOT_DATA_DIR).map(String::as_str),
            Some(dir.str().as_str())
        );
        assert_eq!(
            with_bot.env.get(ENV_BOT_ACCOUNT_SCOPE).map(String::as_str),
            Some("user@rc.local")
        );
        assert_eq!(
            with_bot.env.get(ENV_BOT_ID).map(String::as_str),
            Some("bot:ops")
        );
        let parsed_args: Vec<String> =
            serde_json::from_str(with_bot.env.get(ENV_BOT_MCP_ARGS_JSON).unwrap()).unwrap();
        assert_eq!(parsed_args, with_bot.mcp_args);

        // Without bot_id and blank scope -> defaults scope to "local", omits ROCKETX_BOT_ID
        let without_bot = build_bot_bridge_launch_config(&exe, dir.path(), "  ", None).unwrap();
        assert_eq!(without_bot.account_scope, "local");
        assert_eq!(without_bot.bot_id, None);
        assert!(!without_bot.env.contains_key(ENV_BOT_ID));
        assert!(!without_bot.mcp_args.contains(&"--bot-id".to_string()));

        // Verify camelCase JSON wire shape
        let json_val = serde_json::to_value(&with_bot).unwrap();
        assert_eq!(json_val["serverName"], "rocketx_bot");
        assert!(json_val["mcpArgs"].is_array());
        assert!(json_val["cliArgs"].is_array());
        assert!(json_val["toolNames"].is_array());
    }

    #[test]
    fn adversarial_inputs_dispatch_registration_and_env_only_cli() {
        let dir = TempDataDir::new("adversarial");
        let scope = "adv@local";
        let peer = create_peer_bot(&dir, scope, "Ops Helper", "ops-helper", "confirm");
        let ctx = make_ctx(&dir, scope, bot_registry::BUILTIN_BUTLER_ID);

        // Regular file as --data-dir must be rejected
        let file_path = dir.path().join("not-a-dir.txt");
        fs::write(&file_path, "hi").unwrap();
        assert!(validate_data_dir(&crate::native::process::host_path(&file_path)).is_err());

        // Secret in memory_append source & NUL byte in line refused
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_memory_append",
                &json!({ "line": "normal note", "source": "sk-1234567890abcdef" })
            )
            .unwrap_err()
            .reason,
            "secret_rejected"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_memory_append",
                &json!({ "line": "has\0nul" })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );

        // NUL/control/traversal/oversized workspaceRoot rejected in delegate_worker & handover
        for bad_ws in [
            "/repo/../escape",
            "C:\\repo\\..\\escape",
            "/repo/\0bad",
            "/repo/\nbad",
            &format!("/{}", "a".repeat(MAX_WORKSPACE_PATH_CHARS + 1)),
        ] {
            assert_eq!(
                call_tool(
                    &ctx,
                    "rocketx_bot_delegate_worker",
                    &json!({ "title": "t", "prompt": "p", "workspaceRoot": bad_ws })
                )
                .unwrap_err()
                .reason,
                "invalid_argument",
                "delegate_worker must reject {bad_ws:?}"
            );
            assert_eq!(
                call_tool(
                    &ctx,
                    "rocketx_bot_handover_workspace",
                    &json!({ "targetBot": "ops-helper", "workspaceRoot": bad_ws })
                )
                .unwrap_err()
                .reason,
                "invalid_argument",
                "handover_workspace must reject {bad_ws:?}"
            );
        }

        // Unregistered explicit dispatchId auto-registers synthetic bridge dispatch cleanly
        let auto_reg = call_tool(
            &ctx,
            "rocketx_bot_mailbox_send",
            &json!({
                "dispatchId": "custom-unregistered-dispatch",
                "toBot": "ops-helper",
                "kind": "gate",
                "body": "auto-registered gate",
                "hopCount": 4
            }),
        )
        .unwrap();
        assert_eq!(auto_reg["dispatchId"], "custom-unregistered-dispatch");
        assert_eq!(auto_reg["hopCount"], 4);

        // Reusing an already-registered dispatchId succeeds without stale-authority error
        let reused = call_tool(
            &ctx,
            "rocketx_bot_mailbox_send",
            &json!({
                "dispatchId": "custom-unregistered-dispatch",
                "toBot": "ops-helper",
                "kind": "worker_done",
                "body": "follow-up on registered dispatch"
            }),
        )
        .unwrap();
        assert_eq!(reused["dispatchId"], "custom-unregistered-dispatch");
        assert_eq!(reused["kind"], "worker_done");

        // propose_create: explicit reserved slug, Windows reserved name, secret templateId, CJK name
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "Helper", "slug": "butler", "purpose": "p" })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "CON", "purpose": "Windows reserved" })
            )
            .unwrap_err()
            .reason,
            "invalid_argument"
        );
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({
                    "name": "Safe Bot",
                    "purpose": "Safe purpose",
                    "templateId": "ghp_1234567890abcdef"
                })
            )
            .unwrap_err()
            .reason,
            "secret_rejected"
        );
        let cjk_proposal = call_tool(
            &ctx,
            "rocketx_bot_propose_create",
            &json!({ "name": "法务审查助手", "purpose": "协助合同审阅" }),
        )
        .unwrap();
        assert_eq!(cjk_proposal["proposal"]["slug"], "custom-bot");

        // Stdio error resilience: bad JSON + invalid UTF-8 + unknown method + unknown tool
        let mut raw_stream = Vec::new();
        raw_stream.extend_from_slice(b"not-json\n");
        raw_stream.extend_from_slice(&[0xff, 0xfe, b'\n']);
        raw_stream.extend_from_slice(
            format!(
                "{}\n",
                json!({"jsonrpc":"2.0","id":1,"method":"unknown/op"})
            )
            .as_bytes(),
        );
        raw_stream.extend_from_slice(
            format!(
                "{}\n",
                json!({
                    "jsonrpc":"2.0",
                    "id":2,
                    "method":"tools/call",
                    "params":{"name":"no_such_tool","arguments":{}}
                })
            )
            .as_bytes(),
        );
        let mut out_buf = Vec::new();
        run_stdio_io(&ctx, Cursor::new(raw_stream), &mut out_buf).unwrap();
        let replies: Vec<Value> = String::from_utf8(out_buf)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 4);
        assert_eq!(replies[0]["error"]["code"], -32700);
        assert_eq!(replies[1]["error"]["code"], -32700);
        assert_eq!(replies[2]["error"]["code"], -32601);
        assert_eq!(replies[3]["result"]["isError"], true);
        assert_eq!(
            replies[3]["result"]["structuredContent"]["reason"],
            "invalid_argument"
        );

        // One-shot CLI driven purely by ROCKETX_BOT_* env fallbacks (no CLI data-dir/scope/bot flags)
        let mut env_map = HashMap::new();
        env_map.insert(ENV_BOT_DATA_DIR, dir.str());
        env_map.insert(ENV_BOT_ACCOUNT_SCOPE, scope.to_string());
        env_map.insert(ENV_BOT_ID, peer.id.clone());
        let env_home = execute_cli_from(&svec(&["rocketx", "--bot-cli", "home-read"]), |k| {
            env_map.get(k).cloned()
        })
        .unwrap();
        assert_eq!(env_home["botId"], peer.id);
    }

    struct InterruptedOnceBufReader {
        interrupted_once: bool,
        inner: Cursor<Vec<u8>>,
    }

    impl io::Read for InterruptedOnceBufReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.inner.read(buf)
        }
    }

    impl BufRead for InterruptedOnceBufReader {
        fn fill_buf(&mut self) -> io::Result<&[u8]> {
            if !self.interrupted_once {
                self.interrupted_once = true;
                return Err(io::Error::from(io::ErrorKind::Interrupted));
            }
            self.inner.fill_buf()
        }

        fn consume(&mut self, amt: usize) {
            self.inner.consume(amt);
        }
    }

    #[test]
    fn qa_hardening_slug_secrets_scope_fence_trailing_slash_and_rpc_cli_edges() {
        let dir = TempDataDir::new("qa-hardening");
        let scope = "alice@rc.example.com";
        let peer = create_peer_bot(&dir, scope, "QA Peer", "qa-peer", "confirm");
        let ctx = make_ctx(&dir, scope, bot_registry::BUILTIN_BUTLER_ID);

        // 1. Secret check on explicit slug and normalized slug (including space->dash bypass)
        for bad_slug in ["sk-1234567890abcdef", "xoxb-1234567890abcdef"] {
            assert_eq!(
                call_tool(
                    &ctx,
                    "rocketx_bot_propose_create",
                    &json!({ "name": "Safe Name", "slug": bad_slug, "purpose": "Safe purpose" })
                )
                .unwrap_err()
                .reason,
                "secret_rejected",
                "explicit slug {bad_slug} must be rejected as secret"
            );
        }
        assert_eq!(
            call_tool(
                &ctx,
                "rocketx_bot_propose_create",
                &json!({ "name": "xoxb 1234567890abcdef", "purpose": "Safe purpose" })
            )
            .unwrap_err()
            .reason,
            "secret_rejected",
            "normalized slug forming a secret pattern must be rejected"
        );

        // 2. Cross-account-scope fence: top-level accountScope present in all 3 bridge envelopes
        let del = call_tool(
            &ctx,
            "rocketx_bot_delegate_worker",
            &json!({ "title": "Task", "prompt": "Do work", "workspaceRoot": "/repo" }),
        )
        .unwrap();
        let ho = call_tool(
            &ctx,
            "rocketx_bot_handover_workspace",
            &json!({ "targetBot": peer.slug, "workspaceRoot": "/repo" }),
        )
        .unwrap();
        let prop = call_tool(
            &ctx,
            "rocketx_bot_propose_create",
            &json!({ "name": "Scope Bot", "purpose": "Verify scope fence" }),
        )
        .unwrap();
        for dispatch_id in [
            del["dispatchId"].as_str().unwrap(),
            ho["dispatchId"].as_str().unwrap(),
            prop["dispatchId"].as_str().unwrap(),
        ] {
            let listed = call_tool(
                &ctx,
                "rocketx_bot_mailbox_list",
                &json!({ "dispatchId": dispatch_id }),
            )
            .unwrap();
            let body: Value =
                serde_json::from_str(listed["messages"][0]["bodyJson"].as_str().unwrap()).unwrap();
            assert_eq!(
                body["accountScope"], scope,
                "envelope for {dispatch_id} must carry top-level accountScope"
            );
        }

        // 3. Trailing-separator stripping & symlink refusal with trailing '/' and '\'
        assert_eq!(strip_trailing_separators("/"), "/");
        assert_eq!(strip_trailing_separators("///"), "/");
        assert_eq!(strip_trailing_separators(r"C:\"), r"C:\");
        assert_eq!(strip_trailing_separators(r"C:\\"), r"C:\");
        assert_eq!(strip_trailing_separators("/tmp/foo/"), "/tmp/foo");
        assert_eq!(strip_trailing_separators(r"C:\tmp\foo\"), r"C:\tmp\foo");

        let link_parent = TempDataDir::new("qa-trailing-link");
        let link_path = link_parent.path().join("linked-dir");
        if create_test_dir_link(dir.path(), &link_path) {
            let link_str = crate::native::process::host_path(&link_path);
            for variant in [
                format!("{link_str}/"),
                format!("{link_str}\\"),
                format!("{link_str}///"),
            ] {
                assert!(
                    validate_data_dir(&variant).is_err(),
                    "symlinked data-dir with trailing separator must be rejected: {variant}"
                );
            }
        }

        // 4. JSON-RPC edge cases: "arguments": null, missing/non-string method -> -32600
        let null_args_res = handle_jsonrpc(
            &ctx,
            json!({
                "jsonrpc": "2.0",
                "id": 100,
                "method": "tools/call",
                "params": { "name": "rocketx_bot_list", "arguments": null }
            }),
        )
        .unwrap();
        assert_eq!(null_args_res["result"]["isError"], false);

        for invalid_req in [
            json!({"jsonrpc": "2.0", "id": 101}),
            json!({"jsonrpc": "2.0", "id": 102, "method": 42}),
            json!({"jsonrpc": "2.0", "id": 103, "method": ""}),
            json!([1, 2, 3]),
        ] {
            let err_res = handle_jsonrpc(&ctx, invalid_req).unwrap();
            assert_eq!(err_res["error"]["code"], -32600);
        }

        // 5. read_bounded_line / run_stdio_io retries cleanly on io::ErrorKind::Interrupted
        let ping_line = format!(
            "{}\n",
            json!({"jsonrpc": "2.0", "id": 77, "method": "ping"})
        );
        let interrupted_reader = InterruptedOnceBufReader {
            interrupted_once: false,
            inner: Cursor::new(ping_line.into_bytes()),
        };
        let mut out_buf = Vec::new();
        run_stdio_io(&ctx, interrupted_reader, &mut out_buf).unwrap();
        let reply: Value =
            serde_json::from_str(String::from_utf8(out_buf).unwrap().trim()).unwrap();
        assert_eq!(reply["id"], 77);
        assert_eq!(reply["result"], json!({}));

        // 6. CLI does not intercept --data-dir / --account-scope when value of a subcommand flag
        let d = dir.str();
        let no_env = |_: &str| None;
        let mem1 = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
                "memory-append",
                "--line",
                "--data-dir",
            ]),
            no_env,
        )
        .unwrap();
        assert!(mem1["appendedLine"]
            .as_str()
            .unwrap()
            .ends_with(" --data-dir"));

        let mem2 = execute_cli_from(
            &svec(&[
                "rocketx",
                "--bot-cli",
                "memory-append",
                "--line",
                "--account-scope=literal-value",
                "--data-dir",
                &d,
                "--account-scope",
                scope,
            ]),
            no_env,
        )
        .unwrap();
        assert!(mem2["appendedLine"]
            .as_str()
            .unwrap()
            .ends_with(" --account-scope=literal-value"));
    }
}
