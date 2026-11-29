use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

const MEMORY_MIRROR_ROOT: &str = "butler_memory_markdown";
const SOUL_FILENAME: &str = "SOUL.md";
const MEMORY_FILENAME: &str = "MEMORY.md";
const UNDO_HISTORY_DIR: &str = ".history";
const UNDO_HISTORY_FILE: &str = "undo.jsonl";
const MAX_UNDO_REVISIONS: usize = 20;
const MAX_MARKDOWN_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ButlerMemoryMarkdownSnapshot {
    pub dir_path: String,
    pub soul_path: String,
    pub memory_path: String,
    pub soul_content: String,
    pub memory_content: String,
    pub undo_count: usize,
    pub last_updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ButlerMemoryMarkdownWriteInput {
    pub account_scope: String,
    pub soul_content: Option<String>,
    pub memory_content: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoRevisionRecord {
    timestamp_ms: i64,
    reason: String,
    soul_content: String,
    memory_content: String,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn scope_folder_name(account_scope: &str) -> String {
    let trimmed = account_scope.trim();
    let canonical = if trimmed.is_empty() { "local" } else { trimmed };
    let mut hasher = Sha256::new();
    hasher.update(canonical.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(24);
    for b in &digest[..12] {
        hex.push_str(&format!("{b:02x}"));
    }
    format!("scope-{hex}")
}

fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
    if content.len() > MAX_MARKDOWN_BYTES {
        return Err("明文记忆文件超出 256KB 上限".to_string());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建记忆目录：{e}"))?;
    }
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入临时记忆文件失败：{e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("原子替换记忆文件失败：{e}"))?;
    Ok(())
}

fn load_undo_records(history_path: &Path) -> Vec<UndoRevisionRecord> {
    let Ok(raw) = fs::read_to_string(history_path) else {
        return Vec::new();
    };
    raw.lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str::<UndoRevisionRecord>(line).ok())
        .collect()
}

fn save_undo_records(history_path: &Path, records: &[UndoRevisionRecord]) -> Result<(), String> {
    if let Some(parent) = history_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建记忆撤销历史目录：{e}"))?;
    }
    let start = records.len().saturating_sub(MAX_UNDO_REVISIONS);
    let mut out = String::new();
    for rec in &records[start..] {
        if let Ok(line) = serde_json::to_string(rec) {
            out.push_str(&line);
            out.push('\n');
        }
    }
    let tmp = history_path.with_extension("jsonl.tmp");
    fs::write(&tmp, out.as_bytes()).map_err(|e| format!("写入撤销历史失败：{e}"))?;
    fs::rename(&tmp, history_path).map_err(|e| format!("保存撤销历史失败：{e}"))?;
    Ok(())
}

pub(crate) fn read_memory_markdown_in_root(
    base_dir: &Path,
    account_scope: &str,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let dir = base_dir
        .join(MEMORY_MIRROR_ROOT)
        .join(scope_folder_name(account_scope));
    fs::create_dir_all(&dir).map_err(|e| format!("初始化记忆档案目录失败：{e}"))?;
    let soul_path = dir.join(SOUL_FILENAME);
    let memory_path = dir.join(MEMORY_FILENAME);
    let history_path = dir.join(UNDO_HISTORY_DIR).join(UNDO_HISTORY_FILE);

    let soul_content = fs::read_to_string(&soul_path).unwrap_or_default();
    let memory_content = fs::read_to_string(&memory_path).unwrap_or_default();
    let undo_count = load_undo_records(&history_path).len();

    Ok(ButlerMemoryMarkdownSnapshot {
        dir_path: crate::native::process::host_path(&dir),
        soul_path: crate::native::process::host_path(&soul_path),
        memory_path: crate::native::process::host_path(&memory_path),
        soul_content,
        memory_content,
        undo_count,
        last_updated_at: now_epoch_ms(),
    })
}

pub(crate) fn write_memory_markdown_in_root(
    base_dir: &Path,
    input: ButlerMemoryMarkdownWriteInput,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let dir = base_dir
        .join(MEMORY_MIRROR_ROOT)
        .join(scope_folder_name(&input.account_scope));
    fs::create_dir_all(&dir).map_err(|e| format!("初始化记忆档案目录失败：{e}"))?;
    let soul_path = dir.join(SOUL_FILENAME);
    let memory_path = dir.join(MEMORY_FILENAME);
    let history_path = dir.join(UNDO_HISTORY_DIR).join(UNDO_HISTORY_FILE);

    let prev_soul = fs::read_to_string(&soul_path).unwrap_or_default();
    let prev_memory = fs::read_to_string(&memory_path).unwrap_or_default();

    let next_soul = input.soul_content.unwrap_or_else(|| prev_soul.clone());
    let next_memory = input.memory_content.unwrap_or_else(|| prev_memory.clone());

    if prev_soul != next_soul || prev_memory != next_memory {
        if !prev_soul.is_empty() || !prev_memory.is_empty() {
            let mut history = load_undo_records(&history_path);
            history.push(UndoRevisionRecord {
                timestamp_ms: now_epoch_ms(),
                reason: input.reason.unwrap_or_else(|| "manual_edit".to_string()),
                soul_content: prev_soul,
                memory_content: prev_memory,
            });
            save_undo_records(&history_path, &history)?;
        }
        atomic_write_text(&soul_path, &next_soul)?;
        atomic_write_text(&memory_path, &next_memory)?;
    }

    read_memory_markdown_in_root(base_dir, &input.account_scope)
}

pub(crate) fn undo_memory_markdown_in_root(
    base_dir: &Path,
    account_scope: &str,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let dir = base_dir
        .join(MEMORY_MIRROR_ROOT)
        .join(scope_folder_name(account_scope));
    let soul_path = dir.join(SOUL_FILENAME);
    let memory_path = dir.join(MEMORY_FILENAME);
    let history_path = dir.join(UNDO_HISTORY_DIR).join(UNDO_HISTORY_FILE);

    let mut history = load_undo_records(&history_path);
    let Some(last) = history.pop() else {
        return Err("暂无可撤销的记忆档案修改记录".to_string());
    };
    atomic_write_text(&soul_path, &last.soul_content)?;
    atomic_write_text(&memory_path, &last.memory_content)?;
    save_undo_records(&history_path, &history)?;

    read_memory_markdown_in_root(base_dir, account_scope)
}

fn app_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{e}"))
}

#[tauri::command]
pub async fn butler_memory_markdown_read(
    app: tauri::AppHandle,
    account_scope: String,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_memory_markdown_in_root(&base_dir, &account_scope)
    })
    .await
    .map_err(|e| format!("读取明文记忆档案失败：{e}"))?
}

#[tauri::command]
pub async fn butler_memory_markdown_write(
    app: tauri::AppHandle,
    input: ButlerMemoryMarkdownWriteInput,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || write_memory_markdown_in_root(&base_dir, input))
        .await
        .map_err(|e| format!("保存明文记忆档案失败：{e}"))?
}

#[tauri::command]
pub async fn butler_memory_markdown_undo(
    app: tauri::AppHandle,
    account_scope: String,
) -> Result<ButlerMemoryMarkdownSnapshot, String> {
    let base_dir = app_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        undo_memory_markdown_in_root(&base_dir, &account_scope)
    })
    .await
    .map_err(|e| format!("撤销明文记忆档案失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_reads_and_undoes_soul_and_memory_files_safely() {
        let tmp = std::env::temp_dir().join(format!("rcx-mem-md-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let initial = write_memory_markdown_in_root(
            &tmp,
            ButlerMemoryMarkdownWriteInput {
                account_scope: "../escape@host".to_string(),
                soul_content: Some("# SOUL v1".to_string()),
                memory_content: Some("- [protected] Keep tests green".to_string()),
                reason: Some("init".to_string()),
            },
        )
        .unwrap();
        assert_eq!(initial.soul_content, "# SOUL v1");
        assert_eq!(initial.undo_count, 0);
        assert!(Path::new(&initial.dir_path).starts_with(tmp.join(MEMORY_MIRROR_ROOT)));

        let v2 = write_memory_markdown_in_root(
            &tmp,
            ButlerMemoryMarkdownWriteInput {
                account_scope: "../escape@host".to_string(),
                soul_content: Some("# SOUL v2".to_string()),
                memory_content: Some("- [2026-11-29] Updated fact".to_string()),
                reason: Some("user_edit".to_string()),
            },
        )
        .unwrap();
        assert_eq!(v2.soul_content, "# SOUL v2");
        assert_eq!(v2.undo_count, 1);

        let undone = undo_memory_markdown_in_root(&tmp, "../escape@host").unwrap();
        assert_eq!(undone.soul_content, "# SOUL v1");
        assert_eq!(undone.memory_content, "- [protected] Keep tests green");
        assert_eq!(undone.undo_count, 0);

        let _ = fs::remove_dir_all(&tmp);
    }
}
