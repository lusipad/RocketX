use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

use crate::local_sessions::{decode_file_uri_or_path, parse_iso_to_epoch_ms};

const MAX_PI_SESSION_FILES: usize = 400;
const MAX_CODEX_SESSION_FILES: usize = 250;
const MAX_CLAUDE_SESSION_FILES: usize = 300;
const MAX_RETURNED_SLICES: usize = 800;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsageSlice {
    pub timestamp_ms: i64,
    pub engine: String,
    pub scene: String,
    pub provider: String,
    pub model: String,
    pub session_id: String,
    pub session_title: String,
    pub workspace_root: String,
    pub turn_count: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsageReport {
    pub generated_at: i64,
    pub slices: Vec<TokenUsageSlice>,
    pub scanned_files: usize,
}

#[derive(Default, Clone, Debug)]
struct SliceAccum {
    latest_ts: i64,
    engine: String,
    scene: String,
    provider: String,
    model: String,
    session_id: String,
    session_title: String,
    workspace_root: String,
    turn_count: u64,
    input_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    output_tokens: u64,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn system_time_to_ms(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_epoch_ms(ts: i64) -> i64 {
    if ts > 0 && ts < 100_000_000_000 {
        ts.saturating_mul(1000)
    } else {
        ts
    }
}

fn extract_timestamp_ms(val: &Value, fallback_ms: i64) -> i64 {
    if let Some(num) = val.get("timestamp").and_then(Value::as_i64) {
        let norm = normalize_epoch_ms(num);
        if norm > 0 {
            return norm;
        }
    }
    if let Some(s) = val.get("timestamp").and_then(Value::as_str) {
        if let Some(parsed) = parse_iso_to_epoch_ms(s) {
            if parsed > 0 {
                return parsed;
            }
        }
    }
    fallback_ms
}

fn utc_hour_bucket(ts_ms: i64) -> i64 {
    if ts_ms <= 0 {
        0
    } else {
        // Bucket at 1-hour granularity so local-timezone day slicing on frontend stays accurate
        // across any UTC offset while keeping payload compact.
        (ts_ms / 3_600_000) * 3_600_000 + 1_800_000
    }
}

fn clean_title(raw: &str, max_chars: usize) -> String {
    let first_line = raw
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let count = first_line.chars().count();
    if count <= max_chars {
        first_line
    } else {
        let prefix: String = first_line
            .chars()
            .take(max_chars.saturating_sub(1))
            .collect();
        format!("{prefix}…")
    }
}

fn classify_pi_scene(name: &str, preview: &str) -> &'static str {
    let trimmed_name = name.trim();
    let trimmed_preview = preview.trim();
    if trimmed_name.starts_with("AI 讨论")
        || trimmed_name.contains("圆桌")
        || trimmed_preview.starts_with("[Role] You are")
    {
        "ai_discussion"
    } else if trimmed_name.starts_with("例程")
        || trimmed_name.starts_with("自动")
        || trimmed_name.contains("Dream")
        || trimmed_preview.starts_with("[Dream")
        || trimmed_preview.starts_with("[Proactive")
    {
        "routine"
    } else {
        "butler_chat"
    }
}

fn collect_jsonl_files(dir: &Path, max_depth: usize, out: &mut Vec<(i64, PathBuf)>) {
    if max_depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, max_depth - 1, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .map(system_time_to_ms)
                .unwrap_or(0);
            out.push((mtime, path));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn record_slice(
    map: &mut HashMap<String, SliceAccum>,
    ts_ms: i64,
    engine: &str,
    scene: &str,
    provider: &str,
    model: &str,
    session_id: &str,
    session_title: &str,
    workspace_root: &str,
    input: u64,
    cache_read: u64,
    cache_write: u64,
    output: u64,
) {
    let total = input
        .saturating_add(cache_read)
        .saturating_add(cache_write)
        .saturating_add(output);
    if total == 0 {
        return;
    }
    let bucket_ts = utc_hour_bucket(ts_ms);
    let clean_model = if model.trim().is_empty() {
        "unknown"
    } else {
        model.trim()
    };
    let clean_provider = if provider.trim().is_empty() {
        engine
    } else {
        provider.trim()
    };
    let key = format!("{engine}|{scene}|{clean_provider}|{clean_model}|{session_id}|{bucket_ts}");
    let entry = map.entry(key).or_insert_with(|| SliceAccum {
        latest_ts: ts_ms,
        engine: engine.to_string(),
        scene: scene.to_string(),
        provider: clean_provider.to_string(),
        model: clean_model.to_string(),
        session_id: session_id.to_string(),
        session_title: session_title.to_string(),
        workspace_root: workspace_root.to_string(),
        turn_count: 0,
        input_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 0,
    });
    if ts_ms > entry.latest_ts {
        entry.latest_ts = ts_ms;
    }
    if entry.session_title.is_empty() && !session_title.is_empty() {
        entry.session_title = session_title.to_string();
    }
    if entry.workspace_root.is_empty() && !workspace_root.is_empty() {
        entry.workspace_root = workspace_root.to_string();
    }
    entry.turn_count = entry.turn_count.saturating_add(1);
    entry.input_tokens = entry.input_tokens.saturating_add(input);
    entry.cache_read_tokens = entry.cache_read_tokens.saturating_add(cache_read);
    entry.cache_write_tokens = entry.cache_write_tokens.saturating_add(cache_write);
    entry.output_tokens = entry.output_tokens.saturating_add(output);
}

#[derive(Default)]
struct PiIndexMeta {
    name: String,
    preview: String,
    cwd: String,
    provider: String,
}

fn load_pi_thread_index(agent_dir: &Path) -> HashMap<String, PiIndexMeta> {
    let mut out = HashMap::new();
    let index_path = agent_dir.join("rocketx-thread-index.json");
    let Ok(raw) = fs::read_to_string(&index_path) else {
        return out;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return out;
    };
    let Some(threads) = parsed.get("threads").and_then(Value::as_object) else {
        return out;
    };
    for (key, val) in threads {
        let id = val
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(key)
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }
        let name = val
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let preview = val
            .get("preview")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let cwd = val
            .get("cwd")
            .and_then(Value::as_str)
            .map(decode_file_uri_or_path)
            .unwrap_or_default();
        let provider = val
            .get("modelProvider")
            .and_then(Value::as_str)
            .unwrap_or("pi")
            .trim()
            .to_string();
        out.insert(
            id,
            PiIndexMeta {
                name,
                preview,
                cwd,
                provider,
            },
        );
    }
    out
}

fn scan_pi_agent_dir(
    agent_dir: &Path,
    accum: &mut HashMap<String, SliceAccum>,
    scanned_files: &mut usize,
) {
    if !agent_dir.is_dir() {
        return;
    }
    let index_map = load_pi_thread_index(agent_dir);

    // 1) Followup model-only usage ledger (`rocketx-followup-usage.jsonl`)
    let followup_path = agent_dir.join("rocketx-followup-usage.jsonl");
    if followup_path.is_file() {
        if let Ok(file) = File::open(&followup_path) {
            *scanned_files += 1;
            let fallback_ms = fs::metadata(&followup_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(system_time_to_ms)
                .unwrap_or_else(now_epoch_ms);
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let Some(usage) = val.get("usage") else {
                    continue;
                };
                let ts_ms = extract_timestamp_ms(&val, fallback_ms);
                let provider = val.get("provider").and_then(Value::as_str).unwrap_or("pi");
                let model = val
                    .get("model")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let scene = val
                    .get("scene")
                    .and_then(Value::as_str)
                    .unwrap_or("message_followup");
                let input = usage.get("input").and_then(Value::as_u64).unwrap_or(0);
                let output = usage.get("output").and_then(Value::as_u64).unwrap_or(0);
                let cache_read = usage.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
                let cache_write = usage.get("cacheWrite").and_then(Value::as_u64).unwrap_or(0);
                record_slice(
                    accum,
                    ts_ms,
                    "pi",
                    scene,
                    provider,
                    model,
                    "pi-message-followup",
                    "群消息自动跟进",
                    "",
                    input,
                    cache_read,
                    cache_write,
                    output,
                );
            }
        }
    }

    // 2) Session `.jsonl` files under `sessions/`
    let sessions_dir = agent_dir.join("sessions");
    let mut files = Vec::new();
    collect_jsonl_files(&sessions_dir, 5, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    for (mtime, path) in files.into_iter().take(MAX_PI_SESSION_FILES) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        *scanned_files += 1;
        let fallback_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("pi-session")
            .to_string();
        let mut session_id = fallback_id;
        let mut cwd = String::new();
        let mut first_user_text = String::new();
        let mut info_name = String::new();
        let mut records_in_file: Vec<(i64, String, String, u64, u64, u64, u64)> = Vec::new();

        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let entry_type = val.get("type").and_then(Value::as_str).unwrap_or("");
            match entry_type {
                "session" => {
                    if let Some(id) = val.get("id").and_then(Value::as_str) {
                        if !id.trim().is_empty() {
                            session_id = id.trim().to_string();
                        }
                    }
                    if let Some(c) = val.get("cwd").and_then(Value::as_str) {
                        cwd = decode_file_uri_or_path(c);
                    }
                }
                "session_info" => {
                    if let Some(n) = val.get("name").and_then(Value::as_str) {
                        if !n.trim().is_empty() {
                            info_name = n.trim().to_string();
                        }
                    }
                }
                "message" => {
                    let Some(msg) = val.get("message") else {
                        continue;
                    };
                    let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
                    if role == "user" && first_user_text.is_empty() {
                        if let Some(s) = msg.get("content").and_then(Value::as_str) {
                            first_user_text = s.to_string();
                        } else if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                            for block in arr {
                                if let Some(t) = block.get("text").and_then(Value::as_str) {
                                    if !t.trim().is_empty() {
                                        first_user_text = t.to_string();
                                        break;
                                    }
                                }
                            }
                        }
                    } else if role == "assistant" {
                        let Some(usage) = msg.get("usage") else {
                            continue;
                        };
                        let ts_ms = extract_timestamp_ms(msg, extract_timestamp_ms(&val, mtime));
                        let provider = msg
                            .get("provider")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let model = msg
                            .get("model")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let input = usage.get("input").and_then(Value::as_u64).unwrap_or(0);
                        let output = usage.get("output").and_then(Value::as_u64).unwrap_or(0);
                        let cache_read =
                            usage.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
                        let cache_write =
                            usage.get("cacheWrite").and_then(Value::as_u64).unwrap_or(0);
                        records_in_file.push((
                            ts_ms,
                            provider,
                            model,
                            input,
                            cache_read,
                            cache_write,
                            output,
                        ));
                    }
                }
                "usage" | "compaction" | "branch_summary" => {
                    let Some(usage) = val.get("usage") else {
                        continue;
                    };
                    let ts_ms = extract_timestamp_ms(&val, mtime);
                    let provider = val
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let model = val
                        .get("model")
                        .and_then(Value::as_str)
                        .unwrap_or("compaction")
                        .to_string();
                    let input = usage.get("input").and_then(Value::as_u64).unwrap_or(0);
                    let output = usage.get("output").and_then(Value::as_u64).unwrap_or(0);
                    let cache_read = usage.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
                    let cache_write = usage.get("cacheWrite").and_then(Value::as_u64).unwrap_or(0);
                    records_in_file.push((
                        ts_ms,
                        provider,
                        model,
                        input,
                        cache_read,
                        cache_write,
                        output,
                    ));
                }
                _ => {}
            }
        }

        if records_in_file.is_empty() {
            continue;
        }

        let indexed = index_map.get(&session_id);
        let effective_name = if !info_name.is_empty() {
            info_name.as_str()
        } else {
            indexed.map(|m| m.name.as_str()).unwrap_or("")
        };
        let effective_preview = if !first_user_text.is_empty() {
            first_user_text.as_str()
        } else {
            indexed.map(|m| m.preview.as_str()).unwrap_or("")
        };
        let scene = classify_pi_scene(effective_name, effective_preview);
        let title = clean_title(
            if !effective_name.is_empty() {
                effective_name
            } else {
                effective_preview
            },
            72,
        );
        let effective_cwd = if !cwd.is_empty() {
            cwd
        } else {
            indexed.map(|m| m.cwd.clone()).unwrap_or_default()
        };
        let fallback_provider = indexed.map(|m| m.provider.as_str()).unwrap_or("pi");

        for (ts_ms, provider, model, input, cache_read, cache_write, output) in records_in_file {
            let eff_prov = if provider.is_empty() {
                fallback_provider
            } else {
                provider.as_str()
            };
            record_slice(
                accum,
                ts_ms,
                "pi",
                scene,
                eff_prov,
                &model,
                &session_id,
                &title,
                &effective_cwd,
                input,
                cache_read,
                cache_write,
                output,
            );
        }
    }
}

fn load_codex_titles(codex_dir: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let index_path = codex_dir.join("session_index.jsonl");
    let Ok(file) = File::open(&index_path) else {
        return map;
    };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(val) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let Some(id) = val.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(title) = val.get("thread_name").and_then(Value::as_str) {
            let cleaned = clean_title(title, 72);
            if !cleaned.is_empty() {
                map.insert(id.to_string(), cleaned);
            }
        }
    }
    map
}

fn scan_codex_dir(
    codex_dir: &Path,
    seen_sessions: &mut HashSet<String>,
    accum: &mut HashMap<String, SliceAccum>,
    scanned_files: &mut usize,
) {
    if !codex_dir.is_dir() {
        return;
    }
    let titles = load_codex_titles(codex_dir);
    let sessions_dir = codex_dir.join("sessions");
    let mut files = Vec::new();
    collect_jsonl_files(&sessions_dir, 5, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    for (mtime, path) in files.into_iter().take(MAX_CODEX_SESSION_FILES) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        *scanned_files += 1;
        let fallback_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("codex-session")
            .to_string();
        let mut session_id = fallback_id;
        let mut cwd = String::new();
        let mut provider = "openai".to_string();
        let mut active_model = "codex".to_string();
        let mut first_user = String::new();
        let mut prev_total_in = 0_u64;
        let mut prev_total_cached = 0_u64;
        let mut prev_total_out = 0_u64;
        let mut has_prev_total = false;
        let mut deltas: Vec<(i64, String, u64, u64, u64)> = Vec::new();

        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let entry_type = val.get("type").and_then(Value::as_str).unwrap_or("");
            let ts_ms = extract_timestamp_ms(&val, mtime);

            match entry_type {
                "session_meta" => {
                    if let Some(payload) = val.get("payload") {
                        if let Some(id) = payload
                            .get("id")
                            .or_else(|| payload.get("session_id"))
                            .and_then(Value::as_str)
                        {
                            if !id.trim().is_empty() {
                                session_id = id.trim().to_string();
                            }
                        }
                        if let Some(c) = payload.get("cwd").and_then(Value::as_str) {
                            cwd = decode_file_uri_or_path(c);
                        }
                        if let Some(p) = payload.get("model_provider").and_then(Value::as_str) {
                            if !p.trim().is_empty() {
                                provider = p.trim().to_string();
                            }
                        }
                    }
                }
                "turn_context" => {
                    if let Some(m) = val
                        .get("payload")
                        .and_then(|p| p.get("model"))
                        .and_then(Value::as_str)
                    {
                        if !m.trim().is_empty() {
                            active_model = m.trim().to_string();
                        }
                    }
                }
                "response_item" => {
                    if first_user.is_empty() {
                        if let Some(payload) = val.get("payload") {
                            if payload.get("role").and_then(Value::as_str) == Some("user") {
                                if let Some(arr) = payload.get("content").and_then(Value::as_array)
                                {
                                    for item in arr {
                                        if let Some(t) = item.get("text").and_then(Value::as_str) {
                                            let trimmed_t = t.trim();
                                            if !trimmed_t.is_empty()
                                                && !trimmed_t.starts_with('#')
                                                && !trimmed_t.starts_with('<')
                                            {
                                                first_user = trimmed_t.to_string();
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                "event_msg" => {
                    let Some(payload) = val.get("payload") else {
                        continue;
                    };
                    let payload_type = payload.get("type").and_then(Value::as_str).unwrap_or("");
                    if payload_type == "user_message" && first_user.is_empty() {
                        if let Some(m) = payload.get("message").and_then(Value::as_str) {
                            if !m.trim().is_empty() {
                                first_user = m.trim().to_string();
                            }
                        }
                    } else if payload_type == "token_count" {
                        let Some(info) = payload.get("info") else {
                            continue;
                        };
                        if let Some(total_obj) = info.get("total_token_usage") {
                            let cum_in = total_obj
                                .get("input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cum_cached = total_obj
                                .get("cached_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cum_out = total_obj
                                .get("output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);

                            if !has_prev_total
                                || cum_in > prev_total_in
                                || cum_cached > prev_total_cached
                                || cum_out > prev_total_out
                            {
                                let d_in_raw = cum_in.saturating_sub(prev_total_in);
                                let d_cached = cum_cached.saturating_sub(prev_total_cached);
                                let d_uncached = d_in_raw.saturating_sub(d_cached);
                                let d_out = cum_out.saturating_sub(prev_total_out);
                                prev_total_in = cum_in;
                                prev_total_cached = cum_cached;
                                prev_total_out = cum_out;
                                has_prev_total = true;
                                if d_uncached > 0 || d_cached > 0 || d_out > 0 {
                                    deltas.push((
                                        ts_ms,
                                        active_model.clone(),
                                        d_uncached,
                                        d_cached,
                                        d_out,
                                    ));
                                }
                            }
                        } else if let Some(last_obj) = info.get("last_token_usage") {
                            let raw_in = last_obj
                                .get("input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cached = last_obj
                                .get("cached_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let uncached = raw_in.saturating_sub(cached);
                            let out = last_obj
                                .get("output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            if uncached > 0 || cached > 0 || out > 0 {
                                deltas.push((ts_ms, active_model.clone(), uncached, cached, out));
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if deltas.is_empty() || !seen_sessions.insert(format!("codex:{session_id}")) {
            continue;
        }

        let title = titles
            .get(&session_id)
            .cloned()
            .unwrap_or_else(|| clean_title(&first_user, 72));
        for (ts_ms, model, uncached_in, cached_in, out) in deltas {
            record_slice(
                accum,
                ts_ms,
                "codex",
                "codex_cli",
                &provider,
                &model,
                &session_id,
                &title,
                &cwd,
                uncached_in,
                cached_in,
                0,
                out,
            );
        }
    }
}

struct ClaudeMsgUsage {
    ts_ms: i64,
    model: String,
    input: u64,
    cache_read: u64,
    cache_write: u64,
    output: u64,
}

impl ClaudeMsgUsage {
    fn total(&self) -> u64 {
        self.input
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_write)
            .saturating_add(self.output)
    }
}

fn scan_claude_dir(
    claude_dir: &Path,
    seen_sessions: &mut HashSet<String>,
    accum: &mut HashMap<String, SliceAccum>,
    scanned_files: &mut usize,
) {
    let projects_dir = claude_dir.join("projects");
    if !projects_dir.is_dir() {
        return;
    }
    let mut files = Vec::new();
    collect_jsonl_files(&projects_dir, 4, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    for (mtime, path) in files.into_iter().take(MAX_CLAUDE_SESSION_FILES) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        *scanned_files += 1;
        let fallback_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("claude-session")
            .to_string();
        let mut session_id = fallback_id;
        let mut cwd = String::new();
        let mut first_user = String::new();
        let mut msg_order: Vec<String> = Vec::new();
        let mut by_msg_id: HashMap<String, ClaudeMsgUsage> = HashMap::new();

        for (idx, line) in BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .enumerate()
        {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if let Some(sid) = val.get("sessionId").and_then(Value::as_str) {
                if !sid.trim().is_empty() {
                    session_id = sid.trim().to_string();
                }
            }
            if cwd.is_empty() {
                if let Some(c) = val.get("cwd").and_then(Value::as_str) {
                    cwd = decode_file_uri_or_path(c);
                }
            }
            let entry_type = val.get("type").and_then(Value::as_str).unwrap_or("");
            if entry_type == "user" && first_user.is_empty() {
                if let Some(msg) = val.get("message") {
                    if let Some(s) = msg.get("content").and_then(Value::as_str) {
                        if !s.trim().is_empty() {
                            first_user = s.trim().to_string();
                        }
                    } else if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                        for block in arr {
                            if let Some(t) = block.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    first_user = t.trim().to_string();
                                    break;
                                }
                            }
                        }
                    }
                }
            } else if entry_type == "assistant" {
                let Some(msg) = val.get("message") else {
                    continue;
                };
                let Some(usage) = msg.get("usage") else {
                    continue;
                };
                let ts_ms = extract_timestamp_ms(&val, mtime);
                let msg_id = msg
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("line-{idx}"));
                let model = msg
                    .get("model")
                    .and_then(Value::as_str)
                    .unwrap_or("claude")
                    .to_string();
                let candidate = ClaudeMsgUsage {
                    ts_ms,
                    model,
                    input: usage
                        .get("input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    cache_read: usage
                        .get("cache_read_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    cache_write: usage
                        .get("cache_creation_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    output: usage
                        .get("output_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                };
                if candidate.total() == 0 {
                    continue;
                }
                match by_msg_id.get_mut(&msg_id) {
                    Some(existing) => {
                        if candidate.total() >= existing.total() {
                            *existing = candidate;
                        }
                    }
                    None => {
                        msg_order.push(msg_id.clone());
                        by_msg_id.insert(msg_id, candidate);
                    }
                }
            }
        }

        if by_msg_id.is_empty() || !seen_sessions.insert(format!("claude:{session_id}")) {
            continue;
        }

        let title = clean_title(&first_user, 72);
        for msg_id in msg_order {
            if let Some(entry) = by_msg_id.get(&msg_id) {
                record_slice(
                    accum,
                    entry.ts_ms,
                    "claude",
                    "claude_code",
                    "anthropic",
                    &entry.model,
                    &session_id,
                    &title,
                    &cwd,
                    entry.input,
                    entry.cache_read,
                    entry.cache_write,
                    entry.output,
                );
            }
        }
    }
}

fn collect_managed_profile_dirs(app_data_dir: Option<&Path>, provider: &str) -> Vec<PathBuf> {
    let Some(base) = app_data_dir else {
        return Vec::new();
    };
    let manifest = base.join("agent_profiles").join("profiles.json");
    let Ok(raw) = fs::read_to_string(manifest) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(profiles) = parsed.get("profiles").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    for item in profiles {
        if item.get("provider").and_then(Value::as_str) != Some(provider) {
            continue;
        }
        if let Some(dir) = item.get("configDir").and_then(Value::as_str) {
            let pb = PathBuf::from(dir.trim());
            if pb.is_dir() {
                dirs.push(pb);
            }
        }
    }
    dirs
}

fn dedupe_dirs(candidates: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for dir in candidates {
        if !dir.is_dir() {
            continue;
        }
        let canonical = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
        let key = if cfg!(windows) {
            canonical.to_string_lossy().to_lowercase()
        } else {
            canonical.to_string_lossy().into_owned()
        };
        if seen.insert(key) {
            out.push(dir);
        }
    }
    out
}

pub(crate) fn collect_token_usage_report_from_roots(
    pi_agent_dirs: &[PathBuf],
    codex_dirs: &[PathBuf],
    claude_dirs: &[PathBuf],
) -> TokenUsageReport {
    let mut accum: HashMap<String, SliceAccum> = HashMap::new();
    let mut seen_sessions: HashSet<String> = HashSet::new();
    let mut scanned_files = 0_usize;

    for dir in pi_agent_dirs {
        scan_pi_agent_dir(dir, &mut accum, &mut scanned_files);
    }
    for dir in codex_dirs {
        scan_codex_dir(dir, &mut seen_sessions, &mut accum, &mut scanned_files);
    }
    for dir in claude_dirs {
        scan_claude_dir(dir, &mut seen_sessions, &mut accum, &mut scanned_files);
    }

    let mut slices: Vec<TokenUsageSlice> = accum
        .into_values()
        .map(|item| {
            let total = item
                .input_tokens
                .saturating_add(item.cache_read_tokens)
                .saturating_add(item.cache_write_tokens)
                .saturating_add(item.output_tokens);
            TokenUsageSlice {
                timestamp_ms: item.latest_ts,
                engine: item.engine,
                scene: item.scene,
                provider: item.provider,
                model: item.model,
                session_id: item.session_id,
                session_title: item.session_title,
                workspace_root: item.workspace_root,
                turn_count: item.turn_count,
                input_tokens: item.input_tokens,
                cache_read_tokens: item.cache_read_tokens,
                cache_write_tokens: item.cache_write_tokens,
                output_tokens: item.output_tokens,
                total_tokens: total,
            }
        })
        .collect();

    slices.sort_by(|a, b| {
        b.timestamp_ms
            .cmp(&a.timestamp_ms)
            .then_with(|| b.total_tokens.cmp(&a.total_tokens))
    });

    if slices.len() > MAX_RETURNED_SLICES {
        let overflow = slices.split_off(MAX_RETURNED_SLICES - 1);
        let mut older_by_group: HashMap<(String, String, String, String), TokenUsageSlice> =
            HashMap::new();
        for item in overflow {
            let key = (
                item.engine.clone(),
                item.scene.clone(),
                item.provider.clone(),
                item.model.clone(),
            );
            let merged = older_by_group
                .entry(key)
                .or_insert_with(|| TokenUsageSlice {
                    timestamp_ms: item.timestamp_ms,
                    engine: item.engine.clone(),
                    scene: item.scene.clone(),
                    provider: item.provider.clone(),
                    model: item.model.clone(),
                    session_id: format!("archived-{}-{}", item.engine, item.model),
                    session_title: "早期归档会话汇总".to_string(),
                    workspace_root: String::new(),
                    turn_count: 0,
                    input_tokens: 0,
                    cache_read_tokens: 0,
                    cache_write_tokens: 0,
                    output_tokens: 0,
                    total_tokens: 0,
                });
            if item.timestamp_ms > merged.timestamp_ms {
                merged.timestamp_ms = item.timestamp_ms;
            }
            merged.turn_count = merged.turn_count.saturating_add(item.turn_count);
            merged.input_tokens = merged.input_tokens.saturating_add(item.input_tokens);
            merged.cache_read_tokens = merged
                .cache_read_tokens
                .saturating_add(item.cache_read_tokens);
            merged.cache_write_tokens = merged
                .cache_write_tokens
                .saturating_add(item.cache_write_tokens);
            merged.output_tokens = merged.output_tokens.saturating_add(item.output_tokens);
            merged.total_tokens = merged.total_tokens.saturating_add(item.total_tokens);
        }
        slices.extend(older_by_group.into_values());
    }

    TokenUsageReport {
        generated_at: now_epoch_ms(),
        slices,
        scanned_files,
    }
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

#[tauri::command]
pub async fn butler_token_usage_query(app: tauri::AppHandle) -> Result<TokenUsageReport, String> {
    let app_local_data = app.path().app_local_data_dir().ok();
    let app_data = app.path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let home = user_home_dir();

        let mut pi_dirs = Vec::new();
        if let Some(ref local) = app_local_data {
            pi_dirs.push(local.join("pi").join("agent"));
        }
        if let Some(ref h) = home {
            pi_dirs.push(h.join(".pi").join("rocketx-agent"));
        }

        let mut codex_dirs = Vec::new();
        if let Some(env_codex) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
            codex_dirs.push(PathBuf::from(env_codex));
        }
        if let Some(ref h) = home {
            codex_dirs.push(h.join(".codex"));
        }
        codex_dirs.extend(collect_managed_profile_dirs(app_data.as_deref(), "codex"));

        let mut claude_dirs = Vec::new();
        if let Some(ref h) = home {
            claude_dirs.push(h.join(".claude"));
        }
        claude_dirs.extend(collect_managed_profile_dirs(app_data.as_deref(), "claude"));

        collect_token_usage_report_from_roots(
            &dedupe_dirs(pi_dirs),
            &dedupe_dirs(codex_dirs),
            &dedupe_dirs(claude_dirs),
        )
    })
    .await
    .map_err(|error| format!("统计本地 Token 用量失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn aggregates_pi_scenes_codex_deltas_and_claude_streaming_dedupe() {
        let temp =
            std::env::temp_dir().join(format!("rocketx-token-usage-test-{}", uuid::Uuid::new_v4()));
        let pi_dir = temp.join("pi-agent");
        let pi_sessions = pi_dir.join("sessions").join("proj");
        let codex_dir = temp.join("codex-home");
        let codex_sessions = codex_dir
            .join("sessions")
            .join("2026")
            .join("12")
            .join("02");
        let claude_dir = temp.join("claude-home");
        let claude_proj = claude_dir.join("projects").join("repo-a");

        fs::create_dir_all(&pi_sessions).unwrap();
        fs::create_dir_all(&codex_sessions).unwrap();
        fs::create_dir_all(&claude_proj).unwrap();

        // 1) Pi thread index + AI discussion session + followup model-only log
        fs::write(
            pi_dir.join("rocketx-thread-index.json"),
            serde_json::json!({
                "threads": {
                    "pi-disc-1": {
                        "id": "pi-disc-1",
                        "name": "AI 讨论 · 系统架构 · 架构评审群",
                        "preview": "评估架构",
                        "cwd": "D:/Repos/rocketchatx",
                        "modelProvider": "deepseek"
                    }
                }
            })
            .to_string(),
        )
        .unwrap();

        let mut pi_file = File::create(pi_sessions.join("pi-disc-1.jsonl")).unwrap();
        writeln!(
            pi_file,
            "{}",
            serde_json::json!({
                "type": "session",
                "id": "pi-disc-1",
                "cwd": "D:/Repos/rocketchatx",
                "timestamp": "2026-12-02T08:00:00Z"
            })
        )
        .unwrap();
        writeln!(
            pi_file,
            "{}",
            serde_json::json!({
                "type": "message",
                "timestamp": "2026-12-02T08:01:00Z",
                "message": {
                    "role": "assistant",
                    "provider": "deepseek",
                    "model": "deepseek-v4-flash",
                    "timestamp": 1796200000000_i64,
                    "usage": {
                        "input": 1200,
                        "output": 450,
                        "cacheRead": 3000,
                        "cacheWrite": 100
                    }
                }
            })
        )
        .unwrap();

        fs::write(
            pi_dir.join("rocketx-followup-usage.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({
                    "timestamp": 1796200060000_i64,
                    "scene": "message_followup",
                    "provider": "deepseek",
                    "model": "deepseek-v4-flash",
                    "usage": { "input": 500, "output": 120, "cacheRead": 200, "cacheWrite": 0 }
                })
            ),
        )
        .unwrap();

        // 2) Codex cumulative token_count with duplicate emission
        let mut codex_file = File::create(codex_sessions.join("rollout-1.jsonl")).unwrap();
        writeln!(
            codex_file,
            "{}",
            serde_json::json!({
                "timestamp": "2026-12-02T08:10:00Z",
                "type": "session_meta",
                "payload": { "id": "codex-s1", "cwd": "D:/Repos/rocketchatx", "model_provider": "openai" }
            })
        )
        .unwrap();
        writeln!(
            codex_file,
            "{}",
            serde_json::json!({
                "timestamp": "2026-12-02T08:10:01Z",
                "type": "turn_context",
                "payload": { "model": "gpt-5.4" }
            })
        )
        .unwrap();
        writeln!(
            codex_file,
            "{}",
            serde_json::json!({
                "timestamp": "2026-12-02T08:10:05Z",
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": {
                            "input_tokens": 5000,
                            "cached_input_tokens": 4000,
                            "output_tokens": 600,
                            "total_tokens": 5600
                        }
                    }
                }
            })
        )
        .unwrap();
        // Duplicate identical cumulative snapshot should be ignored
        writeln!(
            codex_file,
            "{}",
            serde_json::json!({
                "timestamp": "2026-12-02T08:10:06Z",
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": {
                            "input_tokens": 5000,
                            "cached_input_tokens": 4000,
                            "output_tokens": 600,
                            "total_tokens": 5600
                        }
                    }
                }
            })
        )
        .unwrap();
        // Second turn cumulative snapshot adds +2000 input (+1500 cached -> +500 uncached) and +300 output
        writeln!(
            codex_file,
            "{}",
            serde_json::json!({
                "timestamp": "2026-12-02T08:12:00Z",
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": {
                            "input_tokens": 7000,
                            "cached_input_tokens": 5500,
                            "output_tokens": 900,
                            "total_tokens": 7900
                        }
                    }
                }
            })
        )
        .unwrap();

        // 3) Claude Code streaming assistant snapshots sharing same `message.id`
        let mut claude_file = File::create(claude_proj.join("claude-s1.jsonl")).unwrap();
        writeln!(
            claude_file,
            "{}",
            serde_json::json!({
                "type": "user",
                "sessionId": "claude-s1",
                "cwd": "D:/Repos/rocketchatx",
                "timestamp": "2026-12-02T08:20:00Z",
                "message": { "role": "user", "content": "Review token usage module" }
            })
        )
        .unwrap();
        writeln!(
            claude_file,
            "{}",
            serde_json::json!({
                "type": "assistant",
                "sessionId": "claude-s1",
                "timestamp": "2026-12-02T08:20:02Z",
                "message": {
                    "id": "msg_stream_1",
                    "model": "claude-sonnet-4-6",
                    "usage": {
                        "input_tokens": 300,
                        "cache_read_input_tokens": 2000,
                        "cache_creation_input_tokens": 400,
                        "output_tokens": 25
                    }
                }
            })
        )
        .unwrap();
        writeln!(
            claude_file,
            "{}",
            serde_json::json!({
                "type": "assistant",
                "sessionId": "claude-s1",
                "timestamp": "2026-12-02T08:20:08Z",
                "message": {
                    "id": "msg_stream_1",
                    "model": "claude-sonnet-4-6",
                    "usage": {
                        "input_tokens": 300,
                        "cache_read_input_tokens": 2000,
                        "cache_creation_input_tokens": 400,
                        "output_tokens": 380
                    }
                }
            })
        )
        .unwrap();

        let report = collect_token_usage_report_from_roots(&[pi_dir], &[codex_dir], &[claude_dir]);
        fs::remove_dir_all(&temp).unwrap();

        assert_eq!(report.scanned_files, 4);

        let pi_disc = report
            .slices
            .iter()
            .find(|s| s.scene == "ai_discussion")
            .expect("missing ai_discussion slice");
        assert_eq!(pi_disc.input_tokens, 1200);
        assert_eq!(pi_disc.cache_read_tokens, 3000);
        assert_eq!(pi_disc.cache_write_tokens, 100);
        assert_eq!(pi_disc.output_tokens, 450);
        assert_eq!(pi_disc.total_tokens, 4750);

        let pi_followup = report
            .slices
            .iter()
            .find(|s| s.scene == "message_followup")
            .expect("missing message_followup slice");
        assert_eq!(pi_followup.total_tokens, 820);

        let codex_slice = report
            .slices
            .iter()
            .find(|s| s.engine == "codex")
            .expect("missing codex slice");
        assert_eq!(codex_slice.turn_count, 2);
        assert_eq!(codex_slice.input_tokens, 1500);
        assert_eq!(codex_slice.cache_read_tokens, 5500);
        assert_eq!(codex_slice.output_tokens, 900);
        assert_eq!(codex_slice.total_tokens, 7900);

        let claude_slice = report
            .slices
            .iter()
            .find(|s| s.engine == "claude")
            .expect("missing claude slice");
        assert_eq!(claude_slice.turn_count, 1);
        assert_eq!(claude_slice.input_tokens, 300);
        assert_eq!(claude_slice.cache_read_tokens, 2000);
        assert_eq!(claude_slice.cache_write_tokens, 400);
        assert_eq!(claude_slice.output_tokens, 380);
        assert_eq!(claude_slice.total_tokens, 3080);
    }
}
