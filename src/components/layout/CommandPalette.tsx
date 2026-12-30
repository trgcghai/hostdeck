import { translate } from "../../lib/translations";
import React, { useEffect, useMemo, useState } from "react";
import {
  Search,
  Server,
  LayoutGrid,
  Terminal,
  FolderOpen,
  KeyRound,
  ScrollText,
  Lock,
  Activity,
  Radar,
  Shield,
  Clock,
  Container,
  Globe,
  Database,
  Radio,
  Bell,
  Gauge,
  Plug,
  Zap,
  Settings,
  Info,
  SquareTerminal,
  FileKey2,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { maskHost } from "../../lib/format";

interface PaletteItem {
  id: string;
  label: string;
  subtitle: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    servers,
    hideIps,
    setSelectedServerId,
    setActiveSection,
    lockVault,
  } = useAppStore();
  const { t, lang } = useT();

  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
        setQuery("");
        setActiveIdx(0);
      } else if (e.key === "Escape" && commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const gView = translate(lang, "commandPalette.views");
    const gSec = translate(lang, "dash.securityFirewall");
    const gSys = translate(lang, "commandPalette.system");
    const gTools = translate(lang, "commandPalette.tools");
    const gSrv = translate(lang, "sec.fleet");

    const list: PaletteItem[] = [
      { id: "nav-fleet", label: t("sec.fleet"), subtitle: translate(lang, "commandPalette.addEditDeleteSavedServers"), group: gSrv, icon: Server, onSelect: () => setActiveSection("fleet") },
      { id: "nav-dashboard", label: t("sec.monitor"), subtitle: translate(lang, "commandPalette.cpuMemoryDiskNetworkAndDocker"), group: gView, icon: LayoutGrid, onSelect: () => setActiveSection("monitor") },
      { id: "nav-terminal", label: t("sec.terminal"), subtitle: translate(lang, "commandPalette.interactiveSshShellWithSplitPanes"), group: gView, icon: Terminal, onSelect: () => setActiveSection("terminal") },
      { id: "nav-files", label: t("sec.files"), subtitle: translate(lang, "commandPalette.dualPaneLocalAndRemoteFileManager"), group: gView, icon: FolderOpen, onSelect: () => setActiveSection("files") },
      { id: "nav-env", label: t("sec.env"), subtitle: translate(lang, "commandPalette.discoverProjectEnvFilesAndEditSafely"), group: gView, icon: FileKey2, onSelect: () => setActiveSection("env") },
      { id: "nav-docker", label: t("sec.docker"), subtitle: t("containers.summary"), group: gView, icon: Container, onSelect: () => setActiveSection("docker") },
      { id: "nav-podman", label: t("sec.podman"), subtitle: t("containers.summary"), group: gView, icon: Container, onSelect: () => setActiveSection("podman") },
      { id: "nav-proxy", label: t("sec.proxy"), subtitle: translate(lang, "commandPalette.cloudflareTunnelCloudflaredNginxSsl"), group: gView, icon: Globe, onSelect: () => setActiveSection("proxy") },
      { id: "nav-backups", label: t("sec.backups"), subtitle: translate(lang, "commandPalette.fileArchivesAndDatabaseDumps"), group: gView, icon: Database, onSelect: () => setActiveSection("backups") },
      { id: "nav-security", label: t("sec.security"), subtitle: translate(lang, "commandPalette.ufwRulesListeningPortsFail2banSshKeys"), group: gSec, icon: Shield, onSelect: () => setActiveSection("security") },
      { id: "nav-maintenance", label: t("sec.maintenance"), subtitle: translate(lang, "commandPalette.crontabPackageUpgradesDiskUsage"), group: gSys, icon: Clock, onSelect: () => setActiveSection("maintenance") },
      { id: "nav-services", label: t("sec.services"), subtitle: translate(lang, "commandPalette.systemdUnitsAndJournalctlLogs"), group: gSys, icon: Activity, onSelect: () => setActiveSection("services") },
      { id: "nav-tmux", label: t("sec.tmux"), subtitle: translate(lang, "commandPalette.tmuxSessionsWindowsAndPanes"), group: gSys, icon: SquareTerminal, onSelect: () => setActiveSection("tmux") },
      { id: "nav-ports", label: t("sec.ports"), subtitle: "ss -tulpn TCP/UDP", group: gSys, icon: Radar, onSelect: () => setActiveSection("ports") },
      { id: "nav-batch", label: t("sec.batch"), subtitle: translate(lang, "commandPalette.runACommandAcrossMultipleServers"), group: gTools, icon: Radio, onSelect: () => setActiveSection("batch") },
      { id: "nav-alerts", label: t("sec.alerts"), subtitle: "Telegram, Discord, Webhook", group: gTools, icon: Bell, onSelect: () => setActiveSection("alerts") },
      { id: "nav-diagnostics", label: t("sec.diagnostics"), subtitle: "Disk I/O, CPU, Ping, DNS, SSL, HTTP", group: gTools, icon: Gauge, onSelect: () => setActiveSection("diagnostics") },
      { id: "nav-ai", label: t("sec.ai"), subtitle: translate(lang, "commandPalette.connectAntigravityCursorClaudeDesktopClaudeCodeTo"), group: gTools, icon: Plug, onSelect: () => setActiveSection("ai") },
      { id: "nav-agent", label: t("sec.agent"), subtitle: "127.0.0.1:9199", group: gTools, icon: Zap, onSelect: () => setActiveSection("agent") },
      { id: "nav-keys", label: t("sec.keys"), subtitle: "Ed25519 / OpenSSH", group: gSec, icon: KeyRound, onSelect: () => setActiveSection("keys") },
      { id: "nav-audit", label: t("sec.audit"), subtitle: translate(lang, "commandPalette.localActionHistory"), group: gSec, icon: ScrollText, onSelect: () => setActiveSection("audit") },
      { id: "nav-settings", label: t("sec.settings"), subtitle: translate(lang, "commandPalette.languageAutoLockPasswordNpvault"), group: gSys, icon: Settings, onSelect: () => setActiveSection("settings") },
      { id: "nav-about", label: t("sec.about"), subtitle: "Thiệu Trung Kiên · GitHub · Facebook", group: gSys, icon: Info, onSelect: () => setActiveSection("about") },
      { id: "action-lock", label: t("nav.lockVault"), subtitle: translate(lang, "commandPalette.clearKeyAndCloseSshSessions"), group: gSec, icon: Lock, onSelect: () => void lockVault() },
    ];

    for (const srv of servers) {
      const hostDisp = maskHost(srv.host, hideIps);
      list.push({
        id: `srv-dash-${srv.id}`,
        label: `${srv.name} - ${t("sec.monitor")}`,
        subtitle: hideIps
          ? `${srv.groupName}${srv.osInfo ? ` · ${srv.osInfo}` : ""}`
          : `${srv.username}@${hostDisp}:${srv.port} (${srv.groupName})`,
        group: gSrv,
        icon: Server,
        onSelect: () => {
          setSelectedServerId(srv.id);
          setActiveSection("monitor");
        },
      });
      list.push({
        id: `srv-ssh-${srv.id}`,
        label: `${srv.name} - Terminal`,
        subtitle: `SSH -> ${hostDisp}`,
        group: gSrv,
        icon: Terminal,
        onSelect: () => {
          setSelectedServerId(srv.id);
          setActiveSection("terminal");
        },
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 12);
    return list.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q)
    );
  }, [query, servers, hideIps, setActiveSection, setSelectedServerId, lockVault, lang, t]);

  if (!commandPaletteOpen) return null;

  const runItem = (item: PaletteItem) => {
    setCommandPaletteOpen(false);
    item.onSelect();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-20"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Search className="size-4 shrink-0 text-muted" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && items[activeIdx]) {
                e.preventDefault();
                runItem(items[activeIdx]);
              }
            }}
            placeholder={
              translate(lang, "commandPalette.searchServersViewsOrActions")
            }
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded-md bg-secondary px-1.5 py-0.5 font-mono-code text-xs text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 space-y-1 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted">
              {translate(lang, "commandPalette.noMatchingServersOrCommands")}
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => runItem(item)}
                  className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                    selected ? "bg-item-hover text-foreground" : "text-foreground/85 hover:bg-item-hover"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Icon className={`size-4 shrink-0 ${selected ? "text-primary" : "text-muted"}`} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{item.label}</div>
                      <div className="truncate text-xs text-muted">{item.subtitle}</div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-neutral-bg px-2 py-0.5 text-xs text-neutral">
                    {item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
