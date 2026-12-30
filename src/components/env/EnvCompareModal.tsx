import React, { useEffect, useMemo, useState } from "react";
import { GitCompare, Loader2, X } from "lucide-react";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { EnvFileContent, EnvFileInfo } from "../../lib/types";

interface Props {
  serverId: string;
  currentFile: EnvFileContent;
  envFiles: EnvFileInfo[];
  onClose: () => void;
}

function isExampleName(name: string): boolean {
  return /example|sample|template/i.test(name);
}

function fileNameOf(path: string): string {
  return path.split("/").pop() ?? path;
}

const KeyList: React.FC<{ keys: string[]; tone: "danger" | "warning" | "neutral" }> = ({
  keys,
  tone,
}) => {
  const toneClass =
    tone === "danger"
      ? "bg-danger-bg text-danger"
      : tone === "warning"
      ? "bg-warning-bg text-warning"
      : "bg-secondary text-muted";
  return (
    <div className="flex flex-wrap gap-1.5">
      {keys.map((key) => (
        <span
          key={key}
          className={`rounded-md px-2 py-0.5 font-mono-code text-[11px] ${toneClass}`}
        >
          {key}
        </span>
      ))}
    </div>
  );
};

export const EnvCompareModal: React.FC<Props> = ({
  serverId,
  currentFile,
  envFiles,
  onClose,
}) => {
  const { t } = useT();
  const options = useMemo(
    () => envFiles.filter((file) => file.path !== currentFile.path),
    [envFiles, currentFile.path]
  );
  const [baselinePath, setBaselinePath] = useState<string>(() => {
    const example = options.find((file) => isExampleName(file.name));
    return example?.path ?? options[0]?.path ?? "";
  });
  const [baseline, setBaseline] = useState<EnvFileContent | null>(null);
  const [loading, setLoading] = useState(Boolean(baselinePath));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!baselinePath) {
      setBaseline(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .envReadFile(serverId, baselinePath)
      .then((data) => {
        if (!cancelled) setBaseline(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setBaseline(null);
        setError(extractErrorMessage(err, t));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, baselinePath, t]);

  const diff = useMemo(() => {
    if (!baseline) return null;
    const currentKeys = new Map<string, string>();
    for (const entry of currentFile.entries) {
      if (!currentKeys.has(entry.key)) currentKeys.set(entry.key, entry.value);
    }
    const baselineKeys = new Set<string>();
    for (const entry of baseline.entries) baselineKeys.add(entry.key);
    const compareNames = (a: string, b: string) => a.localeCompare(b);
    const missing = [...baselineKeys]
      .filter((key) => !currentKeys.has(key))
      .sort(compareNames);
    const extra = [...currentKeys.keys()]
      .filter((key) => !baselineKeys.has(key))
      .sort(compareNames);
    const empty = [...currentKeys.entries()]
      .filter(([, value]) => value.trim() === "")
      .map(([key]) => key)
      .sort(compareNames);
    const matched = [...currentKeys.keys()].filter((key) =>
      baselineKeys.has(key)
    ).length;
    return { missing, extra, empty, matched };
  }, [baseline, currentFile.entries]);

  const noDifferences =
    diff !== null &&
    diff.missing.length === 0 &&
    diff.extra.length === 0 &&
    diff.empty.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <GitCompare className="size-4 shrink-0 text-primary" />
            <span className="text-sm font-semibold text-foreground">
              {t("env.compareTitle")}
            </span>
            <span className="truncate font-mono-code text-[11px] text-muted">
              {fileNameOf(currentFile.path)}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {options.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted">
              {t("env.compareNoTargets")}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted">{t("env.compareAgainst")}</span>
                <select
                  value={baselinePath}
                  onChange={(event) => setBaselinePath(event.target.value)}
                  className="np-input h-8 min-w-0 rounded-lg px-2 font-mono-code text-xs"
                >
                  {options.map((file) => (
                    <option key={file.path} value={file.path}>
                      {file.name}
                    </option>
                  ))}
                </select>
              </div>

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted">
                  <Loader2 className="size-4 animate-spin text-primary" />
                  <span>{t("env.loadingFile")}</span>
                </div>
              ) : error ? (
                <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                  {error}
                </div>
              ) : diff ? (
                <>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span className="rounded-md bg-success-bg px-2 py-1 text-success">
                      {t("env.compareMatched", { count: diff.matched })}
                    </span>
                    <span className="rounded-md bg-danger-bg px-2 py-1 text-danger">
                      {t("env.compareMissingCount", { count: diff.missing.length })}
                    </span>
                    <span className="rounded-md bg-warning-bg px-2 py-1 text-warning">
                      {t("env.compareExtraCount", { count: diff.extra.length })}
                    </span>
                    <span className="rounded-md bg-secondary px-2 py-1 text-muted">
                      {t("env.compareEmptyCount", { count: diff.empty.length })}
                    </span>
                  </div>

                  {noDifferences && (
                    <p className="rounded-lg border border-success/30 bg-success-bg px-3 py-2 text-xs text-success">
                      {t("env.compareNoDiff")}
                    </p>
                  )}

                  {diff.missing.length > 0 && (
                    <section className="space-y-2">
                      <div>
                        <h3 className="text-xs font-semibold text-danger">
                          {t("env.compareMissingTitle")}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {t("env.compareMissingHint")}
                        </p>
                      </div>
                      <KeyList keys={diff.missing} tone="danger" />
                    </section>
                  )}

                  {diff.extra.length > 0 && (
                    <section className="space-y-2">
                      <div>
                        <h3 className="text-xs font-semibold text-warning">
                          {t("env.compareExtraTitle")}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {t("env.compareExtraHint")}
                        </p>
                      </div>
                      <KeyList keys={diff.extra} tone="warning" />
                    </section>
                  )}

                  {diff.empty.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-xs font-semibold text-foreground">
                        {t("env.compareEmptyTitle")}
                      </h3>
                      <KeyList keys={diff.empty} tone="neutral" />
                    </section>
                  )}
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
