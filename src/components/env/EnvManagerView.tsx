import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import {
  AlertTriangle,
  ClipboardCopy,
  Eye,
  EyeOff,
  FileKey2,
  FileText,
  FolderSearch,
  GitCompare,
  History,
  Loader2,
  Lock,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { translate } from "../../lib/translations";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage, guessMonacoLanguage } from "../../lib/format";
import type {
  EnvEntry,
  EnvFileContent,
  EnvFileInfo,
  EnvProject,
  EnvScanResult,
  EnvSearchMatch,
} from "../../lib/types";
import { EnvCompareModal } from "./EnvCompareModal";
import { EnvHistoryModal } from "./EnvHistoryModal";

(self as unknown as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker(_: string, label: string) {
    if (label === "json") return new jsonWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

const SCAN_CACHE_TTL_MS = 2 * 60 * 1000;
const AUTO_REFRESH_MS = 60 * 1000;
const KEY_SEARCH_DEBOUNCE_MS = 300;
const ENV_FILE_NAME_RE = /^\.env[A-Za-z0-9._-]*$/;
const SECRET_KEY_RE =
  /SECRET|TOKEN|PASSWORD|PASS|PRIVATE|API[_-]?KEY|APIKEY|AUTH|CREDENTIAL|DSN|DATABASE_URL|CONNECTION_STRING|ACCESS_KEY|JWT/i;

function fileNameOf(path: string): string {
  return path.split("/").pop() ?? path;
}

function joinRemotePath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

interface CachedEnvScan {
  result: EnvScanResult;
  fetchedAt: number;
}

// Only scan metadata is cached (paths, names, types, env file paths). File
// contents and hashes are always fetched fresh from the server.
const envScanCache = new Map<string, CachedEnvScan>();

function sortEnvFiles(files: EnvFileInfo[]): EnvFileInfo[] {
  return [...files].sort((a, b) => {
    const aPrimary = a.name !== ".env";
    const bPrimary = b.name !== ".env";
    if (aPrimary !== bPrimary) return aPrimary ? 1 : -1;
    const lower = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return lower !== 0 ? lower : a.name.localeCompare(b.name);
  });
}

function isExampleEnvFile(info: EnvFileInfo): boolean {
  return info.isExample || /example|sample|template/i.test(info.name);
}

function formatRelativeScanTime(scannedAt: number, lang: "vi" | "en"): string {
  if (!Number.isFinite(scannedAt) || scannedAt <= 0) return "—";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - scannedAt);
  if (diff < 10) return translate(lang, "env.justNow");
  if (diff < 60) return translate(lang, "env.secondsAgo", { count: diff });
  if (diff < 3600) {
    return translate(lang, "env.minutesAgo", { count: Math.floor(diff / 60) });
  }
  if (diff < 86400) {
    return translate(lang, "env.hoursAgo", { count: Math.floor(diff / 3600) });
  }
  return translate(lang, "env.daysAgo", { count: Math.floor(diff / 86400) });
}

async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) throw new Error("Clipboard copy failed");
}

interface Props {
  visible: boolean;
}

export const EnvManagerView: React.FC<Props> = ({ visible }) => {
  const {
    servers,
    selectedServerId,
    lang,
    appSettings,
    setHostKeyPrompt,
    refreshServers,
    pushToast,
    askConfirm,
    setActiveSection,
  } = useAppStore();
  const { t } = useT();

  const server = servers.find((s) => s.id === selectedServerId) ?? null;
  const serverId = server?.id ?? null;
  const connected = Boolean(server?.connected);
  const canEdit = appSettings.fileAccess === "full";

  const initialCached = serverId ? envScanCache.get(serverId) : undefined;
  const initialProject = initialCached?.result.projects[0] ?? null;
  const initialFile = initialProject
    ? sortEnvFiles(initialProject.envFiles)[0] ?? null
    : null;

  const [hasOpened, setHasOpened] = useState(visible);
  const [scan, setScan] = useState<EnvScanResult | null>(
    () => initialCached?.result ?? null
  );
  const [scanning, setScanning] = useState<boolean>(
    () => Boolean(visible && serverId && connected && !initialCached)
  );
  const [scanError, setScanError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const [leftTab, setLeftTab] = useState<"projects" | "keys">("projects");
  const [projectSearch, setProjectSearch] = useState("");
  const [keyQuery, setKeyQuery] = useState("");
  const [keyMatches, setKeyMatches] = useState<EnvSearchMatch[]>([]);
  const [keySearching, setKeySearching] = useState(false);
  const [keySearchError, setKeySearchError] = useState<string | null>(null);
  const [keySearchTruncated, setKeySearchTruncated] = useState(false);
  const [entrySearch, setEntrySearch] = useState("");
  const [selectedProjectPath, setSelectedProjectPath] = useState<string | null>(
    () => initialProject?.path ?? null
  );
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(
    () => initialFile?.path ?? null
  );

  const [file, setFile] = useState<EnvFileContent | null>(null);
  const [fileLoading, setFileLoading] = useState<boolean>(
    () => Boolean(visible && initialCached && initialFile)
  );
  const [fileError, setFileError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());

  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);

  const [compareOpen, setCompareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [fileDeleting, setFileDeleting] = useState(false);

  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [newFileTemplate, setNewFileTemplate] = useState("__blank__");
  const [newFileError, setNewFileError] = useState<string | null>(null);
  const [newFileBusy, setNewFileBusy] = useState(false);

  const [renameFileOpen, setRenameFileOpen] = useState(false);
  const [renameFileName, setRenameFileName] = useState("");
  const [renameFileError, setRenameFileError] = useState<string | null>(null);
  const [renameFileBusy, setRenameFileBusy] = useState(false);

  const scanSeqRef = useRef(0);
  const fileSeqRef = useRef(0);
  const keySearchSeqRef = useRef(0);
  const activeServerRef = useRef<string | null>(serverId);
  activeServerRef.current = serverId;
  const lastSuccessAtRef = useRef(0);
  const selectedProjectPathRef = useRef<string | null>(selectedProjectPath);
  selectedProjectPathRef.current = selectedProjectPath;
  const selectedFilePathRef = useRef<string | null>(selectedFilePath);
  selectedFilePathRef.current = selectedFilePath;
  const dirty = editMode && file !== null && draft !== file.content;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const loadFileRef = useRef<
    (sid: string, path: string, searchKey?: string) => Promise<void>
  >(async () => {});
  const runScanRef = useRef<(mode: "background" | "manual") => Promise<void>>(
    async () => {}
  );

  const selectedProject = useMemo(
    () => scan?.projects.find((p) => p.path === selectedProjectPath) ?? null,
    [scan, selectedProjectPath]
  );
  const envFiles = useMemo(
    () => sortEnvFiles(selectedProject?.envFiles ?? []),
    [selectedProject]
  );

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    const projects = scan?.projects ?? [];
    if (!q) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(q) ||
        project.path.toLowerCase().includes(q) ||
        project.types.some((type) => type.toLowerCase().includes(q))
    );
  }, [scan, projectSearch]);

  const filteredEntries = useMemo(() => {
    const q = entrySearch.trim().toLowerCase();
    const entries = file?.entries ?? [];
    if (!q) return entries;
    return entries.filter(
      (entry) =>
        entry.key.toLowerCase().includes(q) || entry.value.toLowerCase().includes(q)
    );
  }, [file, entrySearch]);

  const loadFile = useCallback(
    async (sid: string, path: string, searchKey = "") => {
      const seq = ++fileSeqRef.current;
      setFileLoading(true);
      setFileError(null);
      setEditMode(false);
      setDraft("");
      setSaving(false);
      setSaveError(null);
      setConflict(false);
      setRestartNeeded(false);
      setHistoryOpen(false);
      setCompareOpen(false);
      setRevealed(new Set());
      setEntrySearch(searchKey);
      try {
        const data = await api.envReadFile(sid, path);
        if (activeServerRef.current !== sid || seq !== fileSeqRef.current) return;
        setFile(data);
        setDraft(data.content);
        setRevealed(new Set());
      } catch (err) {
        if (activeServerRef.current !== sid || seq !== fileSeqRef.current) return;
        setFile(null);
        setFileError(extractErrorMessage(err, t));
      } finally {
        if (seq === fileSeqRef.current) setFileLoading(false);
      }
    },
    [t]
  );
  loadFileRef.current = loadFile;

  const resetSelectionState = useCallback(() => {
    scanSeqRef.current += 1;
    fileSeqRef.current += 1;
    keySearchSeqRef.current += 1;
    selectedProjectPathRef.current = null;
    selectedFilePathRef.current = null;
    activeServerRef.current = serverId;
    lastSuccessAtRef.current = 0;
    setScan(null);
    setScanning(false);
    setScanError(null);
    setSelectedProjectPath(null);
    setSelectedFilePath(null);
    setLeftTab("projects");
    setProjectSearch("");
    setKeyQuery("");
    setKeyMatches([]);
    setKeySearching(false);
    setKeySearchError(null);
    setKeySearchTruncated(false);
    setEntrySearch("");
    setFile(null);
    setFileLoading(false);
    setFileError(null);
    setRevealed(new Set());
    setEditMode(false);
    setDraft("");
    setSaving(false);
    setSaveError(null);
    setConflict(false);
    setRestartNeeded(false);
    setCompareOpen(false);
    setHistoryOpen(false);
    setFileDeleting(false);
    setNewFileOpen(false);
    setNewFileName("");
    setNewFileTemplate("__blank__");
    setNewFileError(null);
    setNewFileBusy(false);
    setRenameFileOpen(false);
    setRenameFileName("");
    setRenameFileError(null);
    setRenameFileBusy(false);
  }, [serverId]);

  const clearFileSelection = useCallback(() => {
    fileSeqRef.current += 1;
    setFile(null);
    setFileLoading(false);
    setFileError(null);
    setRevealed(new Set());
    setEntrySearch("");
    setEditMode(false);
    setDraft("");
    setSaving(false);
    setSaveError(null);
    setConflict(false);
    setRestartNeeded(false);
    setCompareOpen(false);
    setHistoryOpen(false);
  }, []);

  const autoSelectFromScan = useCallback(
    (sid: string, result: EnvScanResult) => {
      const currentProjectPath = selectedProjectPathRef.current;
      if (currentProjectPath) {
        const project = result.projects.find((item) => item.path === currentProjectPath);
        if (project) {
          const currentFile = selectedFilePathRef.current;
          const fileStillExists = project.envFiles.some((item) => item.path === currentFile);
          if (fileStillExists || dirtyRef.current) return;
          selectedFilePathRef.current = null;
          setSelectedFilePath(null);
          clearFileSelection();
          const firstFile = sortEnvFiles(project.envFiles)[0] ?? null;
          selectedFilePathRef.current = firstFile?.path ?? null;
          setSelectedFilePath(firstFile?.path ?? null);
          if (firstFile) void loadFileRef.current(sid, firstFile.path);
          return;
        }
        // Keep an open unsaved editor even if the project vanished from the scan.
        if (dirtyRef.current) return;
        selectedProjectPathRef.current = null;
        selectedFilePathRef.current = null;
        setSelectedProjectPath(null);
        setSelectedFilePath(null);
        clearFileSelection();
      }

      const firstProject = result.projects[0] ?? null;
      const projectPath = firstProject?.path ?? null;
      selectedProjectPathRef.current = projectPath;
      setSelectedProjectPath(projectPath);
      const firstFile = firstProject
        ? sortEnvFiles(firstProject.envFiles)[0] ?? null
        : null;
      selectedFilePathRef.current = firstFile?.path ?? null;
      setSelectedFilePath(firstFile?.path ?? null);
      if (firstFile) {
        void loadFileRef.current(sid, firstFile.path);
      }
    },
    [clearFileSelection]
  );

  const refreshAfterMutation = useCallback(
    async (sid: string, projectPath: string, preferredFilePath?: string | null) => {
      const result = await api.envScanProjects(sid);
      if (activeServerRef.current !== sid) return;
      envScanCache.set(sid, { result, fetchedAt: Date.now() });
      lastSuccessAtRef.current = Date.now();
      setScan(result);
      setScanError(null);
      const project = result.projects.find((item) => item.path === projectPath) ?? null;
      if (project) {
        selectedProjectPathRef.current = project.path;
        setSelectedProjectPath(project.path);
        const files = sortEnvFiles(project.envFiles);
        const target =
          (preferredFilePath
            ? files.find((file) => file.path === preferredFilePath)
            : null) ??
          files[0] ??
          null;
        selectedFilePathRef.current = target?.path ?? null;
        setSelectedFilePath(target?.path ?? null);
        if (target) {
          await loadFileRef.current(sid, target.path);
        } else {
          clearFileSelection();
        }
        return;
      }
      selectedProjectPathRef.current = null;
      selectedFilePathRef.current = null;
      setSelectedProjectPath(null);
      setSelectedFilePath(null);
      clearFileSelection();
      autoSelectFromScan(sid, result);
    },
    [autoSelectFromScan, clearFileSelection]
  );

  const runScan = useCallback(
    async (mode: "background" | "manual" = "background") => {
      if (!serverId || !connected) return;
      const sid = serverId;
      const seq = ++scanSeqRef.current;
      setScanning(true);
      try {
        const result = await api.envScanProjects(sid);
        if (activeServerRef.current !== sid || seq !== scanSeqRef.current) return;
        const now = Date.now();
        envScanCache.set(sid, { result, fetchedAt: now });
        lastSuccessAtRef.current = now;
        setScan(result);
        setScanError(null);
        autoSelectFromScan(sid, result);
      } catch (err) {
        if (activeServerRef.current !== sid || seq !== scanSeqRef.current) return;
        const message = extractErrorMessage(err, t);
        setScanError(message);
        if (mode === "manual") pushToast("error", message);
      } finally {
        if (activeServerRef.current === sid && seq === scanSeqRef.current) {
          setScanning(false);
        }
      }
    },
    [serverId, connected, autoSelectFromScan, pushToast, t]
  );
  runScanRef.current = runScan;

  // Lazy-open: keep the component mounted (to preserve unsaved drafts when
  // switching workspace tabs) but only scan after the page has been opened once.
  useEffect(() => {
    if (visible && !hasOpened) setHasOpened(true);
  }, [visible, hasOpened]);

  // Reset per-server state and show cached scan metadata immediately.
  useEffect(() => {
    if (!hasOpened) return;
    activeServerRef.current = serverId;
    resetSelectionState();
    if (!serverId || !connected) return;
    const cached = envScanCache.get(serverId);
    if (cached) {
      setScan(cached.result);
      lastSuccessAtRef.current = cached.fetchedAt;
      autoSelectFromScan(serverId, cached.result);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasOpened, serverId, connected]);

  // Auto-refresh every 60s while visible; refresh when opened/visible if stale.
  useEffect(() => {
    if (!visible || !hasOpened || !serverId || !connected) return;
    const checkStale = () => {
      if (document.visibilityState !== "visible") return;
      const last = lastSuccessAtRef.current;
      if (!last || Date.now() - last > SCAN_CACHE_TTL_MS) {
        void runScanRef.current("background");
      }
    };
    const initialTimer = window.setTimeout(checkStale, 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void runScanRef.current("background");
      }
    }, AUTO_REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") checkStale();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [visible, hasOpened, serverId, connected]);

  // Debounced global key search (key names only; values never leave the backend).
  useEffect(() => {
    if (leftTab !== "keys" || !serverId || !connected) return;
    const q = keyQuery.trim();
    if (!q) {
      keySearchSeqRef.current += 1;
      setKeyMatches([]);
      setKeySearching(false);
      setKeySearchError(null);
      setKeySearchTruncated(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const seq = ++keySearchSeqRef.current;
      setKeySearching(true);
      setKeySearchError(null);
      api
        .envSearchKeys(serverId, q)
        .then((res) => {
          if (seq !== keySearchSeqRef.current || activeServerRef.current !== serverId) return;
          setKeyMatches(res.matches);
          setKeySearchTruncated(res.truncated);
        })
        .catch((err) => {
          if (seq !== keySearchSeqRef.current || activeServerRef.current !== serverId) return;
          setKeyMatches([]);
          setKeySearchTruncated(false);
          setKeySearchError(extractErrorMessage(err, t));
        })
        .finally(() => {
          if (seq === keySearchSeqRef.current && activeServerRef.current === serverId) {
            setKeySearching(false);
          }
        });
    }, KEY_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [leftTab, keyQuery, serverId, connected, t]);

  // Unsaved changes guard while the raw editor has modifications.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const confirmDiscardIfDirty = async (): Promise<boolean> => {
    if (!dirtyRef.current) return true;
    return askConfirm({
      title: t("env.discardTitle"),
      message: t("env.discardMessage"),
      confirmLabel: t("env.discardConfirm"),
      danger: true,
    });
  };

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

  const handleRescan = () => {
    void runScanRef.current("manual");
  };

  const handleSelectProject = async (project: EnvProject) => {
    if (saving) return;
    if (project.path === selectedProjectPathRef.current) return;
    if (!(await confirmDiscardIfDirty())) return;
    if (!serverId) return;
    selectedProjectPathRef.current = project.path;
    setSelectedProjectPath(project.path);
    const firstFile = sortEnvFiles(project.envFiles)[0] ?? null;
    selectedFilePathRef.current = firstFile?.path ?? null;
    setSelectedFilePath(firstFile?.path ?? null);
    if (firstFile) {
      void loadFileRef.current(serverId, firstFile.path);
    } else {
      fileSeqRef.current += 1;
      setFile(null);
      setFileLoading(false);
      setFileError(null);
      setRevealed(new Set());
      setEntrySearch("");
      setEditMode(false);
      setDraft("");
      setSaving(false);
      setSaveError(null);
      setConflict(false);
    }
  };

  const handleSelectFile = async (info: EnvFileInfo) => {
    if (saving) return;
    if (info.path === selectedFilePathRef.current) return;
    if (!(await confirmDiscardIfDirty())) return;
    if (!serverId) return;
    selectedFilePathRef.current = info.path;
    setSelectedFilePath(info.path);
    void loadFileRef.current(serverId, info.path);
  };

  const handleOpenSearchMatch = async (match: EnvSearchMatch) => {
    if (saving) return;
    if (!(await confirmDiscardIfDirty())) return;
    if (!serverId) return;
    selectedProjectPathRef.current = match.projectPath;
    setSelectedProjectPath(match.projectPath);
    selectedFilePathRef.current = match.envFile;
    setSelectedFilePath(match.envFile);
    await loadFileRef.current(serverId, match.envFile, match.key);
  };

  const toggleReveal = (line: number) => {
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  };

  const handleCopyValue = async (entry: EnvEntry) => {
    try {
      await copyToClipboard(entry.value);
      pushToast("success", t("env.copiedValue", { key: entry.key }));
    } catch {
      pushToast("error", t("env.copyFailed"));
    }
  };

  const handleEdit = () => {
    if (!canEdit || !file || saving) return;
    setDraft(file.content);
    setEditMode(true);
    setSaveError(null);
    setConflict(false);
  };

  const handleCancelEdit = () => {
    if (saving) return;
    if (!file) return;
    setDraft(file.content);
    setEditMode(false);
    setSaveError(null);
    setConflict(false);
  };

  const handleSave = async () => {
    if (!canEdit || !file || !serverId || saving) return;
    const sid = serverId;
    const targetPath = file.path;
    const expectedHash = file.hash;
    const content = draft;
    const seq = fileSeqRef.current;
    setSaving(true);
    setSaveError(null);
    setConflict(false);
    try {
      const updated = await api.envSaveFile(sid, targetPath, content, expectedHash);
      if (activeServerRef.current !== sid || seq !== fileSeqRef.current) return;
      setFile(updated);
      setDraft(updated.content);
      setEditMode(false);
      setConflict(false);
      setSaveError(null);
      setRestartNeeded(true);
      pushToast(
        "success",
        t("env.savedToast", {
          name: updated.path.split("/").pop() ?? updated.path,
        })
      );
    } catch (err) {
      if (activeServerRef.current !== sid || seq !== fileSeqRef.current) return;
      const raw = extractErrorMessage(err);
      const isConflict = /changed on the server|reload the file/i.test(raw);
      if (isConflict) {
        setConflict(true);
        setSaveError(t("env.conflictError"));
      } else {
        const message = extractErrorMessage(err, t);
        setSaveError(message);
        pushToast("error", message);
      }
    } finally {
      if (activeServerRef.current === sid && seq === fileSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const handleReloadFile = async () => {
    if (!serverId || !selectedFilePathRef.current || saving) return;
    if (!(await confirmDiscardIfDirty())) return;
    const sid = serverId;
    const path = selectedFilePathRef.current;
    await loadFileRef.current(sid, path);
  };

  const openNewFileModal = async () => {
    if (!canEdit || !selectedProject || saving || newFileBusy) return;
    if (!(await confirmDiscardIfDirty())) return;
    const example = envFiles.find((info) => isExampleEnvFile(info));
    setNewFileName("");
    setNewFileTemplate(example?.path ?? "__blank__");
    setNewFileError(null);
    setNewFileOpen(true);
  };

  const handleCreateFile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId || !selectedProject || newFileBusy) return;
    const name = newFileName.trim();
    if (!ENV_FILE_NAME_RE.test(name)) {
      setNewFileError(t("env.invalidFileName"));
      return;
    }
    const targetPath = joinRemotePath(selectedProject.path, name);
    if (envFiles.some((info) => info.path === targetPath)) {
      setNewFileError(t("env.fileExists"));
      return;
    }
    setNewFileBusy(true);
    setNewFileError(null);
    try {
      let content = "";
      if (newFileTemplate !== "__blank__") {
        const source = await api.envReadFile(serverId, newFileTemplate);
        content = source.content;
      }
      await api.envCreateFile(serverId, targetPath, content);
      await refreshAfterMutation(serverId, selectedProject.path, targetPath);
      setNewFileOpen(false);
      pushToast("success", t("env.createdToast", { name }));
    } catch (err) {
      setNewFileError(extractErrorMessage(err, t));
    } finally {
      setNewFileBusy(false);
    }
  };

  const openRenameFileModal = async () => {
    if (!canEdit || !file || saving || renameFileBusy) return;
    if (!(await confirmDiscardIfDirty())) return;
    setRenameFileName(fileNameOf(file.path));
    setRenameFileError(null);
    setRenameFileOpen(true);
  };

  const handleRenameFile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serverId || !file || !selectedProject || renameFileBusy) return;
    const name = renameFileName.trim();
    if (!ENV_FILE_NAME_RE.test(name)) {
      setRenameFileError(t("env.invalidFileName"));
      return;
    }
    const parentDir = file.path.slice(0, file.path.lastIndexOf("/")) || "/";
    const targetPath = joinRemotePath(parentDir, name);
    if (targetPath === file.path) {
      setRenameFileError(t("env.renameSame"));
      return;
    }
    if (envFiles.some((info) => info.path === targetPath)) {
      setRenameFileError(t("env.fileExists"));
      return;
    }
    setRenameFileBusy(true);
    setRenameFileError(null);
    try {
      await api.envRenameFile(serverId, file.path, targetPath);
      await refreshAfterMutation(serverId, selectedProject.path, targetPath);
      setRenameFileOpen(false);
      pushToast("success", t("env.renamedFileToast", { name }));
    } catch (err) {
      setRenameFileError(extractErrorMessage(err, t));
    } finally {
      setRenameFileBusy(false);
    }
  };

  const handleDeleteFile = async () => {
    if (!canEdit || !file || !selectedProject || !serverId || saving || fileDeleting) return;
    if (!(await confirmDiscardIfDirty())) return;
    const name = fileNameOf(file.path);
    const confirmed = await askConfirm({
      title: t("env.deleteTitle", { name }),
      message: t("env.deleteMessage"),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (!confirmed) return;
    setFileDeleting(true);
    try {
      await api.envDeleteFile(serverId, file.path);
      await refreshAfterMutation(serverId, selectedProject.path, null);
      pushToast("success", t("env.deletedToast", { name }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err, t));
    } finally {
      setFileDeleting(false);
    }
  };

  if (!visible) return null;

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <FileKey2 className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">{t("sec.env")}</h3>
          <p className="mt-1 text-xs text-muted">
            {server
              ? translate(lang, "diagnostics.nameIsOffline", { name: server.name })
              : t("common.selectServer")}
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
              <span>{t("common.connectSsh")}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <FileKey2 className="size-4 shrink-0 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">{t("sec.env")}</h1>
          <span className="truncate text-xs text-muted">{server.name}</span>
          {scan && (
            <span className="text-[11px] text-muted" title={t("env.autoRefreshHint")}>
              {t("env.lastScan", { time: formatRelativeScanTime(scan.scannedAt, lang) })}
            </span>
          )}
          {scanning && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted">
              <Loader2 className="size-3 animate-spin" />
              <span>{t("env.scanning")}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRescan}
            title={t("env.autoRefreshHint")}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className={`size-3.5 ${scanning ? "animate-spin" : ""}`} />
            <span>{t("env.rescan")}</span>
          </button>
        </div>
      </div>

      {scan && scanError && (
        <div className="mx-5 mt-3 flex items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
          <span className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">
              {t("env.cachedWarning", { error: scanError })}
            </span>
          </span>
          <button
            type="button"
            onClick={handleRescan}
            disabled={scanning}
            className="shrink-0 cursor-pointer underline underline-offset-2 disabled:cursor-default disabled:opacity-60"
          >
            {t("env.retry")}
          </button>
        </div>
      )}

      {!scan && scanning ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-primary" />
          <span>{t("env.scanning")}</span>
        </div>
      ) : !scan ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-md rounded-xl border border-border bg-surface p-7">
            <FileKey2 className="mx-auto mb-3 size-8 text-muted" />
            <p className="text-xs text-muted">{scanError ?? t("env.scanFailed")}</p>
            <button
              type="button"
              onClick={handleRescan}
              disabled={scanning}
              className="np-btn mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-60"
            >
              <RefreshCw className="size-3.5" />
              <span>{t("env.retry")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-5 lg:flex-row">
          {/* Project list */}
          <div className="flex max-h-64 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:max-h-none lg:w-80">
            <div className="space-y-2 border-b border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="seg-track inline-flex rounded-lg p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLeftTab("projects")}
                    className={`h-7 cursor-pointer rounded-md px-2.5 font-medium transition ${
                      leftTab === "projects"
                        ? "seg-active"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {t("env.projects")} ({scan.projects.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeftTab("keys")}
                    className={`h-7 cursor-pointer rounded-md px-2.5 font-medium transition ${
                      leftTab === "keys"
                        ? "seg-active"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {t("env.keysTab")}
                  </button>
                </div>
                {scanning && <Loader2 className="size-3.5 animate-spin text-muted" />}
              </div>
              {leftTab === "projects" ? (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                  <input
                    value={projectSearch}
                    onChange={(event) => setProjectSearch(event.target.value)}
                    placeholder={t("env.searchProjectsPlaceholder")}
                    className="np-input h-8 w-full rounded-lg pl-8 pr-8 text-xs"
                  />
                  {projectSearch && (
                    <button
                      type="button"
                      onClick={() => setProjectSearch("")}
                      title={t("env.clearSearch")}
                      aria-label={t("env.clearSearch")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                  <input
                    value={keyQuery}
                    onChange={(event) => setKeyQuery(event.target.value)}
                    placeholder={t("env.keySearchPlaceholder")}
                    className="np-input h-8 w-full rounded-lg pl-8 pr-8 text-xs"
                  />
                  {keyQuery && (
                    <button
                      type="button"
                      onClick={() => setKeyQuery("")}
                      title={t("env.clearSearch")}
                      aria-label={t("env.clearSearch")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
              {leftTab === "keys" ? (
                !keyQuery.trim() ? (
                  <div className="px-3 py-8 text-center text-xs text-muted">
                    <FileKey2 className="mx-auto mb-2 size-5 text-muted" />
                    <p>{t("env.keySearchHint")}</p>
                  </div>
                ) : keySearching ? (
                  <div className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-muted">
                    <Loader2 className="size-3.5 animate-spin text-primary" />
                    <span>{t("vault.loading")}</span>
                  </div>
                ) : keySearchError ? (
                  <p className="rounded-lg border border-danger/30 bg-danger-bg p-2.5 text-[11px] text-danger">
                    {keySearchError}
                  </p>
                ) : keyMatches.length === 0 ? (
                  <p className="px-3 py-8 text-center text-xs text-muted">
                    {t("env.keySearchNoResults")}
                  </p>
                ) : (
                  <>
                    {keyMatches.map((match, index) => (
                      <button
                        key={`${match.envFile}:${match.line}:${match.key}:${index}`}
                        type="button"
                        onClick={() => void handleOpenSearchMatch(match)}
                        className="w-full cursor-pointer rounded-lg border border-transparent p-2 text-left transition-colors hover:bg-item-hover"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono-code text-xs font-semibold text-foreground">
                            {match.key}
                          </span>
                          <span className="shrink-0 font-mono-code text-[10px] text-muted">
                            L{match.line}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono-code text-[11px] text-muted">
                          {match.projectName} · {fileNameOf(match.envFile)}
                        </div>
                      </button>
                    ))}
                    {keySearchTruncated && (
                      <p className="px-2 py-2 text-[11px] text-warning">
                        {t("env.keySearchTruncated", { count: keyMatches.length })}
                      </p>
                    )}
                  </>
                )
              ) : scan.projects.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-muted">
                  <FolderSearch className="mx-auto mb-2 size-5 text-muted" />
                  <p>{t("env.noProjects")}</p>
                  <p className="mt-1 text-[11px]">
                    {t("env.scanRootsHint", { roots: scan.roots.join(", ") || "—" })}
                  </p>
                  <button
                    type="button"
                    onClick={handleRescan}
                    disabled={scanning}
                    className="np-btn mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-60"
                  >
                    <RefreshCw className="size-3.5" />
                    <span>{t("env.rescan")}</span>
                  </button>
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-muted">
                  <p>{t("env.noMatchingProjects")}</p>
                  <button
                    type="button"
                    onClick={() => setProjectSearch("")}
                    className="np-btn mt-3 inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-[11px]"
                  >
                    {t("env.clearSearch")}
                  </button>
                </div>
              ) : (
                filteredProjects.map((project) => {
                  const isSelected = selectedProjectPath === project.path;
                  return (
                    <button
                      key={project.path}
                      type="button"
                      onClick={() => void handleSelectProject(project)}
                      className={`w-full cursor-pointer rounded-lg border p-2 text-left transition-colors ${
                        isSelected
                          ? "border-primary/40 bg-primary-light"
                          : "border-transparent hover:bg-item-hover"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`truncate text-xs font-semibold ${
                            isSelected ? "text-primary" : "text-foreground"
                          }`}
                        >
                          {project.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted">
                          {t("env.envFileCount", { count: project.envFiles.length })}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 truncate font-mono-code text-[11px] text-muted"
                        title={project.path}
                      >
                        {project.path}
                      </div>
                      {project.types.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {project.types.map((type) => (
                            <span
                              key={type}
                              className="rounded bg-secondary px-1.5 py-0.5 font-mono-code text-[10px] text-muted"
                            >
                              {type}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Project detail */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
            {!selectedProject ? (
              <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border bg-surface/50 p-8 text-xs text-muted">
                {t("env.selectProject")}
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-border bg-surface">
                  <div className="border-b border-border px-4 py-2.5">
                    <div
                      className="truncate font-mono-code text-xs font-semibold text-foreground"
                      title={selectedProject.path}
                    >
                      {selectedProject.path}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                      <span>{selectedProject.name}</span>
                      {selectedProject.types.map((type) => (
                        <span
                          key={type}
                          className="rounded bg-secondary px-1.5 py-0.5 font-mono-code text-[10px] text-muted"
                        >
                          {type}
                        </span>
                      ))}
                    </div>
                  </div>
                  {envFiles.length > 0 && (
                    <div className="flex items-center gap-2 px-3 py-2">
                      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                        {envFiles.map((info) => {
                          const active = info.path === selectedFilePath;
                          return (
                            <button
                              key={info.path}
                              type="button"
                              onClick={() => void handleSelectFile(info)}
                              className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 font-mono-code text-xs transition-colors ${
                                active
                                  ? "bg-tab-selected font-medium text-foreground"
                                  : "text-muted hover:bg-item-hover hover:text-foreground"
                              }`}
                            >
                              <FileText className="size-3.5 shrink-0" />
                              <span>{info.name}</span>
                              {isExampleEnvFile(info) && (
                                <span className="rounded bg-warning-bg px-1.5 py-0.5 font-sans text-[10px] font-medium text-warning">
                                  {t("env.exampleBadge")}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => void openNewFileModal()}
                          title={t("env.newFile")}
                          className="np-btn inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium"
                        >
                          <Plus className="size-3" />
                          <span>{t("env.newFile")}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {envFiles.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border bg-surface/50 p-8 text-xs text-muted">
                    {t("env.noEnvFiles")}
                  </div>
                ) : !selectedFilePath ? (
                  <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border bg-surface/50 p-8 text-xs text-muted">
                    {t("env.selectEnvFile")}
                  </div>
                ) : fileLoading ? (
                  <div className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-surface p-8 text-xs text-muted">
                    <Loader2 className="size-4 animate-spin text-primary" />
                    <span>{t("env.loadingFile")}</span>
                  </div>
                ) : fileError ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-danger/30 bg-danger-bg p-8 text-center text-xs text-danger">
                    <p className="max-w-md break-words">{fileError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        if (serverId && selectedFilePath) {
                          void loadFileRef.current(serverId, selectedFilePath);
                        }
                      }}
                      className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                    >
                      <RefreshCw className="size-3.5" />
                      <span>{t("env.reload")}</span>
                    </button>
                  </div>
                ) : file ? (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span
                          className="truncate font-mono-code text-xs font-semibold text-foreground"
                          title={file.path}
                        >
                          {file.path}
                        </span>
                        {editMode && dirty && (
                          <span className="rounded bg-warning-bg px-1.5 py-0.5 text-[10px] font-medium text-warning">
                            {t("env.unsaved")}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!canEdit && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] text-muted"
                            title={t("env.readOnlyHint")}
                          >
                            <Lock className="size-3" />
                            <span>{t("env.readOnlyHint")}</span>
                          </span>
                        )}
                        {editMode ? (
                          <>
                            <button
                              type="button"
                              onClick={handleCancelEdit}
                              disabled={saving}
                              className="np-btn inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {t("common.cancel")}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSave()}
                              disabled={!canEdit || saving || !dirty}
                              title={!canEdit ? t("env.readOnlyHint") : undefined}
                              className="np-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {saving ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <Save className="size-3.5" />
                              )}
                              <span>{saving ? t("env.saving") : t("common.save")}</span>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setCompareOpen(true)}
                              disabled={saving || envFiles.length < 2}
                              title={t("env.compare")}
                              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <GitCompare className="size-3.5" />
                              <span>{t("env.compare")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setHistoryOpen(true)}
                              disabled={saving}
                              title={t("env.historyTitle")}
                              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <History className="size-3.5" />
                              <span>{t("env.history")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleEdit}
                              disabled={!canEdit}
                              title={!canEdit ? t("env.readOnlyHint") : t("env.editRaw")}
                              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Pencil className="size-3.5" />
                              <span>{t("env.editRaw")}</span>
                            </button>
                            {canEdit && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void openRenameFileModal()}
                                  disabled={saving || fileDeleting}
                                  title={t("env.renameFile")}
                                  aria-label={t("env.renameFile")}
                                  className="cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
                                >
                                  <Pencil className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteFile()}
                                  disabled={saving || fileDeleting}
                                  title={t("env.deleteFile")}
                                  aria-label={t("env.deleteFile")}
                                  className="cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-danger-bg hover:text-danger disabled:cursor-default disabled:opacity-40"
                                >
                                  {fileDeleting ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="size-3.5" />
                                  )}
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {saveError && (
                      <div className="mx-4 mt-3 flex items-start justify-between gap-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                        <span className="min-w-0 flex-1 break-words">{saveError}</span>
                        {conflict && (
                          <button
                            type="button"
                            onClick={() => void handleReloadFile()}
                            disabled={saving}
                            className="shrink-0 cursor-pointer underline underline-offset-2 disabled:cursor-default disabled:opacity-60"
                          >
                            {t("env.reload")}
                          </button>
                        )}
                      </div>
                    )}

                    {restartNeeded && (
                      <div className="mx-4 mt-3 flex items-start justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                        <span className="flex min-w-0 items-start gap-2">
                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                          <span className="min-w-0">{t("env.restartNeeded")}</span>
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveSection("services")}
                            className="cursor-pointer underline underline-offset-2"
                          >
                            {t("env.openServices")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRestartNeeded(false)}
                            title={t("common.close")}
                            aria-label={t("common.close")}
                            className="cursor-pointer rounded p-0.5 hover:bg-warning-bg/60"
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {file.issues.length > 0 && (
                      <div className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                        <div className="flex items-center gap-1.5 font-medium">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          <span>{t("env.parseIssues", { count: file.issues.length })}</span>
                        </div>
                        <ul className="mt-1.5 space-y-1">
                          {file.issues.map((issue, index) => (
                            <li key={`${issue.line}-${index}`} className="flex gap-2">
                              <span className="shrink-0 font-mono-code opacity-80">
                                {t("env.lineNumber", { line: issue.line })}
                              </span>
                              <span className="break-words">{issue.message}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {editMode ? (
                      <div className="min-h-0 flex-1 p-4">
                        <div className="term-panel h-[420px] overflow-hidden rounded-lg">
                          <Editor
                            value={draft}
                            onChange={(value) => setDraft(value ?? "")}
                            language={guessMonacoLanguage(file.path)}
                            theme="vs-dark"
                            options={{
                              readOnly: !canEdit || saving,
                              domReadOnly: !canEdit || saving,
                              minimap: { enabled: false },
                              fontSize: 12,
                              wordWrap: "on",
                              automaticLayout: true,
                            }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="relative min-w-[180px] max-w-sm flex-1">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                            <input
                              value={entrySearch}
                              onChange={(event) => setEntrySearch(event.target.value)}
                              placeholder={t("env.searchEntriesPlaceholder")}
                              className="np-input h-8 w-full rounded-lg pl-8 pr-8 text-xs"
                            />
                            {entrySearch && (
                              <button
                                type="button"
                                onClick={() => setEntrySearch("")}
                                title={t("env.clearSearch")}
                                aria-label={t("env.clearSearch")}
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                              >
                                <X className="size-3.5" />
                              </button>
                            )}
                          </div>
                          <span className="text-[11px] text-muted">
                            {t("env.entriesCount", { count: file.entries.length })}
                          </span>
                        </div>

                        {file.entries.length === 0 ? (
                          <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border bg-background/40 p-8 text-center text-xs text-muted">
                            {t("env.noEntries")}
                          </div>
                        ) : filteredEntries.length === 0 ? (
                          <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-background/40 p-8 text-center text-xs text-muted">
                            <span>{t("env.noMatchingEntries")}</span>
                            <button
                              type="button"
                              onClick={() => setEntrySearch("")}
                              className="np-btn inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-[11px]"
                            >
                              {t("env.clearSearch")}
                            </button>
                          </div>
                        ) : (
                          <div className="max-h-[520px] overflow-auto rounded-lg border border-border">
                            <table className="w-full border-collapse text-left text-xs">
                              <thead className="sticky top-0 z-10 bg-secondary text-[11px] uppercase tracking-wide text-muted">
                                <tr>
                                  <th className="w-12 px-3 py-2 font-medium">
                                    {t("env.lineColumn")}
                                  </th>
                                  <th className="px-3 py-2 font-medium">
                                    {t("env.keyColumn")}
                                  </th>
                                  <th className="px-3 py-2 font-medium">
                                    {t("env.valueColumn")}
                                  </th>
                                  <th className="w-20 px-3 py-2 text-right font-medium">
                                    {t("env.actionsColumn")}
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredEntries.map((entry) => {
                                  const secret = SECRET_KEY_RE.test(entry.key);
                                  const isRevealed = revealed.has(entry.line);
                                  const masked = secret && !isRevealed;
                                  return (
                                    <tr
                                      key={entry.line}
                                      className="border-t border-border hover:bg-item-hover"
                                    >
                                      <td className="px-3 py-1.5 align-top font-mono-code text-[11px] text-muted">
                                        {entry.line}
                                      </td>
                                      <td className="px-3 py-1.5 align-top font-mono-code font-medium text-foreground">
                                        {entry.key}
                                      </td>
                                      <td className="max-w-md break-all px-3 py-1.5 align-top font-mono-code text-foreground/90">
                                        {masked ? (
                                          <span
                                            className="select-none tracking-widest text-muted"
                                            aria-label={t("env.maskedValue")}
                                          >
                                            ••••••••
                                          </span>
                                        ) : entry.value ? (
                                          entry.value
                                        ) : (
                                          <span className="text-muted">—</span>
                                        )}
                                      </td>
                                      <td className="px-3 py-1.5 align-top">
                                        <div className="flex items-center justify-end gap-0.5">
                                          {secret && (
                                            <button
                                              type="button"
                                              onClick={() => toggleReveal(entry.line)}
                                              title={
                                                masked
                                                  ? t("env.showValue")
                                                  : t("env.hideValue")
                                              }
                                              aria-label={
                                                masked
                                                  ? t("env.showValue")
                                                  : t("env.hideValue")
                                              }
                                              className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-secondary hover:text-foreground"
                                            >
                                              {masked ? (
                                                <Eye className="size-3.5" />
                                              ) : (
                                                <EyeOff className="size-3.5" />
                                              )}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => void handleCopyValue(entry)}
                                            title={t("env.copyValue")}
                                            aria-label={t("env.copyValue")}
                                            className="cursor-pointer rounded p-1 text-muted transition-colors hover:bg-secondary hover:text-foreground"
                                          >
                                            <ClipboardCopy className="size-3.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}

      {compareOpen && file && serverId && envFiles.length > 1 && (
        <EnvCompareModal
          serverId={serverId}
          currentFile={file}
          envFiles={envFiles}
          onClose={() => setCompareOpen(false)}
        />
      )}

      {historyOpen && file && serverId && (
        <EnvHistoryModal
          serverId={serverId}
          file={file}
          canEdit={canEdit}
          onClose={() => setHistoryOpen(false)}
          onRestored={async () => {
            const sid = serverId;
            const path = file.path;
            await loadFileRef.current(sid, path);
            if (activeServerRef.current === sid) setRestartNeeded(true);
          }}
        />
      )}

      {newFileOpen && selectedProject && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => {
            if (!newFileBusy) {
              setNewFileOpen(false);
              setNewFileError(null);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-surface-overlay shadow-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <span className="text-sm font-semibold text-foreground">
                {t("env.newFileTitle")}
              </span>
              <button
                type="button"
                onClick={() => {
                  setNewFileOpen(false);
                  setNewFileError(null);
                }}
                disabled={newFileBusy}
                aria-label={t("common.close")}
                className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
              >
                <X className="size-4" />
              </button>
            </div>
            <form onSubmit={handleCreateFile} className="space-y-3 p-5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-foreground">
                  {t("env.fileName")}
                </label>
                <input
                  autoFocus
                  value={newFileName}
                  onChange={(event) => setNewFileName(event.target.value)}
                  placeholder=".env.local"
                  className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                />
                <p className="text-[11px] text-muted">{t("env.fileNameHint")}</p>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-foreground">
                  {t("env.template")}
                </label>
                <select
                  value={newFileTemplate}
                  onChange={(event) => setNewFileTemplate(event.target.value)}
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                >
                  <option value="__blank__">{t("env.blankTemplate")}</option>
                  {envFiles.map((info) => (
                    <option key={info.path} value={info.path}>
                      {t("env.duplicateFrom", { name: info.name })}
                    </option>
                  ))}
                </select>
              </div>
              {newFileError && <p className="text-xs text-danger">{newFileError}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setNewFileOpen(false);
                    setNewFileError(null);
                  }}
                  disabled={newFileBusy}
                  className="np-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-40"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={newFileBusy}
                  className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-40"
                >
                  {newFileBusy && <Loader2 className="size-3.5 animate-spin" />}
                  <span>{t("env.create")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {renameFileOpen && file && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => {
            if (!renameFileBusy) {
              setRenameFileOpen(false);
              setRenameFileError(null);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-surface-overlay shadow-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <span className="text-sm font-semibold text-foreground">
                {t("env.renameFileTitle")}
              </span>
              <button
                type="button"
                onClick={() => {
                  setRenameFileOpen(false);
                  setRenameFileError(null);
                }}
                disabled={renameFileBusy}
                aria-label={t("common.close")}
                className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
              >
                <X className="size-4" />
              </button>
            </div>
            <form onSubmit={handleRenameFile} className="space-y-3 p-5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-foreground">
                  {t("env.fileName")}
                </label>
                <input
                  autoFocus
                  value={renameFileName}
                  onChange={(event) => setRenameFileName(event.target.value)}
                  className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                />
                <p className="text-[11px] text-muted">{t("env.fileNameHint")}</p>
              </div>
              {renameFileError && (
                <p className="text-xs text-danger">{renameFileError}</p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setRenameFileOpen(false);
                    setRenameFileError(null);
                  }}
                  disabled={renameFileBusy}
                  className="np-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-40"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={renameFileBusy}
                  className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:cursor-default disabled:opacity-40"
                >
                  {renameFileBusy && <Loader2 className="size-3.5 animate-spin" />}
                  <span>{t("common.save")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
