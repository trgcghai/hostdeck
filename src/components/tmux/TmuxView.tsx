import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Columns2,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Rows2,
  SquareTerminal,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { translate } from "../../lib/translations";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type {
  TmuxOverview,
  TmuxPane,
  TmuxSession,
  TmuxWindow,
} from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";
import { TmuxPanePreview } from "./TmuxPanePreview";

const SESSION_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const POLL_INTERVAL_MS = 5000;

function validateWindowName(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 64 &&
    !/[\x00-\x1f\x7f]/.test(trimmed)
  );
}

function formatRelativeTime(seconds: number, lang: "vi" | "en"): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - seconds);
  if (diff < 10) return translate(lang, "tmux.justNow");
  if (diff < 60) return translate(lang, "tmux.secondsAgo", { count: diff });
  if (diff < 3600) {
    return translate(lang, "tmux.minutesAgo", { count: Math.floor(diff / 60) });
  }
  if (diff < 86400) {
    return translate(lang, "tmux.hoursAgo", { count: Math.floor(diff / 3600) });
  }
  return translate(lang, "tmux.daysAgo", { count: Math.floor(diff / 86400) });
}

interface FormModalProps {
  title: string;
  busy: boolean;
  submitLabel: string;
  error: string | null;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
  children: React.ReactNode;
}

const FormModal: React.FC<FormModalProps> = ({
  title,
  busy,
  submitLabel,
  error,
  onClose,
  onSubmit,
  children,
}) => {
  const { lang } = useAppStore();
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-border bg-surface-overlay shadow-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <span className="text-sm font-semibold text-foreground">{title}</span>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <form onSubmit={onSubmit} className="space-y-3 p-5">
          {children}
          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="np-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium"
            >
              {translate(lang, "common.cancel")}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              <span>{submitLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export const TmuxView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    lang,
    setHostKeyPrompt,
    refreshServers,
    pushToast,
    addTerminalTab,
    setActiveSection,
    askConfirm,
  } = useAppStore();

  const server = servers.find((s) => s.id === selectedServerId) ?? null;
  const serverId = server?.id ?? null;
  const connected = Boolean(server?.connected);

  const [overview, setOverview] = useState<TmuxOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedPaneId, setSelectedPaneId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const activeServerRef = useRef<string | null>(serverId);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDir, setNewDir] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const [renameTarget, setRenameTarget] = useState<TmuxSession | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);

  const [newWindowOpen, setNewWindowOpen] = useState(false);
  const [newWindowName, setNewWindowName] = useState("");
  const [newWindowDir, setNewWindowDir] = useState("");
  const [newWindowError, setNewWindowError] = useState<string | null>(null);

  const [renameWindowTarget, setRenameWindowTarget] = useState<TmuxWindow | null>(
    null
  );
  const [renameWindowName, setRenameWindowName] = useState("");
  const [renameWindowError, setRenameWindowError] = useState<string | null>(
    null
  );

  const fetchOverview = useCallback(async () => {
    if (!serverId || !connected) return null;
    const data = await api.tmuxOverview(serverId);
    if (activeServerRef.current !== serverId) return null;
    setOverview(data);
    setLoadError(null);
    return data;
  }, [serverId, connected]);

  const loadOverview = useCallback(
    async (mode: "initial" | "silent" | "manual" = "silent") => {
      if (!serverId || !connected) return;
      if (mode !== "silent") setLoading(true);
      try {
        await fetchOverview();
      } catch (err) {
        const message = extractErrorMessage(err);
        setLoadError(message);
        if (mode === "manual") pushToast("error", message);
      } finally {
        if (mode !== "silent") setLoading(false);
      }
    },
    [serverId, connected, fetchOverview, pushToast]
  );

  useEffect(() => {
    activeServerRef.current = serverId;
    setOverview(null);
    setLoadError(null);
    setSelectedSessionId(null);
    setSelectedPaneId(null);
    setBusyKey(null);
    if (serverId && connected) {
      void loadOverview("initial");
    }
  }, [serverId, connected, loadOverview]);

  useEffect(() => {
    if (!serverId || !connected) return;
    const timer = window.setInterval(() => {
      void loadOverview("silent");
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [serverId, connected, loadOverview]);

  const closeModals = useCallback(() => {
    setCreateOpen(false);
    setRenameTarget(null);
    setNewWindowOpen(false);
    setRenameWindowTarget(null);
    setCreateError(null);
    setRenameError(null);
    setNewWindowError(null);
    setRenameWindowError(null);
  }, []);

  useEffect(() => {
    const modalOpen =
      createOpen || renameTarget !== null || newWindowOpen || renameWindowTarget !== null;
    if (!modalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeModals();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, renameTarget, newWindowOpen, renameWindowTarget, closeModals]);

  const sessions = overview?.sessions ?? [];

  const selectedSession = useMemo(
    () =>
      sessions.find((session) => session.id === selectedSessionId) ??
      sessions[0] ??
      null,
    [sessions, selectedSessionId]
  );

  const selectedPane = useMemo(() => {
    if (!selectedSession) return null;
    const allPanes = selectedSession.windows.flatMap((window) => window.panes);
    if (selectedPaneId) {
      const chosen = allPanes.find((pane) => pane.id === selectedPaneId);
      if (chosen) return chosen;
    }
    const activeWindow =
      selectedSession.windows.find((window) => window.active) ??
      selectedSession.windows[0];
    return (
      activeWindow?.panes.find((pane) => pane.active) ??
      activeWindow?.panes[0] ??
      allPanes[0] ??
      null
    );
  }, [selectedSession, selectedPaneId]);

  const handleConnect = async () => {
    if (!server) return;
    setConnecting(true);
    try {
      const res = await api.connectServer(server.id, false);
      if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
        setHostKeyPrompt({
          serverId: server.id,
          serverName: server.name,
          action: "connect",
          result: res,
        });
      } else if (res.ok) {
        await refreshServers();
        pushToast("success", `${server.name} (${res.latencyMs}ms)`);
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  const handleRefresh = async () => {
    await loadOverview("manual");
  };

  const openCreateModal = () => {
    setNewName("");
    setNewDir("");
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId) return;
    const name = newName.trim();
    if (!name) {
      setCreateError(translate(lang, "tmux.nameRequired"));
      return;
    }
    if (!SESSION_NAME_RE.test(name)) {
      setCreateError(translate(lang, "tmux.nameInvalid"));
      return;
    }
    setBusyKey("create");
    setCreateError(null);
    try {
      await api.tmuxCreateSession(serverId, name, newDir.trim() || null);
      const data = await fetchOverview();
      const created = data?.sessions.find((session) => session.name === name);
      if (created) {
        setSelectedSessionId(created.id);
        setSelectedPaneId(null);
      }
      setCreateOpen(false);
      setNewName("");
      setNewDir("");
      pushToast("success", translate(lang, "tmux.createdToast", { name }));
    } catch (err) {
      setCreateError(extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const openRenameModal = (session: TmuxSession) => {
    setRenameTarget(session);
    setRenameName(session.name);
    setRenameError(null);
  };

  const handleRename = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId || !renameTarget) return;
    const name = renameName.trim();
    if (!name) {
      setRenameError(translate(lang, "tmux.nameRequired"));
      return;
    }
    if (!SESSION_NAME_RE.test(name)) {
      setRenameError(translate(lang, "tmux.nameInvalid"));
      return;
    }
    setBusyKey(`rename:${renameTarget.id}`);
    setRenameError(null);
    try {
      await api.tmuxRenameSession(serverId, renameTarget.id, name);
      await fetchOverview();
      setRenameTarget(null);
      pushToast("success", translate(lang, "tmux.renamedToast", { name }));
    } catch (err) {
      setRenameError(extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillSession = async (session: TmuxSession) => {
    if (!serverId) return;
    const message =
      session.attached > 0
        ? translate(lang, "tmux.killConfirmAttachedMessage", {
            count: session.attached,
          })
        : translate(lang, "tmux.killConfirmMessage");
    const confirmed = await askConfirm({
      title: translate(lang, "tmux.killConfirmTitle", { name: session.name }),
      message,
      confirmLabel: translate(lang, "tmux.kill"),
      danger: true,
    });
    if (!confirmed) return;
    setBusyKey(`kill:${session.id}`);
    try {
      await api.tmuxKillSession(serverId, session.id);
      const data = await fetchOverview();
      if (selectedSession?.id === session.id) {
        setSelectedSessionId(data?.sessions[0]?.id ?? null);
        setSelectedPaneId(null);
      }
      pushToast("success", translate(lang, "tmux.killedToast", { name: session.name }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAttach = async (
    session: TmuxSession,
    target?: { windowId?: string; paneId?: string }
  ) => {
    if (!serverId) return;
    const key = target?.paneId
      ? `attach:${session.id}:${target.paneId}`
      : `attach:${session.id}`;
    setBusyKey(key);
    try {
      const terminalSessionId = await api.tmuxAttach(serverId, session.id, {
        windowId: target?.windowId ?? null,
        paneId: target?.paneId ?? null,
      });
      addTerminalTab({
        sessionId: terminalSessionId,
        serverId,
        title: `tmux:${session.name}`,
        closed: false,
      });
      setActiveSection("terminal");
      pushToast("info", translate(lang, "tmux.attachedToast", { name: session.name }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const openNewWindowModal = () => {
    setNewWindowName("");
    setNewWindowDir("");
    setNewWindowError(null);
    setNewWindowOpen(true);
  };

  const handleCreateWindow = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId || !selectedSession) return;
    const name = newWindowName.trim();
    if (name && !validateWindowName(name)) {
      setNewWindowError(translate(lang, "tmux.windowNameInvalid"));
      return;
    }
    setBusyKey("new-window");
    setNewWindowError(null);
    try {
      await api.tmuxNewWindow(
        serverId,
        selectedSession.id,
        name || null,
        newWindowDir.trim() || null
      );
      await fetchOverview();
      setSelectedPaneId(null);
      setNewWindowOpen(false);
      pushToast("success", translate(lang, "tmux.windowCreatedToast"));
    } catch (err) {
      setNewWindowError(extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const openRenameWindowModal = (window: TmuxWindow) => {
    setRenameWindowTarget(window);
    setRenameWindowName(window.name);
    setRenameWindowError(null);
  };

  const handleRenameWindow = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId || !renameWindowTarget) return;
    const name = renameWindowName.trim();
    if (!validateWindowName(name)) {
      setRenameWindowError(translate(lang, "tmux.windowNameInvalid"));
      return;
    }
    setBusyKey(`rename-window:${renameWindowTarget.id}`);
    setRenameWindowError(null);
    try {
      await api.tmuxRenameWindow(serverId, renameWindowTarget.id, name);
      await fetchOverview();
      setRenameWindowTarget(null);
      pushToast("success", translate(lang, "tmux.windowRenamedToast", { name }));
    } catch (err) {
      setRenameWindowError(extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectWindow = async (window: TmuxWindow) => {
    if (!serverId) return;
    setBusyKey(`select-window:${window.id}`);
    try {
      await api.tmuxSelectWindow(serverId, window.id);
      await fetchOverview();
      setSelectedPaneId(null);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectPane = async (pane: TmuxPane) => {
    if (!serverId) return;
    setBusyKey(`select-pane:${pane.id}`);
    try {
      await api.tmuxSelectPane(serverId, pane.id);
      await fetchOverview();
      setSelectedPaneId(pane.id);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSplitPane = async (
    pane: TmuxPane,
    direction: "horizontal" | "vertical"
  ) => {
    if (!serverId) return;
    setBusyKey(`split-pane:${pane.id}:${direction}`);
    try {
      await api.tmuxSplitPane(serverId, pane.id, direction);
      await fetchOverview();
      setSelectedPaneId(null);
      pushToast("success", translate(lang, "tmux.paneSplitToast"));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillPane = async (
    session: TmuxSession,
    pane: TmuxPane
  ) => {
    if (!serverId) return;
    const confirmed = await askConfirm({
      title: translate(lang, "tmux.killPaneConfirmTitle", { id: pane.id }),
      message: translate(lang, "tmux.killPaneConfirmMessage"),
      confirmLabel: translate(lang, "tmux.killPane"),
      danger: true,
    });
    if (!confirmed) return;
    setBusyKey(`kill-pane:${pane.id}`);
    try {
      await api.tmuxKillPane(serverId, pane.id);
      const data = await fetchOverview();
      if (selectedPaneId === pane.id) setSelectedPaneId(null);
      if (data && !data.sessions.some((item) => item.id === session.id)) {
        setSelectedSessionId(data.sessions[0]?.id ?? null);
        setSelectedPaneId(null);
      }
      pushToast("success", translate(lang, "tmux.paneKilledToast", { id: pane.id }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillWindow = async (
    session: TmuxSession,
    window: TmuxWindow
  ) => {
    if (!serverId) return;
    const label = window.name || `#${window.index}`;
    const confirmed = await askConfirm({
      title: translate(lang, "tmux.killWindowConfirmTitle", { name: label }),
      message: translate(lang, "tmux.killWindowConfirmMessage"),
      confirmLabel: translate(lang, "tmux.killWindow"),
      danger: true,
    });
    if (!confirmed) return;
    setBusyKey(`kill-window:${window.id}`);
    try {
      await api.tmuxKillWindow(serverId, window.id);
      const data = await fetchOverview();
      if (data && !data.sessions.some((item) => item.id === session.id)) {
        setSelectedSessionId(data.sessions[0]?.id ?? null);
      }
      if (selectedPaneId && window.panes.some((pane) => pane.id === selectedPaneId)) {
        setSelectedPaneId(null);
      }
      pushToast("success", translate(lang, "tmux.windowKilledToast", { name: label }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <SquareTerminal className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {translate(lang, "sec.tmux")}
          </h3>
          <p className="mt-1 text-xs text-muted">
            {server
              ? translate(lang, "diagnostics.nameIsOffline", { name: server.name })
              : translate(lang, "common.selectServer")}
          </p>
          {server && (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting}
              className="np-btn-primary mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {connecting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Plug className="size-3.5" />
              )}
              <span>{translate(lang, "common.connectSsh")}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const selectedSessionBusy = selectedSession
    ? busyKey?.startsWith(`attach:${selectedSession.id}`) ||
      busyKey === `kill:${selectedSession.id}` ||
      busyKey === `rename:${selectedSession.id}`
    : false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2.5">
          <SquareTerminal className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            {translate(lang, "sec.tmux")}
          </h1>
          <span className="text-xs text-muted">{server.name}</span>
          {overview?.installed && overview.version && (
            <span className="rounded-md bg-secondary px-2 py-0.5 font-mono-code text-[11px] text-muted">
              {overview.version}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loading}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{translate(lang, "common.refresh")}</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            disabled={!overview?.installed}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <Plus className="size-3.5" />
            <span>{translate(lang, "tmux.newSession")}</span>
          </button>
        </div>
      </div>

      {loadError && overview && (
        <div className="mx-5 mt-4 flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
          <span className="min-w-0 truncate">{loadError}</span>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="shrink-0 cursor-pointer underline underline-offset-2"
          >
            {translate(lang, "common.refresh")}
          </button>
        </div>
      )}

      {overview?.error && (
        <div className="mx-5 mt-4 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
          <span className="font-medium">
            {translate(lang, "tmux.errorBanner")}
          </span>
          {": "}
          <span className="font-mono-code break-words">{overview.error}</span>
        </div>
      )}

      {loading && !overview ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-primary" />
          <span>{translate(lang, "vault.loading")}</span>
        </div>
      ) : !overview ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-md rounded-xl border border-border bg-surface p-7">
            <SquareTerminal className="mx-auto mb-3 size-8 text-muted" />
            <p className="text-xs text-muted">
              {loadError ?? translate(lang, "tmux.loadFailed")}
            </p>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="np-btn mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              <RefreshCw className="size-3.5" />
              <span>{translate(lang, "common.refresh")}</span>
            </button>
          </div>
        </div>
      ) : !overview.installed ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-md rounded-xl border border-border bg-surface p-7">
            <SquareTerminal className="mx-auto mb-3 size-8 text-muted" />
            <h3 className="text-sm font-semibold text-foreground">
              {translate(lang, "tmux.notInstalledTitle")}
            </h3>
            <p className="mt-1 text-xs text-muted">
              {translate(lang, "tmux.notInstalledHint")}
            </p>
            <code className="mt-3 inline-block rounded-lg bg-background px-3 py-1.5 font-mono-code text-xs text-foreground">
              apt install tmux
            </code>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-5 lg:flex-row">
          {/* Session list */}
          <div className="flex max-h-64 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:max-h-none lg:w-80">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                {translate(lang, "tmux.sessions")} ({sessions.length})
              </span>
              {loading && <Loader2 className="size-3.5 animate-spin text-muted" />}
            </div>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
              {sessions.length === 0 ? (
                <div className="px-3 py-10 text-center text-xs text-muted">
                  <p>{translate(lang, "tmux.noSessions")}</p>
                  <p className="mt-1 text-[11px]">
                    {translate(lang, "tmux.noSessionsHint")}
                  </p>
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="np-btn-primary mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                  >
                    <Plus className="size-3.5" />
                    <span>{translate(lang, "tmux.newSession")}</span>
                  </button>
                </div>
              ) : (
                sessions.map((session) => {
                  const isSelected = selectedSession?.id === session.id;
                  const attachBusy = busyKey?.startsWith(`attach:${session.id}`) ?? false;
                  return (
                    <div
                      key={session.id}
                      className={`flex items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                        isSelected
                          ? "border-primary/40 bg-primary-light"
                          : "border-transparent hover:bg-item-hover"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedSessionId(session.id);
                          setSelectedPaneId(null);
                        }}
                        onDoubleClick={() => void handleAttach(session)}
                        title={translate(lang, "tmux.attachHint")}
                        className="min-w-0 flex-1 cursor-pointer rounded-md px-1.5 py-1 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${
                                session.attached > 0 ? "bg-success" : "bg-muted/40"
                              }`}
                            />
                            <span
                              className={`truncate font-mono-code text-xs font-semibold ${
                                isSelected ? "text-primary" : "text-foreground"
                              }`}
                            >
                              {session.name}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono-code text-[11px] text-muted">
                            {session.id}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-2 pl-3.5">
                          <span className="truncate text-[11px] text-muted">
                            {translate(lang, "tmux.windowCount", {
                              count: session.windows.length,
                            })}{" "}
                            ·{" "}
                            {translate(lang, "tmux.activeTime", {
                              time: formatRelativeTime(session.activity, lang),
                            })}
                          </span>
                          <StatusBadge
                            tone={session.attached > 0 ? "success" : "neutral"}
                          >
                            {session.attached > 0
                              ? translate(lang, "tmux.attachedCount", {
                                  count: session.attached,
                                })
                              : translate(lang, "tmux.detached")}
                          </StatusBadge>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAttach(session)}
                        disabled={attachBusy}
                        title={translate(lang, "tmux.attach")}
                        aria-label={translate(lang, "tmux.attach")}
                        className="shrink-0 cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-surface hover:text-primary disabled:cursor-default disabled:opacity-40"
                      >
                        {attachBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Terminal className="size-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
            <div className="border-t border-border px-4 py-2 text-[11px] text-muted">
              {translate(lang, "tmux.ownerHint", { username: server.username })}
            </div>
          </div>

          {/* Session details */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
            {!selectedSession ? (
              <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border bg-surface/50 p-8 text-xs text-muted">
                {translate(lang, "tmux.selectSession")}
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-border bg-surface p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate font-mono-code text-sm font-semibold text-foreground">
                          {selectedSession.name}
                        </h2>
                        <StatusBadge
                          tone={selectedSession.attached > 0 ? "success" : "neutral"}
                        >
                          {selectedSession.attached > 0
                            ? translate(lang, "tmux.attachedCount", {
                                count: selectedSession.attached,
                              })
                            : translate(lang, "tmux.detached")}
                        </StatusBadge>
                      </div>
                      <div className="mt-1 text-[11px] text-muted">
                        {selectedSession.id} ·{" "}
                        {translate(lang, "tmux.windowCount", {
                          count: selectedSession.windows.length,
                        })}{" "}
                        ·{" "}
                        {translate(lang, "tmux.createdAt", {
                          time: formatRelativeTime(selectedSession.created, lang),
                        })}{" "}
                        ·{" "}
                        {translate(lang, "tmux.activeTime", {
                          time: formatRelativeTime(selectedSession.activity, lang),
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleAttach(selectedSession)}
                        disabled={selectedSessionBusy}
                        className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                      >
                        {busyKey?.startsWith(`attach:${selectedSession.id}`) ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Terminal className="size-3.5" />
                        )}
                        <span>{translate(lang, "tmux.attach")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openRenameModal(selectedSession)}
                        disabled={selectedSessionBusy}
                        className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                      >
                        <Pencil className="size-3.5" />
                        <span>{translate(lang, "tmux.rename")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleKillSession(selectedSession)}
                        disabled={selectedSessionBusy}
                        className="np-btn-danger inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                      >
                        {busyKey === `kill:${selectedSession.id}` ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="size-3.5" />
                        )}
                        <span>{translate(lang, "tmux.kill")}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid min-h-0 gap-4 xl:grid-cols-[minmax(280px,380px)_1fr]">
                  {/* Windows and panes */}
                  <div className="overflow-hidden rounded-xl border border-border bg-surface">
                    <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                      <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                        {translate(lang, "tmux.windowsAndPanes")}
                      </span>
                      <button
                        type="button"
                        onClick={openNewWindowModal}
                        className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium"
                      >
                        <Plus className="size-3" />
                        <span>{translate(lang, "tmux.newWindow")}</span>
                      </button>
                    </div>
                    <div className="max-h-[520px] overflow-y-auto p-2">
                      {selectedSession.windows.length === 0 ? (
                        <p className="px-3 py-8 text-center text-xs text-muted">
                          {translate(lang, "tmux.noWindows")}
                        </p>
                      ) : (
                        selectedSession.windows.map((window) => (
                          <div key={window.id} className="mb-2 last:mb-0">
                            <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                              <div className="flex min-w-0 items-center gap-2 text-xs">
                                <span className="font-mono-code text-muted">
                                  #{window.index}
                                </span>
                                <span className="truncate font-medium text-foreground">
                                  {window.name}
                                </span>
                                {window.active && (
                                  <StatusBadge tone="primary">
                                    {translate(lang, "tmux.activeWindow")}
                                  </StatusBadge>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => void handleSelectWindow(window)}
                                  disabled={
                                    window.active ||
                                    busyKey === `select-window:${window.id}`
                                  }
                                  title={translate(lang, "tmux.selectWindow")}
                                  aria-label={translate(lang, "tmux.selectWindow")}
                                  className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-item-hover hover:text-success disabled:cursor-default disabled:opacity-35"
                                >
                                  {busyKey === `select-window:${window.id}` ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : (
                                    <Check className="size-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRenameWindowModal(window)}
                                  disabled={busyKey === `rename-window:${window.id}`}
                                  title={translate(lang, "tmux.renameWindow")}
                                  aria-label={translate(lang, "tmux.renameWindow")}
                                  className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-item-hover hover:text-foreground"
                                >
                                  <Pencil className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleKillWindow(selectedSession, window)}
                                  disabled={busyKey === `kill-window:${window.id}`}
                                  title={translate(lang, "tmux.killWindow")}
                                  aria-label={translate(lang, "tmux.killWindow")}
                                  className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-danger-bg hover:text-danger disabled:cursor-default disabled:opacity-40"
                                >
                                  {busyKey === `kill-window:${window.id}` ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="size-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                            <div className="space-y-1">
                              {window.panes.map((pane) => {
                                const isSelectedPane = selectedPane?.id === pane.id;
                                const splitHorizontalBusy =
                                  busyKey === `split-pane:${pane.id}:horizontal`;
                                const splitVerticalBusy =
                                  busyKey === `split-pane:${pane.id}:vertical`;
                                const selectPaneBusy =
                                  busyKey === `select-pane:${pane.id}`;
                                const killPaneBusy = busyKey === `kill-pane:${pane.id}`;
                                return (
                                  <div
                                    key={pane.id}
                                    className={`flex items-center gap-0.5 rounded-lg px-1.5 transition-colors ${
                                      isSelectedPane
                                        ? "bg-primary-light text-primary"
                                        : "text-foreground/85 hover:bg-item-hover"
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setSelectedPaneId(pane.id)}
                                      onDoubleClick={() =>
                                        void handleAttach(selectedSession, {
                                          windowId: window.id,
                                          paneId: pane.id,
                                        })
                                      }
                                      title={translate(lang, "tmux.attachPaneHint")}
                                      className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 py-1.5 text-left text-xs"
                                    >
                                      <span className="flex min-w-0 items-center gap-2">
                                        <span className="font-mono-code text-[11px] text-muted">
                                          {pane.id}
                                        </span>
                                        <span className="truncate">
                                          {pane.title || pane.currentCommand}
                                        </span>
                                      </span>
                                      <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
                                        {pane.active && (
                                          <span className="size-1.5 rounded-full bg-success" />
                                        )}
                                        <span className="font-mono-code">
                                          {pane.currentCommand}
                                        </span>
                                      </span>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                      <button
                                        type="button"
                                        onClick={() => void handleSelectPane(pane)}
                                        disabled={pane.active || selectPaneBusy}
                                        title={translate(lang, "tmux.selectPane")}
                                        aria-label={translate(lang, "tmux.selectPane")}
                                        className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-surface hover:text-success disabled:cursor-default disabled:opacity-35"
                                      >
                                        {selectPaneBusy ? (
                                          <Loader2 className="size-3 animate-spin" />
                                        ) : (
                                          <Check className="size-3" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleSplitPane(pane, "horizontal")
                                        }
                                        disabled={splitHorizontalBusy}
                                        title={translate(lang, "tmux.splitRight")}
                                        aria-label={translate(lang, "tmux.splitRight")}
                                        className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-surface hover:text-foreground disabled:cursor-default disabled:opacity-40"
                                      >
                                        {splitHorizontalBusy ? (
                                          <Loader2 className="size-3 animate-spin" />
                                        ) : (
                                          <Columns2 className="size-3" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleSplitPane(pane, "vertical")
                                        }
                                        disabled={splitVerticalBusy}
                                        title={translate(lang, "tmux.splitDown")}
                                        aria-label={translate(lang, "tmux.splitDown")}
                                        className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-surface hover:text-foreground disabled:cursor-default disabled:opacity-40"
                                      >
                                        {splitVerticalBusy ? (
                                          <Loader2 className="size-3 animate-spin" />
                                        ) : (
                                          <Rows2 className="size-3" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleKillPane(selectedSession, pane)
                                        }
                                        disabled={killPaneBusy}
                                        title={translate(lang, "tmux.killPane")}
                                        aria-label={translate(lang, "tmux.killPane")}
                                        className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-danger-bg hover:text-danger disabled:cursor-default disabled:opacity-40"
                                      >
                                        {killPaneBusy ? (
                                          <Loader2 className="size-3 animate-spin" />
                                        ) : (
                                          <Trash2 className="size-3" />
                                        )}
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Preview, special keys, and input */}
                  <TmuxPanePreview serverId={server.id} pane={selectedPane} />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {createOpen && (
        <FormModal
          title={translate(lang, "tmux.newSessionTitle")}
          busy={busyKey === "create"}
          submitLabel={translate(lang, "tmux.create")}
          error={createError}
          onClose={closeModals}
          onSubmit={handleCreate}
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.sessionName")}
            </label>
            <input
              autoFocus
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="web-app"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <p className="text-[11px] text-muted">
              {translate(lang, "tmux.sessionNameHint")}
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.startDir")}
            </label>
            <input
              value={newDir}
              onChange={(event) => setNewDir(event.target.value)}
              placeholder="/var/www/app"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
          </div>
        </FormModal>
      )}

      {renameTarget && (
        <FormModal
          title={translate(lang, "tmux.renameTitle")}
          busy={busyKey === `rename:${renameTarget.id}`}
          submitLabel={translate(lang, "common.save")}
          error={renameError}
          onClose={closeModals}
          onSubmit={handleRename}
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.sessionName")}
            </label>
            <input
              autoFocus
              value={renameName}
              onChange={(event) => setRenameName(event.target.value)}
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <p className="text-[11px] text-muted">
              {translate(lang, "tmux.sessionNameHint")}
            </p>
          </div>
        </FormModal>
      )}

      {newWindowOpen && selectedSession && (
        <FormModal
          title={translate(lang, "tmux.newWindowTitle")}
          busy={busyKey === "new-window"}
          submitLabel={translate(lang, "tmux.create")}
          error={newWindowError}
          onClose={closeModals}
          onSubmit={handleCreateWindow}
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.windowName")}
            </label>
            <input
              autoFocus
              value={newWindowName}
              onChange={(event) => setNewWindowName(event.target.value)}
              placeholder="dev"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <p className="text-[11px] text-muted">
              {translate(lang, "tmux.windowNameHint")}
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.startDir")}
            </label>
            <input
              value={newWindowDir}
              onChange={(event) => setNewWindowDir(event.target.value)}
              placeholder="/var/www/app"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
          </div>
        </FormModal>
      )}

      {renameWindowTarget && (
        <FormModal
          title={translate(lang, "tmux.renameWindowTitle")}
          busy={busyKey === `rename-window:${renameWindowTarget.id}`}
          submitLabel={translate(lang, "common.save")}
          error={renameWindowError}
          onClose={closeModals}
          onSubmit={handleRenameWindow}
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-foreground">
              {translate(lang, "tmux.windowName")}
            </label>
            <input
              autoFocus
              value={renameWindowName}
              onChange={(event) => setRenameWindowName(event.target.value)}
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <p className="text-[11px] text-muted">
              {translate(lang, "tmux.windowNameHint")}
            </p>
          </div>
        </FormModal>
      )}
    </div>
  );
};
