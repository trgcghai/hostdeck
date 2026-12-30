use std::collections::{BTreeMap, BTreeSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::ssh::pool::SshPool;
use crate::ssh::sftp;
use crate::vault::sha256_hex;

pub const SCAN_ROOTS: [&str; 6] = ["/var/www", "/opt", "/srv", "/root", "/home", "/app"];
pub const ROOTS_MARKER: &str = "__HOSTDECK_ENV_ROOTS__";
pub const PATHS_MARKER: &str = "__HOSTDECK_ENV_PATHS__";
pub const PRUNE_DIRS: [&str; 13] = [
    ".git",
    "node_modules",
    "vendor",
    "venv",
    ".venv",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "target",
    "__pycache__",
    ".cache",
    "coverage",
];
pub const PROJECT_MARKERS: [&str; 12] = [
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "composer.json",
    "go.mod",
    "Cargo.toml",
    "docker-compose.yml",
    "compose.yaml",
    "compose.yml",
    "Dockerfile",
    "manage.py",
    "artisan",
];

const SCAN_TIMEOUT_SECS: u64 = 25;
const MAX_ENV_PATH_LEN: usize = 1024;

/// One constant shell script discovers `.env*` files and project markers using
/// NUL-separated records so paths containing spaces or special characters stay intact.
pub const SCAN_COMMAND: &str = concat!(
    "ROOTS=\"\"\n",
    "printf '__HOSTDECK_ENV_ROOTS__\\000'\n",
    "for r in /var/www /opt /srv /root /home /app; do if [ -d \"$r\" ]; then ROOTS=\"$ROOTS $r\"; printf '%s\\000' \"$r\"; fi; done\n",
    "printf '__HOSTDECK_ENV_PATHS__\\000'\n",
    "if [ -n \"$ROOTS\" ]; then find $ROOTS -maxdepth 5 \\( -type d \\( -name .git -o -name node_modules -o -name vendor -o -name venv -o -name .venv -o -name dist -o -name build -o -name .next -o -name .nuxt -o -name target -o -name __pycache__ -o -name .cache -o -name coverage \\) -prune \\) -o -type f \\( -name '.env*' -o -name package.json -o -name pyproject.toml -o -name requirements.txt -o -name composer.json -o -name go.mod -o -name Cargo.toml -o -name docker-compose.yml -o -name compose.yaml -o -name compose.yml -o -name Dockerfile -o -name manage.py -o -name artisan \\) -print0 2>/dev/null || true; fi\n",
);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvScanResult {
    pub projects: Vec<EnvProject>,
    pub scanned_at: i64,
    pub roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvProject {
    pub name: String,
    pub path: String,
    pub types: Vec<String>,
    pub env_files: Vec<EnvFileInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvFileInfo {
    pub name: String,
    pub path: String,
    pub is_example: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvFileContent {
    pub path: String,
    pub content: String,
    pub entries: Vec<EnvEntry>,
    pub issues: Vec<EnvIssue>,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvEntry {
    pub line: u32,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvIssue {
    pub line: u32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvSearchMatch {
    pub project_name: String,
    pub project_path: String,
    pub env_file: String,
    pub key: String,
    pub line: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvSearchResult {
    pub matches: Vec<EnvSearchMatch>,
    pub truncated: bool,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn parent_dir(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) => "/",
        Some(idx) => &path[..idx],
        None => "",
    }
}

fn marker_types_for(name: &str) -> &'static [&'static str] {
    match name {
        "package.json" => &["node"],
        "pyproject.toml" | "requirements.txt" | "manage.py" => &["python"],
        "composer.json" | "artisan" => &["php"],
        "go.mod" => &["go"],
        "Cargo.toml" => &["rust"],
        "docker-compose.yml" | "compose.yaml" | "compose.yml" | "Dockerfile" => &["docker"],
        _ => &[],
    }
}

fn is_example_env_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("example") || lower.contains("sample") || lower.contains("template")
}

/// Splits NUL-separated scanner output into scanned roots and candidate file paths.
pub fn parse_scan_output(raw: &str) -> (Vec<String>, Vec<String>) {
    let mut roots = Vec::new();
    let mut paths = Vec::new();
    let mut section = 0u8;
    for token in raw.split('\0') {
        if token.is_empty() {
            continue;
        }
        match token {
            ROOTS_MARKER => {
                section = 1;
                continue;
            }
            PATHS_MARKER => {
                section = 2;
                continue;
            }
            _ => {}
        }
        match section {
            1 => roots.push(token.to_string()),
            2 => paths.push(token.to_string()),
            _ => {}
        }
    }
    (roots, paths)
}

/// Groups discovered `.env*` paths under their nearest project root and detects project types.
pub fn build_scan_result(roots: Vec<String>, files: &[String], scanned_at: i64) -> EnvScanResult {
    let marker_set: BTreeSet<&str> = PROJECT_MARKERS.into_iter().collect();
    let mut marker_types: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut env_paths: Vec<String> = Vec::new();

    for path in files {
        if !path.starts_with('/') {
            continue;
        }
        let name = basename(path);
        if name.starts_with(".env") {
            env_paths.push(path.clone());
        } else if marker_set.contains(name) {
            let dir = parent_dir(path).to_string();
            if dir.is_empty() {
                continue;
            }
            let entry = marker_types.entry(dir).or_default();
            for t in marker_types_for(name) {
                entry.insert((*t).to_string());
            }
        }
    }

    let mut projects: BTreeMap<String, BTreeMap<String, EnvFileInfo>> = BTreeMap::new();

    for path in env_paths {
        let mut cur = parent_dir(&path).to_string();
        let mut root = None;
        loop {
            if cur.is_empty() {
                break;
            }
            if marker_types.contains_key(&cur) {
                root = Some(cur.clone());
                break;
            }
            if cur == "/" {
                break;
            }
            cur = parent_dir(&cur).to_string();
        }
        let root_dir = root.unwrap_or_else(|| parent_dir(&path).to_string());
        if root_dir.is_empty() {
            continue;
        }
        let name = basename(&path).to_string();
        projects.entry(root_dir).or_default().insert(
            path.clone(),
            EnvFileInfo {
                is_example: is_example_env_file(&name),
                name,
                path,
            },
        );
    }

    let mut out_projects: Vec<EnvProject> = projects
        .into_iter()
        .map(|(root_dir, env_map)| {
            let name = {
                let b = basename(&root_dir);
                if b.is_empty() {
                    "/".to_string()
                } else {
                    b.to_string()
                }
            };
            let types = marker_types
                .get(&root_dir)
                .map(|set| set.iter().cloned().collect::<Vec<_>>())
                .unwrap_or_default();
            let mut env_files: Vec<EnvFileInfo> = env_map.into_values().collect();
            env_files.sort_by(|a, b| {
                let a_primary = a.name != ".env";
                let b_primary = b.name != ".env";
                a_primary
                    .cmp(&b_primary)
                    .then_with(|| {
                        a.name
                            .to_ascii_lowercase()
                            .cmp(&b.name.to_ascii_lowercase())
                    })
                    .then_with(|| a.name.cmp(&b.name))
            });
            EnvProject {
                name,
                path: root_dir,
                types,
                env_files,
            }
        })
        .collect();

    out_projects.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.path.cmp(&b.path))
    });

    EnvScanResult {
        projects: out_projects,
        scanned_at,
        roots,
    }
}

/// Runs a single SSH exec to discover projects and their `.env*` files.
pub async fn scan_projects(pool: &SshPool, server_id: &str) -> AppResult<EnvScanResult> {
    let out = pool
        .exec_command(server_id, SCAN_COMMAND, SCAN_TIMEOUT_SECS)
        .await?;
    if !out.stdout.contains(ROOTS_MARKER) || !out.stdout.contains(PATHS_MARKER) {
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(AppError::Ssh(format!(
            "Failed to scan projects for .env files (exit {}): {detail}",
            out.exit_code
        )));
    }
    let (roots, files) = parse_scan_output(&out.stdout);
    Ok(build_scan_result(roots, &files, now_unix()))
}

/// Validates that a path is a safe absolute `.env*` file path.
pub fn validate_env_path(path: &str) -> AppResult<&str> {
    if path.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput(
            "Env file path must not contain control characters.".into(),
        ));
    }
    let trimmed = path.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err(AppError::InvalidInput(
            "Env file path must be an absolute path starting with '/'.".into(),
        ));
    }
    if trimmed.len() > MAX_ENV_PATH_LEN {
        return Err(AppError::InvalidInput(format!(
            "Env file path is too long (max {MAX_ENV_PATH_LEN} characters)."
        )));
    }
    if trimmed
        .split('/')
        .any(|segment| segment == ".." || segment == ".")
    {
        return Err(AppError::InvalidInput(
            "Path traversal segments are not allowed in env file paths.".into(),
        ));
    }
    let name = basename(trimmed);
    if !name.starts_with(".env") {
        return Err(AppError::InvalidInput(
            "Only .env* files can be accessed by the Env Manager.".into(),
        ));
    }
    Ok(trimmed)
}

fn is_valid_env_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn strip_export_prefix(line: &str) -> &str {
    if let Some(rest) = line.strip_prefix("export") {
        if rest.starts_with(' ') || rest.starts_with('\t') {
            return rest.trim_start();
        }
    }
    line
}

fn parse_double_quoted(input: &str) -> Result<String, ()> {
    let mut out = String::new();
    let mut chars = input[1..].chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => return Err(()),
            },
            '"' => return Ok(out),
            other => out.push(other),
        }
    }
    Err(())
}

fn strip_unquoted_comment(raw_value: &str) -> String {
    let mut cut_at = None;
    let mut prev_was_space = false;
    for (idx, ch) in raw_value.char_indices() {
        if ch == '#' && prev_was_space {
            cut_at = Some(idx);
            break;
        }
        prev_was_space = ch.is_whitespace();
    }
    let value = match cut_at {
        Some(idx) => &raw_value[..idx],
        None => raw_value,
    };
    value.trim().to_string()
}

fn parse_env_value(raw_value: &str) -> Result<String, ()> {
    let trimmed_start = raw_value.trim_start();
    if let Some(rest) = trimmed_start.strip_prefix('"') {
        return parse_double_quoted(&format!("\"{rest}"));
    }
    if let Some(rest) = trimmed_start.strip_prefix('\'') {
        return match rest.find('\'') {
            Some(end) => Ok(rest[..end].to_string()),
            None => Err(()),
        };
    }
    Ok(strip_unquoted_comment(raw_value))
}

/// Parses dotenv text into entries and non-fatal issues with 1-based line numbers.
pub fn parse_env_content(raw: &str) -> (Vec<EnvEntry>, Vec<EnvIssue>) {
    let mut entries = Vec::new();
    let mut issues = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();

    for (idx, raw_line) in raw.split('\n').enumerate() {
        let line_no = (idx + 1) as u32;
        let line = raw_line.trim_end_matches('\r');
        let trimmed_start = line.trim_start();
        if trimmed_start.is_empty() || trimmed_start.starts_with('#') {
            continue;
        }
        let body = strip_export_prefix(trimmed_start);
        let Some(eq_idx) = body.find('=') else {
            issues.push(EnvIssue {
                line: line_no,
                message: "Invalid line: expected KEY=VALUE".into(),
            });
            continue;
        };
        let key = body[..eq_idx].trim();
        if key.is_empty() || !is_valid_env_key(key) {
            issues.push(EnvIssue {
                line: line_no,
                message: if key.is_empty() {
                    "Invalid key: key is empty".into()
                } else {
                    format!("Invalid key: {key}")
                },
            });
            continue;
        }
        let value = match parse_env_value(&body[eq_idx + 1..]) {
            Ok(v) => v,
            Err(()) => {
                issues.push(EnvIssue {
                    line: line_no,
                    message: "Unterminated quoted value".into(),
                });
                continue;
            }
        };
        if !seen.insert(key.to_string()) {
            issues.push(EnvIssue {
                line: line_no,
                message: format!("Duplicate key: {key}"),
            });
        }
        entries.push(EnvEntry {
            line: line_no,
            key: key.to_string(),
            value,
        });
    }

    (entries, issues)
}

fn build_env_file_content(path: &str, content: String) -> EnvFileContent {
    let hash = sha256_hex(&content);
    let (entries, issues) = parse_env_content(&content);
    EnvFileContent {
        path: path.to_string(),
        content,
        entries,
        issues,
        hash,
    }
}

/// Reads and parses a remote `.env*` file.
pub async fn read_env_file(
    pool: &SshPool,
    server_id: &str,
    path: &str,
) -> AppResult<EnvFileContent> {
    let safe_path = validate_env_path(path)?;
    let content = sftp::read_text_file(pool, server_id, safe_path).await?;
    Ok(build_env_file_content(safe_path, content))
}

/// Saves a remote `.env*` file after checking the expected content hash.
/// Creates a Time Machine backup and enforces the configured Files access mode.
pub async fn save_env_file(
    pool: &SshPool,
    db: &Database,
    server_id: &str,
    path: &str,
    content: &str,
    expected_hash: &str,
) -> AppResult<(EnvFileContent, Option<String>)> {
    let safe_path = validate_env_path(path)?;
    db.require_file_editing()?;
    let current = sftp::read_text_file(pool, server_id, safe_path).await?;
    let current_hash = sha256_hex(&current);
    if !expected_hash.trim().eq_ignore_ascii_case(&current_hash) {
        return Err(AppError::InvalidInput(
            "File changed on the server since it was last loaded. Reload the file before saving."
                .into(),
        ));
    }
    let write_result = sftp::write_text_file_with_backup(
        pool,
        db,
        server_id,
        safe_path,
        content,
        "Env manager edit",
    )
    .await?;
    let saved = build_env_file_content(safe_path, content.to_string());
    Ok((saved, write_result.backup_id))
}

/// Creates a new remote `.env*` file. Fails if it already exists.
pub async fn create_env_file(
    pool: &SshPool,
    db: &Database,
    server_id: &str,
    path: &str,
    content: &str,
) -> AppResult<EnvFileContent> {
    let safe_path = validate_env_path(path)?;
    db.require_file_editing()?;
    if sftp::path_exists(pool, server_id, safe_path).await? {
        return Err(AppError::InvalidInput(format!(
            "Env file already exists: {safe_path}"
        )));
    }
    sftp::write_text_file_with_backup(
        pool,
        db,
        server_id,
        safe_path,
        content,
        "Env manager create",
    )
    .await?;
    Ok(build_env_file_content(safe_path, content.to_string()))
}

/// Renames a remote `.env*` file, refusing to overwrite an existing target.
pub async fn rename_env_file(
    pool: &SshPool,
    db: &Database,
    server_id: &str,
    old_path: &str,
    new_path: &str,
) -> AppResult<EnvFileContent> {
    let old_safe = validate_env_path(old_path)?;
    let new_safe = validate_env_path(new_path)?;
    if old_safe == new_safe {
        return Err(AppError::InvalidInput(
            "New env file name must be different from the current name.".into(),
        ));
    }
    db.require_file_editing()?;
    if sftp::path_exists(pool, server_id, new_safe).await? {
        return Err(AppError::InvalidInput(format!(
            "Env file already exists: {new_safe}"
        )));
    }
    let content = sftp::read_text_file(pool, server_id, old_safe).await?;
    sftp::rename(pool, db, server_id, old_safe, new_safe).await?;
    Ok(build_env_file_content(new_safe, content))
}

/// Deletes a remote `.env*` file after saving a Time Machine backup of it.
pub async fn delete_env_file(
    pool: &SshPool,
    db: &Database,
    server_id: &str,
    path: &str,
) -> AppResult<Option<String>> {
    let safe_path = validate_env_path(path)?;
    db.require_file_editing()?;
    let current = sftp::read_text_file(pool, server_id, safe_path).await?;
    let backup_id = db.save_config_backup(server_id, safe_path, &current, "Env manager delete")?;
    sftp::delete_entry(pool, server_id, safe_path, false).await?;
    Ok(backup_id)
}

const SEARCH_MATCH_LIMIT: usize = 200;

/// Searches key names across all discovered `.env*` files. Values are never
/// included in the result; unreadable files are skipped.
pub async fn search_keys(
    pool: &SshPool,
    server_id: &str,
    query: &str,
) -> AppResult<EnvSearchResult> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(EnvSearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }
    if needle.chars().count() > 128 {
        return Err(AppError::InvalidInput(
            "Search query is too long (max 128 characters).".into(),
        ));
    }

    let scan = scan_projects(pool, server_id).await?;
    let mut matches = Vec::new();
    let mut truncated = false;

    'projects: for project in scan.projects {
        for env_file in project.env_files {
            let Ok(content) = sftp::read_text_file(pool, server_id, &env_file.path).await else {
                continue;
            };
            let (entries, _) = parse_env_content(&content);
            for entry in entries {
                if entry.key.to_lowercase().contains(&needle) {
                    if matches.len() >= SEARCH_MATCH_LIMIT {
                        truncated = true;
                        break 'projects;
                    }
                    matches.push(EnvSearchMatch {
                        project_name: project.name.clone(),
                        project_path: project.path.clone(),
                        env_file: env_file.path.clone(),
                        key: entry.key,
                        line: entry.line,
                    });
                }
            }
        }
    }

    Ok(EnvSearchResult { matches, truncated })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_basic_and_export_entries_skipping_comments_and_blanks() {
        let raw = "# comment\n\nNODE_ENV=production\nexport PORT=8080\n  export   API_URL = https://example.com/api  \n";
        let (entries, issues) = parse_env_content(raw);
        assert!(issues.is_empty(), "unexpected issues: {issues:?}");
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0],
            EnvEntry {
                line: 3,
                key: "NODE_ENV".into(),
                value: "production".into()
            }
        );
        assert_eq!(
            entries[1],
            EnvEntry {
                line: 4,
                key: "PORT".into(),
                value: "8080".into()
            }
        );
        assert_eq!(
            entries[2],
            EnvEntry {
                line: 5,
                key: "API_URL".into(),
                value: "https://example.com/api".into(),
            }
        );
    }

    #[test]
    fn parses_quotes_escapes_equals_and_hashes() {
        let raw = concat!(
            "PLAIN=hello world\n",
            "HASH=abc#def\n",
            "QUOTED=\"a=b#c\"\n",
            "ESCAPED=\"line1\\nline2\\t\\\"quoted\\\"\\\\end\"\n",
            "SINGLE='literal # value = ok'\n",
            "WITH_COMMENT=value # trailing comment\n",
            "EMPTY_COMMENT=   # just a comment\n",
            "INLINE_URL=https://site.test/path # note\n",
        );
        let (entries, issues) = parse_env_content(raw);
        assert!(issues.is_empty(), "unexpected issues: {issues:?}");
        let map: BTreeMap<&str, &str> = entries
            .iter()
            .map(|e| (e.key.as_str(), e.value.as_str()))
            .collect();
        assert_eq!(map["PLAIN"], "hello world");
        assert_eq!(map["HASH"], "abc#def");
        assert_eq!(map["QUOTED"], "a=b#c");
        assert_eq!(map["ESCAPED"], "line1\nline2\t\"quoted\"\\end");
        assert_eq!(map["SINGLE"], "literal # value = ok");
        assert_eq!(map["WITH_COMMENT"], "value");
        assert_eq!(map["EMPTY_COMMENT"], "");
        assert_eq!(map["INLINE_URL"], "https://site.test/path");
    }

    #[test]
    fn handles_crlf_and_reports_duplicates_and_invalid_lines() {
        let raw = "FOO=1\r\nFOO=2\r\nNOT_A_PAIR\r\n1BAD=value\r\nGOOD=\"ok\"\r\nBROKEN=\"unterminated\r\n";
        let (entries, issues) = parse_env_content(raw);
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0],
            EnvEntry {
                line: 1,
                key: "FOO".into(),
                value: "1".into()
            }
        );
        assert_eq!(
            entries[1],
            EnvEntry {
                line: 2,
                key: "FOO".into(),
                value: "2".into()
            }
        );
        assert_eq!(
            entries[2],
            EnvEntry {
                line: 5,
                key: "GOOD".into(),
                value: "ok".into()
            }
        );
        assert_eq!(issues.len(), 4, "issues: {issues:?}");
        assert_eq!(issues[0].line, 2);
        assert!(issues[0].message.contains("Duplicate key"));
        assert_eq!(issues[1].line, 3);
        assert!(issues[1].message.contains("Invalid line"));
        assert_eq!(issues[2].line, 4);
        assert!(issues[2].message.contains("Invalid key"));
        assert_eq!(issues[3].line, 6);
        assert!(issues[3].message.contains("Unterminated"));
    }

    #[test]
    fn parses_scan_output_markers_and_nul_records() {
        let raw = format!(
            "{ROOTS_MARKER}\0/opt\0/var/www\0{PATHS_MARKER}\0/opt/demo/.env\0/var/www/shop with space/package.json\0"
        );
        let (roots, paths) = parse_scan_output(&raw);
        assert_eq!(roots, vec!["/opt", "/var/www"]);
        assert_eq!(
            paths,
            vec!["/opt/demo/.env", "/var/www/shop with space/package.json"]
        );
    }

    #[test]
    fn groups_env_files_under_nearest_marker_root_and_detects_types() {
        let files = vec![
            "/opt/nodepilot-demo/.env".to_string(),
            "/opt/nodepilot-demo/docker-compose.yml".to_string(),
            "/var/www/shop/package.json".to_string(),
            "/var/www/shop/Dockerfile".to_string(),
            "/var/www/shop/.env.example".to_string(),
            "/var/www/shop/.env".to_string(),
            "/var/www/shop/config/.env.local".to_string(),
            "/var/www/shop/sub/package.json".to_string(),
            "/var/www/shop/sub/.env.test".to_string(),
            "/srv/analytics api/pyproject.toml".to_string(),
            "/srv/analytics api/.env".to_string(),
            "/home/standalone/.env".to_string(),
        ];
        let scan = build_scan_result(vec!["/opt".into(), "/var/www".into()], &files, 123);
        assert_eq!(scan.scanned_at, 123);
        assert!(scan.roots.contains(&"/opt".to_string()));

        let demo = scan
            .projects
            .iter()
            .find(|p| p.path == "/opt/nodepilot-demo")
            .unwrap();
        assert_eq!(demo.name, "nodepilot-demo");
        assert_eq!(demo.types, vec!["docker"]);
        assert_eq!(demo.env_files.len(), 1);

        let shop = scan
            .projects
            .iter()
            .find(|p| p.path == "/var/www/shop")
            .unwrap();
        assert_eq!(shop.name, "shop");
        assert_eq!(shop.types, vec!["docker", "node"]);
        let names: Vec<&str> = shop.env_files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names[0], ".env");
        assert!(names.contains(&".env.example"));
        assert!(names.contains(&".env.local"));
        assert!(
            shop.env_files
                .iter()
                .find(|f| f.name == ".env.example")
                .unwrap()
                .is_example
        );
        assert!(
            !shop
                .env_files
                .iter()
                .find(|f| f.name == ".env")
                .unwrap()
                .is_example
        );
        assert!(
            !names.contains(&".env.test"),
            "nearest marker root should claim nested env file"
        );

        let sub = scan
            .projects
            .iter()
            .find(|p| p.path == "/var/www/shop/sub")
            .unwrap();
        assert_eq!(sub.types, vec!["node"]);
        assert_eq!(sub.env_files.len(), 1);
        assert_eq!(sub.env_files[0].name, ".env.test");

        let analytics = scan
            .projects
            .iter()
            .find(|p| p.path == "/srv/analytics api")
            .unwrap();
        assert_eq!(analytics.name, "analytics api");
        assert_eq!(analytics.types, vec!["python"]);

        let standalone = scan
            .projects
            .iter()
            .find(|p| p.path == "/home/standalone")
            .unwrap();
        assert_eq!(standalone.name, "standalone");
        assert!(standalone.types.is_empty());
        assert_eq!(standalone.env_files.len(), 1);
    }

    #[test]
    fn sorts_projects_by_name_and_puts_dot_env_first() {
        let files = vec![
            "/srv/Zeta/.env".to_string(),
            "/srv/alpha/.env.production".to_string(),
            "/srv/alpha/.env".to_string(),
            "/srv/alpha/.env.local".to_string(),
            "/srv/alpha/Cargo.toml".to_string(),
        ];
        let scan = build_scan_result(vec![], &files, 1);
        let project_names: Vec<&str> = scan.projects.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(project_names, vec!["alpha", "Zeta"]);
        let alpha = &scan.projects[0];
        let file_names: Vec<&str> = alpha.env_files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(file_names, vec![".env", ".env.local", ".env.production"]);
        assert_eq!(alpha.types, vec!["rust"]);
    }

    #[test]
    fn validate_env_path_enforces_env_file_rules() {
        assert_eq!(
            validate_env_path("/var/www/my shop/.env").unwrap(),
            "/var/www/my shop/.env"
        );
        assert_eq!(
            validate_env_path("/opt/app/.env.example").unwrap(),
            "/opt/app/.env.example"
        );
        assert!(validate_env_path("relative/.env").is_err());
        assert!(validate_env_path("/opt/app/notes.txt").is_err());
        assert!(validate_env_path("/opt/app/.env\n").is_err());
        assert!(validate_env_path("/opt/app/.env\0x").is_err());
        assert!(validate_env_path("/opt/app/../.env").is_err());
        assert!(validate_env_path("").is_err());
        assert!(validate_env_path(&format!("/{}/.env", "a".repeat(1200))).is_err());
    }

    #[test]
    fn scan_command_contains_expected_roots_prunes_and_markers() {
        assert!(SCAN_COMMAND.contains(ROOTS_MARKER));
        assert!(SCAN_COMMAND.contains(PATHS_MARKER));
        assert!(SCAN_COMMAND.contains("-print0"));
        assert!(SCAN_COMMAND.contains("-maxdepth 5"));
        for root in SCAN_ROOTS {
            assert!(SCAN_COMMAND.contains(root));
        }
        for dir in PRUNE_DIRS {
            assert!(SCAN_COMMAND.contains(dir));
        }
        for marker in PROJECT_MARKERS {
            assert!(SCAN_COMMAND.contains(marker));
        }
    }
}
