use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, OnceLock,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

const HOOK_TOKEN_HEADER: &str = "x-rocketx-hook-token";
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 64 * 1024;
const MAX_OSC_PAYLOAD_BYTES: usize = 4 * 1024;
const DEFAULT_PERMISSION_HOLD_SECS: u64 = 120;
/// Orca-style Hook Precedence staleness window: while an authoritative HTTP hook
/// has reported within the last 120s for a session/terminal/workspace, fallback
/// OSC 7501 terminal events must not overwrite or downgrade that state.
pub const HOOK_STALE_MS: u64 = 120_000;
const PRECEDENCE_PRUNE_THRESHOLD: usize = 256;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHookServerInfo {
    pub active: bool,
    pub port: u16,
    pub url: String,
    pub permission_url: String,
    pub token_header: String,
    pub token: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentHookEventPayload {
    pub source: String, // "hook" | "osc7501"
    pub provider: String,
    pub session_id: Option<String>,
    pub terminal_id: Option<String>,
    pub workspace_root: Option<String>,
    pub event_name: String,
    pub state: String, // "working" | "blocked" | "waiting" | "done" | "idle"
    pub tool_name: Option<String>,
    pub message: Option<String>,
    pub request_id: Option<String>,
    pub hold_permission: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_subagents: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_mode: Option<String>,
    pub timestamp_ms: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IncomingHookBody {
    provider: Option<String>,
    #[serde(alias = "session_id")]
    session_id: Option<String>,
    #[serde(alias = "terminal_id")]
    terminal_id: Option<String>,
    #[serde(alias = "workspace_root", alias = "cwd")]
    workspace_root: Option<String>,
    #[serde(alias = "eventName", alias = "hook_event_name", alias = "event_name")]
    event: Option<String>,
    state: Option<String>,
    #[serde(alias = "tool_name")]
    tool_name: Option<String>,
    message: Option<String>,
    #[serde(alias = "request_id")]
    request_id: Option<String>,
    #[serde(alias = "active_subagents")]
    active_subagents: Option<u32>,
    #[serde(alias = "working_mode")]
    working_mode: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionDecision {
    pub decision: String, // "allow" | "deny"
    pub reason: Option<String>,
}

struct PendingPermissionHold {
    decision: Mutex<Option<PermissionDecision>>,
    cvar: Condvar,
}

#[derive(Default, Debug)]
pub(crate) struct HookPrecedenceTracker {
    by_session: HashMap<String, i64>,
    by_terminal: HashMap<String, i64>,
    by_workspace: HashMap<String, i64>,
}

impl HookPrecedenceTracker {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn record_http_hook(
        &mut self,
        session_id: Option<&str>,
        terminal_id: Option<&str>,
        workspace_root: Option<&str>,
        timestamp_ms: i64,
    ) {
        if let Some(key) = normalize_id_key(session_id) {
            update_latest_timestamp(&mut self.by_session, key, timestamp_ms);
        }
        if let Some(key) = normalize_id_key(terminal_id) {
            update_latest_timestamp(&mut self.by_terminal, key, timestamp_ms);
        }
        if let Some(key) = normalize_workspace_key(workspace_root) {
            update_latest_timestamp(&mut self.by_workspace, key, timestamp_ms);
        }
        if self.by_session.len() + self.by_terminal.len() + self.by_workspace.len()
            > PRECEDENCE_PRUNE_THRESHOLD
        {
            self.prune_stale(timestamp_ms);
        }
    }

    pub(crate) fn record_payload(&mut self, payload: &AgentHookEventPayload) {
        if payload.source != "hook" {
            return;
        }
        self.record_http_hook(
            payload.session_id.as_deref(),
            payload.terminal_id.as_deref(),
            payload.workspace_root.as_deref(),
            payload.timestamp_ms,
        );
    }

    pub(crate) fn has_fresh_http_hook(
        &self,
        session_id: Option<&str>,
        terminal_id: Option<&str>,
        workspace_root: Option<&str>,
        now_ms: i64,
    ) -> bool {
        if let Some(key) = normalize_id_key(session_id) {
            if let Some(&last_ms) = self.by_session.get(&key) {
                if is_hook_fresh(last_ms, now_ms) {
                    return true;
                }
            }
        }
        if let Some(key) = normalize_id_key(terminal_id) {
            if let Some(&last_ms) = self.by_terminal.get(&key) {
                if is_hook_fresh(last_ms, now_ms) {
                    return true;
                }
            }
        }
        if let Some(key) = normalize_workspace_key(workspace_root) {
            if let Some(&last_ms) = self.by_workspace.get(&key) {
                if is_hook_fresh(last_ms, now_ms) {
                    return true;
                }
            }
        }
        false
    }

    pub(crate) fn should_suppress_osc_event(
        &self,
        event: &AgentHookEventPayload,
        now_ms: i64,
    ) -> bool {
        if event.source != "osc7501" {
            return false;
        }
        self.has_fresh_http_hook(
            event.session_id.as_deref(),
            event.terminal_id.as_deref(),
            event.workspace_root.as_deref(),
            now_ms,
        )
    }

    pub(crate) fn prune_stale(&mut self, now_ms: i64) {
        self.by_session
            .retain(|_, &mut last_ms| is_hook_fresh(last_ms, now_ms));
        self.by_terminal
            .retain(|_, &mut last_ms| is_hook_fresh(last_ms, now_ms));
        self.by_workspace
            .retain(|_, &mut last_ms| is_hook_fresh(last_ms, now_ms));
    }
}

fn is_hook_fresh(last_http_ms: i64, now_ms: i64) -> bool {
    now_ms.saturating_sub(last_http_ms) < HOOK_STALE_MS as i64
}

fn update_latest_timestamp(map: &mut HashMap<String, i64>, key: String, timestamp_ms: i64) {
    map.entry(key)
        .and_modify(|existing| {
            if timestamp_ms > *existing {
                *existing = timestamp_ms;
            }
        })
        .or_insert(timestamp_ms);
}

fn normalize_id_key(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn normalize_workspace_key(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let stripped = trimmed
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| trimmed.strip_prefix(r"\\?\").map(ToOwned::to_owned))
        .unwrap_or_else(|| trimmed.to_string());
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
    if is_windows_drive || normalized.starts_with("//") {
        normalized = normalized.to_ascii_lowercase();
    }
    Some(normalized)
}

static GLOBAL_HOOK_PRECEDENCE: OnceLock<Mutex<HookPrecedenceTracker>> = OnceLock::new();

fn global_hook_precedence() -> &'static Mutex<HookPrecedenceTracker> {
    GLOBAL_HOOK_PRECEDENCE.get_or_init(|| Mutex::new(HookPrecedenceTracker::new()))
}

struct HookServerInner {
    port: u16,
    token: String,
    shutdown: Arc<AtomicBool>,
    pending_permissions: Arc<Mutex<HashMap<String, Arc<PendingPermissionHold>>>>,
    precedence: Arc<Mutex<HookPrecedenceTracker>>,
}

pub struct AgentHookServerState {
    inner: Mutex<Option<HookServerInner>>,
}

impl Default for AgentHookServerState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn generate_hook_token() -> String {
    let mut bytes = [0u8; 32];
    if getrandom::fill(&mut bytes).is_err() {
        let u1 = uuid::Uuid::new_v4();
        let u2 = uuid::Uuid::new_v4();
        bytes[..16].copy_from_slice(u1.as_bytes());
        bytes[16..].copy_from_slice(u2.as_bytes());
    }
    let mut hex = String::with_capacity(64);
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub(crate) fn normalize_agent_state(raw_state: Option<&str>, raw_event: Option<&str>) -> String {
    if let Some(state) = raw_state.map(str::trim).filter(|s| !s.is_empty()) {
        match state.to_ascii_lowercase().as_str() {
            "working" | "running" | "in_progress" | "monitoring" | "busy" => {
                return "working".to_string()
            }
            "blocked" | "permission" | "permission_request" | "waiting_approval" => {
                return "blocked".to_string()
            }
            "waiting" | "waiting_input" | "question" | "ask" | "elicitation" => {
                return "waiting".to_string()
            }
            "done" | "completed" | "finished" | "stop" => return "done".to_string(),
            "idle" | "ready" => return "idle".to_string(),
            _ => {}
        }
    }

    if let Some(ev) = raw_event.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = ev.to_ascii_lowercase();
        if lower.contains("permission") || lower.contains("approval") || lower.contains("block") {
            return "blocked".to_string();
        }
        if lower.contains("question")
            || lower.contains("elicitation")
            || lower.contains("input")
            || lower.contains("wait")
        {
            return "waiting".to_string();
        }
        if lower.contains("stop")
            || lower.contains("turnend")
            || lower.contains("turn_end")
            || lower.contains("complete")
            || lower.contains("done")
        {
            return "done".to_string();
        }
        if lower.contains("start")
            || lower.contains("pretool")
            || lower.contains("tool")
            || lower.contains("work")
            || lower.contains("prompt")
        {
            return "working".to_string();
        }
    }

    "idle".to_string()
}

pub(crate) fn normalize_agent_state_with_subagents(
    raw_state: Option<&str>,
    raw_event: Option<&str>,
    active_subagents: Option<u32>,
    raw_working_mode: Option<&str>,
) -> (String, Option<String>) {
    let is_stop_event = raw_event
        .map(str::trim)
        .is_some_and(|ev| ev.eq_ignore_ascii_case("stop"));
    if is_stop_event && active_subagents.unwrap_or(0) > 0 {
        return ("working".to_string(), Some("monitoring".to_string()));
    }

    let state = normalize_agent_state(raw_state, raw_event);
    let working_mode = if state == "working" {
        let explicit_mode = raw_working_mode
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase());
        let state_is_monitoring = raw_state
            .map(str::trim)
            .is_some_and(|s| s.eq_ignore_ascii_case("monitoring"));
        if state_is_monitoring {
            Some("monitoring".to_string())
        } else {
            explicit_mode
        }
    } else {
        None
    };

    (state, working_mode)
}

/// Streaming parser for OSC 7501 sequences (`ESC ] 7501 ; <payload> BEL` or `ESC \`)
/// embedded in PTY output streams. Handles arbitrary chunk splits safely.
pub(crate) struct Osc7501Scanner {
    carry: String,
}

impl Osc7501Scanner {
    pub(crate) fn new() -> Self {
        Self {
            carry: String::new(),
        }
    }

    pub(crate) fn feed(
        &mut self,
        chunk: &str,
        terminal_id: &str,
        workspace_root: &str,
    ) -> Vec<AgentHookEventPayload> {
        let events = self.parse_chunk(chunk, terminal_id, workspace_root);
        if events.is_empty() {
            return events;
        }
        let now_ms = now_epoch_ms();
        let Ok(tracker) = global_hook_precedence().lock() else {
            return events;
        };
        events
            .into_iter()
            .filter(|ev| !tracker.should_suppress_osc_event(ev, now_ms))
            .collect()
    }

    pub(crate) fn feed_with_precedence(
        &mut self,
        chunk: &str,
        terminal_id: &str,
        workspace_root: &str,
        tracker: &HookPrecedenceTracker,
        now_ms: i64,
    ) -> Vec<AgentHookEventPayload> {
        self.parse_chunk(chunk, terminal_id, workspace_root)
            .into_iter()
            .filter(|ev| !tracker.should_suppress_osc_event(ev, now_ms))
            .collect()
    }

    fn parse_chunk(
        &mut self,
        chunk: &str,
        terminal_id: &str,
        workspace_root: &str,
    ) -> Vec<AgentHookEventPayload> {
        let mut combined = String::with_capacity(self.carry.len() + chunk.len());
        combined.push_str(&self.carry);
        combined.push_str(chunk);
        self.carry.clear();

        let mut events = Vec::new();
        let prefix = "\x1b]7501;";
        let mut search_from = 0usize;

        while let Some(rel_start) = combined[search_from..].find(prefix) {
            let start = search_from + rel_start;
            let body_start = start + prefix.len();
            let rest = &combined[body_start..];

            let bel_pos = rest.find('\x07').map(|pos| (pos, 1usize));
            let st_pos = rest.find("\x1b\\").map(|pos| (pos, 2usize));
            let term = match (bel_pos, st_pos) {
                (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };

            if let Some((end_rel, term_len)) = term {
                let raw_payload = &rest[..end_rel];
                if raw_payload.len() <= MAX_OSC_PAYLOAD_BYTES {
                    if let Some(ev) =
                        parse_osc_7501_payload(raw_payload, terminal_id, workspace_root)
                    {
                        events.push(ev);
                    }
                }
                search_from = body_start + end_rel + term_len;
            } else {
                // Keep unfinished OSC sequence in carry buffer if within cap.
                let trailing = &combined[start..];
                if trailing.len() <= MAX_OSC_PAYLOAD_BYTES + prefix.len() {
                    self.carry.push_str(trailing);
                }
                return events;
            }
        }

        // Preserve any partial prefix at the very end of the chunk (e.g. "\x1b]75").
        let tail_start = combined.len().saturating_sub(prefix.len() - 1);
        let tail_start = floor_char_boundary(&combined, tail_start);
        let tail = &combined[tail_start..];
        for i in 0..tail.len() {
            if !tail.is_char_boundary(i) {
                continue;
            }
            if prefix.starts_with(&tail[i..]) {
                self.carry.push_str(&tail[i..]);
                break;
            }
        }

        events
    }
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

pub(crate) fn parse_osc_7501_payload(
    raw: &str,
    terminal_id: &str,
    workspace_root: &str,
) -> Option<AgentHookEventPayload> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.starts_with('{') {
        if let Ok(parsed) = serde_json::from_str::<IncomingHookBody>(trimmed) {
            let (state, working_mode) = normalize_agent_state_with_subagents(
                parsed.state.as_deref(),
                parsed.event.as_deref(),
                parsed.active_subagents,
                parsed.working_mode.as_deref(),
            );
            return Some(AgentHookEventPayload {
                source: "osc7501".to_string(),
                provider: parsed.provider.unwrap_or_else(|| "terminal".to_string()),
                session_id: parsed.session_id,
                terminal_id: Some(
                    parsed
                        .terminal_id
                        .unwrap_or_else(|| terminal_id.to_string()),
                ),
                workspace_root: Some(
                    parsed
                        .workspace_root
                        .unwrap_or_else(|| workspace_root.to_string()),
                ),
                event_name: parsed.event.unwrap_or_else(|| "osc7501".to_string()),
                state,
                tool_name: parsed.tool_name,
                message: parsed.message,
                request_id: parsed.request_id,
                hold_permission: false,
                active_subagents: parsed.active_subagents,
                working_mode,
                timestamp_ms: now_epoch_ms(),
            });
        }
    }

    // Key-value format: `state=working;provider=claude;session=abc;message=Running tests`
    let mut provider = None;
    let mut session_id = None;
    let mut event_name = None;
    let mut state_raw = None;
    let mut tool_name = None;
    let mut message = None;
    let mut active_subagents = None;
    let mut working_mode_raw = None;

    for pair in trimmed.split(';') {
        let pair = pair.trim();
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "provider" | "agent" => provider = Some(val),
                "session" | "session_id" | "sessionid" => session_id = Some(val),
                "event" | "event_name" | "eventname" => event_name = Some(val),
                "state" | "status" => state_raw = Some(val),
                "tool" | "tool_name" => tool_name = Some(val),
                "message" | "msg" | "title" => message = Some(val),
                "active_subagents" | "activesubagents" | "subagents" => {
                    active_subagents = val.parse::<u32>().ok();
                }
                "working_mode" | "workingmode" | "mode" => working_mode_raw = Some(val),
                _ => {}
            }
        } else if state_raw.is_none() {
            state_raw = Some(pair.to_string());
        }
    }

    if state_raw.is_none() && event_name.is_none() {
        return None;
    }

    let (state, working_mode) = normalize_agent_state_with_subagents(
        state_raw.as_deref(),
        event_name.as_deref(),
        active_subagents,
        working_mode_raw.as_deref(),
    );
    Some(AgentHookEventPayload {
        source: "osc7501".to_string(),
        provider: provider.unwrap_or_else(|| "terminal".to_string()),
        session_id,
        terminal_id: Some(terminal_id.to_string()),
        workspace_root: Some(workspace_root.to_string()),
        event_name: event_name.unwrap_or_else(|| "osc7501".to_string()),
        state,
        tool_name,
        message,
        request_id: None,
        hold_permission: false,
        active_subagents,
        working_mode,
        timestamp_ms: now_epoch_ms(),
    })
}

fn write_http_response(stream: &mut TcpStream, status: u16, reason: &str, body_json: &str) {
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_json}",
        body_json.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn read_http_request(
    stream: &mut TcpStream,
) -> Result<(String, String, HashMap<String, String>, Vec<u8>), (u16, &'static str)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut raw = Vec::new();
    let mut buf = [0u8; 2048];
    let mut header_end: Option<usize> = None;

    while header_end.is_none() {
        let n = stream.read(&mut buf).map_err(|_| (400, "Bad Request"))?;
        if n == 0 {
            return Err((400, "Bad Request"));
        }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = Some(pos + 4);
            break;
        }
        if raw.len() > MAX_HTTP_HEADER_BYTES {
            return Err((431, "Request Header Fields Too Large"));
        }
    }

    let split_at = header_end.ok_or((400, "Bad Request"))?;
    let header_str = std::str::from_utf8(&raw[..split_at]).map_err(|_| (400, "Bad Request"))?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().ok_or((400, "Bad Request"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or((400, "Bad Request"))?.to_string();
    let path = parts.next().ok_or((400, "Bad Request"))?.to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_HTTP_BODY_BYTES {
        return Err((413, "Payload Too Large"));
    }

    let mut body = raw[split_at..].to_vec();
    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(buf.len());
        let n = stream
            .read(&mut buf[..to_read])
            .map_err(|_| (400, "Bad Request"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&buf[..n]);
    }
    body.truncate(content_length);

    Ok((method, path, headers, body))
}

fn handle_hook_connection<F>(
    mut stream: TcpStream,
    expected_token: &str,
    pending_permissions: &Arc<Mutex<HashMap<String, Arc<PendingPermissionHold>>>>,
    precedence: &Arc<Mutex<HookPrecedenceTracker>>,
    hold_timeout: Duration,
    emit_event: &F,
) where
    F: Fn(AgentHookEventPayload),
{
    let (method, path, headers, body) = match read_http_request(&mut stream) {
        Ok(parsed) => parsed,
        Err((code, reason)) => {
            write_http_response(
                &mut stream,
                code,
                reason,
                r#"{"ok":false,"error":"invalid_http_request"}"#,
            );
            return;
        }
    };

    if method != "POST" {
        write_http_response(
            &mut stream,
            405,
            "Method Not Allowed",
            r#"{"ok":false,"error":"method_not_allowed"}"#,
        );
        return;
    }

    let provided_token = headers
        .get(HOOK_TOKEN_HEADER)
        .map(String::as_str)
        .unwrap_or("");
    if !constant_time_eq(provided_token.as_bytes(), expected_token.as_bytes()) {
        write_http_response(
            &mut stream,
            401,
            "Unauthorized",
            r#"{"ok":false,"error":"unauthorized"}"#,
        );
        return;
    }

    let clean_path = path.split('?').next().unwrap_or(&path);
    if clean_path != "/hook" && clean_path != "/hook/permission" {
        write_http_response(
            &mut stream,
            404,
            "Not Found",
            r#"{"ok":false,"error":"not_found"}"#,
        );
        return;
    }

    let parsed: IncomingHookBody = match serde_json::from_slice(&body) {
        Ok(val) => val,
        Err(_) => {
            write_http_response(
                &mut stream,
                400,
                "Bad Request",
                r#"{"ok":false,"error":"invalid_json"}"#,
            );
            return;
        }
    };

    let is_permission_hold = clean_path == "/hook/permission";
    let request_id = parsed.request_id.clone().or_else(|| {
        if is_permission_hold {
            Some(format!("hook-perm-{}", uuid::Uuid::new_v4()))
        } else {
            None
        }
    });

    let event_name = parsed.event.unwrap_or_else(|| {
        if is_permission_hold {
            "PermissionRequest".to_string()
        } else {
            "StatusUpdate".to_string()
        }
    });

    let (state, working_mode) = if is_permission_hold {
        ("blocked".to_string(), None)
    } else {
        normalize_agent_state_with_subagents(
            parsed.state.as_deref(),
            Some(event_name.as_str()),
            parsed.active_subagents,
            parsed.working_mode.as_deref(),
        )
    };

    let payload = AgentHookEventPayload {
        source: "hook".to_string(),
        provider: parsed
            .provider
            .unwrap_or_else(|| "external-cli".to_string()),
        session_id: parsed.session_id,
        terminal_id: parsed.terminal_id,
        workspace_root: parsed.workspace_root,
        event_name,
        state,
        tool_name: parsed.tool_name,
        message: parsed.message,
        request_id: request_id.clone(),
        hold_permission: is_permission_hold,
        active_subagents: parsed.active_subagents,
        working_mode,
        timestamp_ms: now_epoch_ms(),
    };

    if let Ok(mut tracker) = precedence.lock() {
        tracker.record_payload(&payload);
    }

    if !is_permission_hold {
        emit_event(payload);
        write_http_response(&mut stream, 200, "OK", r#"{"ok":true}"#);
        return;
    }

    let req_id = request_id.unwrap_or_else(|| format!("hook-perm-{}", uuid::Uuid::new_v4()));
    let hold = Arc::new(PendingPermissionHold {
        decision: Mutex::new(None),
        cvar: Condvar::new(),
    });
    if let Ok(mut map) = pending_permissions.lock() {
        map.insert(req_id.clone(), Arc::clone(&hold));
    }

    emit_event(payload);

    let decision = {
        let mut guard = match hold.decision.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut remaining = hold_timeout;
        let deadline = std::time::Instant::now() + hold_timeout;
        while guard.is_none() {
            let (next_guard, wait_res) = match hold.cvar.wait_timeout(guard, remaining) {
                Ok(pair) => pair,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard = next_guard;
            if guard.is_some() || wait_res.timed_out() {
                break;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                break;
            }
            remaining = deadline - now;
        }
        guard.clone()
    };

    if let Ok(mut map) = pending_permissions.lock() {
        map.remove(&req_id);
    }

    let response = decision.unwrap_or(PermissionDecision {
        decision: "deny".to_string(),
        reason: Some("permission_hold_timeout".to_string()),
    });
    let json = serde_json::to_string(&response)
        .unwrap_or_else(|_| r#"{"decision":"deny","reason":"serialization_error"}"#.to_string());
    write_http_response(&mut stream, 200, "OK", &json);
}

fn spawn_hook_listener<F>(
    hold_timeout: Duration,
    emit_event: Arc<F>,
) -> Result<HookServerInner, String>
where
    F: Fn(AgentHookEventPayload) + Send + Sync + 'static,
{
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("无法绑定本地 Hook 回环监听端口：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("无法读取 Hook 监听端口：{error}"))?
        .port();
    let _ = listener.set_nonblocking(true);

    let token = generate_hook_token();
    let shutdown = Arc::new(AtomicBool::new(false));
    let pending_permissions = Arc::new(Mutex::new(HashMap::new()));
    let precedence = Arc::new(Mutex::new(HookPrecedenceTracker::new()));

    let loop_token = token.clone();
    let loop_shutdown = Arc::clone(&shutdown);
    let loop_pending = Arc::clone(&pending_permissions);
    let loop_precedence = Arc::clone(&precedence);

    thread::spawn(move || {
        while !loop_shutdown.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let conn_token = loop_token.clone();
                    let conn_pending = Arc::clone(&loop_pending);
                    let conn_precedence = Arc::clone(&loop_precedence);
                    let conn_emit = Arc::clone(&emit_event);
                    thread::spawn(move || {
                        let _ = stream.set_nonblocking(false);
                        handle_hook_connection(
                            stream,
                            &conn_token,
                            &conn_pending,
                            &conn_precedence,
                            hold_timeout,
                            &*conn_emit,
                        );
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
    });

    Ok(HookServerInner {
        port,
        token,
        shutdown,
        pending_permissions,
        precedence,
    })
}

pub fn ensure_started(app: &tauri::AppHandle) -> Result<AgentHookServerInfo, String> {
    let Some(state) = app.try_state::<AgentHookServerState>() else {
        return Err("AgentHookServerState 尚未注册".to_string());
    };
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "AgentHookServerState 锁定失败".to_string())?;
    if guard.is_none() {
        let app_handle = app.clone();
        let started = spawn_hook_listener(
            Duration::from_secs(DEFAULT_PERMISSION_HOLD_SECS),
            Arc::new(move |payload| {
                if let Ok(mut tracker) = global_hook_precedence().lock() {
                    tracker.record_payload(&payload);
                }
                let _ = app_handle.emit("butler-agent-hook-event", payload);
            }),
        )?;
        *guard = Some(started);
    }
    let inner = guard
        .as_ref()
        .ok_or_else(|| "Hook 服务启动失败".to_string())?;
    Ok(AgentHookServerInfo {
        active: true,
        port: inner.port,
        url: format!("http://127.0.0.1:{}/hook", inner.port),
        permission_url: format!("http://127.0.0.1:{}/hook/permission", inner.port),
        token_header: HOOK_TOKEN_HEADER.to_string(),
        token: inner.token.clone(),
    })
}

pub(crate) fn current_hook_env(app: &tauri::AppHandle) -> Option<(String, String, String)> {
    let info = ensure_started(app).ok()?;
    Some((info.url, info.permission_url, info.token))
}

#[allow(dead_code)]
pub(crate) fn should_accept_osc_fallback(
    app: &tauri::AppHandle,
    event: &AgentHookEventPayload,
) -> bool {
    let now_ms = now_epoch_ms();
    if let Some(state) = app.try_state::<AgentHookServerState>() {
        if let Ok(guard) = state.inner.lock() {
            if let Some(inner) = guard.as_ref() {
                if let Ok(tracker) = inner.precedence.lock() {
                    if tracker.should_suppress_osc_event(event, now_ms) {
                        return false;
                    }
                }
            }
        }
    }
    if let Ok(tracker) = global_hook_precedence().lock() {
        if tracker.should_suppress_osc_event(event, now_ms) {
            return false;
        }
    }
    true
}

pub fn shutdown_hook_server(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<AgentHookServerState>() else {
        return;
    };
    if let Ok(mut guard) = state.inner.lock() {
        if let Some(inner) = guard.take() {
            inner.shutdown.store(true, Ordering::Release);
            if let Ok(mut map) = inner.pending_permissions.lock() {
                for (_, hold) in map.drain() {
                    if let Ok(mut dec) = hold.decision.lock() {
                        *dec = Some(PermissionDecision {
                            decision: "deny".to_string(),
                            reason: Some("app_shutdown".to_string()),
                        });
                        hold.cvar.notify_all();
                    }
                }
            }
        }
    };
}

#[tauri::command]
pub fn butler_agent_hook_server_info(app: tauri::AppHandle) -> Result<AgentHookServerInfo, String> {
    ensure_started(&app)
}

#[tauri::command]
pub fn butler_agent_hook_resolve_permission(
    state: tauri::State<'_, AgentHookServerState>,
    request_id: String,
    allow: bool,
    reason: Option<String>,
) -> Result<bool, String> {
    let guard = state
        .inner
        .lock()
        .map_err(|_| "AgentHookServerState 锁定失败".to_string())?;
    let Some(inner) = guard.as_ref() else {
        return Ok(false);
    };
    let hold = inner
        .pending_permissions
        .lock()
        .map_err(|_| "权限握持队列锁定失败".to_string())?
        .get(request_id.trim())
        .cloned();
    let Some(hold) = hold else {
        return Ok(false);
    };
    if let Ok(mut dec) = hold.decision.lock() {
        *dec = Some(PermissionDecision {
            decision: if allow {
                "allow".to_string()
            } else {
                "deny".to_string()
            },
            reason,
        });
        hold.cvar.notify_all();
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn osc_7501_scanner_parses_bel_st_json_and_split_chunks() {
        let mut scanner = Osc7501Scanner::new();
        let part1 = "hello \x1b]7501;state=work";
        let part2 = "ing;provider=claude;message=Running tests\x07 trailing \x1b]7501;{\"state\":\"done\",\"provider\":\"codex\",\"sessionId\":\"s-1\"}\x1b\\";

        let ev1 = scanner.feed(part1, "term-1", "/repo");
        assert!(ev1.is_empty());

        let ev2 = scanner.feed(part2, "term-1", "/repo");
        assert_eq!(ev2.len(), 2);
        assert_eq!(ev2[0].state, "working");
        assert_eq!(ev2[0].provider, "claude");
        assert_eq!(ev2[0].message.as_deref(), Some("Running tests"));
        assert_eq!(ev2[1].state, "done");
        assert_eq!(ev2[1].provider, "codex");
        assert_eq!(ev2[1].session_id.as_deref(), Some("s-1"));
    }

    #[test]
    fn normalizes_claude_and_codex_hook_events_into_four_states() {
        assert_eq!(normalize_agent_state(None, Some("PreToolUse")), "working");
        assert_eq!(
            normalize_agent_state(None, Some("PermissionRequest")),
            "blocked"
        );
        assert_eq!(
            normalize_agent_state(None, Some("AskUserQuestion")),
            "waiting"
        );
        assert_eq!(normalize_agent_state(None, Some("Stop")), "done");
        assert_eq!(normalize_agent_state(Some("monitoring"), None), "working");
    }

    #[test]
    fn stop_with_active_subagents_stays_working_in_monitoring_mode() {
        let (state, mode) = normalize_agent_state_with_subagents(None, Some("Stop"), Some(2), None);
        assert_eq!(state, "working");
        assert_eq!(mode.as_deref(), Some("monitoring"));

        let (state_zero, mode_zero) =
            normalize_agent_state_with_subagents(None, Some("Stop"), Some(0), None);
        assert_eq!(state_zero, "done");
        assert_eq!(mode_zero, None);

        let (state_none, mode_none) =
            normalize_agent_state_with_subagents(None, Some("Stop"), None, None);
        assert_eq!(state_none, "done");
        assert_eq!(mode_none, None);

        let (state_mon, mode_mon) =
            normalize_agent_state_with_subagents(Some("monitoring"), None, None, None);
        assert_eq!(state_mon, "working");
        assert_eq!(mode_mon.as_deref(), Some("monitoring"));

        let osc_json = parse_osc_7501_payload(
            r#"{"provider":"claude","event":"Stop","activeSubagents":3}"#,
            "term-sub-1",
            "/repo-sub",
        )
        .expect("osc json parsed");
        assert_eq!(osc_json.state, "working");
        assert_eq!(osc_json.active_subagents, Some(3));
        assert_eq!(osc_json.working_mode.as_deref(), Some("monitoring"));

        let osc_kv = parse_osc_7501_payload(
            "provider=claude;event=Stop;active_subagents=1",
            "term-sub-2",
            "/repo-sub",
        )
        .expect("osc kv parsed");
        assert_eq!(osc_kv.state, "working");
        assert_eq!(osc_kv.active_subagents, Some(1));
        assert_eq!(osc_kv.working_mode.as_deref(), Some("monitoring"));
    }

    #[test]
    fn hook_precedence_suppresses_osc7501_fallback_within_120s_window() {
        assert_eq!(HOOK_STALE_MS, 120_000);
        let mut tracker = HookPrecedenceTracker::new();
        let base_ms: i64 = 1_700_000_000_000;

        tracker.record_http_hook(
            Some("sess-precedence-1"),
            Some("term-precedence-1"),
            Some(r"D:\Repos\RocketX\"),
            base_ms,
        );

        let mut scanner = Osc7501Scanner::new();
        let osc_chunk = "\x1b]7501;{\"provider\":\"claude\",\"state\":\"idle\",\"sessionId\":\"sess-precedence-1\"}\x07";

        // Within 120s window (at +119_999ms): OSC fallback MUST be suppressed.
        let suppressed = scanner.feed_with_precedence(
            osc_chunk,
            "term-other",
            "d:/repos/rocketx",
            &tracker,
            base_ms + (HOOK_STALE_MS as i64) - 1,
        );
        assert!(
            suppressed.is_empty(),
            "expected OSC 7501 fallback to be suppressed while HTTP hook is fresh"
        );

        // Workspace-only match (Windows case/slash normalization) within 120s is also suppressed.
        let ws_only_chunk = "\x1b]7501;state=done;provider=claude\x07";
        let ws_suppressed = scanner.feed_with_precedence(
            ws_only_chunk,
            "term-different",
            "d:/Repos/rocketx",
            &tracker,
            base_ms + 30_000,
        );
        assert!(
            ws_suppressed.is_empty(),
            "expected workspace-matched OSC fallback to be suppressed while HTTP hook is fresh"
        );

        // Unrelated session & workspace is NOT suppressed.
        let unrelated = scanner.feed_with_precedence(
            ws_only_chunk,
            "term-unrelated",
            "d:/Repos/other-project",
            &tracker,
            base_ms + 30_000,
        );
        assert_eq!(unrelated.len(), 1);
        assert_eq!(unrelated[0].state, "done");

        // At exact staleness threshold (+120_000ms): OSC fallback resumes cleanly.
        let resumed = scanner.feed_with_precedence(
            osc_chunk,
            "term-other",
            "d:/repos/rocketx",
            &tracker,
            base_ms + (HOOK_STALE_MS as i64),
        );
        assert_eq!(resumed.len(), 1);
        assert_eq!(resumed[0].state, "idle");
    }

    #[test]
    fn loopback_hook_server_rejects_bad_token_and_handles_permission_hold_roundtrip() {
        let received = Arc::new(Mutex::new(Vec::<AgentHookEventPayload>::new()));
        let recv_clone = Arc::clone(&received);
        let server = spawn_hook_listener(
            Duration::from_secs(5),
            Arc::new(move |ev| {
                recv_clone.lock().unwrap().push(ev);
            }),
        )
        .expect("hook server starts");

        let addr = format!("127.0.0.1:{}", server.port);

        // 1. Unauthorized token -> 401
        let mut bad_conn = TcpStream::connect(&addr).unwrap();
        let bad_body = r#"{"state":"working"}"#;
        let bad_req = format!(
            "POST /hook HTTP/1.1\r\nHost: 127.0.0.1\r\n{HOOK_TOKEN_HEADER}: wrong\r\nContent-Length: {}\r\n\r\n{bad_body}",
            bad_body.len()
        );
        bad_conn.write_all(bad_req.as_bytes()).unwrap();
        let mut bad_resp = String::new();
        bad_conn.read_to_string(&mut bad_resp).unwrap();
        assert!(bad_resp.starts_with("HTTP/1.1 401"));

        // 2. Authorized status hook -> 200, emitted event, and precedence tracker updated
        let mut ok_conn = TcpStream::connect(&addr).unwrap();
        let ok_body = r#"{"provider":"claude","event":"PreToolUse","sessionId":"s-http-1","workspaceRoot":"D:/Repos/demo","toolName":"Bash","message":"cargo test"}"#;
        let ok_req = format!(
            "POST /hook HTTP/1.1\r\nHost: 127.0.0.1\r\n{HOOK_TOKEN_HEADER}: {}\r\nContent-Length: {}\r\n\r\n{ok_body}",
            server.token,
            ok_body.len()
        );
        ok_conn.write_all(ok_req.as_bytes()).unwrap();
        let mut ok_resp = String::new();
        ok_conn.read_to_string(&mut ok_resp).unwrap();
        assert!(ok_resp.starts_with("HTTP/1.1 200"));
        assert_eq!(received.lock().unwrap().len(), 1);
        assert_eq!(received.lock().unwrap()[0].state, "working");
        assert!(
            server.precedence.lock().unwrap().has_fresh_http_hook(
                Some("s-http-1"),
                None,
                None,
                now_epoch_ms()
            ),
            "expected HTTP hook to update precedence tracker"
        );

        // 2b. Stop hook with activeSubagents > 0 normalizes to working + monitoring
        let mut mon_conn = TcpStream::connect(&addr).unwrap();
        let mon_body =
            r#"{"provider":"claude","event":"Stop","sessionId":"s-http-1","activeSubagents":2}"#;
        let mon_req = format!(
            "POST /hook HTTP/1.1\r\nHost: 127.0.0.1\r\n{HOOK_TOKEN_HEADER}: {}\r\nContent-Length: {}\r\n\r\n{mon_body}",
            server.token,
            mon_body.len()
        );
        mon_conn.write_all(mon_req.as_bytes()).unwrap();
        let mut mon_resp = String::new();
        mon_conn.read_to_string(&mut mon_resp).unwrap();
        assert!(mon_resp.starts_with("HTTP/1.1 200"));
        {
            let guard = received.lock().unwrap();
            assert_eq!(guard.len(), 2);
            assert_eq!(guard[1].event_name, "Stop");
            assert_eq!(guard[1].state, "working");
            assert_eq!(guard[1].active_subagents, Some(2));
            assert_eq!(guard[1].working_mode.as_deref(), Some("monitoring"));
        }

        // 3. Permission hold -> resolves once user allows
        let hold_addr = addr.clone();
        let hold_token = server.token.clone();
        let pending_ref = Arc::clone(&server.pending_permissions);
        let client_handle = thread::spawn(move || {
            let mut conn = TcpStream::connect(&hold_addr).unwrap();
            let body = r#"{"provider":"claude","requestId":"req-hold-1","toolName":"Write","message":"Edit styles.css"}"#;
            let req = format!(
                "POST /hook/permission HTTP/1.1\r\nHost: 127.0.0.1\r\n{HOOK_TOKEN_HEADER}: {hold_token}\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            conn.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            conn.read_to_string(&mut resp).unwrap();
            resp
        });

        let mut resolved = false;
        for _ in 0..80 {
            if let Some(hold) = pending_ref.lock().unwrap().get("req-hold-1").cloned() {
                let mut dec = hold.decision.lock().unwrap();
                *dec = Some(PermissionDecision {
                    decision: "allow".to_string(),
                    reason: Some("approved_by_user".to_string()),
                });
                hold.cvar.notify_all();
                resolved = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(resolved, "expected permission hold to register");
        let hold_resp = client_handle.join().unwrap();
        assert!(hold_resp.contains(r#""decision":"allow""#));

        server.shutdown.store(true, Ordering::Release);
    }
}
