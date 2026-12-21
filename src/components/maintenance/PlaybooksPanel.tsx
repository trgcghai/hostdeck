import { translate } from "../../lib/translations";
import React, { useState } from "react";
import { CheckCircle2, Loader2, Play, Terminal, XCircle } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { useAppStore } from "../../stores/appStore";

interface Playbook {
  id: string;
  command: string;
  danger?: boolean;
}

const PLAYBOOKS: Playbook[] = [
  {
    id: "cleanup-disk",
    command:
      "journalctl --vacuum-time=7d 2>/dev/null || true; apt-get autoremove -y && apt-get autoclean -y 2>/dev/null || true; command -v docker >/dev/null && docker system prune -f || true; df -h /",
  },
  {
    id: "create-swap-2g",
    command:
      "if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; else echo '/swapfile already exists'; fi; free -h",
  },
  {
    id: "top-disk-dirs",
    command: "du -xh --max-depth=2 /var /home /root /opt 2>/dev/null | sort -hr | head -n 15",
  },
  {
    id: "install-docker",
    command:
      "curl -fsSL https://get.docker.com | sh && systemctl enable --now docker && docker --version && docker compose version",
    danger: true,
  },
  {
    id: "install-cloudflared",
    command:
      "curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o /tmp/cloudflared.deb && dpkg -i /tmp/cloudflared.deb && rm -f /tmp/cloudflared.deb && cloudflared --version",
  },
  {
    id: "install-pm2",
    command: "npm install -g pm2 && pm2 -v",
  },
];

interface Props {
  serverId: string;
  serverName: string;
}

export const PlaybooksPanel: React.FC<Props> = ({ serverId, serverName }) => {
  const { lang, pushToast, askConfirm } = useAppStore();
  const [runningId, setRunningId] = useState<string | null>(null);
  const [result, setResult] = useState<{
    title: string;
    exitCode: number;
    output: string;
  } | null>(null);

  const handleRun = async (pb: Playbook) => {
    const title = translate(lang, `playbooks.${pb.id}.title`);
    const ok = await askConfirm({
      title: translate(lang, "playbooks.runTitleOnServername", { title, serverName }),
      message: pb.command,
      confirmLabel: translate(lang, "backup.run"),
      danger: pb.danger,
    });
    if (!ok) return;

    setRunningId(pb.id);
    try {
      const out = await api.execQuickCommand(serverId, pb.command);
      const combined = [out.stdout, out.stderr].filter(Boolean).join("\n").trim() || "(done)";
      setResult({ title, exitCode: out.exitCode, output: combined });
      pushToast(
        out.exitCode === 0 ? "success" : "warning",
        `${title}: exit ${out.exitCode}`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {PLAYBOOKS.map((pb) => {
          const title = translate(lang, `playbooks.${pb.id}.title`);
          const desc = translate(lang, `playbooks.${pb.id}.description`);
          const isRunning = runningId === pb.id;
          return (
            <div
              key={pb.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-4"
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Terminal className="size-3.5 shrink-0 text-primary" />
                    <span>{title}</span>
                  </div>
                  <button
                    type="button"
                    disabled={runningId !== null}
                    onClick={() => void handleRun(pb)}
                    className="np-btn inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium disabled:opacity-40"
                  >
                    {isRunning ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Play className="size-3 text-primary" />
                    )}
                    <span>{translate(lang, "common.run")}</span>
                  </button>
                </div>
                <p className="text-[11px] text-muted">{desc}</p>
              </div>
              <pre className="term-panel max-h-16 overflow-x-auto rounded-lg p-2 font-mono-code text-[10px] leading-relaxed">
                {pb.command}
              </pre>
            </div>
          );
        })}
      </div>

      {result && (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-medium text-foreground">
              {result.exitCode === 0 ? (
                <CheckCircle2 className="size-3.5 text-success" />
              ) : (
                <XCircle className="size-3.5 text-danger" />
              )}
              <span>{result.title}</span>
            </div>
            <span className="font-mono-code text-[11px] text-muted">
              exit {result.exitCode}
            </span>
          </div>
          <pre className="term-panel max-h-64 overflow-auto p-3 font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap">
            {result.output}
          </pre>
        </div>
      )}
    </div>
  );
};
