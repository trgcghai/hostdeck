use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

/// Printable separator: tmux escapes control characters (e.g. 0x1F) in format
/// output, so a printable sentinel is required to keep fields split reliably.
const FIELD_SEP: &str = "|~|";

const MISSING_MARKER: &str = "__HOSTDECK_TMUX_MISSING__";
const VERSION_MARKER: &str = "__HOSTDECK_TMUX_VERSION__";
const SESSIONS_MARKER: &str = "__HOSTDECK_TMUX_SESSIONS__";
const WINDOWS_MARKER: &str = "__HOSTDECK_TMUX_WINDOWS__";
const PANES_MARKER: &str = "__HOSTDECK_TMUX_PANES__";

/// One remote command gathers version, sessions, windows, and panes so a
/// refresh costs a single SSH exec round-trip.
const OVERVIEW_COMMAND: &str = concat!(
    "export PATH=\"$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin:$HOME/.local/bin:$HOME/bin\"\n",
    "if ! command -v tmux >/dev/null 2>&1; then\n",
    "  echo __HOSTDECK_TMUX_MISSING__\n",
    "  exit 0\n",
    "fi\n",
    "echo __HOSTDECK_TMUX_VERSION__\n",
    "tmux -V\n",
    "echo __HOSTDECK_TMUX_SESSIONS__\n",
    "tmux list-sessions -F '#{session_id}|~|#{session_name}|~|#{session_attached}|~|#{session_created}|~|#{session_activity}' 2>&1 || true\n",
    "echo __HOSTDECK_TMUX_WINDOWS__\n",
    "tmux list-windows -a -F '#{session_id}|~|#{window_id}|~|#{window_index}|~|#{window_name}|~|#{window_active}' 2>/dev/null || true\n",
    "echo __HOSTDECK_TMUX_PANES__\n",
    "tmux list-panes -a -F '#{window_id}|~|#{pane_id}|~|#{pane_index}|~|#{pane_title}|~|#{pane_current_command}|~|#{pane_active}|~|#{pane_width}|~|#{pane_height}|~|#{pane_pid}' 2>/dev/null || true\n",
);

const SEND_KEYS_MAX_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxPane {
    pub id: String,
    pub window_id: String,
    pub index: u32,
    pub title: String,
    pub current_command: String,
    pub active: bool,
    pub width: u32,
    pub height: u32,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxWindow {
    pub id: String,
    pub index: u32,
    pub name: String,
    pub active: bool,
    pub panes: Vec<TmuxPane>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxSession {
    pub id: String,
    pub name: String,
    pub attached: u32,
    pub created: i64,
    pub activity: i64,
    pub windows: Vec<TmuxWindow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxOverview {
    pub installed: bool,
    pub version: Option<String>,
    pub error: Option<String>,
    pub sessions: Vec<TmuxSession>,
}

pub async fn overview(pool: &SshPool, server_id: &str) -> AppResult<TmuxOverview> {
    let out = pool.exec_command(server_id, OVERVIEW_COMMAND, 15).await?;
    if !out.stdout.contains(MISSING_MARKER) && !out.stdout.contains(VERSION_MARKER) {
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(AppError::Ssh(format!(
            "Failed to query tmux (exit {}): {detail}",
            out.exit_code
        )));
    }
    Ok(parse_overview(&out.stdout))
}

pub fn parse_overview(raw: &str) -> TmuxOverview {
    let mut missing = false;
    let mut version: Option<String> = None;
    let mut sessions_raw = String::new();
    let mut windows_raw = String::new();
    let mut panes_raw = String::new();

    #[derive(Clone, Copy)]
    enum Section {
        None,
        Version,
        Sessions,
        Windows,
        Panes,
    }

    let mut section = Section::None;
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        match line.trim() {
            MISSING_MARKER => {
                missing = true;
                section = Section::None;
            }
            VERSION_MARKER => section = Section::Version,
            SESSIONS_MARKER => section = Section::Sessions,
            WINDOWS_MARKER => section = Section::Windows,
            PANES_MARKER => section = Section::Panes,
            _ => match section {
                Section::Version => {
                    if version.is_none() && !line.trim().is_empty() {
                        version = Some(line.trim().to_string());
                    }
                }
                Section::Sessions => {
                    sessions_raw.push_str(line);
                    sessions_raw.push('\n');
                }
                Section::Windows => {
                    windows_raw.push_str(line);
                    windows_raw.push('\n');
                }
                Section::Panes => {
                    panes_raw.push_str(line);
                    panes_raw.push('\n');
                }
                Section::None => {}
            },
        }
    }

    if missing || version.is_none() {
        return TmuxOverview {
            installed: false,
            version: None,
            error: None,
            sessions: Vec::new(),
        };
    }

    let error = collect_tmux_error(&sessions_raw);
    let mut sessions = parse_sessions(&sessions_raw);

    let mut windows_by_session: HashMap<String, Vec<TmuxWindow>> = HashMap::new();
    for (session_id, window) in parse_windows(&windows_raw) {
        windows_by_session
            .entry(session_id)
            .or_default()
            .push(window);
    }

    let mut panes_by_window: HashMap<String, Vec<TmuxPane>> = HashMap::new();
    for (window_id, pane) in parse_panes(&panes_raw) {
        panes_by_window.entry(window_id).or_default().push(pane);
    }

    for session in &mut sessions {
        let mut windows = windows_by_session.remove(&session.id).unwrap_or_default();
        for window in &mut windows {
            window.panes = panes_by_window.remove(&window.id).unwrap_or_default();
        }
        session.windows = windows;
    }

    TmuxOverview {
        installed: true,
        version,
        error,
        sessions,
    }
}

/// tmux `list-sessions` reports a missing server on stderr, which is a normal
/// empty state. Any other diagnostics are surfaced so an empty session list is
/// not mistaken for "no sessions".
fn collect_tmux_error(raw: &str) -> Option<String> {
    let mut messages: Vec<String> = Vec::new();
    for line in raw.lines() {
        if line.split(FIELD_SEP).count() == 5 {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let benign = lower.contains("no server running")
            || lower.contains("no sessions")
            || lower.contains("failed to connect to server")
            || (lower.contains("error connecting to")
                && (lower.contains("no such file or directory")
                    || lower.contains("connection refused")));
        if !benign {
            messages.push(trimmed.to_string());
        }
    }
    if messages.is_empty() {
        None
    } else {
        Some(messages.join("\n"))
    }
}

fn parse_sessions(raw: &str) -> Vec<TmuxSession> {
    raw.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split(FIELD_SEP).collect();
            if parts.len() != 5 {
                return None;
            }
            let id = parts[0].trim();
            if id.is_empty() {
                return None;
            }
            Some(TmuxSession {
                id: id.to_string(),
                name: parts[1].to_string(),
                attached: parse_u32(parts[2]),
                created: parse_i64(parts[3]),
                activity: parse_i64(parts[4]),
                windows: Vec::new(),
            })
        })
        .collect()
}

fn parse_windows(raw: &str) -> Vec<(String, TmuxWindow)> {
    raw.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split(FIELD_SEP).collect();
            if parts.len() != 5 {
                return None;
            }
            let session_id = parts[0].trim();
            let id = parts[1].trim();
            if session_id.is_empty() || id.is_empty() {
                return None;
            }
            Some((
                session_id.to_string(),
                TmuxWindow {
                    id: id.to_string(),
                    index: parse_u32(parts[2]),
                    name: parts[3].to_string(),
                    active: parts[4].trim() == "1",
                    panes: Vec::new(),
                },
            ))
        })
        .collect()
}

fn parse_panes(raw: &str) -> Vec<(String, TmuxPane)> {
    raw.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split(FIELD_SEP).collect();
            if parts.len() != 9 {
                return None;
            }
            let window_id = parts[0].trim();
            let id = parts[1].trim();
            if window_id.is_empty() || id.is_empty() {
                return None;
            }
            Some((
                window_id.to_string(),
                TmuxPane {
                    id: id.to_string(),
                    window_id: window_id.to_string(),
                    index: parse_u32(parts[2]),
                    title: parts[3].to_string(),
                    current_command: parts[4].to_string(),
                    active: parts[5].trim() == "1",
                    width: parse_u32(parts[6]),
                    height: parse_u32(parts[7]),
                    pid: parse_u32(parts[8]),
                },
            ))
        })
        .collect()
}

fn parse_u32(value: &str) -> u32 {
    value.trim().parse().unwrap_or(0)
}

fn parse_i64(value: &str) -> i64 {
    value.trim().parse().unwrap_or(0)
}

pub async fn create_session(
    pool: &SshPool,
    server_id: &str,
    name: &str,
    start_dir: Option<&str>,
) -> AppResult<String> {
    let safe_name = validate_session_name(name)?;
    let mut cmd = format!("tmux new-session -d -s {}", shell_quote(safe_name));
    if let Some(dir) = start_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_dir = validate_safe_path(dir)?;
        cmd.push_str(&format!(" -c {}", shell_quote(safe_dir)));
    }
    run_action(pool, server_id, &cmd, "tmux new-session").await?;
    Ok(format!("Created tmux session '{safe_name}'."))
}

pub async fn rename_session(
    pool: &SshPool,
    server_id: &str,
    session_id: &str,
    new_name: &str,
) -> AppResult<String> {
    let target = validate_session_id(session_id)?;
    let safe_name = validate_session_name(new_name)?;
    let cmd = format!(
        "tmux rename-session -t {} {}",
        shell_quote(target),
        shell_quote(safe_name)
    );
    run_action(pool, server_id, &cmd, "tmux rename-session").await?;
    Ok(format!("Renamed tmux session to '{safe_name}'."))
}

pub async fn kill_session(pool: &SshPool, server_id: &str, session_id: &str) -> AppResult<String> {
    let target = validate_session_id(session_id)?;
    let cmd = format!("tmux kill-session -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux kill-session").await?;
    Ok(format!("Killed tmux session {target}."))
}

pub async fn capture_pane(
    pool: &SshPool,
    server_id: &str,
    pane_id: &str,
    lines: u32,
) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    let count = lines.clamp(20, 2000);
    let cmd = format!(
        "tmux capture-pane -p -e -t {} -S -{}",
        shell_quote(target),
        count
    );
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "tmux capture-pane failed (exit {}): {}",
            out.exit_code,
            action_error_detail(&out)
        )));
    }
    Ok(out.stdout)
}

pub async fn send_keys(
    pool: &SshPool,
    server_id: &str,
    pane_id: &str,
    text: &str,
    enter: bool,
) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    if text.contains('\0') {
        return Err(AppError::InvalidInput(
            "Input cannot contain NUL bytes.".into(),
        ));
    }
    if text.len() > SEND_KEYS_MAX_BYTES {
        return Err(AppError::InvalidInput(
            "Input is too long (max 16 KB).".into(),
        ));
    }
    if text.is_empty() && !enter {
        return Err(AppError::InvalidInput("Nothing to send.".into()));
    }

    let quoted_target = shell_quote(target);
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let body = normalized.strip_suffix('\n').unwrap_or(&normalized);
    if body.is_empty() {
        if enter {
            let cmd = format!("tmux send-keys -t {} Enter", quoted_target);
            run_action(pool, server_id, &cmd, "tmux send-keys").await?;
        }
        return Ok(format!("Sent input to {target}."));
    }

    let lines: Vec<&str> = body.split('\n').collect();
    let last_index = lines.len().saturating_sub(1);
    for (index, line) in lines.into_iter().enumerate() {
        if !line.is_empty() {
            let cmd = format!(
                "tmux send-keys -t {} -l -- {}",
                quoted_target,
                shell_quote(line)
            );
            run_action(pool, server_id, &cmd, "tmux send-keys").await?;
        }
        if index < last_index || enter {
            let cmd = format!("tmux send-keys -t {} Enter", quoted_target);
            run_action(pool, server_id, &cmd, "tmux send-keys").await?;
        }
    }
    Ok(format!("Sent input to {target}."))
}

pub async fn new_window(
    pool: &SshPool,
    server_id: &str,
    session_id: &str,
    name: Option<&str>,
    start_dir: Option<&str>,
) -> AppResult<String> {
    let target = validate_session_id(session_id)?;
    let mut cmd = format!("tmux new-window -t {}", shell_quote(target));
    let safe_name = match name.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => Some(validate_window_name(value)?),
        None => None,
    };
    if let Some(window_name) = safe_name {
        cmd.push_str(&format!(" -n {}", shell_quote(window_name)));
    }
    if let Some(dir) = start_dir.map(str::trim).filter(|value| !value.is_empty()) {
        let safe_dir = validate_safe_path(dir)?;
        cmd.push_str(&format!(" -c {}", shell_quote(safe_dir)));
    }
    run_action(pool, server_id, &cmd, "tmux new-window").await?;
    Ok(match safe_name {
        Some(window_name) => format!("Created tmux window '{window_name}'."),
        None => "Created tmux window.".to_string(),
    })
}

pub async fn rename_window(
    pool: &SshPool,
    server_id: &str,
    window_id: &str,
    name: &str,
) -> AppResult<String> {
    let target = validate_window_id(window_id)?;
    let safe_name = validate_window_name(name)?;
    let cmd = format!(
        "tmux rename-window -t {} {}",
        shell_quote(target),
        shell_quote(safe_name)
    );
    run_action(pool, server_id, &cmd, "tmux rename-window").await?;
    Ok(format!("Renamed tmux window to '{safe_name}'."))
}

pub async fn kill_window(pool: &SshPool, server_id: &str, window_id: &str) -> AppResult<String> {
    let target = validate_window_id(window_id)?;
    let cmd = format!("tmux kill-window -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux kill-window").await?;
    Ok(format!("Killed tmux window {target}."))
}

pub async fn split_pane(
    pool: &SshPool,
    server_id: &str,
    pane_id: &str,
    direction: &str,
) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    let flag = match direction {
        "horizontal" => "-h",
        "vertical" => "-v",
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported split direction: {other}"
            )))
        }
    };
    let cmd = format!("tmux split-window {flag} -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux split-window").await?;
    Ok(format!("Split tmux pane {target}."))
}

pub async fn kill_pane(pool: &SshPool, server_id: &str, pane_id: &str) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    let cmd = format!("tmux kill-pane -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux kill-pane").await?;
    Ok(format!("Killed tmux pane {target}."))
}

pub async fn select_window(pool: &SshPool, server_id: &str, window_id: &str) -> AppResult<String> {
    let target = validate_window_id(window_id)?;
    let cmd = format!("tmux select-window -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux select-window").await?;
    Ok(format!("Selected tmux window {target}."))
}

pub async fn select_pane(pool: &SshPool, server_id: &str, pane_id: &str) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    let cmd = format!("tmux select-pane -t {}", shell_quote(target));
    run_action(pool, server_id, &cmd, "tmux select-pane").await?;
    Ok(format!("Selected tmux pane {target}."))
}

pub async fn send_key(
    pool: &SshPool,
    server_id: &str,
    pane_id: &str,
    key: &str,
) -> AppResult<String> {
    let target = validate_pane_id(pane_id)?;
    let tmux_key = tmux_key_name(key)?;
    let cmd = format!("tmux send-keys -t {} {}", shell_quote(target), tmux_key);
    run_action(pool, server_id, &cmd, "tmux send-keys").await?;
    Ok(format!("Sent {tmux_key} to {target}."))
}

fn tmux_key_name(key: &str) -> AppResult<&'static str> {
    match key {
        "escape" => Ok("Escape"),
        "enter" => Ok("Enter"),
        "tab" => Ok("Tab"),
        "backspace" => Ok("BSpace"),
        "ctrl_c" => Ok("C-c"),
        "ctrl_d" => Ok("C-d"),
        "up" => Ok("Up"),
        "down" => Ok("Down"),
        "left" => Ok("Left"),
        "right" => Ok("Right"),
        other => Err(AppError::InvalidInput(format!(
            "Unsupported tmux key: {other}"
        ))),
    }
}

/// Builds the shell command used by an interactive terminal tab to attach to a
/// session. Session IDs are validated and quoted so they cannot be interpreted
/// by the remote shell.
pub fn attach_command(session_id: &str) -> AppResult<String> {
    let target = validate_session_id(session_id)?;
    Ok(format!("tmux attach-session -t {}", shell_quote(target)))
}

async fn run_action(
    pool: &SshPool,
    server_id: &str,
    command: &str,
    label: &str,
) -> AppResult<String> {
    let out = pool.exec_command(server_id, command, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "{label} failed (exit {}): {}",
            out.exit_code,
            action_error_detail(&out)
        )));
    }
    Ok(out.stdout)
}

fn action_error_detail(out: &crate::models::ExecCommandOutput) -> String {
    let stderr = out.stderr.trim();
    if !stderr.is_empty() {
        stderr.to_string()
    } else {
        out.stdout.trim().to_string()
    }
}

fn validate_prefixed_id<'a>(value: &'a str, prefix: char, label: &str) -> AppResult<&'a str> {
    let trimmed = value.trim();
    let Some(rest) = trimmed.strip_prefix(prefix) else {
        return Err(AppError::InvalidInput(format!(
            "Invalid tmux {label} ID: {value}"
        )));
    };
    if rest.is_empty() || rest.len() > 12 || !rest.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(AppError::InvalidInput(format!(
            "Invalid tmux {label} ID: {value}"
        )));
    }
    Ok(trimmed)
}

pub fn validate_session_id(value: &str) -> AppResult<&str> {
    validate_prefixed_id(value, '$', "session")
}

pub fn validate_window_id(value: &str) -> AppResult<&str> {
    validate_prefixed_id(value, '@', "window")
}

pub fn validate_pane_id(value: &str) -> AppResult<&str> {
    validate_prefixed_id(value, '%', "pane")
}

pub fn validate_window_name(name: &str) -> AppResult<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 64 || trimmed.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "Tmux window name must be 1-64 printable characters.".into(),
        ));
    }
    Ok(trimmed)
}

pub fn validate_session_name(name: &str) -> AppResult<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(AppError::InvalidInput(
            "Tmux session name must be 1-64 characters.".into(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::InvalidInput(
            "Tmux session name may only contain letters, numbers, '-' and '_'.".into(),
        ));
    }
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEP: &str = "|~|";

    fn overview_raw() -> String {
        format!(
            "{VERSION_MARKER}\ntmux 3.4\n{SESSIONS_MARKER}\n\
$0{SEP}web-app{SEP}1{SEP}1700000000{SEP}1700000100\n\
$1{SEP}ops{SEP}0{SEP}1700000200{SEP}1700000300\n\
{WINDOWS_MARKER}\n\
$0{SEP}@0{SEP}0{SEP}dev server{SEP}1\n\
$0{SEP}@1{SEP}1{SEP}logs{SEP}0\n\
$1{SEP}@2{SEP}0{SEP}shell{SEP}1\n\
{PANES_MARKER}\n\
@0{SEP}%0{SEP}0{SEP}web-app-dev{SEP}node{SEP}1{SEP}120{SEP}36{SEP}1690\n\
@0{SEP}%1{SEP}1{SEP}package{SEP}npm{SEP}0{SEP}60{SEP}36{SEP}1701\n\
@1{SEP}%2{SEP}0{SEP}logs{SEP}tail{SEP}1{SEP}120{SEP}36{SEP}1720\n\
@2{SEP}%3{SEP}0{SEP}ops-shell{SEP}bash{SEP}1{SEP}110{SEP}38{SEP}1730\n"
        )
    }

    #[test]
    fn parses_sessions_windows_and_panes() {
        let ov = parse_overview(&overview_raw());
        assert!(ov.installed);
        assert_eq!(ov.version.as_deref(), Some("tmux 3.4"));
        assert!(ov.error.is_none());
        assert_eq!(ov.sessions.len(), 2);

        let web = &ov.sessions[0];
        assert_eq!(web.id, "$0");
        assert_eq!(web.name, "web-app");
        assert_eq!(web.attached, 1);
        assert_eq!(web.created, 1_700_000_000);
        assert_eq!(web.windows.len(), 2);

        let dev = &web.windows[0];
        assert_eq!(dev.id, "@0");
        assert_eq!(dev.name, "dev server");
        assert!(dev.active);
        assert_eq!(dev.panes.len(), 2);
        assert_eq!(dev.panes[0].id, "%0");
        assert_eq!(dev.panes[0].current_command, "node");
        assert!(dev.panes[0].active);
        assert_eq!(dev.panes[0].width, 120);
        assert_eq!(dev.panes[0].height, 36);
        assert_eq!(dev.panes[0].pid, 1690);
        assert!(!dev.panes[1].active);

        let ops = &ov.sessions[1];
        assert_eq!(ops.windows.len(), 1);
        assert_eq!(ops.windows[0].panes[0].id, "%3");
    }

    #[test]
    fn handles_missing_tmux_and_ignores_malformed_lines() {
        let missing = parse_overview(&format!("{MISSING_MARKER}\n"));
        assert!(!missing.installed);
        assert!(missing.version.is_none());
        assert!(missing.sessions.is_empty());

        let raw = format!(
            "{VERSION_MARKER}\ntmux 3.4\n{SESSIONS_MARKER}\n\
bad line without separators\n\
$0{SEP}demo{SEP}not-a-number{SEP}10{SEP}20\n\
{WINDOWS_MARKER}\n\
$missing{SEP}@9{SEP}0{SEP}orphan{SEP}1\n\
{PANES_MARKER}\n\
@missing{SEP}%9{SEP}0{SEP}orphan{SEP}sh{SEP}1{SEP}80{SEP}24{SEP}1\n"
        );
        let ov = parse_overview(&raw);
        assert!(ov.installed);
        assert_eq!(ov.sessions.len(), 1);
        assert_eq!(ov.sessions[0].attached, 0);
        assert!(ov.sessions[0].windows.is_empty());
    }

    #[test]
    fn reports_real_tmux_errors_but_hides_normal_empty_state() {
        let empty = format!(
            "{VERSION_MARKER}\ntmux 3.4\n{SESSIONS_MARKER}\n\
no server running on /tmp/tmux-0/default\n\
{WINDOWS_MARKER}\n{PANES_MARKER}\n"
        );
        let ov = parse_overview(&empty);
        assert!(ov.installed);
        assert!(ov.error.is_none());
        assert!(ov.sessions.is_empty());

        let failed = format!(
            "{VERSION_MARKER}\ntmux 3.4\n{SESSIONS_MARKER}\n\
error connecting to /tmp/tmux-0/default (Permission denied)\n\
{WINDOWS_MARKER}\n{PANES_MARKER}\n"
        );
        let ov = parse_overview(&failed);
        assert!(ov.installed);
        assert!(ov.error.as_deref().unwrap().contains("Permission denied"));
        assert!(ov.sessions.is_empty());
    }

    #[test]
    fn validates_session_and_pane_ids() {
        assert_eq!(validate_session_id(" $12 ").unwrap(), "$12");
        assert!(validate_session_id("web").is_err());
        assert!(validate_session_id("$0; rm -rf /").is_err());
        assert!(validate_session_id("$").is_err());
        assert_eq!(validate_pane_id("%3").unwrap(), "%3");
        assert!(validate_pane_id("@0").is_err());
        assert!(validate_pane_id("%1\nrm").is_err());
    }

    #[test]
    fn validates_session_names() {
        assert_eq!(validate_session_name(" web_app-1 ").unwrap(), "web_app-1");
        assert!(validate_session_name("").is_err());
        assert!(validate_session_name("name with space").is_err());
        assert!(validate_session_name("name;rm").is_err());
        assert!(validate_session_name("name.1").is_err());
        assert!(validate_session_name(&"a".repeat(65)).is_err());
    }

    #[test]
    fn builds_quoted_attach_command() {
        assert_eq!(attach_command("$4").unwrap(), "tmux attach-session -t '$4'");
        assert!(attach_command("$4; cat /etc/passwd").is_err());
    }

    #[test]
    fn validates_window_ids_and_names() {
        assert_eq!(validate_window_id("@12").unwrap(), "@12");
        assert!(validate_window_id("$0").is_err());
        assert!(validate_window_id("@1\nkill").is_err());
        assert_eq!(validate_window_name(" logs ").unwrap(), "logs");
        assert_eq!(validate_window_name("dev server").unwrap(), "dev server");
        assert!(validate_window_name("").is_err());
        assert!(validate_window_name("bad\nname").is_err());
        assert!(validate_window_name(&"w".repeat(65)).is_err());
    }

    #[test]
    fn whitelists_special_keys() {
        assert_eq!(tmux_key_name("ctrl_c").unwrap(), "C-c");
        assert_eq!(tmux_key_name("escape").unwrap(), "Escape");
        assert_eq!(tmux_key_name("up").unwrap(), "Up");
        assert!(tmux_key_name("F12; rm -rf /").is_err());
    }
}
