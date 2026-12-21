use serde_json::json;

use crate::error::{AppError, AppResult};
use crate::models::ExecCommandOutput;
use crate::modules::docker::{parse_inventory, DeployComposeInput, DockerOverview};
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

fn message(key: &'static str, values: serde_json::Value) -> AppError {
    AppError::Localized { key, values }
}

fn identifier(value: &str) -> AppResult<&str> {
    let value = value.trim();
    if value.is_empty()
        || value.starts_with('-')
        || value.len() > 255
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:@".contains(c))
    {
        return Err(message("containers.invalidId", json!({})));
    }
    Ok(value)
}

// Emit the same section/column protocol as Docker so both engines share one UI contract.
const OVERVIEW: &str = r#"set -e
if ! command -v podman >/dev/null 2>&1; then echo PODMAN_NOT_INSTALLED; exit 0; fi
echo ===VER===
version=$(podman --version 2>&1) || { printf '%s\n' "$version" >&2; exit 1; }
printf '%s\n' "$version"
echo ===COMPOSE_VER===
if version=$(podman compose version 2>/dev/null); then echo "$version"; else echo none; fi
echo ===CONTAINERS===
podman ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}|{{.Ports}}'
echo ===STATS===
podman stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null || true
echo ===IMAGES===
podman images --format '{{.ID}}|{{.Repository}}|{{.Tag}}|{{.Size}}|{{.CreatedSince}}'
echo ===VOLUMES===
podman volume ls --format '{{.Name}}|{{.Driver}}|{{.Mountpoint}}'
echo ===NETWORKS===
podman network ls --format '{{.ID}}|{{.Name}}|{{.Driver}}|local'
echo ===STACKS===
projects=$(podman ps -a --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}|{{.State}}|{{.Label "com.docker.compose.project.config_files"}}|{{.Label "com.docker.compose.project.working_dir"}}')
printf '%s\n' "$projects" | awk -F'|' 'NF >= 3 && $1 != "" {
    total[$1]++; if ($2 == "running") running[$1]++;
    n=split($3, paths, ","); configs="";
    for (i=1; i<=n; i++) {
        file=paths[i];
        if (file != "" && file !~ /^\// && $4 ~ /^\//) file=$4 "/" file;
        configs=configs (i>1 ? "," : "") file
    }
    if (configs != "") files[$1]=configs
} END {for (p in total) print p "|" (running[p]+0) "/" total[p] " running|" files[p]}'"#;

pub async fn get_overview(pool: &SshPool, server_id: &str) -> AppResult<DockerOverview> {
    let command = format!("sh -c {}", shell_quote(OVERVIEW));
    let out = pool.exec_command(server_id, &command, 30).await?;
    if out.exit_code != 0 {
        return Err(message(
            "containers.overviewExit",
            json!({"code": out.exit_code, "detail": out.stderr.trim()}),
        ));
    }
    if out.stdout.lines().last().map(str::trim) == Some("PODMAN_NOT_INSTALLED") {
        return Ok(DockerOverview::default());
    }
    let overview = parse_inventory(&out.stdout);
    if !overview.running {
        return Err(message(
            "containers.missingVersion",
            json!({"detail": out.stderr.trim()}),
        ));
    }
    Ok(overview)
}

pub async fn container_action(
    pool: &SshPool,
    server_id: &str,
    container_id: &str,
    action: &str,
) -> AppResult<String> {
    let safe_id = identifier(container_id)?;
    let cmd = match action {
        "start" | "stop" | "restart" | "pause" | "unpause" => {
            format!("podman {action} {safe_id} 2>&1")
        }
        "remove" => format!("podman rm -f {safe_id} 2>&1"),
        other => return Err(message("containers.badAction", json!({"action": other}))),
    };
    let out = pool.exec_command(server_id, &cmd, 30).await?;
    if out.exit_code != 0 {
        return Err(message(
            "containers.cliFailed",
            json!({"command": format!("podman {action} {safe_id}"), "detail": format!("{}{}", out.stdout, out.stderr)}),
        ));
    }
    Ok(format!("Container '{safe_id}': {action} succeeded."))
}

pub async fn container_logs(
    pool: &SshPool,
    server_id: &str,
    container_id: &str,
    tail: u32,
) -> AppResult<String> {
    let safe_id = identifier(container_id)?;
    let n = tail.clamp(10, 1000);
    let cmd = format!("podman logs --tail {n} --timestamps {safe_id} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("{}{}", out.stdout, out.stderr)));
    }
    Ok(out.stdout)
}

pub async fn pull_image(
    pool: &SshPool,
    server_id: &str,
    image: &str,
) -> AppResult<ExecCommandOutput> {
    let safe_img = identifier(image)?;
    let cmd = format!("podman pull {safe_img} 2>&1");
    pool.exec_command(server_id, &cmd, 120).await
}

pub async fn remove_image(pool: &SshPool, server_id: &str, image_id: &str) -> AppResult<String> {
    let safe_id = identifier(image_id)?;
    let cmd = format!("podman rmi -f {safe_id} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 25).await?;
    if out.exit_code != 0 {
        return Err(message(
            "containers.cliFailed",
            json!({"command": "podman rmi", "detail": format!("{}{}", out.stdout, out.stderr)}),
        ));
    }
    Ok(format!("Removed image {safe_id}"))
}

pub async fn prune_system(pool: &SshPool, server_id: &str) -> AppResult<ExecCommandOutput> {
    pool.exec_command(server_id, "podman system prune -f 2>&1", 60)
        .await
}

pub async fn deploy_compose_stack(
    pool: &SshPool,
    server_id: &str,
    input: &DeployComposeInput,
) -> AppResult<ExecCommandOutput> {
    let stack_name = input.stack_name.trim();
    if stack_name.is_empty()
        || !stack_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(message("containers.badName", json!({})));
    }
    let dir = if input.stack_dir.trim().is_empty() {
        format!(
            "\"$HOME\"/.local/share/hostdeck/stacks/{}",
            shell_quote(stack_name)
        )
    } else {
        shell_quote(validate_safe_path(input.stack_dir.trim())?)
    };
    let project = shell_quote(stack_name);
    let compose = format!("podman compose -p {project} -f compose.yml");
    let pull_step = if input.pull_first {
        format!("{compose} pull && ")
    } else {
        String::new()
    };
    let cmd = format!(
        "umask 077 && mkdir -p {dir} && cd {dir} && printf '%s' {yaml} > compose.yml && printf '%s' {env} > .env && {pull_step}{compose} up -d 2>&1",
        yaml = shell_quote(&input.compose_yaml),
        env = shell_quote(&input.env_content),
    );
    pool.exec_command(server_id, &cmd, 120).await
}

pub async fn compose_stack_action(
    pool: &SshPool,
    server_id: &str,
    stack_name: &str,
    config_file: &str,
    action: &str,
) -> AppResult<ExecCommandOutput> {
    let name = identifier(stack_name)?;
    let mut files = Vec::new();
    for path in config_file.split(',') {
        files.push(format!("-f {}", shell_quote(validate_safe_path(path)?)));
    }
    let dir = config_file
        .split(',')
        .next()
        .unwrap_or("")
        .rsplit_once('/')
        .map(|(parent, _)| if parent.is_empty() { "/" } else { parent })
        .unwrap_or("/");
    let compose = format!(
        "podman compose -p {} {}",
        shell_quote(name),
        files.join(" ")
    );
    let command = match action {
        "up" => format!("{compose} up -d"),
        "down" => format!("{compose} down"),
        "restart" => format!("{compose} restart"),
        "pull_up" => format!("{compose} pull && {compose} up -d"),
        _ => return Err(message("containers.badAction", json!({"action": action}))),
    };
    pool.exec_command(
        server_id,
        &format!("cd {} && {command} 2>&1", shell_quote(dir)),
        120,
    )
    .await
}
