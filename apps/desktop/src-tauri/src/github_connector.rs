use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_http::reqwest;

const GITHUB_CONFIG_FILE: &str = "butler_github_config.json";
const GITHUB_KEYRING_SERVICE: &str = "com.lusipad.rocketx.github";
const GITHUB_KEYRING_ACCOUNT: &str = "pat";
const DEFAULT_GITHUB_API_BASE: &str = "https://api.github.com";
const MAX_PR_DIFF_BYTES: usize = 200 * 1024;
const MAX_ISSUE_BODY_BYTES: usize = 64 * 1024;
const MAX_ISSUE_COMMENT_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitHubConfigFile {
    api_base_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubConnectorStatus {
    pub configured: bool,
    pub api_base_url: String,
    pub has_token: bool,
    pub token_hint: Option<String>,
    pub gh_cli_available: bool,
    pub gh_cli_authenticated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoIdentity {
    pub owner: String,
    pub repo: String,
    pub remote_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueComment {
    pub id: u64,
    pub author: String,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueDetail {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: String,
    pub body_truncated: bool,
    pub state: String,
    pub author: String,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
    pub comments: Vec<GitHubIssueComment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullSummary {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: String,
    pub head_ref: String,
    pub base_ref: String,
    pub draft: bool,
    pub html_url: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueSummary {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: String,
    pub labels: Vec<String>,
    pub html_url: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPrDiffResult {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub diff: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPrFailedCheckItem {
    pub name: String,
    pub conclusion: String,
    pub status: String,
    pub details_url: Option<String>,
    pub summary: Option<String>,
    pub log_tail: String,
    pub log_truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPrFailedChecksResult {
    pub owner: String,
    pub repo: String,
    pub pr_number: u64,
    pub pr_title: String,
    pub head_ref: String,
    pub head_sha: String,
    pub total_checks: usize,
    pub failed_checks: Vec<GitHubPrFailedCheckItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPrCheckRunItem {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub html_url: Option<String>,
    pub details_url: Option<String>,
    pub head_sha: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub app_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPrChecksResult {
    pub api_base_url: String,
    pub owner: String,
    pub repo: String,
    pub pr_number: u64,
    pub pr_title: String,
    pub pr_state: String,
    pub merged: bool,
    pub html_url: String,
    pub head_ref: String,
    pub head_sha: String,
    pub total_checks: usize,
    pub checks: Vec<GitHubPrCheckRunItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRadarRepoInput {
    pub owner: String,
    pub repo: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRadarRepoBinding {
    pub owner: String,
    pub repo: String,
    pub workspace_roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRadarPull {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    pub merged: bool,
    pub author: String,
    pub head_ref: String,
    pub head_sha: String,
    pub base_ref: String,
    pub draft: bool,
    pub requested_reviewers: Vec<String>,
    pub review_state: String,
    pub ci_state: String,
    pub failed_check_names: Vec<String>,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRadarIssue {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: String,
    pub assignees: Vec<String>,
    pub labels: Vec<String>,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubWorkRadarSnapshot {
    pub configured: bool,
    pub viewer_login: Option<String>,
    pub repos: Vec<GitHubRadarRepoBinding>,
    pub prs: Vec<GitHubRadarPull>,
    pub issues: Vec<GitHubRadarIssue>,
    pub fetched_at: u64,
}

const MAX_PR_FAILED_CHECKS: usize = 5;
const MAX_PR_CHECK_LOG_LINES: usize = 150;
const MAX_PR_CHECK_LOG_BYTES: usize = 16 * 1024;

pub(crate) use crate::native::git_remote::{parse_github_remote_url, validate_repo_segment};

fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join(GITHUB_CONFIG_FILE)
}

pub(crate) fn normalize_github_api_base(raw: Option<&str>) -> Result<String, String> {
    let trimmed = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_GITHUB_API_BASE);
    if trimmed.chars().any(char::is_control) || trimmed.len() > 512 {
        return Err("GitHub API 地址无效".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|error| format!("GitHub API 地址格式无效：{error}"))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("GitHub API 地址不能内嵌凭据".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("GitHub API 地址不能包含 query 或 fragment".to_string());
    }
    let host = parsed.host_str().unwrap_or("");
    let is_loopback = matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]");
    match parsed.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        _ => {
            return Err("GitHub 连接器仅允许 HTTPS（或本地回环 http）地址".to_string());
        }
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

fn keyring_entry() -> Result<keyring::Entry, String> {
    let service = crate::credential_scope::service_name(GITHUB_KEYRING_SERVICE)?;
    keyring::Entry::new(&service, GITHUB_KEYRING_ACCOUNT)
        .map_err(|error| format!("GitHub 凭据库不可用：{error}"))
}

fn read_token() -> Result<Option<String>, String> {
    match keyring_entry()?.get_password() {
        Ok(val) if !val.trim().is_empty() => Ok(Some(val)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("无法读取 GitHub Token：{error}")),
    }
}

fn token_hint(token: &str) -> String {
    let len = token.chars().count();
    if len <= 8 {
        "****".to_string()
    } else {
        let prefix: String = token.chars().take(4).collect();
        let suffix: String = token.chars().skip(len - 4).collect();
        format!("{prefix}…{suffix}")
    }
}

fn load_api_base(data_dir: &Path) -> String {
    let path = config_path(data_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return DEFAULT_GITHUB_API_BASE.to_string();
    };
    let Ok(parsed) = serde_json::from_str::<GitHubConfigFile>(&raw) else {
        return DEFAULT_GITHUB_API_BASE.to_string();
    };
    normalize_github_api_base(Some(&parsed.api_base_url))
        .unwrap_or_else(|_| DEFAULT_GITHUB_API_BASE.to_string())
}

fn save_api_base(data_dir: &Path, api_base: &str) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    let path = config_path(data_dir);
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(&GitHubConfigFile {
        api_base_url: api_base.to_string(),
    })
    .map_err(|error| format!("无法序列化 GitHub 配置：{error}"))?;
    std::fs::write(&tmp, format!("{json}\n"))
        .map_err(|error| format!("无法写入 GitHub 配置：{error}"))?;
    std::fs::rename(&tmp, &path).map_err(|error| format!("无法保存 GitHub 配置：{error}"))?;
    Ok(())
}

fn gh_cli_available() -> bool {
    crate::native::process::hidden_command("gh")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success())
}

fn read_gh_cli_token() -> Option<String> {
    let output = crate::native::process::hidden_command("gh")
        .args(["auth", "token"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() || token.chars().any(char::is_control) {
        return None;
    }
    Some(token)
}

fn resolve_effective_token() -> Result<Option<String>, String> {
    if let Some(tok) = read_token()? {
        return Ok(Some(tok));
    }
    Ok(read_gh_cli_token())
}

fn build_client(token: Option<&str>) -> Result<reqwest::Client, String> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::USER_AGENT,
        reqwest::header::HeaderValue::from_static("RocketX-Butler/0.44"),
    );
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("application/vnd.github+json"),
    );
    if let Some(tok) = token {
        let header_val = reqwest::header::HeaderValue::from_str(&format!("Bearer {tok}"))
            .map_err(|_| "GitHub Token 包含非法头部字符".to_string())?;
        headers.insert(reqwest::header::AUTHORIZATION, header_val);
    }
    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("无法初始化 HTTP 客户端：{error}"))
}

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> (String, bool) {
    if input.len() <= max_bytes {
        return (input.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    (input[..end].to_string(), true)
}

#[tauri::command]
pub fn butler_github_status(app: tauri::AppHandle) -> Result<GitHubConnectorStatus, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base_url = load_api_base(&data_dir);
    let token = read_token().ok().flatten();
    let gh_avail = gh_cli_available();
    let gh_auth = if gh_avail {
        read_gh_cli_token().is_some()
    } else {
        false
    };
    Ok(GitHubConnectorStatus {
        configured: token.is_some() || gh_auth,
        api_base_url,
        has_token: token.is_some(),
        token_hint: token.as_deref().map(token_hint),
        gh_cli_available: gh_avail,
        gh_cli_authenticated: gh_auth,
    })
}

#[tauri::command]
pub fn butler_github_save_config(
    app: tauri::AppHandle,
    api_base_url: Option<String>,
    token: Option<String>,
) -> Result<GitHubConnectorStatus, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let normalized_url = normalize_github_api_base(api_base_url.as_deref())?;
    save_api_base(&data_dir, &normalized_url)?;

    if let Some(tok) = token {
        let clean = tok.trim();
        if clean.is_empty() || clean.chars().any(char::is_control) {
            return Err("GitHub PAT 不能为空或包含控制字符".to_string());
        }
        keyring_entry()?
            .set_password(clean)
            .map_err(|error| format!("无法写入 GitHub PAT 到系统凭据库：{error}"))?;
    }

    butler_github_status(app)
}

#[tauri::command]
pub fn butler_github_clear_config(app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(format!("无法清除 GitHub PAT：{error}")),
    }
    let path = config_path(&data_dir);
    if path.is_file() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
pub async fn butler_github_test_connection(
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let token = resolve_effective_token()?
        .ok_or_else(|| "尚未配置 GitHub Token（也未检测到已登录的 gh CLI）".to_string())?;
    let client = build_client(Some(&token))?;
    let resp = client
        .get(format!("{api_base}/user"))
        .send()
        .await
        .map_err(|error| format!("连接 GitHub 失败：{error}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("GitHub 认证失败（HTTP {status}）"));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|error| format!("解析 GitHub 用户信息失败：{error}"))?;
    Ok(serde_json::json!({
        "ok": true,
        "login": body.get("login").and_then(|v| v.as_str()).unwrap_or(""),
        "name": body.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "apiBaseUrl": api_base,
    }))
}

#[tauri::command]
pub async fn butler_github_list_prs(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    state: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<GitHubPullSummary>, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    let pr_state = match state.as_deref().map(str::trim) {
        Some("closed") => "closed",
        Some("all") => "all",
        _ => "open",
    };
    let per_page = limit.unwrap_or(20).clamp(1, 50);
    let token = resolve_effective_token().ok().flatten();
    let client = build_client(token.as_deref())?;

    let resp = client
        .get(format!(
            "{api_base}/repos/{owner}/{repo}/pulls?state={pr_state}&per_page={per_page}"
        ))
        .send()
        .await
        .map_err(|error| format!("查询 GitHub PR 失败：{error}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub PR 请求失败（HTTP {}）", resp.status()));
    }
    let items: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|error| format!("解析 PR 列表失败：{error}"))?;
    Ok(items
        .into_iter()
        .map(|item| GitHubPullSummary {
            number: item.get("number").and_then(|v| v.as_u64()).unwrap_or(0),
            title: item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            state: item
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("open")
                .to_string(),
            author: item
                .get("user")
                .and_then(|u| u.get("login"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            head_ref: item
                .get("head")
                .and_then(|h| h.get("ref"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            base_ref: item
                .get("base")
                .and_then(|b| b.get("ref"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            draft: item.get("draft").and_then(|v| v.as_bool()).unwrap_or(false),
            html_url: item
                .get("html_url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            updated_at: item
                .get("updated_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        })
        .collect())
}

#[tauri::command]
pub async fn butler_github_list_issues(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    state: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<GitHubIssueSummary>, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    let issue_state = match state.as_deref().map(str::trim) {
        Some("closed") => "closed",
        Some("all") => "all",
        _ => "open",
    };
    let per_page = limit.unwrap_or(20).clamp(1, 50);
    let token = resolve_effective_token().ok().flatten();
    let client = build_client(token.as_deref())?;

    let resp = client
        .get(format!(
            "{api_base}/repos/{owner}/{repo}/issues?state={issue_state}&per_page={per_page}"
        ))
        .send()
        .await
        .map_err(|error| format!("查询 GitHub Issue 失败：{error}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub Issue 请求失败（HTTP {}）", resp.status()));
    }
    let items: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|error| format!("解析 Issue 列表失败：{error}"))?;
    Ok(items
        .into_iter()
        .filter(|item| item.get("pull_request").is_none())
        .map(|item| GitHubIssueSummary {
            number: item.get("number").and_then(|v| v.as_u64()).unwrap_or(0),
            title: item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            state: item
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("open")
                .to_string(),
            author: item
                .get("user")
                .and_then(|u| u.get("login"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            labels: item
                .get("labels")
                .and_then(|l| l.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
            html_url: item
                .get("html_url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            updated_at: item
                .get("updated_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        })
        .collect())
}

#[tauri::command]
pub async fn butler_github_get_pr_diff(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    number: u64,
) -> Result<GitHubPrDiffResult, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    let token = resolve_effective_token().ok().flatten();
    let client = build_client(token.as_deref())?;

    let resp = client
        .get(format!("{api_base}/repos/{owner}/{repo}/pulls/{number}"))
        .header(reqwest::header::ACCEPT, "application/vnd.github.v3.diff")
        .send()
        .await
        .map_err(|error| format!("读取 PR diff 失败：{error}"))?;
    if !resp.status().is_success() {
        return Err(format!("读取 PR diff 失败（HTTP {}）", resp.status()));
    }
    let raw = resp
        .text()
        .await
        .map_err(|error| format!("读取 PR diff 文本失败：{error}"))?;
    let (diff, truncated) = truncate_utf8_bytes(&raw, MAX_PR_DIFF_BYTES);
    Ok(GitHubPrDiffResult {
        owner,
        repo,
        number,
        diff,
        truncated,
    })
}

#[tauri::command]
pub async fn butler_github_create_comment(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    number: u64,
    body: String,
) -> Result<serde_json::Value, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    let clean_body = body.trim();
    if clean_body.is_empty() {
        return Err("评论内容不能为空".to_string());
    }
    let token = resolve_effective_token()?
        .ok_or_else(|| "发表评论需要配置 GitHub PAT 或登录 gh CLI".to_string())?;
    let client = build_client(Some(&token))?;

    let resp = client
        .post(format!(
            "{api_base}/repos/{owner}/{repo}/issues/{number}/comments"
        ))
        .json(&serde_json::json!({ "body": clean_body }))
        .send()
        .await
        .map_err(|error| format!("发表 GitHub 评论失败：{error}"))?;
    if !resp.status().is_success() {
        return Err(format!("发表 GitHub 评论失败（HTTP {}）", resp.status()));
    }
    resp.json()
        .await
        .map_err(|error| format!("解析评论响应失败：{error}"))
}

#[tauri::command]
pub async fn butler_github_detect_workspace_repo(
    workspace_root: String,
) -> Result<Option<GitHubRepoIdentity>, String> {
    let trimmed = workspace_root.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(Some(remote_url)) = crate::native::git_remote::read_workspace_origin_url(&trimmed)
        else {
            return Ok(None);
        };
        let Some((owner, repo)) = parse_github_remote_url(&remote_url) else {
            return Ok(None);
        };
        Ok(Some(GitHubRepoIdentity {
            owner,
            repo,
            remote_url,
        }))
    })
    .await
    .map_err(|error| format!("检测工作区 GitHub 仓库失败：{error}"))?
}

#[tauri::command]
pub async fn butler_github_get_issue_detail(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    number: u64,
    comment_limit: Option<u32>,
) -> Result<GitHubIssueDetail, String> {
    if number == 0 {
        return Err("Issue 编号必须为正整数".to_string());
    }
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    let per_page = comment_limit.unwrap_or(20).clamp(1, 50);
    let token = resolve_effective_token().ok().flatten();
    let client = build_client(token.as_deref())?;

    let issue_resp = client
        .get(format!("{api_base}/repos/{owner}/{repo}/issues/{number}"))
        .send()
        .await
        .map_err(|error| format!("查询 GitHub Issue 详情失败：{error}"))?;
    if !issue_resp.status().is_success() {
        return Err(format!(
            "读取 GitHub Issue #{number} 失败（HTTP {}）",
            issue_resp.status()
        ));
    }
    let item: serde_json::Value = issue_resp
        .json()
        .await
        .map_err(|error| format!("解析 Issue 详情失败：{error}"))?;
    if item.get("pull_request").is_some() {
        return Err(format!("#{number} 是 Pull Request 而非 Issue"));
    }

    let raw_body = item.get("body").and_then(|v| v.as_str()).unwrap_or("");
    let (body, body_truncated) = truncate_utf8_bytes(raw_body, MAX_ISSUE_BODY_BYTES);

    let comments_resp = client
        .get(format!(
            "{api_base}/repos/{owner}/{repo}/issues/{number}/comments?per_page={per_page}"
        ))
        .send()
        .await
        .map_err(|error| format!("查询 GitHub Issue 评论失败：{error}"))?;
    let comments = if comments_resp.status().is_success() {
        let raw_comments: Vec<serde_json::Value> = comments_resp
            .json()
            .await
            .map_err(|error| format!("解析 Issue 评论失败：{error}"))?;
        raw_comments
            .into_iter()
            .map(|c| {
                let raw_c_body = c.get("body").and_then(|v| v.as_str()).unwrap_or("");
                let (c_body, _) = truncate_utf8_bytes(raw_c_body, MAX_ISSUE_COMMENT_BYTES);
                GitHubIssueComment {
                    id: c.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                    author: c
                        .get("user")
                        .and_then(|u| u.get("login"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    body: c_body,
                    created_at: c
                        .get("created_at")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    updated_at: c
                        .get("updated_at")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    html_url: c
                        .get("html_url")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    Ok(GitHubIssueDetail {
        owner,
        repo,
        number: item
            .get("number")
            .and_then(|v| v.as_u64())
            .unwrap_or(number),
        title: item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        body,
        body_truncated,
        state: item
            .get("state")
            .and_then(|v| v.as_str())
            .unwrap_or("open")
            .to_string(),
        author: item
            .get("user")
            .and_then(|u| u.get("login"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        labels: item
            .get("labels")
            .and_then(|l| l.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        assignees: item
            .get("assignees")
            .and_then(|l| l.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.get("login").and_then(|n| n.as_str()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        html_url: item
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        created_at: item
            .get("created_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        updated_at: item
            .get("updated_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        comments,
    })
}

fn is_failing_check_conclusion(conclusion: &str) -> bool {
    matches!(
        conclusion.trim().to_ascii_lowercase().as_str(),
        "failure" | "timed_out" | "cancelled" | "action_required" | "startup_failure"
    )
}

fn truncate_log_tail_lines(raw: &str, max_lines: usize, max_bytes: usize) -> (String, bool) {
    let normalized = raw.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut truncated = false;
    let slice = if lines.len() > max_lines {
        truncated = true;
        &lines[lines.len() - max_lines..]
    } else {
        &lines[..]
    };
    let joined = slice.join("\n");
    if joined.len() <= max_bytes {
        return (joined.trim().to_string(), truncated);
    }
    let mut start = joined.len() - max_bytes;
    while start < joined.len() && !joined.is_char_boundary(start) {
        start += 1;
    }
    (joined[start..].trim().to_string(), true)
}

#[tauri::command]
pub async fn butler_github_get_pr_failed_checks(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    number: u64,
) -> Result<GitHubPrFailedChecksResult, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    if number == 0 {
        return Err("PR 编号无效".to_string());
    }
    let token = resolve_effective_token()?;
    let client = build_client(token.as_deref())?;

    let pr_resp = client
        .get(format!("{api_base}/repos/{owner}/{repo}/pulls/{number}"))
        .send()
        .await
        .map_err(|error| format!("读取 PR 信息失败：{error}"))?;
    if !pr_resp.status().is_success() {
        return Err(format!("读取 PR 信息失败（HTTP {}）", pr_resp.status()));
    }
    let pr_json: serde_json::Value = pr_resp
        .json()
        .await
        .map_err(|error| format!("解析 PR 信息失败：{error}"))?;
    let pr_title = pr_json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let head_ref = pr_json
        .pointer("/head/ref")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let head_sha = pr_json
        .pointer("/head/sha")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if head_sha.is_empty() {
        return Err("未找到 PR 的 head commit SHA".to_string());
    }

    let checks_resp = client
        .get(format!(
            "{api_base}/repos/{owner}/{repo}/commits/{head_sha}/check-runs?per_page=50"
        ))
        .send()
        .await
        .map_err(|error| format!("读取 PR Check Runs 失败：{error}"))?;
    if !checks_resp.status().is_success() {
        return Err(format!(
            "读取 PR Check Runs 失败（HTTP {}）",
            checks_resp.status()
        ));
    }
    let checks_json: serde_json::Value = checks_resp
        .json()
        .await
        .map_err(|error| format!("解析 PR Check Runs 失败：{error}"))?;
    let runs = checks_json
        .get("check_runs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let total_checks = runs.len();

    let mut failed_checks = Vec::new();
    for run in runs {
        let conclusion = run
            .get("conclusion")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !is_failing_check_conclusion(&conclusion) {
            continue;
        }
        let name = run
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("unnamed-check")
            .to_string();
        let status = run
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("completed")
            .to_string();
        let details_url = run
            .get("html_url")
            .or_else(|| run.get("details_url"))
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let summary = run
            .pointer("/output/summary")
            .or_else(|| run.pointer("/output/title"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let output_text = run
            .pointer("/output/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let mut raw_log = output_text;
        if let Some(job_id) = run.get("id").and_then(|v| v.as_u64()) {
            if let Ok(log_resp) = client
                .get(format!(
                    "{api_base}/repos/{owner}/{repo}/actions/jobs/{job_id}/logs"
                ))
                .send()
                .await
            {
                if log_resp.status().is_success() {
                    if let Ok(text) = log_resp.text().await {
                        if !text.trim().is_empty() {
                            raw_log = text;
                        }
                    }
                }
            }
        }
        if raw_log.trim().is_empty() {
            raw_log = summary.clone().unwrap_or_default();
        }
        let (log_tail, log_truncated) =
            truncate_log_tail_lines(&raw_log, MAX_PR_CHECK_LOG_LINES, MAX_PR_CHECK_LOG_BYTES);

        failed_checks.push(GitHubPrFailedCheckItem {
            name,
            conclusion,
            status,
            details_url,
            summary,
            log_tail,
            log_truncated,
        });
        if failed_checks.len() >= MAX_PR_FAILED_CHECKS {
            break;
        }
    }

    Ok(GitHubPrFailedChecksResult {
        owner,
        repo,
        pr_number: number,
        pr_title,
        head_ref,
        head_sha,
        total_checks,
        failed_checks,
    })
}

#[tauri::command]
pub async fn butler_github_get_pr_checks(
    app: tauri::AppHandle,
    owner: String,
    repo: String,
    number: u64,
) -> Result<GitHubPrChecksResult, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(&owner, "owner")?;
    let repo = validate_repo_segment(&repo, "repo")?;
    if number == 0 {
        return Err("PR 编号无效".to_string());
    }
    let token = resolve_effective_token()?;
    let client = build_client(token.as_deref())?;

    let pr_resp = client
        .get(format!("{api_base}/repos/{owner}/{repo}/pulls/{number}"))
        .send()
        .await
        .map_err(|error| format!("读取 PR 信息失败：{error}"))?;
    if !pr_resp.status().is_success() {
        return Err(format!("读取 PR 信息失败（HTTP {}）", pr_resp.status()));
    }
    let pr_json: serde_json::Value = pr_resp
        .json()
        .await
        .map_err(|error| format!("解析 PR 信息失败：{error}"))?;
    let pr_title = pr_json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let pr_state = pr_json
        .get("state")
        .and_then(|v| v.as_str())
        .unwrap_or("open")
        .to_string();
    let merged = pr_json
        .get("merged")
        .and_then(|v| v.as_bool())
        .unwrap_or_else(|| pr_json.get("merged_at").and_then(|v| v.as_str()).is_some());
    let html_url = pr_json
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let head_ref = pr_json
        .pointer("/head/ref")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let head_sha = pr_json
        .pointer("/head/sha")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if head_sha.is_empty() {
        return Err("未找到 PR 的 head commit SHA".to_string());
    }

    let checks_resp = client
        .get(format!(
            "{api_base}/repos/{owner}/{repo}/commits/{head_sha}/check-runs?per_page=100"
        ))
        .send()
        .await
        .map_err(|error| format!("读取 PR Check Runs 失败：{error}"))?;
    if !checks_resp.status().is_success() {
        return Err(format!(
            "读取 PR Check Runs 失败（HTTP {}）",
            checks_resp.status()
        ));
    }
    let checks_json: serde_json::Value = checks_resp
        .json()
        .await
        .map_err(|error| format!("解析 PR Check Runs 失败：{error}"))?;
    let runs = checks_json
        .get("check_runs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let total_checks = runs.len();

    let mut checks = Vec::with_capacity(runs.len());
    for run in runs {
        let Some(id) = run.get("id").and_then(|v| v.as_u64()) else {
            continue;
        };
        let name = run
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("unnamed-check")
            .to_string();
        let status = run
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let conclusion = run
            .get("conclusion")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let run_html_url = run
            .get("html_url")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let details_url = run
            .get("details_url")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let run_head_sha = run
            .get("head_sha")
            .and_then(|v| v.as_str())
            .unwrap_or(&head_sha)
            .to_string();
        let started_at = run
            .get("started_at")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let completed_at = run
            .get("completed_at")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let app_name = run
            .pointer("/app/name")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        checks.push(GitHubPrCheckRunItem {
            id,
            name,
            status,
            conclusion,
            html_url: run_html_url,
            details_url,
            head_sha: run_head_sha,
            started_at,
            completed_at,
            app_name,
        });
    }

    Ok(GitHubPrChecksResult {
        api_base_url: api_base,
        owner,
        repo,
        pr_number: number,
        pr_title,
        pr_state,
        merged,
        html_url,
        head_ref,
        head_sha,
        total_checks,
        checks,
    })
}

pub(crate) async fn create_pull_request_via_api(
    app: &tauri::AppHandle,
    owner: &str,
    repo: &str,
    title: &str,
    body: &str,
    head: &str,
    base: &str,
    draft: bool,
) -> Result<Option<String>, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let api_base = load_api_base(&data_dir);
    let owner = validate_repo_segment(owner, "owner")?;
    let repo = validate_repo_segment(repo, "repo")?;
    let Some(token) = resolve_effective_token()? else {
        return Ok(None);
    };
    let client = build_client(Some(&token))?;
    let resp = client
        .post(format!("{api_base}/repos/{owner}/{repo}/pulls"))
        .json(&serde_json::json!({
            "title": title,
            "body": body,
            "head": head,
            "base": base,
            "draft": draft,
        }))
        .send()
        .await
        .map_err(|error| format!("通过 GitHub API 创建 PR 失败：{error}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub API 创建 PR 失败（HTTP {}）", resp.status()));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|error| format!("解析 PR 创建响应失败：{error}"))?;
    Ok(json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::to_string))
}

fn summarize_check_runs_status(runs: &[serde_json::Value]) -> (String, Vec<String>) {
    if runs.is_empty() {
        return ("none".to_string(), Vec::new());
    }
    let mut failed_names = Vec::new();
    let mut any_pending = false;
    for run in runs {
        let status = run
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("completed");
        let conclusion = run.get("conclusion").and_then(|v| v.as_str()).unwrap_or("");
        if status.eq_ignore_ascii_case("completed") {
            if is_failing_check_conclusion(conclusion) {
                let name = run
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("check")
                    .to_string();
                if !failed_names.contains(&name) && failed_names.len() < 4 {
                    failed_names.push(name);
                }
            }
        } else {
            any_pending = true;
        }
    }
    if !failed_names.is_empty() {
        ("failing".to_string(), failed_names)
    } else if any_pending {
        ("pending".to_string(), Vec::new())
    } else {
        ("passing".to_string(), Vec::new())
    }
}

fn summarize_pr_reviews_state(
    reviews: &[serde_json::Value],
    has_requested_reviewers: bool,
) -> String {
    let mut latest_by_author: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for rev in reviews {
        let state = rev
            .get("state")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_uppercase();
        if state != "APPROVED" && state != "CHANGES_REQUESTED" && state != "DISMISSED" {
            continue;
        }
        let author = rev
            .pointer("/user/login")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if author.is_empty() {
            continue;
        }
        latest_by_author.insert(author, state);
    }
    if latest_by_author.values().any(|s| s == "CHANGES_REQUESTED") {
        "changes_requested".to_string()
    } else if latest_by_author.values().any(|s| s == "APPROVED") {
        "approved".to_string()
    } else if has_requested_reviewers {
        "review_required".to_string()
    } else {
        "none".to_string()
    }
}

#[tauri::command]
pub async fn butler_github_work_radar(
    app: tauri::AppHandle,
    workspace_roots: Option<Vec<String>>,
    explicit_repos: Option<Vec<GitHubRadarRepoInput>>,
) -> Result<GitHubWorkRadarSnapshot, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let roots = workspace_roots.unwrap_or_default();
    let explicit = explicit_repos.unwrap_or_default();

    let (api_base, token, repos) = tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&data_dir);
        let token = resolve_effective_token().ok().flatten();
        let mut repo_map: Vec<GitHubRadarRepoBinding> = Vec::new();

        let mut push_repo = |owner: String, repo: String, root: Option<String>| {
            let Ok(valid_owner) = validate_repo_segment(&owner, "owner") else {
                return;
            };
            let Ok(valid_repo) = validate_repo_segment(&repo, "repo") else {
                return;
            };
            if let Some(existing) = repo_map.iter_mut().find(|entry| {
                entry.owner.eq_ignore_ascii_case(&valid_owner)
                    && entry.repo.eq_ignore_ascii_case(&valid_repo)
            }) {
                if let Some(r) = root {
                    if !existing.workspace_roots.contains(&r) {
                        existing.workspace_roots.push(r);
                    }
                }
                return;
            }
            if repo_map.len() >= 4 {
                return;
            }
            repo_map.push(GitHubRadarRepoBinding {
                owner: valid_owner,
                repo: valid_repo,
                workspace_roots: root.into_iter().collect(),
            });
        };

        for raw_root in roots.into_iter().take(8) {
            let trimmed = raw_root.trim().to_string();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(Some(remote_url)) =
                crate::native::git_remote::read_workspace_origin_url(&trimmed)
            {
                if let Some((owner, repo)) = parse_github_remote_url(&remote_url) {
                    push_repo(owner, repo, Some(trimmed));
                }
            }
        }

        for item in explicit.into_iter().take(6) {
            push_repo(item.owner, item.repo, None);
        }

        (api_base, token, repo_map)
    })
    .await
    .map_err(|error| format!("探测 GitHub 雷达上下文失败：{error}"))?;

    let fetched_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let configured = token.is_some();
    if repos.is_empty() || !configured {
        return Ok(GitHubWorkRadarSnapshot {
            configured,
            viewer_login: None,
            repos,
            prs: Vec::new(),
            issues: Vec::new(),
            fetched_at,
        });
    }

    let client = build_client(token.as_deref())?;

    let mut viewer_login: Option<String> = None;
    if let Ok(user_resp) = client.get(format!("{api_base}/user")).send().await {
        if user_resp.status().is_success() {
            if let Ok(body) = user_resp.json::<serde_json::Value>().await {
                let login = body
                    .get("login")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !login.is_empty() {
                    viewer_login = Some(login);
                }
            }
        }
    }

    let mut prs: Vec<GitHubRadarPull> = Vec::new();
    let mut issues: Vec<GitHubRadarIssue> = Vec::new();

    for binding in &repos {
        let owner = &binding.owner;
        let repo = &binding.repo;

        let pr_url = format!(
            "{api_base}/repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=15"
        );
        let issue_url = format!(
            "{api_base}/repos/{owner}/{repo}/issues?state=all&sort=updated&direction=desc&per_page=20"
        );

        let (pr_res, issue_res) =
            tokio::join!(client.get(pr_url).send(), client.get(issue_url).send());

        if let Ok(resp) = pr_res {
            if resp.status().is_success() {
                if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                    for item in items {
                        let number = item.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                        if number == 0 {
                            continue;
                        }
                        let requested_reviewers: Vec<String> = item
                            .get("requested_reviewers")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|u| {
                                        u.get("login").and_then(|l| l.as_str()).map(str::to_string)
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        let state = item
                            .get("state")
                            .and_then(|v| v.as_str())
                            .unwrap_or("open")
                            .to_string();
                        let merged = item.get("merged_at").is_some_and(|v| {
                            !v.is_null() && v.as_str().is_some_and(|s| !s.is_empty())
                        });
                        let review_state = if state == "open" && !requested_reviewers.is_empty() {
                            "review_required".to_string()
                        } else {
                            "none".to_string()
                        };
                        prs.push(GitHubRadarPull {
                            owner: owner.clone(),
                            repo: repo.clone(),
                            number,
                            title: item
                                .get("title")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            state,
                            merged,
                            author: item
                                .pointer("/user/login")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            head_ref: item
                                .pointer("/head/ref")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            head_sha: item
                                .pointer("/head/sha")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            base_ref: item
                                .pointer("/base/ref")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            draft: item.get("draft").and_then(|v| v.as_bool()).unwrap_or(false),
                            requested_reviewers,
                            review_state,
                            ci_state: "none".to_string(),
                            failed_check_names: Vec::new(),
                            html_url: item
                                .get("html_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            created_at: item
                                .get("created_at")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            updated_at: item
                                .get("updated_at")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                }
            }
        }

        if let Ok(resp) = issue_res {
            if resp.status().is_success() {
                if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                    for item in items {
                        if item.get("pull_request").is_some() {
                            continue;
                        }
                        let number = item.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                        if number == 0 {
                            continue;
                        }
                        let assignees = item
                            .get("assignees")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|u| {
                                        u.get("login").and_then(|l| l.as_str()).map(str::to_string)
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        let labels = item
                            .get("labels")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|l| {
                                        l.get("name").and_then(|n| n.as_str()).map(str::to_string)
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        issues.push(GitHubRadarIssue {
                            owner: owner.clone(),
                            repo: repo.clone(),
                            number,
                            title: item
                                .get("title")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            state: item
                                .get("state")
                                .and_then(|v| v.as_str())
                                .unwrap_or("open")
                                .to_string(),
                            author: item
                                .pointer("/user/login")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            assignees,
                            labels,
                            html_url: item
                                .get("html_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            created_at: item
                                .get("created_at")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            updated_at: item
                                .get("updated_at")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                }
            }
        }
    }

    // Enrich up to 4 priority open PRs with lightweight check-run + review status
    let mut candidate_indices: Vec<(usize, u8)> = prs
        .iter()
        .enumerate()
        .filter(|(_, pr)| pr.state == "open" && !pr.head_sha.is_empty())
        .map(|(idx, pr)| {
            let is_mine = viewer_login
                .as_deref()
                .is_some_and(|me| pr.author.eq_ignore_ascii_case(me));
            let reviews_me = viewer_login.as_deref().is_some_and(|me| {
                pr.requested_reviewers
                    .iter()
                    .any(|r| r.eq_ignore_ascii_case(me))
            });
            let priority = if is_mine {
                0
            } else if reviews_me {
                1
            } else if !pr.draft {
                2
            } else {
                3
            };
            (idx, priority)
        })
        .collect();
    candidate_indices.sort_by_key(|(_, prio)| *prio);

    for (idx, _) in candidate_indices.into_iter().take(4) {
        let owner = prs[idx].owner.clone();
        let repo = prs[idx].repo.clone();
        let number = prs[idx].number;
        let head_sha = prs[idx].head_sha.clone();
        let has_req_rev = !prs[idx].requested_reviewers.is_empty();

        let checks_url =
            format!("{api_base}/repos/{owner}/{repo}/commits/{head_sha}/check-runs?per_page=30");
        let reviews_url =
            format!("{api_base}/repos/{owner}/{repo}/pulls/{number}/reviews?per_page=30");

        let (checks_res, reviews_res) = tokio::join!(
            client.get(checks_url).send(),
            client.get(reviews_url).send()
        );

        if let Ok(resp) = checks_res {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let runs = json
                        .get("check_runs")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let (ci_state, failed_names) = summarize_check_runs_status(&runs);
                    prs[idx].ci_state = ci_state;
                    prs[idx].failed_check_names = failed_names;
                }
            }
        }

        if let Ok(resp) = reviews_res {
            if resp.status().is_success() {
                if let Ok(reviews) = resp.json::<Vec<serde_json::Value>>().await {
                    prs[idx].review_state = summarize_pr_reviews_state(&reviews, has_req_rev);
                }
            }
        }
    }

    Ok(GitHubWorkRadarSnapshot {
        configured,
        viewer_login,
        repos,
        prs,
        issues,
        fetched_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_github_urls_and_repo_segments() {
        assert_eq!(
            normalize_github_api_base(None).unwrap(),
            "https://api.github.com"
        );
        assert_eq!(
            normalize_github_api_base(Some("http://127.0.0.1:8080/api/v3/")).unwrap(),
            "http://127.0.0.1:8080/api/v3"
        );
        assert!(normalize_github_api_base(Some("http://github.com/api")).is_err());
        assert!(normalize_github_api_base(Some("https://user:pass@api.github.com")).is_err());
        assert!(validate_repo_segment("../evil", "repo").is_err());
        assert!(validate_repo_segment("rocketchatx", "repo").is_ok());
    }

    #[test]
    fn truncates_large_diffs_safely_on_utf8_boundaries() {
        let long = "a".repeat(MAX_PR_DIFF_BYTES + 128);
        let (out, truncated) = truncate_utf8_bytes(&long, MAX_PR_DIFF_BYTES);
        assert!(truncated);
        assert_eq!(out.len(), MAX_PR_DIFF_BYTES);
    }

    #[test]
    fn parses_github_remote_urls_for_https_ssh_and_local_hosts() {
        assert_eq!(
            parse_github_remote_url("https://github.com/lusipad/RocketX.git"),
            Some(("lusipad".to_string(), "RocketX".to_string()))
        );
        assert_eq!(
            parse_github_remote_url("git@github.com:lusipad/RocketX.git"),
            Some(("lusipad".to_string(), "RocketX".to_string()))
        );
        assert_eq!(
            parse_github_remote_url("ssh://git@github.com/lusipad/RocketX"),
            Some(("lusipad".to_string(), "RocketX".to_string()))
        );
        assert_eq!(
            parse_github_remote_url("http://127.0.0.1:18080/acme/price-utils.git"),
            Some(("acme".to_string(), "price-utils".to_string()))
        );
        assert_eq!(
            parse_github_remote_url("https://dev.azure.com/org/proj/_git/RocketX"),
            None
        );
    }

    #[test]
    fn filters_failing_check_conclusions_and_caps_log_tails() {
        assert!(is_failing_check_conclusion("failure"));
        assert!(is_failing_check_conclusion("TIMED_OUT"));
        assert!(!is_failing_check_conclusion("success"));
        assert!(!is_failing_check_conclusion("neutral"));

        let many_lines = (1..=220)
            .map(|i| format!("line-{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let (tail, truncated) = truncate_log_tail_lines(&many_lines, 150, 16 * 1024);
        assert!(truncated);
        assert!(tail.starts_with("line-71"));
        assert!(tail.ends_with("line-220"));
    }

    #[test]
    fn summarizes_check_runs_and_review_states_accurately() {
        let failing_runs = vec![
            serde_json::json!({ "name": "lint", "status": "completed", "conclusion": "success" }),
            serde_json::json!({ "name": "test-ui", "status": "completed", "conclusion": "failure" }),
        ];
        let (ci_state, failed) = summarize_check_runs_status(&failing_runs);
        assert_eq!(ci_state, "failing");
        assert_eq!(failed, vec!["test-ui".to_string()]);

        let pending_runs = vec![
            serde_json::json!({ "name": "build", "status": "in_progress", "conclusion": null }),
        ];
        assert_eq!(summarize_check_runs_status(&pending_runs).0, "pending");

        let reviews = vec![
            serde_json::json!({ "state": "CHANGES_REQUESTED", "user": { "login": "alice" } }),
            serde_json::json!({ "state": "APPROVED", "user": { "login": "alice" } }),
            serde_json::json!({ "state": "CHANGES_REQUESTED", "user": { "login": "bob" } }),
        ];
        assert_eq!(
            summarize_pr_reviews_state(&reviews, false),
            "changes_requested"
        );
        assert_eq!(summarize_pr_reviews_state(&reviews[..2], false), "approved");
        assert_eq!(summarize_pr_reviews_state(&[], true), "review_required");
    }
}
