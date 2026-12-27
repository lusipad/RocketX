// 阻止 Windows release 版本弹出控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acp;
mod agent_accounts;
mod agent_bot;
mod agent_hook_installer;
mod agent_hooks;
mod bot_daemon;
mod bot_mcp;
mod bot_registry;
mod bot_webhook;
mod browser_tool;
mod business_mcp;
mod butler_db;
mod butler_memory_files;
mod butler_policy;
mod butler_worktree;
mod credential_scope;
mod diagnostics;
mod dispatch_mailbox;
mod dsh;
mod execution_host;
mod external_bridge;
mod firewall;
mod github_connector;
mod lan;
#[cfg(test)]
mod live_e2e;
mod local_sessions;
mod local_voice;
mod mcp;
mod mcp_registry;
mod native;
mod native_service;
mod ocr;
mod partner_packs;
mod pi;
mod proc;
mod pty_daemon;
mod pty_terminal;
mod session_survival;
mod token_usage;
mod winauth;
mod workspace_setup;

// OnceLock 被上传取消注册表（全平台）使用，必须无条件导入；
// VecDeque 仅用于 Windows 通知点击队列。
#[cfg(windows)]
use std::collections::VecDeque;
use std::sync::OnceLock;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    image::Image,
    ipc::CapabilityBuilder,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_http::reqwest::{
    multipart::{Form, Part},
    redirect::Policy,
    Body, Client,
};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, WEBVIEW_TARGET};
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncRead;

const MAIN_TRAY_ID: &str = "main";
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);
static APP_EXIT_CONFIRMED: AtomicBool = AtomicBool::new(false);
static LAST_EXIT_PROMPT_MS: AtomicU64 = AtomicU64::new(0);
const EXIT_PROMPT_FORCE_WINDOW_MS: u64 = 15_000;
const AUTOSTART_ARG: &str = "--autostart";
const PACKAGE_PROFILE_FILE: &str = "rocketx-package-profile";
const AUTOSTART_PREFERENCE_FILE: &str = "autostart-preference";
const DESKTOP_PREFERENCES_FILE: &str = "desktop-preferences.json";
const LAN_LOG_TARGET: &str = "rocketx::lan_diagnostics";
#[cfg(windows)]
const PENDING_NOTIFICATION_NAVIGATION_LIMIT: usize = 32;

fn normalize_desktop_distribution_profile(value: Option<&str>) -> &'static str {
    match value.map(str::trim) {
        Some("full") => "full",
        Some("slim") => "slim",
        _ => "unknown",
    }
}

#[tauri::command]
fn desktop_distribution_profile() -> &'static str {
    if std::env::current_exe().is_ok_and(|executable| executable_is_local_build(&executable)) {
        return "unknown";
    }
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
        return "unknown";
    };
    let profile_path = PathBuf::from(local_app_data)
        .join("RocketX")
        .join(PACKAGE_PROFILE_FILE);
    let profile = std::fs::read_to_string(profile_path).ok();
    normalize_desktop_distribution_profile(profile.as_deref())
}

struct AllowedHttpOrigins(Mutex<HashSet<String>>);

struct TrayMenuState {
    show: Option<MenuItem<tauri::Wry>>,
    quit: Option<MenuItem<tauri::Wry>>,
}

fn is_chinese_language_tag(tag: &str) -> bool {
    let trimmed = tag.trim();
    trimmed.eq_ignore_ascii_case("zh")
        || trimmed.get(..3).is_some_and(|prefix| {
            prefix.eq_ignore_ascii_case("zh-") || prefix.eq_ignore_ascii_case("zh_")
        })
}

fn tray_labels_for_language_tag(tag: Option<&str>) -> (&'static str, &'static str) {
    if tag.is_some_and(is_chinese_language_tag) {
        ("显示 RocketX", "退出")
    } else {
        ("Show RocketX", "Quit")
    }
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug)]
enum WebviewMemoryUsage {
    Normal,
    Low,
}

fn is_autostart_launch<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|argument| argument.as_ref() == AUTOSTART_ARG)
}

fn launch_opens_main_window<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    !is_autostart_launch(args)
}

fn executable_is_local_build(executable: &Path) -> bool {
    executable
        .parent()
        .and_then(Path::file_name)
        .and_then(|directory| directory.to_str())
        .is_some_and(|directory| {
            directory.eq_ignore_ascii_case("debug") || directory.eq_ignore_ascii_case("release")
        })
}

fn autostart_registration_allowed(debug: bool, executable: &Path) -> bool {
    !debug && !executable_is_local_build(executable)
}

fn current_autostart_registration_allowed() -> Result<bool, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("无法确认当前 RocketX 安装路径：{error}"))?;
    Ok(autostart_registration_allowed(
        cfg!(debug_assertions),
        &executable,
    ))
}

fn autostart_preference_path<R: tauri::Runtime, M: Manager<R>>(app: &M) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(AUTOSTART_PREFERENCE_FILE))
        .map_err(|error| format!("无法获取开机启动偏好目录：{error}"))
}

fn read_autostart_preference<R: tauri::Runtime, M: Manager<R>>(
    app: &M,
) -> Result<Option<bool>, String> {
    let path = autostart_preference_path(app)?;
    match std::fs::read_to_string(path) {
        Ok(value) => Ok(match value.trim() {
            "1" => Some(true),
            "0" => Some(false),
            _ => None,
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("无法读取开机启动偏好：{error}")),
    }
}

fn write_autostart_preference<R: tauri::Runtime, M: Manager<R>>(
    app: &M,
    enabled: bool,
) -> Result<(), String> {
    let path = autostart_preference_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("无法创建开机启动偏好目录：{error}"))?;
    }
    std::fs::write(path, if enabled { "1" } else { "0" })
        .map_err(|error| format!("无法保存开机启动偏好：{error}"))
}

fn desktop_preferences_path<R: tauri::Runtime, M: Manager<R>>(app: &M) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(DESKTOP_PREFERENCES_FILE))
        .map_err(|error| format!("无法获取桌面偏好目录：{error}"))
}

#[tauri::command]
fn read_desktop_preferences(
    app: tauri::AppHandle,
    scope: String,
) -> Result<Option<serde_json::Value>, String> {
    let path = desktop_preferences_path(&app)?;
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取桌面偏好：{error}")),
    };
    let records = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&raw)
        .map_err(|error| format!("桌面偏好文件无效：{error}"))?;
    Ok(records.get(&scope).cloned())
}

#[tauri::command]
fn write_desktop_preferences(
    app: tauri::AppHandle,
    scope: String,
    patch: serde_json::Value,
) -> Result<(), String> {
    let path = desktop_preferences_path(&app)?;
    let mut records = if let Ok(raw) = std::fs::read_to_string(&path) {
        serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&raw)
            .map_err(|error| format!("桌面偏好文件无效：{error}"))?
    } else {
        serde_json::Map::new()
    };
    let mut current = records
        .remove(&scope)
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    if let Some(patch) = patch.as_object() {
        current.extend(patch.clone());
    }
    records.insert(scope, serde_json::Value::Object(current));
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("无法创建桌面偏好目录：{error}"))?;
    }
    let content =
        serde_json::to_vec(&records).map_err(|error| format!("无法序列化桌面偏好：{error}"))?;
    std::fs::write(path, content).map_err(|error| format!("无法保存桌面偏好：{error}"))
}

#[cfg_attr(not(test), allow(dead_code))]
fn refresh_autostart_registration_with(
    allowed: bool,
    is_enabled: impl FnOnce() -> Result<bool, String>,
    enable: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if !allowed {
        return Ok(());
    }
    if is_enabled()? {
        enable()?;
    }
    Ok(())
}

fn refresh_autostart_registration<R: tauri::Runtime>(app: &tauri::App<R>) -> Result<(), String> {
    let manager = app.autolaunch();
    if !current_autostart_registration_allowed()? {
        return Ok(());
    }
    let registered = manager.is_enabled().map_err(|error| error.to_string())?;
    let remembered = read_autostart_preference(app)?;
    if remembered == Some(false) {
        if registered {
            manager.disable().map_err(|error| error.to_string())?;
        }
        return Ok(());
    }
    if remembered == Some(true) || registered {
        // 官方插件的 is_enabled 只检查注册表值是否存在，不检查其中的 EXE 路径。
        // 每次正式版启动都覆盖一次，避免升级或安装目录变化后仍指向旧文件。
        manager.enable().map_err(|error| error.to_string())?;
        write_autostart_preference(app, true)?;
    }
    Ok(())
}

#[tauri::command]
fn read_autostart_enabled(app: tauri::AppHandle) -> Result<Option<bool>, String> {
    if !current_autostart_registration_allowed()? {
        return Ok(None);
    }
    let registered = app
        .autolaunch()
        .is_enabled()
        .map_err(|error| error.to_string())?;
    Ok(Some(read_autostart_preference(&app)?.unwrap_or(registered)))
}

#[tauri::command]
fn set_autostart_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    if !current_autostart_registration_allowed()? {
        return Err("本地构建版不能设置开机启动；请使用正式安装版".to_string());
    }
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|error| error.to_string())?;
    } else {
        manager.disable().map_err(|error| error.to_string())?;
    }
    let actual = manager.is_enabled().map_err(|error| error.to_string())?;
    write_autostart_preference(&app, enabled && actual)?;
    Ok(actual)
}

fn validate_external_url(url: &str) -> Result<&str, String> {
    let url = url.trim();
    if url.len() > 8192 || url.chars().any(char::is_control) {
        return Err("invalid external URL".to_string());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| "invalid external URL".to_string())?;
    if matches!(parsed.scheme(), "http" | "https") {
        return Ok(url);
    }
    if matches!(
        url,
        "codex://automations" | "codex://plugins/" | "codex://skills" | "codex://settings"
    ) {
        return Ok(url);
    }
    if parsed.scheme() == "codex"
        && parsed.host_str() == Some("threads")
        && parsed.fragment().is_none()
    {
        let thread_id = parsed.path().strip_prefix('/').unwrap_or_default();
        if thread_id != "new"
            && parsed.query().is_none()
            && !thread_id.is_empty()
            && thread_id.len() <= 256
            && thread_id.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_')
            })
        {
            return Ok(url);
        }
        if thread_id == "new" {
            let mut prompt = false;
            let mut path = false;
            for (key, value) in parsed.query_pairs() {
                match key.as_ref() {
                    "prompt" if !prompt && !value.is_empty() => prompt = true,
                    "path"
                        if !path
                            && value.len() <= 2048
                            && !value.chars().any(char::is_control)
                            && std::path::Path::new(value.as_ref()).is_absolute() =>
                    {
                        path = true;
                    }
                    _ => return Err("unsupported external URL".to_string()),
                }
            }
            if prompt || path {
                return Ok(url);
            }
        }
    }
    Err("unsupported external URL".to_string())
}

#[tauri::command]
fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(validate_external_url(&url)?, None::<&str>)
        .map_err(|error| format!("failed to open external URL: {error}"))
}

fn resolve_download_history_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.len() > 32_768 || path.chars().any(char::is_control) {
        return Err("下载记录中的路径无效".to_string());
    }
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err("下载记录中的路径必须是绝对路径".to_string());
    }
    let resolved = path
        .canonicalize()
        .map_err(|_| "下载文件不存在或已被移动".to_string())?;
    if !resolved.is_file() {
        return Err("下载记录指向的不是文件".to_string());
    }
    Ok(resolved)
}

#[tauri::command]
fn download_history_open(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let target = resolve_download_history_path(&path)?;
    app.opener()
        .open_path(target.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法使用系统应用打开文件：{error}"))
}

#[tauri::command]
fn open_local_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let target = resolve_download_history_path(&path)?;
    app.opener()
        .open_path(target.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法使用系统应用打开局域网文件：{error}"))
}

fn resolve_unc_path(path: &str) -> Result<&str, String> {
    if path.is_empty() || path.len() > 32_768 || path.chars().any(char::is_control) {
        return Err("局域网共享路径无效".to_string());
    }
    if !path.starts_with(r"\\") || path.contains('/') || path.starts_with(r"\\?\") {
        return Err("局域网共享路径必须是 UNC 路径".to_string());
    }
    let mut segments = path[2..].split('\\');
    let host = segments.next().unwrap_or_default();
    let share = segments.next().unwrap_or_default();
    if host.is_empty() || share.is_empty() || host == "." {
        return Err("局域网共享路径必须包含主机和共享名".to_string());
    }
    Ok(path)
}

#[tauri::command]
fn open_unc_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(resolve_unc_path(&path)?, None::<&str>)
        .map_err(|error| format!("无法使用系统应用打开局域网共享路径：{error}"))
}

#[tauri::command]
fn download_history_reveal(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let target = resolve_download_history_path(&path)?;
    app.opener()
        .reveal_item_in_dir(target)
        .map_err(|error| format!("无法打开文件所在目录：{error}"))
}

fn normalize_http_origin(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > 2048 || value.chars().any(char::is_control) {
        return Err("invalid HTTP origin".to_string());
    }
    let url = tauri::Url::parse(value).map_err(|_| "invalid HTTP origin".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("only credential-free http/https origins are allowed".to_string());
    }
    Ok(url.origin().ascii_serialization())
}

#[tauri::command]
fn allow_http_origin(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    origins: tauri::State<'_, AllowedHttpOrigins>,
    origin: String,
) -> Result<String, String> {
    if webview.label() != "main" {
        return Err("HTTP origin registration is limited to the main webview".to_string());
    }
    let origin = normalize_http_origin(&origin)?;
    let mut allowed = origins
        .0
        .lock()
        .map_err(|_| "HTTP origin registry is unavailable".to_string())?;
    if allowed.contains(&origin) {
        return Ok(origin);
    }
    let capability = CapabilityBuilder::new(format!("http-origin-{}", allowed.len()))
        .webview("main")
        .permission_scoped("http:default", vec![origin.clone()], Vec::<String>::new());
    app.add_capability(capability)
        .map_err(|error| error.to_string())?;
    allowed.insert(origin.clone());
    Ok(origin)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeMediaUploadResult {
    status: u16,
    error: Option<String>,
    error_type: Option<String>,
}

fn native_media_url(server_url: &str, segments: &[&str]) -> Result<tauri::Url, String> {
    let mut url =
        tauri::Url::parse(server_url).map_err(|_| "Rocket.Chat 服务器地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Rocket.Chat 服务器地址无效".to_string());
    }
    let base_path = url.path().trim_end_matches('/').to_string();
    url.set_path(&format!("{base_path}/api/v1"));
    url.path_segments_mut()
        .map_err(|_| "Rocket.Chat 服务器地址无效".to_string())?
        .extend(segments);
    Ok(url)
}

fn native_media_response(status: u16, body: &str) -> NativeMediaUploadResult {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    NativeMediaUploadResult {
        status,
        error: parsed
            .as_ref()
            .and_then(|value| value.get("error").or_else(|| value.get("message")))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
        error_type: parsed
            .as_ref()
            .and_then(|value| value.get("errorType"))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
    }
}

fn native_media_confirm_body(msg: Option<String>, tmid: Option<String>) -> serde_json::Value {
    let mut body = serde_json::Map::from_iter([(
        "msg".to_string(),
        serde_json::Value::String(msg.unwrap_or_default()),
    )]);
    if let Some(tmid) = tmid {
        body.insert("tmid".to_string(), serde_json::Value::String(tmid));
    }
    serde_json::Value::Object(body)
}

// ---- 原生上传的进度与取消（issue #385）----

static UPLOAD_TASK_COUNTER: AtomicU64 = AtomicU64::new(1);
static UPLOAD_CANCEL_FLAGS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn upload_cancel_registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    UPLOAD_CANCEL_FLAGS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_upload_task(task_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut registry) = upload_cancel_registry().lock() {
        registry.insert(task_id.to_string(), flag.clone());
    }
    flag
}

fn finish_upload_task(task_id: &str) {
    if let Ok(mut registry) = upload_cancel_registry().lock() {
        registry.remove(task_id);
    }
}

/// Drop 时自动从注册表摘除任务，取消标记不常驻内存
struct FinishUploadTask<'a>(&'a str);

impl Drop for FinishUploadTask<'_> {
    fn drop(&mut self) {
        finish_upload_task(self.0);
    }
}

#[tauri::command]
fn cancel_native_upload(task_id: String) -> Result<(), String> {
    let registry = upload_cancel_registry()
        .lock()
        .map_err(|_| "上传任务注册表不可用".to_string())?;
    match registry.get(&task_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }
        None => Err("上传任务不存在或已结束".to_string()),
    }
}

fn valid_upload_task_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
}

/// 把待上传文件包成计数流：统计已发送字节、在块边界检查取消标记。
/// reqwest 收到 body 错误会直接中止在途请求，取消因此能真实断开连接。
struct CountingUploadStream {
    file: tokio::fs::File,
    total: u64,
    sent: Arc<AtomicU64>,
    cancel: Arc<AtomicBool>,
}

impl futures_core::Stream for CountingUploadStream {
    // Vec<u8> 会自动 Into<Bytes>，避免直接依赖 bytes crate 的重导出路径
    type Item = Result<Vec<u8>, std::io::Error>;

    fn poll_next(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if this.cancel.load(Ordering::Relaxed) {
            return std::task::Poll::Ready(Some(Err(std::io::Error::other("上传已取消"))));
        }
        if this.sent.load(Ordering::Relaxed) >= this.total {
            return std::task::Poll::Ready(None);
        }
        let mut buffer = vec![0_u8; 256 * 1024];
        let mut read_buf = tokio::io::ReadBuf::new(&mut buffer);
        match std::pin::Pin::new(&mut this.file).poll_read(cx, &mut read_buf) {
            std::task::Poll::Ready(Ok(())) => {
                let filled = read_buf.filled().len();
                if filled == 0 {
                    return std::task::Poll::Ready(None);
                }
                this.sent.fetch_add(filled as u64, Ordering::Relaxed);
                std::task::Poll::Ready(Some(Ok(buffer[..filled].to_vec())))
            }
            std::task::Poll::Ready(Err(error)) => std::task::Poll::Ready(Some(Err(error))),
            std::task::Poll::Pending => std::task::Poll::Pending,
        }
    }
}

#[tauri::command]
async fn upload_native_media(
    webview: tauri::Webview,
    origins: tauri::State<'_, AllowedHttpOrigins>,
    server_url: String,
    path: String,
    rid: String,
    auth_token: String,
    user_id: String,
    msg: Option<String>,
    tmid: Option<String>,
    task_id: String,
    progress: tauri::ipc::Channel<serde_json::Value>,
) -> Result<NativeMediaUploadResult, String> {
    if webview.label() != "main" {
        return Err("原生文件上传仅允许主窗口调用".to_string());
    }
    if rid.is_empty()
        || rid.len() > 256
        || rid.chars().any(char::is_control)
        || auth_token.is_empty()
        || user_id.is_empty()
        || !valid_upload_task_id(&task_id)
        || tmid.as_ref().is_some_and(|value| {
            value.is_empty() || value.len() > 256 || value.chars().any(char::is_control)
        })
    {
        return Err("原生文件上传参数无效".to_string());
    }
    let cancel = register_upload_task(&task_id);
    let _finish = FinishUploadTask(&task_id);
    let upload_url = native_media_url(&server_url, &["rooms.media", &rid])?;
    let origin = upload_url.origin().ascii_serialization();
    let allowed = origins
        .0
        .lock()
        .map_err(|_| "HTTP origin registry is unavailable".to_string())?
        .contains(&origin);
    if !allowed {
        return Err("Rocket.Chat 服务器地址尚未由宿主授权".to_string());
    }
    let source = PathBuf::from(path);
    let file_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty() && !value.chars().any(char::is_control))
        .ok_or_else(|| "本地文件名无效".to_string())?
        .to_string();
    let file_len = tokio::fs::metadata(&source)
        .await
        .map_err(|error| format!("无法读取待上传文件：{error}"))?
        .len();
    let file = tokio::fs::File::open(&source)
        .await
        .map_err(|error| format!("无法读取待上传文件：{error}"))?;
    let sent = Arc::new(AtomicU64::new(0));
    let done = Arc::new(AtomicBool::new(false));

    // 进度泵：每 200ms 把计数器推给前端；上传结束后补一次 100%
    let pump_channel = progress.clone();
    let pump_sent = sent.clone();
    let pump_done = done.clone();
    tauri::async_runtime::spawn(async move {
        let mut last = 0_u64;
        loop {
            if pump_done.load(Ordering::Relaxed) {
                break;
            }
            let now = pump_sent.load(Ordering::Relaxed);
            if now != last {
                last = now;
                let _ = pump_channel.send(
                    serde_json::json!({ "event": "progress", "loaded": now, "total": file_len }),
                );
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        let _ = pump_channel.send(
            serde_json::json!({ "event": "progress", "loaded": file_len, "total": file_len }),
        );
    });

    let mime = mime_guess::from_path(&source)
        .first_or_octet_stream()
        .to_string();
    let stream = CountingUploadStream {
        file,
        total: file_len,
        sent: sent.clone(),
        cancel: cancel.clone(),
    };
    let part = Part::stream_with_length(Body::wrap_stream(stream), file_len)
        .file_name(file_name)
        .mime_str(&mime)
        .map_err(|error| format!("无法识别文件类型：{error}"))?;
    let client = Client::builder()
        .redirect(Policy::limited(5))
        .build()
        .map_err(|error| format!("无法创建上传连接：{error}"))?;
    let upload = client
        .post(upload_url)
        .header("X-Auth-Token", &auth_token)
        .header("X-User-Id", &user_id)
        .multipart(Form::new().part("file", part))
        .send()
        .await
        .map_err(|error| {
            done.store(true, Ordering::Relaxed);
            if cancel.load(Ordering::Relaxed) {
                "上传已取消".to_string()
            } else {
                format!("上传文件失败：{error}")
            }
        })?;
    done.store(true, Ordering::Relaxed);
    let status = upload.status().as_u16();
    let body = upload
        .text()
        .await
        .map_err(|error| format!("无法读取上传响应：{error}"))?;
    if !(200..300).contains(&status) {
        return Ok(native_media_response(status, &body));
    }
    let file_id = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| value.pointer("/file/_id")?.as_str().map(str::to_string))
        .ok_or_else(|| "Rocket.Chat 上传响应缺少文件 ID".to_string())?;
    let confirm_url = native_media_url(&server_url, &["rooms.mediaConfirm", &rid, &file_id])?;
    let confirm_body = native_media_confirm_body(msg, tmid);
    let confirm = client
        .post(confirm_url)
        .header("X-Auth-Token", auth_token)
        .header("X-User-Id", user_id)
        .json(&confirm_body)
        .send()
        .await
        .map_err(|error| format!("确认文件消息失败：{error}"))?;
    let status = confirm.status().as_u16();
    let body = confirm
        .text()
        .await
        .map_err(|error| format!("无法读取文件确认响应：{error}"))?;
    Ok(native_media_response(status, &body))
}

#[cfg(windows)]
fn set_webview_memory_usage(window: &tauri::WebviewWindow, usage: WebviewMemoryUsage) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;

    let target = match usage {
        WebviewMemoryUsage::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        WebviewMemoryUsage::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    };
    let label = window.label().to_string();
    if let Err(error) = window.with_webview(move |webview| {
        let result = unsafe { webview.controller().CoreWebView2() }
            .and_then(|webview| webview.cast::<ICoreWebView2_19>())
            .and_then(|webview| unsafe { webview.SetMemoryUsageTargetLevel(target) });
        if let Err(error) = result {
            log::warn!("failed to set {label} WebView2 memory target to {usage:?}: {error}");
        }
    }) {
        log::warn!("failed to access {} WebView2: {error}", window.label());
    }
}

#[cfg(windows)]
fn set_window_webview_memory_usage(window: &tauri::Window, usage: WebviewMemoryUsage) {
    if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
        set_webview_memory_usage(&webview, usage);
    }
}

fn locale_tag_prefers_chinese(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let first = trimmed.split(':').next().unwrap_or(trimmed).trim();
    let lang = first.split(['.', '@', '_', '-']).next().unwrap_or(first);
    lang.eq_ignore_ascii_case("zh")
}

fn system_prefers_chinese_from_env<F>(get_env: F) -> Option<bool>
where
    F: Fn(&str) -> Option<String>,
{
    for key in ["LC_ALL", "LC_MESSAGES", "LANGUAGE", "LANG"] {
        if let Some(value) = get_env(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(locale_tag_prefers_chinese(trimmed));
            }
        }
    }
    None
}

fn system_prefers_chinese() -> bool {
    if let Some(prefers_zh) = system_prefers_chinese_from_env(|key| std::env::var(key).ok()) {
        return prefers_zh;
    }
    #[cfg(windows)]
    {
        let lang_id = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() };
        (lang_id & 0x3ff) == 0x04
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn setup_system_tray(
    app: &tauri::App,
) -> tauri::Result<(MenuItem<tauri::Wry>, MenuItem<tauri::Wry>)> {
    let (show_label, quit_label) = if system_prefers_chinese() {
        tray_labels_for_language_tag(Some("zh-CN"))
    } else {
        tray_labels_for_language_tag(None)
    };
    let show = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let icon = app
        .default_window_icon()
        .ok_or_else(|| tauri::Error::Io(std::io::Error::other("missing default window icon")))?
        .clone();
    TrayIconBuilder::with_id(MAIN_TRAY_ID)
        .icon(icon)
        .tooltip("RocketX")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quit" => {
                if !try_defer_app_exit(app) {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // 左键单击托盘图标 → 显示主窗口
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok((show, quit))
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux_is_bare_headless_x11_from_env<F>(get_env: F) -> bool
where
    F: Fn(&str) -> Option<String>,
{
    let has_display = get_env("DISPLAY")
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false);
    if !has_display {
        return false;
    }
    for key in [
        "WAYLAND_DISPLAY",
        "XDG_CURRENT_DESKTOP",
        "DESKTOP_SESSION",
        "GNOME_DESKTOP_SESSION_ID",
        "KDE_FULL_SESSION",
    ] {
        if get_env(key)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
        {
            return false;
        }
    }
    true
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn clamp_window_geometry_for_monitor(
    monitor_pos: (f64, f64),
    monitor_size: (f64, f64),
) -> Option<((f64, f64), (f64, f64), Option<(f64, f64)>)> {
    let (mx, my) = monitor_pos;
    let (mw, mh) = monitor_size;
    if mw <= 0.0 || mh <= 0.0 || (mw >= 1280.0 && mh >= 800.0) {
        return None;
    }
    let target_size = (mw.min(1280.0), mh.min(800.0));
    let min_override = if mw < 940.0 || mh < 640.0 {
        Some((mw.min(640.0), mh.min(480.0)))
    } else {
        None
    };
    let pos = (
        mx + ((mw - target_size.0).max(0.0) / 2.0).floor(),
        my + ((mh - target_size.1).max(0.0) / 2.0).floor(),
    );
    Some((pos, target_size, min_override))
}

#[cfg(target_os = "linux")]
fn configure_linux_runtime_env() {
    if std::env::var("DBUS_SESSION_BUS_ADDRESS")
        .map(|value| value.trim().is_empty())
        .unwrap_or(false)
    {
        std::env::remove_var("DBUS_SESSION_BUS_ADDRESS");
    }
    if linux_is_bare_headless_x11_from_env(|key| std::env::var(key).ok()) {
        if std::env::var_os("GTK_USE_PORTAL").is_none() {
            std::env::set_var("GTK_USE_PORTAL", "0");
        }
        if std::env::var_os("NO_AT_BRIDGE").is_none() {
            std::env::set_var("NO_AT_BRIDGE", "1");
        }
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        if std::env::var_os("ROCKETX_KEEP_HEADLESS_DBUS").is_none() {
            std::env::set_var("DBUS_SESSION_BUS_ADDRESS", "unix:path=/dev/null");
        }
    }
}

#[cfg(target_os = "linux")]
fn fit_linux_window_to_monitor(w: &tauri::WebviewWindow) {
    let Some(monitor) = w
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten())
    else {
        return;
    };
    let scale = monitor.scale_factor();
    let pos = monitor.position().to_logical::<f64>(scale);
    let size = monitor.size().to_logical::<f64>(scale);
    if let Some(((x, y), (width, height), min_override)) =
        clamp_window_geometry_for_monitor((pos.x, pos.y), (size.width, size.height))
    {
        if let Some((min_w, min_h)) = min_override {
            let _ = w.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        }
        let _ = w.set_size(tauri::LogicalSize::new(width, height));
        let _ = w.set_position(tauri::LogicalPosition::new(x, y));
    }
}

/// 显示并聚焦主窗口（从托盘点回来）
fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(windows)]
        set_webview_memory_usage(&w, WebviewMemoryUsage::Normal);
        #[cfg(target_os = "linux")]
        fit_linux_window_to_monitor(&w);
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    show_main(&app);
}

fn now_epoch_ms_u64() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
fn butler_confirm_app_exit(app: tauri::AppHandle) {
    APP_EXIT_CONFIRMED.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Defers real application exit to the frontend survival bridge when live PTY sessions exist.
/// Returns `true` if exit was deferred and `butler-app-exit-requested` was emitted to `main`.
/// Returns `false` if the app should exit immediately (already confirmed, no live PTYs, no
/// `main` window, repeated quit/close click within 15s deadlock guard, or emit failure).
fn try_defer_app_exit(app: &tauri::AppHandle) -> bool {
    if APP_EXIT_CONFIRMED.load(Ordering::SeqCst) {
        return false;
    }
    let has_live_ptys = app
        .try_state::<pty_terminal::PtyManagerState>()
        .map(|state| state.has_live_sessions())
        .unwrap_or(false);
    if !has_live_ptys {
        return false;
    }
    let Some(main_win) = app.get_webview_window("main") else {
        return false;
    };
    let now = now_epoch_ms_u64();
    let prev = LAST_EXIT_PROMPT_MS.load(Ordering::SeqCst);
    if prev > 0 && now.saturating_sub(prev) < EXIT_PROMPT_FORCE_WINDOW_MS {
        APP_EXIT_CONFIRMED.store(true, Ordering::SeqCst);
        return false;
    }
    LAST_EXIT_PROMPT_MS.store(now, Ordering::SeqCst);
    show_main(app);
    let _ = main_win.show();
    let _ = main_win.set_focus();
    if app
        .emit_to("main", "butler-app-exit-requested", ())
        .is_err()
    {
        APP_EXIT_CONFIRMED.store(true, Ordering::SeqCst);
        return false;
    }
    true
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationRoomPayload {
    id: String,
    rid: String,
    mid: String,
}

#[cfg(windows)]
static NEXT_NOTIFICATION_NAVIGATION_ID: AtomicU64 = AtomicU64::new(1);
#[cfg(windows)]
static PENDING_NOTIFICATION_NAVIGATIONS: OnceLock<Mutex<VecDeque<NotificationRoomPayload>>> =
    OnceLock::new();

#[cfg(windows)]
fn valid_notification_target(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

#[cfg(windows)]
fn normalize_notification_target(value: String) -> Result<String, String> {
    let value = value.trim().to_string();
    if valid_notification_target(&value) {
        Ok(value)
    } else {
        Err("invalid notification target".to_string())
    }
}

#[cfg(windows)]
fn pending_notification_navigations() -> &'static Mutex<VecDeque<NotificationRoomPayload>> {
    PENDING_NOTIFICATION_NAVIGATIONS.get_or_init(|| Mutex::new(VecDeque::new()))
}

#[cfg(windows)]
fn new_notification_room_payload(
    rid: String,
    mid: String,
) -> Result<NotificationRoomPayload, String> {
    Ok(NotificationRoomPayload {
        id: NEXT_NOTIFICATION_NAVIGATION_ID
            .fetch_add(1, Ordering::Relaxed)
            .to_string(),
        rid: normalize_notification_target(rid)?,
        mid: normalize_notification_target(mid)?,
    })
}

#[cfg(windows)]
fn push_pending_notification_navigation(
    pending: &mut VecDeque<NotificationRoomPayload>,
    payload: NotificationRoomPayload,
) {
    if pending.len() >= PENDING_NOTIFICATION_NAVIGATION_LIMIT {
        pending.pop_front();
    }
    pending.push_back(payload);
}

#[cfg(windows)]
fn queue_pending_notification_navigation(payload: NotificationRoomPayload) -> Result<(), String> {
    let mut pending = pending_notification_navigations()
        .lock()
        .map_err(|_| "notification queue is unavailable".to_string())?;
    push_pending_notification_navigation(&mut pending, payload);
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
fn take_pending_notification_navigation() -> Result<Option<NotificationRoomPayload>, String> {
    pending_notification_navigations()
        .lock()
        .map(|mut pending| pending.pop_front())
        .map_err(|_| "notification queue is unavailable".to_string())
}

#[cfg(not(windows))]
#[tauri::command]
fn take_pending_notification_navigation() -> Result<Option<NotificationRoomPayload>, String> {
    Ok(None)
}

#[cfg(windows)]
fn notification_opens_room(response: &notify_rust::NotificationResponse) -> bool {
    response.is_default_action()
}

#[cfg(windows)]
#[tauri::command]
fn show_message_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    rid: String,
    mid: String,
) -> Result<(), String> {
    let payload = new_notification_room_payload(rid, mid)?;

    let mut notification = notify_rust::Notification::new();
    notification.summary(&title).body(&body);

    // 未安装的 target/debug、target/release 没有注册 AppUserModelId，沿用 PowerShell 标识；
    // 安装包运行时才使用应用 identifier，与官方通知插件行为一致。
    let target_build = tauri::utils::platform::current_exe()
        .is_ok_and(|executable| executable_is_local_build(&executable));
    if !target_build {
        notification.app_id(&app.config().identifier);
    }

    let handle = notification.show().map_err(|err| err.to_string())?;
    std::thread::spawn(move || {
        let _ = handle.wait_for_response(move |response: &notify_rust::NotificationResponse| {
            if notification_opens_room(response) {
                if let Err(error) = queue_pending_notification_navigation(payload.clone()) {
                    log::warn!("failed to queue notification navigation: {error}");
                }
                show_main(&app);
                let _ = app.emit("notification-open-room", payload.clone());
            }
        });
    });
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::{
        new_notification_room_payload, notification_opens_room,
        push_pending_notification_navigation,
    };
    use notify_rust::{CloseReason, NotificationResponse};
    use std::collections::VecDeque;

    #[test]
    fn only_notification_body_click_opens_room() {
        assert!(notification_opens_room(&NotificationResponse::Default));
        assert!(!notification_opens_room(&NotificationResponse::Action(
            "reply".to_string()
        )));
        assert!(!notification_opens_room(&NotificationResponse::Closed(
            CloseReason::Dismissed
        )));
    }

    #[test]
    fn notification_payload_trims_and_rejects_invalid_targets() {
        let payload =
            new_notification_room_payload(" room-1 ".to_string(), " message-1 ".to_string())
                .unwrap();
        assert_eq!(payload.rid, "room-1");
        assert_eq!(payload.mid, "message-1");
        assert!(!payload.id.is_empty());
        assert!(new_notification_room_payload("".to_string(), "message".to_string()).is_err());
        assert!(new_notification_room_payload("room".to_string(), "".to_string()).is_err());
        assert!(
            new_notification_room_payload("room\nother".to_string(), "message".to_string())
                .is_err()
        );
        assert!(new_notification_room_payload("room".to_string(), "x".repeat(257)).is_err());
    }

    #[test]
    fn pending_notification_queue_preserves_click_order() {
        let first =
            new_notification_room_payload("room-1".to_string(), "message-1".to_string()).unwrap();
        let second =
            new_notification_room_payload("room-2".to_string(), "message-2".to_string()).unwrap();
        let mut pending = VecDeque::new();

        push_pending_notification_navigation(&mut pending, first.clone());
        push_pending_notification_navigation(&mut pending, second.clone());

        assert_ne!(first.id, second.id);
        assert_eq!(pending.pop_front(), Some(first));
        assert_eq!(pending.pop_front(), Some(second));
    }

    #[test]
    fn pending_notification_queue_drops_oldest_when_capacity_is_reached() {
        let mut pending = VecDeque::new();
        for index in 0..(super::PENDING_NOTIFICATION_NAVIGATION_LIMIT + 1) {
            push_pending_notification_navigation(
                &mut pending,
                new_notification_room_payload(format!("room-{index}"), format!("message-{index}"))
                    .unwrap(),
            );
        }

        assert_eq!(pending.len(), super::PENDING_NOTIFICATION_NAVIGATION_LIMIT);
        assert_eq!(
            pending.front().map(|payload| payload.rid.as_str()),
            Some("room-1")
        );
        assert_eq!(
            pending.back().map(|payload| payload.rid.as_str()),
            Some("room-32")
        );
    }
}

#[cfg(not(windows))]
#[tauri::command]
fn show_message_notification(
    _app: tauri::AppHandle,
    _title: String,
    _body: String,
    _rid: String,
    _mid: String,
) -> Result<(), String> {
    Err("clickable notifications are only available on Windows".to_string())
}

#[tauri::command]
fn set_tray_icon_normal(app: tauri::AppHandle, normal: bool) -> Result<(), String> {
    let tray = app
        .tray_by_id(MAIN_TRAY_ID)
        .ok_or_else(|| "main tray icon is not available".to_string())?;
    let default_icon = app
        .default_window_icon()
        .ok_or_else(|| "default window icon is not available".to_string())?;
    let icon = if normal {
        default_icon.clone()
    } else {
        // Windows 会把全透明的动态托盘帧合成为黑底；保留原 alpha，只降低 RGB 亮度。
        dim_tray_icon(default_icon)
    };
    tray.set_icon(Some(icon)).map_err(|err| err.to_string())
}

fn dim_tray_icon(source: &Image<'_>) -> Image<'static> {
    let mut rgba = source.rgba().to_vec();
    for pixel in rgba.chunks_exact_mut(4) {
        pixel[0] = ((pixel[0] as u16 * 35) / 100) as u8;
        pixel[1] = ((pixel[1] as u16 * 35) / 100) as u8;
        pixel[2] = ((pixel[2] as u16 * 35) / 100) as u8;
    }
    Image::new_owned(rgba, source.width(), source.height())
}

#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, tooltip: String) -> Result<(), String> {
    let tray = app
        .tray_by_id(MAIN_TRAY_ID)
        .ok_or_else(|| "main tray icon is not available".to_string())?;
    tray.set_tooltip(Some(tooltip))
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn set_tray_menu_labels(
    state: tauri::State<'_, TrayMenuState>,
    show_label: String,
    quit_label: String,
) -> Result<(), String> {
    let show = show_label.trim();
    let quit = quit_label.trim();
    if show.is_empty() || quit.is_empty() {
        return Err("tray menu labels must not be empty".to_string());
    }
    if let (Some(show_item), Some(quit_item)) = (&state.show, &state.quit) {
        show_item.set_text(show).map_err(|err| err.to_string())?;
        quit_item.set_text(quit).map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tray_icon_tests {
    use super::{
        autostart_registration_allowed, clamp_window_geometry_for_monitor, dim_tray_icon,
        is_autostart_launch, is_chinese_language_tag, launch_opens_main_window,
        linux_is_bare_headless_x11_from_env, locale_tag_prefers_chinese, native_media_confirm_body,
        native_media_response, native_media_url, normalize_desktop_distribution_profile,
        normalize_http_origin, refresh_autostart_registration_with, resolve_download_history_path,
        resolve_unc_path, system_prefers_chinese_from_env, tray_labels_for_language_tag,
        validate_external_url,
    };
    use std::{cell::Cell, path::Path};
    use tauri::image::Image;

    #[test]
    fn bare_headless_x11_detection_requires_display_without_desktop_or_wayland() {
        assert!(linux_is_bare_headless_x11_from_env(|key| match key {
            "DISPLAY" => Some(":99".to_string()),
            _ => None,
        }));
        assert!(!linux_is_bare_headless_x11_from_env(|key| match key {
            "DISPLAY" => Some(":0".to_string()),
            "XDG_CURRENT_DESKTOP" => Some("ubuntu:GNOME".to_string()),
            _ => None,
        }));
        assert!(!linux_is_bare_headless_x11_from_env(|key| match key {
            "DISPLAY" => Some(":0".to_string()),
            "DESKTOP_SESSION" => Some("xfce".to_string()),
            _ => None,
        }));
        assert!(!linux_is_bare_headless_x11_from_env(|key| match key {
            "DISPLAY" => Some(":0".to_string()),
            "WAYLAND_DISPLAY" => Some("wayland-0".to_string()),
            _ => None,
        }));
        assert!(!linux_is_bare_headless_x11_from_env(|_| None));
    }

    #[test]
    fn window_geometry_clamps_only_when_monitor_smaller_than_default() {
        assert_eq!(
            clamp_window_geometry_for_monitor((0.0, 0.0), (1920.0, 1080.0)),
            None
        );
        assert_eq!(
            clamp_window_geometry_for_monitor((0.0, 0.0), (1280.0, 800.0)),
            None
        );
        assert_eq!(
            clamp_window_geometry_for_monitor((0.0, 0.0), (1024.0, 768.0)),
            Some(((0.0, 0.0), (1024.0, 768.0), None))
        );
        assert_eq!(
            clamp_window_geometry_for_monitor((0.0, 0.0), (800.0, 600.0)),
            Some(((0.0, 0.0), (800.0, 600.0), Some((640.0, 480.0))))
        );
    }

    #[test]
    fn locale_detection_prefers_chinese_only_for_zh_tags() {
        assert!(locale_tag_prefers_chinese("zh"));
        assert!(locale_tag_prefers_chinese("zh_CN.UTF-8"));
        assert!(locale_tag_prefers_chinese("zh-TW"));
        assert!(locale_tag_prefers_chinese("zh_HK:en_US"));
        assert!(!locale_tag_prefers_chinese("C"));
        assert!(!locale_tag_prefers_chinese("C.UTF-8"));
        assert!(!locale_tag_prefers_chinese("POSIX"));
        assert!(!locale_tag_prefers_chinese("en_US.UTF-8"));
        assert!(!locale_tag_prefers_chinese("ja_JP.UTF-8"));
        assert!(!locale_tag_prefers_chinese(""));

        assert_eq!(
            system_prefers_chinese_from_env(|key| match key {
                "LC_ALL" => Some("C".to_string()),
                "LANG" => Some("zh_CN.UTF-8".to_string()),
                _ => None,
            }),
            Some(false)
        );
        assert_eq!(
            system_prefers_chinese_from_env(|key| match key {
                "LC_ALL" => Some("   ".to_string()),
                "LANG" => Some("zh_CN.UTF-8".to_string()),
                _ => None,
            }),
            Some(true)
        );
        assert_eq!(system_prefers_chinese_from_env(|_| None), None);
    }

    #[test]
    fn dim_frame_keeps_alpha_channel() {
        let source = Image::new_owned(vec![100, 200, 50, 0, 200, 100, 40, 255], 2, 1);
        let dimmed = dim_tray_icon(&source);
        assert_eq!(dimmed.rgba(), &[35, 70, 17, 0, 70, 35, 14, 255]);
    }

    #[test]
    fn tray_default_labels_follow_language_tag() {
        assert!(is_chinese_language_tag("zh-CN"));
        assert!(is_chinese_language_tag("zh_TW"));
        assert!(is_chinese_language_tag("zh"));
        assert!(!is_chinese_language_tag("en-US"));
        assert_eq!(
            tray_labels_for_language_tag(Some("zh-CN")),
            ("显示 RocketX", "退出")
        );
        assert_eq!(
            tray_labels_for_language_tag(Some("en-US")),
            ("Show RocketX", "Quit")
        );
        assert_eq!(tray_labels_for_language_tag(None), ("Show RocketX", "Quit"));
    }

    #[test]
    fn package_profile_accepts_only_installer_markers() {
        assert_eq!(
            normalize_desktop_distribution_profile(Some("full\r\n")),
            "full"
        );
        assert_eq!(normalize_desktop_distribution_profile(Some("slim")), "slim");
        assert_eq!(normalize_desktop_distribution_profile(None), "unknown");
        assert_eq!(
            normalize_desktop_distribution_profile(Some("FULL")),
            "unknown"
        );
    }

    #[test]
    fn http_scope_keeps_only_exact_origin() {
        assert_eq!(
            normalize_http_origin("https://chat.example.test:8443/path?q=1").unwrap(),
            "https://chat.example.test:8443"
        );
        assert!(normalize_http_origin("ftp://chat.example.test").is_err());
        assert!(normalize_http_origin("https://user:secret@chat.example.test").is_err());
    }

    #[test]
    fn native_media_request_preserves_server_subpath_and_omits_empty_thread() {
        assert_eq!(
            native_media_url(
                "https://chat.example.test/rocket",
                &["rooms.media", "room/id"]
            )
            .unwrap()
            .as_str(),
            "https://chat.example.test/rocket/api/v1/rooms.media/room%2Fid"
        );
        assert_eq!(
            native_media_confirm_body(Some("caption".into()), None),
            serde_json::json!({ "msg": "caption" })
        );
        assert_eq!(
            native_media_confirm_body(None, Some("thread-id".into())),
            serde_json::json!({ "msg": "", "tmid": "thread-id" })
        );
        let error = native_media_response(
            413,
            r#"{"error":"File too large","errorType":"error-file-too-large"}"#,
        );
        assert_eq!(error.status, 413);
        assert_eq!(error.error.as_deref(), Some("File too large"));
        assert_eq!(error.error_type.as_deref(), Some("error-file-too-large"));
    }

    #[test]
    fn external_url_allows_http_and_known_codex_surfaces_only() {
        assert_eq!(
            validate_external_url(" https://example.com/path ").unwrap(),
            "https://example.com/path"
        );
        assert_eq!(
            validate_external_url("HTTPS://example.com/path").unwrap(),
            "HTTPS://example.com/path"
        );
        assert_eq!(
            validate_external_url("codex://threads/019f7dcd-7b86-7c02-9ba6-7eadd0cf790d").unwrap(),
            "codex://threads/019f7dcd-7b86-7c02-9ba6-7eadd0cf790d"
        );
        let mut new_thread_url = tauri::Url::parse("codex://threads/new").unwrap();
        new_thread_url
            .query_pairs_mut()
            .append_pair("prompt", "继续处理")
            .append_pair("path", std::env::temp_dir().to_string_lossy().as_ref());
        assert!(validate_external_url(new_thread_url.as_str()).is_ok());
        assert!(validate_external_url("codex://threads/").is_err());
        assert!(validate_external_url("codex://threads/new").is_err());
        assert!(validate_external_url("codex://threads/new?prompt=").is_err());
        assert!(validate_external_url("codex://threads/new?path=relative").is_err());
        assert!(validate_external_url("codex://threads/new?prompt=ok&unsafe=1").is_err());
        assert!(validate_external_url("codex://automations").is_ok());
        assert!(validate_external_url("codex://plugins/").is_ok());
        assert!(validate_external_url("codex://skills").is_ok());
        assert!(validate_external_url("codex://settings").is_ok());
        assert!(validate_external_url("codex://settings?section=memory").is_err());
        assert!(validate_external_url("codex://unknown").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://example.com/\nheader").is_err());
    }

    #[test]
    fn autostart_refreshes_only_existing_release_registration() {
        let checks = Cell::new(0);
        let enables = Cell::new(0);
        refresh_autostart_registration_with(
            true,
            || {
                checks.set(checks.get() + 1);
                Ok(true)
            },
            || {
                enables.set(enables.get() + 1);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(checks.get(), 1);
        assert_eq!(enables.get(), 1);

        refresh_autostart_registration_with(
            true,
            || Ok(false),
            || panic!("disabled registration must not be enabled"),
        )
        .unwrap();
        refresh_autostart_registration_with(
            false,
            || panic!("local build must not inspect the system registration"),
            || panic!("local build must not register itself"),
        )
        .unwrap();
    }

    #[test]
    fn autostart_rejects_debug_and_release_build_executables() {
        let local_release = Path::new("repo")
            .join("target")
            .join("release")
            .join("rocketx");
        let custom_target_release = Path::new("cargo-output").join("release").join("rocketx");
        let installed = Path::new("installed").join("RocketX").join("rocketx");

        assert!(!autostart_registration_allowed(false, &local_release));
        assert!(!autostart_registration_allowed(
            false,
            &custom_target_release
        ));
        assert!(!autostart_registration_allowed(true, &installed));
        assert!(autostart_registration_allowed(false, &installed));
    }

    #[test]
    fn autostart_marker_hides_only_system_login_launches() {
        assert!(is_autostart_launch(["RocketX.exe", "--autostart"]));
        assert!(!is_autostart_launch(["RocketX.exe", "--autostart=true"]));
        assert!(!launch_opens_main_window(["RocketX.exe", "--autostart"]));
        assert!(launch_opens_main_window(["RocketX.exe"]));
    }

    #[test]
    fn download_history_only_accepts_existing_absolute_files() {
        let current_exe = std::env::current_exe().unwrap();
        assert_eq!(
            resolve_download_history_path(current_exe.to_string_lossy().as_ref()).unwrap(),
            current_exe.canonicalize().unwrap()
        );
        assert!(resolve_download_history_path("relative.txt").is_err());
        assert!(resolve_download_history_path("missing\nfile.txt").is_err());
        assert!(
            resolve_download_history_path(std::env::temp_dir().to_string_lossy().as_ref()).is_err()
        );
    }

    #[test]
    fn unc_path_requires_a_host_and_share_without_device_or_mixed_paths() {
        assert_eq!(
            resolve_unc_path(r"\\fileserver\share\folder\file.txt").unwrap(),
            r"\\fileserver\share\folder\file.txt"
        );
        assert!(resolve_unc_path(r"C:\Users\file.txt").is_err());
        assert!(resolve_unc_path(r"\\fileserver").is_err());
        assert!(resolve_unc_path(r"\\?\UNC\fileserver\share").is_err());
        assert!(resolve_unc_path(r"\\fileserver/share/file.txt").is_err());
    }
}

fn main() {
    let cli_args: Vec<String> = std::env::args().collect();
    if pty_daemon::is_pty_daemon_cli_mode(&cli_args) {
        if let Err(err) = pty_daemon::run_pty_daemon_cli_mode(&cli_args) {
            eprintln!("pty daemon error: {err}");
            std::process::exit(1);
        }
        return;
    }
    let launch_args = cli_args;
    if proc::maybe_print_version(&launch_args) {
        return;
    }
    if launch_args
        .iter()
        .any(|argument| argument == "--apply-update-helper")
    {
        if let Err(error) = proc::maybe_run_update_helper(&launch_args) {
            eprintln!("rocketx-update-helper: {error}");
            std::process::exit(1);
        }
        return;
    }
    let context = tauri::generate_context!();
    if let Err(error) = credential_scope::set_application_identifier(&context.config().identifier) {
        eprintln!("rocketx-credential-scope: {error}");
        std::process::exit(1);
    }
    if launch_args
        .iter()
        .any(|argument| argument == "--business-mcp")
    {
        if let Err(error) = business_mcp::run_stdio() {
            eprintln!("rocketx-business-mcp: {error}");
            std::process::exit(1);
        }
        return;
    }
    if bot_mcp::is_bot_mcp_cli_mode(&launch_args) {
        if let Err(error) = bot_mcp::run_stdio(&launch_args) {
            eprintln!("rocketx-bot-mcp: {error}");
            std::process::exit(1);
        }
        return;
    }
    if bot_mcp::is_bot_cli_mode(&launch_args) {
        if let Err(error) = bot_mcp::run_cli(&launch_args) {
            eprintln!("rocketx-bot-cli: {error}");
            std::process::exit(1);
        }
        return;
    }
    if launch_args.iter().any(|argument| argument == "--mcp") {
        if let Err(error) = mcp::run_stdio() {
            eprintln!("rcx-mcp: {error}");
            std::process::exit(1);
        }
        return;
    }
    let show_main_on_launch = launch_opens_main_window(&launch_args);
    #[cfg(target_os = "linux")]
    configure_linux_runtime_env();
    tauri::Builder::default()
        // 必须最先注册：第二实例立即退出；只有用户手动启动才把已有窗口带回前台。
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // 登录项若迟到且已有实例，不能把用户主动隐藏的窗口重新弹出来。
            if launch_opens_main_window(&args) {
                show_main(app);
            }
        }))
        // Windows 集成认证（NTLM/Negotiate）：域内 ADO Server 的默认认证方式，
        // webview 和 reqwest 都做不到「用当前登录用户的凭据」，只能走 WinHTTP
        .invoke_handler(tauri::generate_handler![
            allow_http_origin,
            upload_native_media,
            desktop_distribution_profile,
            local_voice::local_voice_probe,
            local_voice::local_voice_transcribe,
            local_voice::local_voice_synthesize,
            local_voice::local_voice_cancel,
            open_external_url,
            read_autostart_enabled,
            set_autostart_enabled,
            read_desktop_preferences,
            write_desktop_preferences,
            download_history_open,
            open_local_file,
            open_unc_path,
            download_history_reveal,
            diagnostics::collect_diagnostic_logs,
            winauth::win_auth_request,
            set_tray_icon_normal,
            set_tray_tooltip,
            set_tray_menu_labels,
            show_main_window,
            show_message_notification,
            take_pending_notification_navigation,
            cancel_native_upload,
            ocr::image_ocr_recognize,
            ocr::image_ocr_runtime_probe,
            butler_db::butler_todo_add,
            #[cfg(debug_assertions)]
            butler_db::butler_runtime_probe_start,
            butler_db::butler_todo_update,
            butler_db::butler_todo_delete,
            butler_db::butler_todo_list,
            butler_db::butler_todo_migrate_from_json,
            butler_db::butler_work_ledger_snapshot,
            butler_db::butler_work_runtime_events,
            butler_db::butler_native_work_snapshot,
            butler_db::butler_native_work_start,
            butler_db::butler_native_work_resume,
            butler_db::butler_native_work_submit,
            butler_db::butler_native_work_answer,
            butler_db::butler_native_work_cancel_queued,
            butler_db::butler_work_card_update,
            butler_db::butler_work_card_create,
            butler_db::butler_db_select_account,
            butler_db::butler_runtime_account_context,
            butler_db::butler_work_link_upsert,
            butler_db::butler_work_session_upsert,
            butler_db::butler_work_evidence_add,
            butler_db::butler_work_run_create,
            butler_db::butler_work_run_update,
            butler_db::butler_work_run_reconcile_orphans,
            butler_db::butler_work_run_append_event,
            butler_db::butler_work_run_events_list,
            butler_db::butler_work_run_request_cancel,
            butler_db::butler_work_squad_list,
            butler_db::butler_work_squad_upsert,
            butler_db::butler_work_squad_delete,
            butler_db::butler_work_squad_handoff_record,
            butler_db::butler_work_squad_handoff_list,
            butler_db::butler_work_label_list,
            butler_db::butler_work_label_upsert,
            butler_db::butler_work_label_delete,
            butler_db::butler_work_notification_list,
            butler_db::butler_work_notification_upsert,
            butler_db::butler_work_notification_patch,
            butler_db::butler_work_notification_archive_all,
            butler_db::butler_work_wakeup_list,
            butler_db::butler_work_wakeup_upsert,
            butler_db::butler_work_wakeup_delete,
            butler_db::butler_work_dependency_list,
            butler_db::butler_work_dependency_add,
            butler_db::butler_work_dependency_remove,
            butler_db::butler_work_project_list,
            butler_db::butler_work_project_upsert,
            butler_db::butler_work_project_delete,
            butler_db::butler_work_view_list,
            butler_db::butler_work_view_upsert,
            butler_db::butler_work_view_delete,
            butler_db::butler_work_doc_list,
            butler_db::butler_work_doc_upsert,
            butler_db::butler_work_doc_delete,
            butler_db::butler_work_doc_revisions_list,
            butler_db::butler_work_doc_rollback,
            butler_db::butler_work_comment_add,
            butler_db::butler_work_comment_answer,
            butler_db::butler_external_event_ingest,
            butler_db::butler_dispatch_action_prepare,
            butler_db::butler_dispatch_action_transition,
            butler_db::butler_memory_list,
            butler_db::butler_memory_upsert,
            butler_db::butler_memory_delete,
            butler_db::butler_memory_mark_recalled,
            butler_db::butler_memory_clear_scope,
            butler_db::butler_assistant_digest_list,
            butler_db::butler_assistant_digest_save,
            butler_db::butler_assistant_digest_delete,
            butler_db::butler_skill_list,
            butler_db::butler_skill_upsert,
            butler_db::butler_skill_delete,
            butler_db::butler_skill_record_run,
            butler_db::butler_skill_import_markdown,
            butler_db::butler_skill_export_markdown,
            butler_policy::butler_policy_get,
            butler_policy::butler_policy_save,
            butler_policy::butler_policy_evaluate,
            mcp_registry::butler_mcp_list,
            mcp_registry::butler_mcp_upsert,
            mcp_registry::butler_mcp_delete,
            mcp_registry::butler_mcp_health_check,
            mcp_registry::butler_mcp_launch_configs,
            github_connector::butler_github_status,
            github_connector::butler_github_save_config,
            github_connector::butler_github_clear_config,
            github_connector::butler_github_test_connection,
            github_connector::butler_github_list_prs,
            github_connector::butler_github_list_issues,
            github_connector::butler_github_get_issue_detail,
            github_connector::butler_github_get_pr_diff,
            github_connector::butler_github_get_pr_failed_checks,
            github_connector::butler_github_get_pr_checks,
            github_connector::butler_github_create_comment,
            github_connector::butler_github_detect_workspace_repo,
            github_connector::butler_github_work_radar,
            browser_tool::butler_browser_inspect,
            butler_worktree::butler_workspace_git_inspect,
            butler_worktree::butler_worktree_prepare,
            butler_worktree::butler_worktree_remove,
            butler_worktree::butler_worktree_list,
            butler_worktree::butler_git_diff_workspace,
            butler_worktree::butler_git_checkpoint_create,
            butler_worktree::butler_git_checkpoint_list,
            butler_worktree::butler_git_checkpoint_diff,
            butler_worktree::butler_git_checkpoint_revert,
            butler_worktree::butler_git_stage_file,
            butler_worktree::butler_git_unstage_file,
            butler_worktree::butler_git_discard_file,
            butler_worktree::butler_git_commit,
            butler_worktree::butler_git_push,
            butler_worktree::butler_git_create_pr,
            butler_worktree::butler_git_branch_list,
            butler_worktree::butler_git_branch_checkout,
            proc::codex_runtime_probe,
            proc::codex_app_server_start,
            proc::codex_app_server_write,
            proc::codex_app_server_stop,
            proc::codex_artifact_read,
            proc::codex_artifact_open,
            proc::codex_artifact_reveal,
            proc::codex_default_workspace,
            proc::codex_butler_workspace,
            proc::codex_automation_list,
            proc::codex_automation_write,
            proc::codex_automation_delete,
            proc::butler_azure_devops_server_read,
            proc::check_signed_http_update,
            proc::read_update_manifest_dir,
            proc::read_workspace_config_unc,
            proc::launch_update_installer,
            proc::take_update_result,
            proc::codex_agent_attachment_write,
            dsh::dsh_agent_attachment_write,
            dsh::dsh_runtime_probe,
            dsh::dsh_bridge_start,
            dsh::dsh_bridge_write,
            dsh::dsh_bridge_stop,
            pi::pi_runtime_probe,
            pi::pi_config_read,
            pi::resolve_bundled_pstack_entry,
            partner_packs::resolve_partner_pack,
            pi::pi_config_write,
            pi::pi_endpoint_probe,
            pi::pi_local_gateways_scan,
            pi::pi_app_server_start,
            pi::pi_app_server_write,
            pi::pi_app_server_stop,
            pi::pi_agent_attachment_write,
            acp::acp_agent_list,
            acp::acp_agent_discover,
            acp::acp_agent_upsert,
            acp::acp_agent_delete,
            acp::acp_agent_probe,
            acp::acp_process_start,
            acp::acp_process_write,
            acp::acp_process_stop,
            acp::acp_process_list,
            local_sessions::acp_local_sessions_discover,
            local_sessions::acp_local_session_messages,
            local_sessions::acp_local_session_handoff,
            token_usage::butler_token_usage_query,
            acp::acp_fs_read_text_file,
            acp::acp_fs_write_text_file,
            acp::acp_terminal_create,
            acp::acp_terminal_output,
            acp::acp_terminal_wait_for_exit,
            acp::acp_terminal_kill,
            acp::acp_terminal_release,
            acp::butler_terminal_start,
            acp::butler_terminal_write,
            acp::butler_terminal_output,
            acp::butler_terminal_kill,
            acp::butler_terminal_release,
            acp::butler_workspace_list_files,
            pty_terminal::butler_pty_start,
            pty_terminal::butler_pty_write,
            pty_terminal::butler_pty_resize,
            pty_terminal::butler_pty_snapshot,
            pty_terminal::butler_pty_list_active,
            pty_terminal::butler_pty_kill,
            pty_daemon::butler_pty_daemon_status,
            pty_daemon::butler_pty_daemon_ensure,
            pty_daemon::butler_pty_daemon_detach_all,
            execution_host::butler_execution_hosts_list,
            execution_host::butler_execution_host_ssh_upsert,
            execution_host::butler_execution_host_ssh_delete,
            execution_host::butler_execution_host_probe,
            dispatch_mailbox::butler_mailbox_register_dispatch,
            dispatch_mailbox::butler_mailbox_send,
            dispatch_mailbox::butler_mailbox_list,
            dispatch_mailbox::butler_mailbox_reply,
            session_survival::butler_sleeping_sessions_list,
            session_survival::butler_sleeping_sessions_upsert,
            session_survival::butler_sleeping_sessions_remove,
            butler_confirm_app_exit,
            external_bridge::butler_external_tools_detect,
            external_bridge::butler_open_in_external_tool,
            external_bridge::butler_workspace_external_pulse,
            agent_hooks::butler_agent_hook_server_info,
            agent_hooks::butler_agent_hook_resolve_permission,
            agent_hook_installer::butler_agent_hooks_status,
            agent_hook_installer::butler_agent_hooks_install,
            agent_hook_installer::butler_agent_hooks_uninstall,
            agent_hook_installer::butler_workspace_pretrust,
            agent_accounts::butler_agent_profiles_list,
            agent_accounts::butler_agent_profile_upsert,
            agent_accounts::butler_agent_profile_select,
            agent_accounts::butler_agent_profile_delete,
            agent_accounts::butler_agent_quota_probe,
            workspace_setup::butler_workspace_setup_inspect,
            workspace_setup::butler_workspace_setup_trust,
            workspace_setup::butler_workspace_setup_run,
            butler_memory_files::butler_memory_markdown_read,
            butler_memory_files::butler_memory_markdown_write,
            butler_memory_files::butler_memory_markdown_undo,
            bot_registry::butler_bot_list,
            bot_registry::butler_bot_create,
            bot_registry::butler_bot_update,
            bot_registry::butler_bot_delete,
            bot_registry::butler_bot_home_read,
            bot_registry::butler_bot_home_write,
            bot_registry::butler_bot_home_undo,
            bot_registry::butler_bot_package_export,
            bot_registry::butler_bot_package_import,
            bot_registry::butler_bot_secret_set,
            bot_registry::butler_bot_secret_list,
            bot_registry::butler_bot_secret_delete,
            bot_registry::butler_bot_decision_log_append,
            bot_registry::butler_bot_decision_log_list,
            bot_mcp::butler_bot_bridge_config,
            bot_daemon::butler_bot_daemon_status,
            bot_daemon::butler_bot_daemon_set_enabled,
            bot_daemon::butler_bot_veto_enqueue,
            bot_daemon::butler_bot_veto_list,
            bot_daemon::butler_bot_veto_cancel,
            bot_daemon::butler_bot_veto_approve_now,
            bot_daemon::butler_bot_veto_mark_outcome,
            bot_webhook::butler_bot_webhook_server_status,
            bot_webhook::butler_bot_webhook_server_configure,
            bot_webhook::butler_bot_webhook_list,
            bot_webhook::butler_bot_webhook_create,
            bot_webhook::butler_bot_webhook_set_enabled,
            bot_webhook::butler_bot_webhook_rotate_key,
            bot_webhook::butler_bot_webhook_delete,
            bot_webhook::butler_bot_webhook_probe,
            bot_webhook::butler_bot_webhook_deliveries_list,
            bot_webhook::butler_bot_webhook_delivery_replay,
            mcp::mcp_config_enable,
            mcp::mcp_config_status,
            mcp::mcp_config_disable,
            business_mcp::business_mcp_launch_config,
            business_mcp::business_mcp_sync_rocket_chat,
            business_mcp::business_mcp_clear_rocket_chat,
            business_mcp::business_mcp_sync_azure_devops,
            business_mcp::business_mcp_clear_azure_devops,
            agent_bot::agent_bot_config_set,
            agent_bot::agent_bot_config_status,
            agent_bot::agent_bot_config_delete,
            agent_bot::agent_bot_send,
            native_service::native_service_start,
            native_service::app_env_get,
            native_service::native_service_call,
            native_service::native_service_stop,
            lan::lan_service_start,
            lan::lan_service_stop,
            lan::lan_trust_replace,
            lan::lan_peers,
            lan::lan_probe_peer,
            lan::lan_send_chat,
            lan::lan_send_file,
            firewall::lan_firewall_check,
            firewall::lan_firewall_repair
        ])
        .manage(AllowedHttpOrigins(Mutex::new(HashSet::new())))
        .manage(native::host::NativeHost::default())
        .manage(proc::CodexRuntimeConfig::default())
        .manage(proc::CodexAppServerState::default())
        .manage(butler_db::NativeWorkRuntime::default())
        .manage(dsh::DshBridgeState::default())
        .manage(pi::PiAppServerState::default())
        .manage(acp::AcpSupervisorState::default())
        .manage(pty_terminal::PtyManagerState::default())
        .manage(agent_hooks::AgentHookServerState::default())
        .manage(bot_daemon::BotDaemonState::new())
        .manage(bot_webhook::BotWebhookServerState::default())
        .manage(mcp::McpConfigLock(Mutex::new(())))
        .manage(mcp_registry::McpRegistryLock(Mutex::new(())))
        .manage(business_mcp::BusinessMcpConfigLock(Mutex::new(())))
        .manage(agent_bot::AgentBotLock(Mutex::new(())))
        .manage(native_service::NativeServiceState::default())
        .manage(lan::LanKeychainLock::default())
        .manage(lan::LanRuntimeState::default())
        // HTTP 走 Rust 通道，绕开 webview CORS——连接任意 Rocket.Chat 服务器
        // 都不需要服务端开启 API_Enable_CORS
        .plugin(tauri_plugin_http::init())
        // GitHub Releases 更新通道；签名公钥和 endpoint 由 tauri.conf.json 固定。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 外部链接用系统默认浏览器打开（webview 里 target="_blank" 无效）
        .plugin(tauri_plugin_opener::init())
        // 下载文件：webview 忽略 blob URL 上的 download 属性，
        // 必须用原生「另存为」对话框 + 文件写入
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // 只持久化前端显式写入的脱敏诊断事件和原生 LAN 诊断；
        // 不接管 console，也不收集依赖日志。
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(
                    Target::new(TargetKind::LogDir {
                        file_name: Some("rocketx".into()),
                    })
                    .filter(|metadata| {
                        metadata.target().starts_with(WEBVIEW_TARGET)
                            || metadata.target() == LAN_LOG_TARGET
                    }),
                )
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(RotationStrategy::KeepOne)
                .build(),
        )
        // 系统通知：WebView2 里 Web Notification 常年被判 denied（issue #4）
        .plugin(tauri_plugin_notification::init())
        // Windows 全局指令中心快捷键；具体组合由 Web 设置页注册和切换。
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // 开机自启由系统登记，设置页只负责读取和切换，不自行修改注册表。
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .setup(move |app| {
            if show_main_on_launch {
                show_main(app.handle());
            } else {
                #[cfg(windows)]
                if let Some(window) = app.get_webview_window("main") {
                    set_webview_memory_usage(&window, WebviewMemoryUsage::Low);
                }
            }
            if let Err(error) = refresh_autostart_registration(app) {
                log::warn!("failed to refresh autostart registration: {error}");
            }
            // 管家待办池 SQLite
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| std::io::Error::other(format!("无法获取应用数据目录：{error}")))?;
            let db = butler_db::init_db(data_dir).map_err(std::io::Error::other)?;
            app.manage(db);
            if let Err(error) = agent_hooks::ensure_started(app.handle()) {
                log::warn!("failed to start loopback agent hook server: {error}");
            }
            if let Err(error) = bot_daemon::ensure_started(app.handle()) {
                log::warn!("failed to start bot wakeup daemon: {error}");
            }

            // 系统托盘：显示 / 退出（issue #3）；无托盘环境（如极简 X11 / Xvfb）降级为直接关闭退出，不阻断启动。
            match setup_system_tray(app) {
                Ok((show, quit)) => {
                    TRAY_AVAILABLE.store(true, Ordering::Relaxed);
                    app.manage(TrayMenuState {
                        show: Some(show),
                        quit: Some(quit),
                    });
                }
                Err(error) => {
                    TRAY_AVAILABLE.store(false, Ordering::Relaxed);
                    app.manage(TrayMenuState {
                        show: None,
                        quit: None,
                    });
                    log::warn!(
                        "failed to initialize system tray, continuing without tray: {error}"
                    );
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // 点关闭按钮 = 隐藏到托盘，不退出进程（issue #3）；无托盘时允许直接退出。
            WindowEvent::CloseRequested { api, .. } => {
                if TRAY_AVAILABLE.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    #[cfg(windows)]
                    set_window_webview_memory_usage(window, WebviewMemoryUsage::Low);
                } else if window.label() == "main" && try_defer_app_exit(window.app_handle()) {
                    api.prevent_close();
                }
            }
            WindowEvent::Resized(_) =>
            {
                #[cfg(windows)]
                if window.is_minimized().unwrap_or(false) {
                    set_window_webview_memory_usage(window, WebviewMemoryUsage::Low);
                }
            }
            WindowEvent::Focused(false) => {
                #[cfg(windows)]
                set_window_webview_memory_usage(window, WebviewMemoryUsage::Low);
            }
            WindowEvent::Focused(true) => {
                #[cfg(windows)]
                set_window_webview_memory_usage(window, WebviewMemoryUsage::Normal);
            }
            _ => {}
        })
        .build(context)
        .expect("error while building RocketX")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                pi::shutdown_all_pi_processes(app);
                acp::shutdown_all_acp_processes(app);
                pty_terminal::shutdown_all_pty_sessions(app);
                agent_hooks::shutdown_hook_server(app);
                bot_daemon::shutdown_bot_daemon(app);
                bot_webhook::shutdown_webhook_server(app);
                butler_db::shutdown_native_work_runtime(app);
                app.state::<native::host::NativeHost>().shutdown(app);
                // tao 0.35.3 在收到 Windows Restart Manager 的 WM_ENDSESSION 后只触发
                // LoopDestroyed / RunEvent::Exit 而不退出 GetMessageW 循环（tao#1157）。
                // 投递 WM_QUIT 让事件循环在 Tauri cleanup_before_exit 之后立刻结束，
                // 避免 MSI / Tauri 2.12+ NSIS 安装卸载时 RmShutdown 空等超时。
                #[cfg(windows)]
                {
                    #[link(name = "user32")]
                    extern "system" {
                        fn PostQuitMessage(n_exit_code: i32);
                    }
                    unsafe {
                        PostQuitMessage(0);
                    }
                }
            }
        });
}
