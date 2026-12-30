import React, { useEffect, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import {
  Clock,
  History,
  Loader2,
  Lock,
  RotateCcw,
  X,
} from "lucide-react";
import { useT } from "../../lib/i18n";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatDateTime, guessMonacoLanguage } from "../../lib/format";
import type { ConfigBackupRecord, EnvFileContent } from "../../lib/types";

interface Props {
  serverId: string;
  file: EnvFileContent;
  canEdit: boolean;
  onClose: () => void;
  onRestored: () => Promise<void> | void;
}

export const EnvHistoryModal: React.FC<Props> = ({
  serverId,
  file,
  canEdit,
  onClose,
  onRestored,
}) => {
  const { t } = useT();
  const { askConfirm, pushToast } = useAppStore();
  const [backups, setBackups] = useState<ConfigBackupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedId(null);
    api
      .listConfigBackups(serverId, file.path)
      .then((list) => {
        if (cancelled) return;
        setBackups(list);
        setSelectedId(list[0]?.id ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setBackups([]);
        setError(extractErrorMessage(err, t));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, file.path, t]);

  const selectedBackup = backups.find((backup) => backup.id === selectedId) ?? null;

  const handleRestore = async (backup: ConfigBackupRecord) => {
    if (!canEdit || restoringId) return;
    const confirmed = await askConfirm({
      title: t("env.restoreConfirmTitle"),
      message: t("env.restoreConfirmMessage", {
        time: formatDateTime(backup.createdAt),
      }),
      confirmLabel: t("env.restoreConfirm"),
      danger: true,
    });
    if (!confirmed) return;
    setRestoringId(backup.id);
    try {
      await api.restoreConfigBackup(backup.id);
      pushToast("success", t("env.restoredToast"));
      await onRestored();
      onClose();
    } catch (err) {
      pushToast("error", extractErrorMessage(err, t));
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => {
        if (!restoringId) onClose();
      }}
    >
      <div
        className="flex h-[78vh] max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <History className="size-4 shrink-0 text-primary" />
            <span className="text-sm font-semibold text-foreground">
              {t("env.historyTitle")}
            </span>
            <span className="truncate font-mono-code text-[11px] text-muted" title={file.path}>
              {file.path}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(restoringId)}
            aria-label={t("common.close")}
            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <aside className="w-64 shrink-0 space-y-2 overflow-y-auto border-r border-border p-3">
            <div className="text-[11px] font-medium text-muted">
              {t("env.historySnapshots")}
            </div>
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted">
                <Loader2 className="size-3.5 animate-spin text-primary" />
                <span>{t("vault.loading")}</span>
              </div>
            ) : error ? (
              <p className="rounded-lg border border-danger/30 bg-danger-bg p-2.5 text-[11px] text-danger">
                {error}
              </p>
            ) : backups.length === 0 ? (
              <p className="rounded-lg bg-background p-3 text-[11px] text-muted">
                {t("env.noBackups")}
              </p>
            ) : (
              backups.map((backup) => {
                const selected = backup.id === selectedId;
                return (
                  <button
                    key={backup.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setSelectedId(backup.id)}
                    className={`w-full cursor-pointer rounded-lg border p-2.5 text-left transition-colors ${
                      selected
                        ? "border-primary/40 bg-primary-light"
                        : "border-transparent hover:bg-item-hover"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-mono-code text-[11px] text-foreground">
                      <Clock className="size-3 shrink-0 text-muted" />
                      <span className="truncate">
                        {formatDateTime(backup.createdAt)}
                      </span>
                    </div>
                    {backup.note && (
                      <div className="mt-1 truncate text-[10px] text-muted" title={backup.note}>
                        {backup.note}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selectedBackup ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate font-mono-code text-[11px] text-foreground">
                      {formatDateTime(selectedBackup.createdAt)}
                    </div>
                    <div className="truncate text-[10px] text-muted">
                      {t("env.historyDiffHint")}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {!canEdit && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] text-muted"
                        title={t("env.readOnlyHint")}
                      >
                        <Lock className="size-3" />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRestore(selectedBackup)}
                      disabled={!canEdit || Boolean(restoringId)}
                      title={!canEdit ? t("env.readOnlyHint") : undefined}
                      className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {restoringId === selectedBackup.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="size-3.5" />
                      )}
                      <span>{t("env.restoreConfirm")}</span>
                    </button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 p-3">
                  <div className="h-full overflow-hidden rounded-lg border border-border">
                    <DiffEditor
                      original={selectedBackup.content}
                      modified={file.content}
                      language={guessMonacoLanguage(file.path)}
                      theme="vs-dark"
                      options={{
                        readOnly: true,
                        originalEditable: false,
                        minimap: { enabled: false },
                        fontSize: 12,
                      }}
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted">
                {loading ? t("vault.loading") : t("env.noBackups")}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
