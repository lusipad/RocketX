use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use tauri::Manager;

pub const DISPATCH_MAILBOX_DB_FILENAME: &str = "dispatch_mailbox.sqlite";
pub const NESTED_WORKER_MAX_DEPTH: i64 = 4;
pub const MAILBOX_MAX_BODY_BYTES: usize = 64 * 1024;

const MAX_IDENTIFIER_LEN: usize = 256;
const DEFAULT_LIST_LIMIT: u32 = 200;
const MAX_LIST_LIMIT: u32 = 1000;

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS dispatch_authorities (
        dispatch_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        expected_incarnation TEXT NOT NULL,
        expected_session_id TEXT,
        expected_pane_key TEXT,
        depth INTEGER NOT NULL CHECK (depth >= 0 AND depth < 4),
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dispatch_authorities_task
        ON dispatch_authorities(task_id);

    CREATE TABLE IF NOT EXISTS mailbox_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        dispatch_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('ask', 'reply', 'worker_done', 'escalation', 'gate')),
        sender_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        incarnation TEXT,
        session_id TEXT,
        pane_key TEXT,
        body_json TEXT NOT NULL,
        reply_to_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'resolved', 'rejected_stale')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mailbox_messages_task
        ON mailbox_messages(task_id);
    CREATE INDEX IF NOT EXISTS idx_mailbox_messages_thread
        ON mailbox_messages(thread_id);
    CREATE INDEX IF NOT EXISTS idx_mailbox_messages_dispatch
        ON mailbox_messages(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_mailbox_messages_recipient_status
        ON mailbox_messages(recipient_id, status);
    CREATE INDEX IF NOT EXISTS idx_mailbox_messages_status_created
        ON mailbox_messages(status, created_at);
";

const MAILBOX_MESSAGE_COLUMNS: &str = "id, thread_id, task_id, dispatch_id, kind, sender_id, recipient_id, incarnation, session_id, pane_key, body_json, reply_to_id, status, created_at, updated_at";

static MAILBOX_INIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn init_lock() -> &'static Mutex<()> {
    MAILBOX_INIT_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchAuthorityRecord {
    pub dispatch_id: String,
    pub task_id: String,
    pub expected_incarnation: String,
    pub expected_session_id: Option<String>,
    pub expected_pane_key: Option<String>,
    pub depth: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterDispatchAuthorityInput {
    pub dispatch_id: String,
    pub task_id: String,
    pub expected_incarnation: String,
    pub expected_session_id: Option<String>,
    pub expected_pane_key: Option<String>,
    pub depth: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MailboxMessageRecord {
    pub id: String,
    pub thread_id: String,
    pub task_id: String,
    pub dispatch_id: String,
    pub kind: String,
    pub sender_id: String,
    pub recipient_id: String,
    pub incarnation: Option<String>,
    pub session_id: Option<String>,
    pub pane_key: Option<String>,
    pub body_json: String,
    pub reply_to_id: Option<String>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailboxSendInput {
    pub id: Option<String>,
    pub thread_id: Option<String>,
    pub task_id: String,
    pub dispatch_id: String,
    pub kind: String,
    pub sender_id: String,
    pub recipient_id: String,
    pub incarnation: Option<String>,
    pub session_id: Option<String>,
    pub pane_key: Option<String>,
    pub body_json: String,
    pub reply_to_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailboxReplyInput {
    pub reply_to_id: String,
    pub sender_id: String,
    pub recipient_id: Option<String>,
    pub body_json: String,
    pub incarnation: Option<String>,
    pub session_id: Option<String>,
    pub pane_key: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailboxListFilter {
    pub task_id: Option<String>,
    pub thread_id: Option<String>,
    pub dispatch_id: Option<String>,
    pub recipient_id: Option<String>,
    pub sender_id: Option<String>,
    pub kind: Option<String>,
    pub status: Option<String>,
    pub limit: Option<u32>,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn mailbox_db_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(DISPATCH_MAILBOX_DB_FILENAME)
}

fn contains_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn validate_required_id(field: &str, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("mailbox field '{field}' must not be empty"));
    }
    if trimmed.len() > MAX_IDENTIFIER_LEN {
        return Err(format!(
            "mailbox field '{field}' exceeds max length ({MAX_IDENTIFIER_LEN} bytes)"
        ));
    }
    if contains_control_chars(trimmed) {
        return Err(format!(
            "mailbox field '{field}' must not contain control characters"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_id(field: &str, raw: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_IDENTIFIER_LEN {
        return Err(format!(
            "mailbox field '{field}' exceeds max length ({MAX_IDENTIFIER_LEN} bytes)"
        ));
    }
    if contains_control_chars(trimmed) {
        return Err(format!(
            "mailbox field '{field}' must not contain control characters"
        ));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_kind(raw: &str) -> Result<&'static str, String> {
    match raw.trim() {
        "ask" => Ok("ask"),
        "reply" => Ok("reply"),
        "worker_done" => Ok("worker_done"),
        "escalation" => Ok("escalation"),
        "gate" => Ok("gate"),
        other => Err(format!(
            "unsupported mailbox kind '{other}' (expected ask|reply|worker_done|escalation|gate)"
        )),
    }
}

fn validate_status(raw: &str) -> Result<&'static str, String> {
    match raw.trim() {
        "pending" => Ok("pending"),
        "delivered" => Ok("delivered"),
        "resolved" => Ok("resolved"),
        "rejected_stale" => Ok("rejected_stale"),
        other => Err(format!(
            "unsupported mailbox status '{other}' (expected pending|delivered|resolved|rejected_stale)"
        )),
    }
}

fn validate_body_json(raw: &str) -> Result<String, String> {
    if raw.len() > MAILBOX_MAX_BODY_BYTES {
        return Err(format!(
            "mailbox body_json exceeds max size of {MAILBOX_MAX_BODY_BYTES} bytes (got {} bytes)",
            raw.len()
        ));
    }
    if raw.trim().is_empty() {
        return Err("mailbox body_json must not be empty".to_string());
    }
    serde_json::from_str::<serde_json::Value>(raw)
        .map_err(|error| format!("mailbox body_json must be valid JSON: {error}"))?;
    Ok(raw.to_string())
}

pub fn open_mailbox_connection(db_path: &Path) -> Result<Connection, String> {
    let _guard = init_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create dispatch mailbox directory: {error}"))?;
    }
    let connection = Connection::open(db_path)
        .map_err(|error| format!("failed to open dispatch mailbox database: {error}"))?;
    connection
        .execute_batch(
            "PRAGMA busy_timeout = 5000;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|error| format!("failed to configure dispatch mailbox WAL pragmas: {error}"))?;
    connection
        .execute_batch(SCHEMA_SQL)
        .map_err(|error| format!("failed to initialize dispatch mailbox schema: {error}"))?;
    Ok(connection)
}

fn map_message_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MailboxMessageRecord> {
    Ok(MailboxMessageRecord {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        task_id: row.get(2)?,
        dispatch_id: row.get(3)?,
        kind: row.get(4)?,
        sender_id: row.get(5)?,
        recipient_id: row.get(6)?,
        incarnation: row.get(7)?,
        session_id: row.get(8)?,
        pane_key: row.get(9)?,
        body_json: row.get(10)?,
        reply_to_id: row.get(11)?,
        status: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn map_authority_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DispatchAuthorityRecord> {
    Ok(DispatchAuthorityRecord {
        dispatch_id: row.get(0)?,
        task_id: row.get(1)?,
        expected_incarnation: row.get(2)?,
        expected_session_id: row.get(3)?,
        expected_pane_key: row.get(4)?,
        depth: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn insert_message_row(
    tx: &rusqlite::Transaction<'_>,
    record: &MailboxMessageRecord,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO mailbox_messages (
            id, thread_id, task_id, dispatch_id, kind,
            sender_id, recipient_id, incarnation, session_id, pane_key,
            body_json, reply_to_id, status, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            &record.id,
            &record.thread_id,
            &record.task_id,
            &record.dispatch_id,
            &record.kind,
            &record.sender_id,
            &record.recipient_id,
            &record.incarnation,
            &record.session_id,
            &record.pane_key,
            &record.body_json,
            &record.reply_to_id,
            &record.status,
            record.created_at,
            record.updated_at,
        ],
    )
    .map_err(|error| format!("failed to insert mailbox message: {error}"))?;
    Ok(())
}

fn collect_authority_mismatches(
    authority: &DispatchAuthorityRecord,
    task_id: &str,
    incarnation: Option<&str>,
    session_id: Option<&str>,
    pane_key: Option<&str>,
) -> Vec<String> {
    let mut mismatches = Vec::new();
    if authority.task_id != task_id {
        mismatches.push(format!(
            "task_id mismatch (expected '{}', got '{task_id}')",
            authority.task_id
        ));
    }
    match incarnation {
        Some(actual) if actual == authority.expected_incarnation => {}
        Some(actual) => mismatches.push(format!(
            "incarnation mismatch (expected '{}', got '{actual}')",
            authority.expected_incarnation
        )),
        None => mismatches.push(format!(
            "missing incarnation (expected '{}')",
            authority.expected_incarnation
        )),
    }
    if let Some(ref expected_sid) = authority.expected_session_id {
        match session_id {
            Some(actual) if actual == expected_sid => {}
            Some(actual) => mismatches.push(format!(
                "session_id mismatch (expected '{expected_sid}', got '{actual}')"
            )),
            None => mismatches.push(format!("missing session_id (expected '{expected_sid}')")),
        }
    }
    if let Some(ref expected_pk) = authority.expected_pane_key {
        match pane_key {
            Some(actual) if actual == expected_pk => {}
            Some(actual) => mismatches.push(format!(
                "pane_key mismatch (expected '{expected_pk}', got '{actual}')"
            )),
            None => mismatches.push(format!("missing pane_key (expected '{expected_pk}')")),
        }
    }
    mismatches
}

pub fn register_dispatch_at(
    db_path: &Path,
    input: RegisterDispatchAuthorityInput,
    now_ms: i64,
) -> Result<DispatchAuthorityRecord, String> {
    if input.depth < 0 || input.depth >= NESTED_WORKER_MAX_DEPTH {
        return Err(format!(
            "nested worker dispatch depth {} out of bounds (must satisfy 0 <= depth < {NESTED_WORKER_MAX_DEPTH})",
            input.depth
        ));
    }
    let dispatch_id = validate_required_id("dispatchId", &input.dispatch_id)?;
    let task_id = validate_required_id("taskId", &input.task_id)?;
    let expected_incarnation =
        validate_required_id("expectedIncarnation", &input.expected_incarnation)?;
    let expected_session_id = validate_optional_id("expectedSessionId", input.expected_session_id)?;
    let expected_pane_key = validate_optional_id("expectedPaneKey", input.expected_pane_key)?;

    let mut connection = open_mailbox_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin dispatch authority transaction: {error}"))?;

    tx.execute(
        "INSERT INTO dispatch_authorities (
            dispatch_id, task_id, expected_incarnation, expected_session_id,
            expected_pane_key, depth, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(dispatch_id) DO UPDATE SET
            task_id = excluded.task_id,
            expected_incarnation = excluded.expected_incarnation,
            expected_session_id = excluded.expected_session_id,
            expected_pane_key = excluded.expected_pane_key,
            depth = excluded.depth,
            created_at = excluded.created_at",
        params![
            &dispatch_id,
            &task_id,
            &expected_incarnation,
            &expected_session_id,
            &expected_pane_key,
            input.depth,
            now_ms,
        ],
    )
    .map_err(|error| format!("failed to register dispatch authority: {error}"))?;

    tx.commit()
        .map_err(|error| format!("failed to commit dispatch authority transaction: {error}"))?;

    Ok(DispatchAuthorityRecord {
        dispatch_id,
        task_id,
        expected_incarnation,
        expected_session_id,
        expected_pane_key,
        depth: input.depth,
        created_at: now_ms,
    })
}

pub fn send_mailbox_message_at(
    db_path: &Path,
    input: MailboxSendInput,
    now_ms: i64,
) -> Result<MailboxMessageRecord, String> {
    let kind = validate_kind(&input.kind)?;
    let task_id = validate_required_id("taskId", &input.task_id)?;
    let dispatch_id = validate_required_id("dispatchId", &input.dispatch_id)?;
    let sender_id = validate_required_id("senderId", &input.sender_id)?;
    let recipient_id = validate_required_id("recipientId", &input.recipient_id)?;
    let explicit_id = validate_optional_id("id", input.id)?;
    let explicit_thread_id = validate_optional_id("threadId", input.thread_id)?;
    let incarnation = validate_optional_id("incarnation", input.incarnation)?;
    let session_id = validate_optional_id("sessionId", input.session_id)?;
    let pane_key = validate_optional_id("paneKey", input.pane_key)?;
    let reply_to_id = validate_optional_id("replyToId", input.reply_to_id)?;
    let body_json = validate_body_json(&input.body_json)?;

    let mut connection = open_mailbox_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin mailbox send transaction: {error}"))?;

    let resolved_thread_id = match explicit_thread_id {
        Some(value) => value,
        None => {
            if let Some(ref parent_id) = reply_to_id {
                let parent_thread = tx
                    .query_row(
                        "SELECT thread_id FROM mailbox_messages WHERE id = ?1",
                        params![parent_id],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|error| format!("failed to look up parent thread: {error}"))?;
                parent_thread.unwrap_or_else(|| format!("thread-{}", uuid::Uuid::new_v4().simple()))
            } else {
                format!("thread-{}", uuid::Uuid::new_v4().simple())
            }
        }
    };

    let message_id =
        explicit_id.unwrap_or_else(|| format!("mbx-{}", uuid::Uuid::new_v4().simple()));

    if matches!(kind, "worker_done" | "gate") {
        let authority = tx
            .query_row(
                "SELECT dispatch_id, task_id, expected_incarnation, expected_session_id,
                        expected_pane_key, depth, created_at
                 FROM dispatch_authorities
                 WHERE dispatch_id = ?1",
                params![&dispatch_id],
                map_authority_row,
            )
            .optional()
            .map_err(|error| format!("failed to query dispatch authority: {error}"))?;

        if let Some(authority) = authority {
            let mismatches = collect_authority_mismatches(
                &authority,
                &task_id,
                incarnation.as_deref(),
                session_id.as_deref(),
                pane_key.as_deref(),
            );
            if !mismatches.is_empty() {
                let audit_record = MailboxMessageRecord {
                    id: message_id,
                    thread_id: resolved_thread_id,
                    task_id,
                    dispatch_id: dispatch_id.clone(),
                    kind: kind.to_string(),
                    sender_id,
                    recipient_id,
                    incarnation,
                    session_id,
                    pane_key,
                    body_json,
                    reply_to_id,
                    status: "rejected_stale".to_string(),
                    created_at: now_ms,
                    updated_at: now_ms,
                };
                insert_message_row(&tx, &audit_record)?;
                tx.commit().map_err(|error| {
                    format!("failed to commit stale-authority audit record: {error}")
                })?;
                return Err(format!(
                    "stale_lifecycle_authority: dispatch '{dispatch_id}' rejected for kind '{kind}': {}",
                    mismatches.join("; ")
                ));
            }
        }
    }

    let initial_status = match kind {
        "ask" | "escalation" | "gate" => "pending",
        "reply" | "worker_done" => "delivered",
        _ => "pending",
    };

    let record = MailboxMessageRecord {
        id: message_id,
        thread_id: resolved_thread_id,
        task_id,
        dispatch_id,
        kind: kind.to_string(),
        sender_id,
        recipient_id,
        incarnation,
        session_id,
        pane_key,
        body_json,
        reply_to_id,
        status: initial_status.to_string(),
        created_at: now_ms,
        updated_at: now_ms,
    };

    insert_message_row(&tx, &record)?;
    tx.commit()
        .map_err(|error| format!("failed to commit mailbox send transaction: {error}"))?;
    Ok(record)
}

pub fn list_mailbox_messages_at(
    db_path: &Path,
    filter: Option<MailboxListFilter>,
) -> Result<Vec<MailboxMessageRecord>, String> {
    let filter = filter.unwrap_or_default();
    let task_id = validate_optional_id("taskId", filter.task_id)?;
    let thread_id = validate_optional_id("threadId", filter.thread_id)?;
    let dispatch_id = validate_optional_id("dispatchId", filter.dispatch_id)?;
    let recipient_id = validate_optional_id("recipientId", filter.recipient_id)?;
    let sender_id = validate_optional_id("senderId", filter.sender_id)?;
    let kind = match filter
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(raw) => Some(validate_kind(raw)?.to_string()),
        None => None,
    };
    let status = match filter
        .status
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(raw) => Some(validate_status(raw)?.to_string()),
        None => None,
    };
    let limit = filter
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);

    let connection = open_mailbox_connection(db_path)?;
    let mut clauses: Vec<&'static str> = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(value) = task_id {
        clauses.push("task_id = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = thread_id {
        clauses.push("thread_id = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = dispatch_id {
        clauses.push("dispatch_id = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = recipient_id {
        clauses.push("recipient_id = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = sender_id {
        clauses.push("sender_id = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = kind {
        clauses.push("kind = ?");
        values.push(Value::Text(value));
    }
    if let Some(value) = status {
        clauses.push("status = ?");
        values.push(Value::Text(value));
    }

    let mut sql = format!("SELECT {MAILBOX_MESSAGE_COLUMNS} FROM mailbox_messages");
    if !clauses.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&clauses.join(" AND "));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT ?");
    values.push(Value::Integer(i64::from(limit)));

    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("failed to prepare mailbox list query: {error}"))?;
    let rows = statement
        .query_map(params_from_iter(values), map_message_row)
        .map_err(|error| format!("failed to execute mailbox list query: {error}"))?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(|error| format!("failed to decode mailbox row: {error}"))?);
    }
    Ok(records)
}

pub fn reply_mailbox_message_at(
    db_path: &Path,
    input: MailboxReplyInput,
    now_ms: i64,
) -> Result<MailboxMessageRecord, String> {
    let reply_to_id = validate_required_id("replyToId", &input.reply_to_id)?;
    let sender_id = validate_required_id("senderId", &input.sender_id)?;
    let explicit_recipient = validate_optional_id("recipientId", input.recipient_id)?;
    let incarnation = validate_optional_id("incarnation", input.incarnation)?;
    let session_id = validate_optional_id("sessionId", input.session_id)?;
    let pane_key = validate_optional_id("paneKey", input.pane_key)?;
    let body_json = validate_body_json(&input.body_json)?;

    let mut connection = open_mailbox_connection(db_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("failed to begin mailbox reply transaction: {error}"))?;

    let parent_sql =
        format!("SELECT {MAILBOX_MESSAGE_COLUMNS} FROM mailbox_messages WHERE id = ?1");
    let parent = tx
        .query_row(&parent_sql, params![&reply_to_id], map_message_row)
        .optional()
        .map_err(|error| format!("failed to look up parent mailbox message: {error}"))?
        .ok_or_else(|| format!("mailbox parent message not found: '{reply_to_id}'"))?;

    if parent.status == "rejected_stale" {
        return Err(format!(
            "cannot reply to stale-rejected audit message '{reply_to_id}'"
        ));
    }

    let recipient_id = explicit_recipient.unwrap_or_else(|| parent.sender_id.clone());
    let reply_record = MailboxMessageRecord {
        id: format!("mbx-{}", uuid::Uuid::new_v4().simple()),
        thread_id: parent.thread_id.clone(),
        task_id: parent.task_id.clone(),
        dispatch_id: parent.dispatch_id.clone(),
        kind: "reply".to_string(),
        sender_id,
        recipient_id,
        incarnation,
        session_id,
        pane_key,
        body_json,
        reply_to_id: Some(parent.id.clone()),
        status: "delivered".to_string(),
        created_at: now_ms,
        updated_at: now_ms,
    };

    insert_message_row(&tx, &reply_record)?;

    if matches!(parent.kind.as_str(), "ask" | "escalation" | "gate") {
        tx.execute(
            "UPDATE mailbox_messages SET status = 'resolved', updated_at = ?1 WHERE id = ?2",
            params![now_ms, &parent.id],
        )
        .map_err(|error| format!("failed to resolve parent mailbox message: {error}"))?;
    }

    tx.commit()
        .map_err(|error| format!("failed to commit mailbox reply transaction: {error}"))?;

    Ok(reply_record)
}

#[tauri::command]
pub async fn butler_mailbox_register_dispatch(
    app: tauri::AppHandle,
    input: RegisterDispatchAuthorityInput,
) -> Result<DispatchAuthorityRecord, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("failed to resolve app data directory: {error}"))?;
        register_dispatch_at(&mailbox_db_path(&app_data_dir), input, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("dispatch mailbox register task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_mailbox_send(
    app: tauri::AppHandle,
    input: MailboxSendInput,
) -> Result<MailboxMessageRecord, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("failed to resolve app data directory: {error}"))?;
        send_mailbox_message_at(&mailbox_db_path(&app_data_dir), input, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("dispatch mailbox send task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_mailbox_list(
    app: tauri::AppHandle,
    filter: Option<MailboxListFilter>,
) -> Result<Vec<MailboxMessageRecord>, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("failed to resolve app data directory: {error}"))?;
        list_mailbox_messages_at(&mailbox_db_path(&app_data_dir), filter)
    })
    .await
    .map_err(|error| format!("dispatch mailbox list task failed: {error}"))?
}

#[tauri::command]
pub async fn butler_mailbox_reply(
    app: tauri::AppHandle,
    input: MailboxReplyInput,
) -> Result<MailboxMessageRecord, String> {
    tokio::task::spawn_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("failed to resolve app data directory: {error}"))?;
        reply_mailbox_message_at(&mailbox_db_path(&app_data_dir), input, now_epoch_ms())
    })
    .await
    .map_err(|error| format!("dispatch mailbox reply task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempMailboxDir {
        dir: PathBuf,
    }

    impl TempMailboxDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "rcx-dispatch-mailbox-{label}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).expect("create temp mailbox dir");
            Self { dir }
        }

        fn db_path(&self) -> PathBuf {
            mailbox_db_path(&self.dir)
        }
    }

    impl Drop for TempMailboxDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn wal_pragmas_and_schema_are_configured_on_open() {
        let temp = TempMailboxDir::new("wal-pragmas");
        let db_path = temp.db_path();
        let conn = open_mailbox_connection(&db_path).expect("open mailbox db");

        let journal_mode: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .expect("query journal_mode");
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

        // PRAGMA synchronous = NORMAL corresponds to numeric value 1 in SQLite.
        let synchronous: i64 = conn
            .pragma_query_value(None, "synchronous", |row| row.get(0))
            .expect("query synchronous");
        assert_eq!(synchronous, 1);

        let foreign_keys: i64 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .expect("query foreign_keys");
        assert_eq!(foreign_keys, 1);

        let busy_timeout: i64 = conn
            .pragma_query_value(None, "busy_timeout", |row| row.get(0))
            .expect("query busy_timeout");
        assert_eq!(busy_timeout, 5000);

        let table_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN ('dispatch_authorities', 'mailbox_messages')",
                [],
                |row| row.get(0),
            )
            .expect("query schema tables");
        assert_eq!(table_count, 2);
    }

    #[test]
    fn register_dispatch_rejects_negative_and_ge_4_depth() {
        let temp = TempMailboxDir::new("depth-cap");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        for allowed_depth in 0..NESTED_WORKER_MAX_DEPTH {
            let rec = register_dispatch_at(
                &db_path,
                RegisterDispatchAuthorityInput {
                    dispatch_id: format!("disp-{allowed_depth}"),
                    task_id: "task-1".to_string(),
                    expected_incarnation: format!("inc-{allowed_depth}"),
                    expected_session_id: Some("sess-1".to_string()),
                    expected_pane_key: None,
                    depth: allowed_depth,
                },
                t0 + allowed_depth,
            )
            .expect("depth 0..3 should succeed");
            assert_eq!(rec.depth, allowed_depth);
        }

        for rejected_depth in [-1, NESTED_WORKER_MAX_DEPTH, 5, 42] {
            let err = register_dispatch_at(
                &db_path,
                RegisterDispatchAuthorityInput {
                    dispatch_id: format!("disp-bad-{rejected_depth}"),
                    task_id: "task-1".to_string(),
                    expected_incarnation: "inc-bad".to_string(),
                    expected_session_id: None,
                    expected_pane_key: None,
                    depth: rejected_depth,
                },
                t0 + 100,
            )
            .expect_err("depth < 0 or >= 4 must be rejected");
            assert!(
                err.contains("depth"),
                "error should mention depth cap, got: {err}"
            );
        }
    }

    #[test]
    fn ask_escalation_gate_reply_atomically_resolves_parent_in_transaction() {
        let temp = TempMailboxDir::new("reply-atomic");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        for (idx, kind) in ["ask", "escalation", "gate"].iter().enumerate() {
            let sent = send_mailbox_message_at(
                &db_path,
                MailboxSendInput {
                    id: Some(format!("parent-{kind}")),
                    thread_id: Some(format!("thread-{kind}")),
                    task_id: "task-reply".to_string(),
                    dispatch_id: "disp-reply".to_string(),
                    kind: (*kind).to_string(),
                    sender_id: format!("worker-{idx}"),
                    recipient_id: "butler".to_string(),
                    incarnation: Some("inc-1".to_string()),
                    session_id: None,
                    pane_key: None,
                    body_json: format!(r#"{{"question":"need decision for {kind}"}}"#),
                    reply_to_id: None,
                },
                t0 + (idx as i64) * 1000,
            )
            .expect("send parent message");
            assert_eq!(sent.status, "pending");

            let reply = reply_mailbox_message_at(
                &db_path,
                MailboxReplyInput {
                    reply_to_id: sent.id.clone(),
                    sender_id: "butler".to_string(),
                    recipient_id: None,
                    body_json: r#"{"decision":"proceed"}"#.to_string(),
                    incarnation: None,
                    session_id: None,
                    pane_key: None,
                },
                t0 + (idx as i64) * 1000 + 500,
            )
            .expect("reply should resolve parent");

            assert_eq!(reply.kind, "reply");
            assert_eq!(reply.status, "delivered");
            assert_eq!(reply.thread_id, sent.thread_id);
            assert_eq!(reply.task_id, sent.task_id);
            assert_eq!(reply.dispatch_id, sent.dispatch_id);
            assert_eq!(reply.reply_to_id.as_deref(), Some(sent.id.as_str()));
            assert_eq!(reply.recipient_id, sent.sender_id);

            let thread_msgs = list_mailbox_messages_at(
                &db_path,
                Some(MailboxListFilter {
                    thread_id: Some(sent.thread_id.clone()),
                    ..Default::default()
                }),
            )
            .expect("list thread");
            assert_eq!(thread_msgs.len(), 2);
            let updated_parent = thread_msgs
                .iter()
                .find(|msg| msg.id == sent.id)
                .expect("parent still present");
            assert_eq!(updated_parent.status, "resolved");
            assert_eq!(updated_parent.updated_at, t0 + (idx as i64) * 1000 + 500);
        }

        // Replying to a non-existent parent fails cleanly.
        let missing_err = reply_mailbox_message_at(
            &db_path,
            MailboxReplyInput {
                reply_to_id: "does-not-exist".to_string(),
                sender_id: "butler".to_string(),
                recipient_id: None,
                body_json: r#"{"text":"noop"}"#.to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
            },
            t0 + 9_000,
        )
        .expect_err("replying to missing message must fail");
        assert!(missing_err.contains("not found"));
    }

    #[test]
    fn fenced_lifecycle_authority_rejects_stale_worker_done_and_gate_and_records_audit() {
        let temp = TempMailboxDir::new("fenced-authority");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        register_dispatch_at(
            &db_path,
            RegisterDispatchAuthorityInput {
                dispatch_id: "disp-fenced".to_string(),
                task_id: "task-fenced".to_string(),
                expected_incarnation: "inc-2".to_string(),
                expected_session_id: Some("sess-current".to_string()),
                expected_pane_key: Some("pane-main".to_string()),
                depth: 1,
            },
            t0,
        )
        .expect("register dispatch authority");

        // 1. Stale incarnation on worker_done -> Err + rejected_stale audit row.
        let stale_inc_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("zombie-inc".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-zombie".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-1".to_string()),
                session_id: Some("sess-current".to_string()),
                pane_key: Some("pane-main".to_string()),
                body_json: r#"{"result":"forged done"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 1_000,
        )
        .expect_err("stale incarnation must be rejected");
        assert!(
            stale_inc_err.starts_with("stale_lifecycle_authority:"),
            "unexpected error: {stale_inc_err}"
        );

        // 2. Stale session_id on worker_done -> Err + rejected_stale audit row.
        let stale_sess_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("zombie-sess".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-zombie".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-2".to_string()),
                session_id: Some("sess-old".to_string()),
                pane_key: Some("pane-main".to_string()),
                body_json: r#"{"result":"wrong session"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 2_000,
        )
        .expect_err("stale session_id must be rejected");
        assert!(stale_sess_err.starts_with("stale_lifecycle_authority:"));

        // 3. Missing pane_key on gate when expected_pane_key is registered -> Err + rejected_stale.
        let missing_pane_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("zombie-gate".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "gate".to_string(),
                sender_id: "worker-zombie".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-2".to_string()),
                session_id: Some("sess-current".to_string()),
                pane_key: None,
                body_json: r#"{"gate":"approve release"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 3_000,
        )
        .expect_err("missing expected pane_key on gate must be rejected");
        assert!(missing_pane_err.starts_with("stale_lifecycle_authority:"));

        // 4. Replying to a rejected_stale audit record is refused.
        let reply_stale_err = reply_mailbox_message_at(
            &db_path,
            MailboxReplyInput {
                reply_to_id: "zombie-gate".to_string(),
                sender_id: "coordinator".to_string(),
                recipient_id: None,
                body_json: r#"{"decision":"approve"}"#.to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
            },
            t0 + 3_500,
        )
        .expect_err("cannot reply to rejected_stale audit record");
        assert!(reply_stale_err.contains("stale-rejected"));

        // 5. Exact authority match succeeds for both gate and worker_done.
        let valid_gate = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("live-gate".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "gate".to_string(),
                sender_id: "worker-live".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-2".to_string()),
                session_id: Some("sess-current".to_string()),
                pane_key: Some("pane-main".to_string()),
                body_json: r#"{"gate":"ready for verify"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 4_000,
        )
        .expect("matching authority gate must succeed");
        assert_eq!(valid_gate.status, "pending");

        let valid_done = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("live-done".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-live".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-2".to_string()),
                session_id: Some("sess-current".to_string()),
                pane_key: Some("pane-main".to_string()),
                body_json: r#"{"summary":"all checks passed"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 5_000,
        )
        .expect("matching authority worker_done must succeed");
        assert_eq!(valid_done.status, "delivered");

        // Verify all 3 rejected_stale audit rows were persisted intact.
        let rejected_audit = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                status: Some("rejected_stale".to_string()),
                ..Default::default()
            }),
        )
        .expect("list rejected_stale audit rows");
        assert_eq!(rejected_audit.len(), 3);
        let rejected_ids: Vec<&str> = rejected_audit.iter().map(|m| m.id.as_str()).collect();
        assert!(rejected_ids.contains(&"zombie-inc"));
        assert!(rejected_ids.contains(&"zombie-sess"));
        assert!(rejected_ids.contains(&"zombie-gate"));

        // 6. Re-registering dispatch with inc-3 immediately fences inc-2.
        register_dispatch_at(
            &db_path,
            RegisterDispatchAuthorityInput {
                dispatch_id: "disp-fenced".to_string(),
                task_id: "task-fenced".to_string(),
                expected_incarnation: "inc-3".to_string(),
                expected_session_id: Some("sess-current".to_string()),
                expected_pane_key: Some("pane-main".to_string()),
                depth: 1,
            },
            t0 + 6_000,
        )
        .expect("supersede authority to inc-3");

        let superseded_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("zombie-inc-2".to_string()),
                thread_id: Some("thread-fenced".to_string()),
                task_id: "task-fenced".to_string(),
                dispatch_id: "disp-fenced".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-old-live".to_string(),
                recipient_id: "coordinator".to_string(),
                incarnation: Some("inc-2".to_string()),
                session_id: Some("sess-current".to_string()),
                pane_key: Some("pane-main".to_string()),
                body_json: r#"{"summary":"late retry"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 7_000,
        )
        .expect_err("inc-2 must be rejected once inc-3 is registered");
        assert!(superseded_err.starts_with("stale_lifecycle_authority:"));
    }

    #[test]
    fn enforces_kind_allowlist_valid_json_and_64kb_body_cap() {
        let temp = TempMailboxDir::new("body-cap");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        // Invalid kind rejected.
        let bad_kind = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: None,
                thread_id: None,
                task_id: "task-cap".to_string(),
                dispatch_id: "disp-cap".to_string(),
                kind: "heartbeat".to_string(),
                sender_id: "worker-1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"ok":true}"#.to_string(),
                reply_to_id: None,
            },
            t0,
        )
        .expect_err("unknown kind must be rejected");
        assert!(bad_kind.contains("unsupported mailbox kind"));

        // Invalid JSON rejected.
        let bad_json = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: None,
                thread_id: None,
                task_id: "task-cap".to_string(),
                dispatch_id: "disp-cap".to_string(),
                kind: "ask".to_string(),
                sender_id: "worker-1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: "{not valid json".to_string(),
                reply_to_id: None,
            },
            t0 + 1,
        )
        .expect_err("invalid JSON must be rejected");
        assert!(bad_json.contains("valid JSON"));

        // Exact 64KB body passes.
        let exact_body = format!(r#""{}""#, "a".repeat(MAILBOX_MAX_BODY_BYTES - 2));
        assert_eq!(exact_body.len(), MAILBOX_MAX_BODY_BYTES);
        let ok_msg = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("exact-64k".to_string()),
                thread_id: None,
                task_id: "task-cap".to_string(),
                dispatch_id: "disp-cap".to_string(),
                kind: "ask".to_string(),
                sender_id: "worker-1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: exact_body,
                reply_to_id: None,
            },
            t0 + 2,
        )
        .expect("exact 64KB body should be accepted");
        assert_eq!(ok_msg.body_json.len(), MAILBOX_MAX_BODY_BYTES);

        // 64KB + 1 byte body rejected on both send and reply.
        let oversized_body = format!(r#""{}""#, "b".repeat(MAILBOX_MAX_BODY_BYTES - 1));
        assert_eq!(oversized_body.len(), MAILBOX_MAX_BODY_BYTES + 1);
        let send_over = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: None,
                thread_id: None,
                task_id: "task-cap".to_string(),
                dispatch_id: "disp-cap".to_string(),
                kind: "ask".to_string(),
                sender_id: "worker-1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: oversized_body.clone(),
                reply_to_id: None,
            },
            t0 + 3,
        )
        .expect_err("oversized send body must be rejected");
        assert!(send_over.contains("exceeds max size"));

        let reply_over = reply_mailbox_message_at(
            &db_path,
            MailboxReplyInput {
                reply_to_id: "exact-64k".to_string(),
                sender_id: "butler".to_string(),
                recipient_id: None,
                body_json: oversized_body,
                incarnation: None,
                session_id: None,
                pane_key: None,
            },
            t0 + 4,
        )
        .expect_err("oversized reply body must be rejected");
        assert!(reply_over.contains("exceeds max size"));
    }

    #[test]
    fn list_filters_by_task_recipient_status_and_limit() {
        let temp = TempMailboxDir::new("list-filters");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        let m1 = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("m1".to_string()),
                thread_id: Some("th-1".to_string()),
                task_id: "task-alpha".to_string(),
                dispatch_id: "disp-a".to_string(),
                kind: "ask".to_string(),
                sender_id: "w1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"text":"alpha ask"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 1_000,
        )
        .expect("insert m1");

        send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("m2".to_string()),
                thread_id: Some("th-2".to_string()),
                task_id: "task-alpha".to_string(),
                dispatch_id: "disp-a".to_string(),
                kind: "escalation".to_string(),
                sender_id: "w1".to_string(),
                recipient_id: "reviewer".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"text":"alpha escalation"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 2_000,
        )
        .expect("insert m2");

        send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("m3".to_string()),
                thread_id: Some("th-3".to_string()),
                task_id: "task-beta".to_string(),
                dispatch_id: "disp-b".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "w2".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"summary":"beta complete"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 3_000,
        )
        .expect("insert m3");

        reply_mailbox_message_at(
            &db_path,
            MailboxReplyInput {
                reply_to_id: m1.id.clone(),
                sender_id: "butler".to_string(),
                recipient_id: None,
                body_json: r#"{"text":"resolved m1"}"#.to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
            },
            t0 + 4_000,
        )
        .expect("reply to m1");

        // Filter by task_id
        let alpha = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                task_id: Some("task-alpha".to_string()),
                ..Default::default()
            }),
        )
        .expect("filter by task_id");
        assert_eq!(alpha.len(), 3); // m1, m2, reply to m1

        // Filter by recipient_id
        let for_butler = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                recipient_id: Some("butler".to_string()),
                ..Default::default()
            }),
        )
        .expect("filter by recipient_id");
        assert_eq!(for_butler.len(), 2); // m1, m3

        // Filter by status = pending
        let pending = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                status: Some("pending".to_string()),
                ..Default::default()
            }),
        )
        .expect("filter by status=pending");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "m2");

        // Filter by status = resolved
        let resolved = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                status: Some("resolved".to_string()),
                ..Default::default()
            }),
        )
        .expect("filter by status=resolved");
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].id, "m1");

        // Combined filter + limit
        let combined = list_mailbox_messages_at(
            &db_path,
            Some(MailboxListFilter {
                task_id: Some("task-alpha".to_string()),
                recipient_id: Some("reviewer".to_string()),
                status: Some("pending".to_string()),
                limit: Some(1),
                ..Default::default()
            }),
        )
        .expect("combined filter");
        assert_eq!(combined.len(), 1);
        assert_eq!(combined[0].id, "m2");
    }

    #[test]
    fn missing_incarnation_is_fenced_unregistered_dispatch_passes_and_wire_json_is_camel_case() {
        let temp = TempMailboxDir::new("edge-wire");
        let db_path = temp.db_path();
        let t0 = 1_750_000_000_000_i64;

        let authority = register_dispatch_at(
            &db_path,
            RegisterDispatchAuthorityInput {
                dispatch_id: "disp-strict".to_string(),
                task_id: "task-strict".to_string(),
                expected_incarnation: "inc-9".to_string(),
                expected_session_id: None,
                expected_pane_key: None,
                depth: 0,
            },
            t0,
        )
        .expect("register strict authority");

        let authority_json = serde_json::to_value(&authority).expect("serialize authority");
        assert_eq!(authority_json["dispatchId"], "disp-strict");
        assert_eq!(authority_json["taskId"], "task-strict");
        assert_eq!(authority_json["expectedIncarnation"], "inc-9");
        assert_eq!(authority_json["depth"], 0);
        assert_eq!(authority_json["createdAt"], t0);

        // Missing incarnation when dispatch is registered must be rejected with audit record.
        let missing_inc_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("missing-inc-done".to_string()),
                thread_id: Some("th-strict".to_string()),
                task_id: "task-strict".to_string(),
                dispatch_id: "disp-strict".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-x".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"summary":"no incarnation"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 100,
        )
        .expect_err("missing incarnation must be rejected");
        assert!(missing_inc_err.starts_with("stale_lifecycle_authority:"));

        // Unregistered dispatch_id is not blocked for backwards compatibility.
        let unregistered = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: Some("unreg-done".to_string()),
                thread_id: Some("th-unreg".to_string()),
                task_id: "task-unreg".to_string(),
                dispatch_id: "disp-unregistered".to_string(),
                kind: "worker_done".to_string(),
                sender_id: "worker-legacy".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"summary":"legacy ok"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 200,
        )
        .expect("unregistered dispatch worker_done should succeed");
        assert_eq!(unregistered.status, "delivered");

        let msg_json = serde_json::to_value(&unregistered).expect("serialize message");
        assert_eq!(msg_json["threadId"], "th-unreg");
        assert_eq!(msg_json["taskId"], "task-unreg");
        assert_eq!(msg_json["dispatchId"], "disp-unregistered");
        assert_eq!(msg_json["senderId"], "worker-legacy");
        assert_eq!(msg_json["recipientId"], "butler");
        assert_eq!(msg_json["bodyJson"], r#"{"summary":"legacy ok"}"#);
        assert_eq!(msg_json["createdAt"], t0 + 200);
        assert_eq!(msg_json["updatedAt"], t0 + 200);

        // Control chars in IDs are rejected before DB writes.
        let ctrl_err = send_mailbox_message_at(
            &db_path,
            MailboxSendInput {
                id: None,
                thread_id: None,
                task_id: "bad\ntask".to_string(),
                dispatch_id: "disp-1".to_string(),
                kind: "ask".to_string(),
                sender_id: "w1".to_string(),
                recipient_id: "butler".to_string(),
                incarnation: None,
                session_id: None,
                pane_key: None,
                body_json: r#"{"text":"hi"}"#.to_string(),
                reply_to_id: None,
            },
            t0 + 300,
        )
        .expect_err("control chars in task_id must be rejected");
        assert!(ctrl_err.contains("control characters"));
    }
}
