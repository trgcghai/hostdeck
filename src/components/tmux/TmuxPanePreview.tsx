import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Copy,
  Eye,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { translate } from "../../lib/translations";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { parseAnsi, type AnsiLine, type AnsiStyle } from "../../lib/ansi";
import type { TmuxPane } from "../../lib/types";

interface Props {
  serverId: string;
  pane: TmuxPane | null;
}

const CAPTURE_LINES = 200;
const LIVE_INTERVAL_MS = 2500;
const HISTORY_LIMIT = 20;

const SPECIAL_KEYS: Array<{ key: string; label: string }> = [
  { key: "escape", label: "Esc" },
  { key: "ctrl_c", label: "Ctrl+C" },
  { key: "ctrl_d", label: "Ctrl+D" },
  { key: "tab", label: "Tab" },
  { key: "backspace", label: "⌫" },
  { key: "up", label: "↑" },
  { key: "down", label: "↓" },
  { key: "left", label: "←" },
  { key: "right", label: "→" },
  { key: "enter", label: "Enter" },
];

const DEFAULT_FOREGROUND = "#e6edf3";
const DEFAULT_BACKGROUND = "#0d0f14";

function spanStyle(style: AnsiStyle): React.CSSProperties {
  const css: React.CSSProperties = {};
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.65;
  if (style.italic) css.fontStyle = "italic";
  if (style.underline || style.strike) {
    css.textDecoration = [
      style.underline ? "underline" : "",
      style.strike ? "line-through" : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  const foreground = style.inverse
    ? style.backgroundColor ?? DEFAULT_BACKGROUND
    : style.color;
  const background = style.inverse
    ? style.color ?? DEFAULT_FOREGROUND
    : style.backgroundColor;
  if (foreground) css.color = foreground;
  if (background) css.backgroundColor = background;
  return css;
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

function renderLine(line: AnsiLine, key: number) {
  return (
    <div key={key} className="whitespace-pre-wrap break-words">
      {line.spans.length === 0 ? (
        <span>{"\u00a0"}</span>
      ) : (
        line.spans.map((span, index) => (
          <span key={index} style={spanStyle(span.style)}>
            {span.text}
          </span>
        ))
      )}
    </div>
  );
}

export const TmuxPanePreview: React.FC<Props> = ({ serverId, pane }) => {
  const { lang, pushToast } = useAppStore();
  const paneId = pane?.id ?? null;

  const [preview, setPreview] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [captureNonce, setCaptureNonce] = useState(0);
  const [live, setLive] = useState(true);
  const [filter, setFilter] = useState("");
  const [atBottom, setAtBottom] = useState(true);

  const [sendText, setSendText] = useState("");
  const [sendEnter, setSendEnter] = useState(true);
  const [sending, setSending] = useState(false);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [historyDraft, setHistoryDraft] = useState("");

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const captureLoadingRef = useRef(false);
  const historyByPaneRef = useRef<Record<string, string[]>>({});
  const historyKey = pane ? `${serverId}:${pane.id}` : null;

  useEffect(() => {
    setPreview("");
    setPreviewError(null);
    setFilter("");
    setSendText("");
    setHistoryIndex(null);
    setHistoryDraft("");
    atBottomRef.current = true;
    setAtBottom(true);
  }, [serverId, paneId]);

  useEffect(() => {
    if (!paneId) {
      captureLoadingRef.current = false;
      setPreview("");
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    captureLoadingRef.current = true;
    setPreviewLoading(true);
    api
      .tmuxCapturePane(serverId, paneId, CAPTURE_LINES)
      .then((text) => {
        if (cancelled) return;
        setPreview(text);
        setPreviewError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreview("");
        setPreviewError(extractErrorMessage(err));
      })
      .finally(() => {
        if (cancelled) return;
        captureLoadingRef.current = false;
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
      captureLoadingRef.current = false;
    };
  }, [serverId, paneId, captureNonce]);

  const requestCapture = useCallback(() => {
    setCaptureNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!live || !paneId) return;
    const tick = () => {
      if (document.visibilityState === "visible" && !captureLoadingRef.current) {
        requestCapture();
      }
    };
    const timer = window.setInterval(tick, LIVE_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible" && !captureLoadingRef.current) {
        requestCapture();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [live, paneId, requestCapture]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (atBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [preview]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = 0;
  }, [filter]);

  const allLines = useMemo(() => parseAnsi(preview), [preview]);
  const query = filter.trim().toLowerCase();
  const visibleLines = useMemo(
    () =>
      query
        ? allLines.filter((line) => line.text.toLowerCase().includes(query))
        : allLines,
    [allLines, query]
  );

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
  };

  const scrollToBottom = () => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const handleCopy = async () => {
    const text = allLines.map((line) => line.text).join("\n");
    try {
      await copyToClipboard(text);
      pushToast("success", translate(lang, "tmux.copied"));
    } catch {
      pushToast("error", translate(lang, "tmux.copyFailed"));
    }
  };

  const recordHistory = (key: string, text: string) => {
    if (!text.trim()) return;
    const previous = historyByPaneRef.current[key] ?? [];
    const next =
      previous[previous.length - 1] === text
        ? previous
        : [...previous, text];
    historyByPaneRef.current = {
      ...historyByPaneRef.current,
      [key]: next.slice(-HISTORY_LIMIT),
    };
  };

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pane || !historyKey || (!sendText && !sendEnter)) return;
    setSending(true);
    try {
      await api.tmuxSendKeys(serverId, pane.id, sendText, sendEnter);
      recordHistory(historyKey, sendText);
      setSendText("");
      setHistoryIndex(null);
      setHistoryDraft("");
      requestCapture();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const handleSendKey = async (key: string) => {
    if (!pane) return;
    setSendingKey(key);
    try {
      await api.tmuxSendKey(serverId, pane.id, key);
      requestCapture();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSendingKey(null);
    }
  };

  const navigateHistory = (direction: "older" | "newer") => {
    if (!historyKey) return;
    const list = historyByPaneRef.current[historyKey] ?? [];
    if (list.length === 0) return;
    if (direction === "older") {
      if (historyIndex === null) {
        setHistoryDraft(sendText);
        const next = list.length - 1;
        setHistoryIndex(next);
        setSendText(list[next]);
      } else if (historyIndex > 0) {
        const next = historyIndex - 1;
        setHistoryIndex(next);
        setSendText(list[next]);
      }
      return;
    }
    if (historyIndex === null) return;
    if (historyIndex < list.length - 1) {
      const next = historyIndex + 1;
      setHistoryIndex(next);
      setSendText(list[next]);
    } else {
      setHistoryIndex(null);
      setSendText(historyDraft);
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
      return;
    }
    const noModifier = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (event.key === "ArrowUp" && noModifier) {
      const atStart =
        event.currentTarget.selectionStart === 0 &&
        event.currentTarget.selectionEnd === 0;
      if (historyIndex !== null || atStart) {
        event.preventDefault();
        navigateHistory("older");
      }
      return;
    }
    if (event.key === "ArrowDown" && noModifier && historyIndex !== null) {
      event.preventDefault();
      navigateHistory("newer");
    }
  };

  const hasPreview = allLines.length > 0;
  const previewEmpty =
    !previewError && !hasPreview && !previewLoading;

  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <Eye className="size-3.5 shrink-0 text-muted" />
          <span className="font-semibold text-foreground">
            {translate(lang, "tmux.preview")}
          </span>
          {pane && (
            <span className="truncate font-mono-code text-[11px] text-muted">
              {pane.id} · {pane.currentCommand} · {pane.width}×{pane.height}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLive((value) => !value)}
            disabled={!pane}
            title={translate(
              lang,
              live ? "tmux.liveOnTitle" : "tmux.liveOffTitle"
            )}
            className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors ${
              live
                ? "bg-success-bg text-success"
                : "border border-border bg-surface text-muted hover:text-foreground"
            }`}
          >
            {live ? <Pause className="size-3" /> : <Play className="size-3" />}
            <span>{translate(lang, "tmux.live")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!pane || !hasPreview}
            title={translate(lang, "tmux.copy")}
            aria-label={translate(lang, "tmux.copy")}
            className="cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
          >
            <Copy className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={requestCapture}
            disabled={!pane || previewLoading}
            title={translate(lang, "tmux.capture")}
            aria-label={translate(lang, "tmux.capture")}
            className="cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-40"
          >
            <RefreshCw
              className={`size-3.5 ${previewLoading ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </div>

      {pane ? (
        <>
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={translate(lang, "tmux.filterPlaceholder")}
                className="np-input h-7 w-full rounded-md pl-7 pr-7 text-[11px]"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  aria-label={translate(lang, "common.close")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
            <span className="shrink-0 font-mono-code text-[11px] text-muted">
              {query
                ? `${visibleLines.length}/${allLines.length}`
                : allLines.length}
            </span>
          </div>

          <div className="relative flex min-h-[240px] flex-1 flex-col overflow-hidden">
            <div
              ref={scrollRef}
              onScroll={handleScroll}
              className="term-panel h-full min-h-[240px] max-h-[420px] flex-1 overflow-auto p-4"
            >
              {previewError ? (
                <div className="text-xs text-danger">{previewError}</div>
              ) : query && visibleLines.length === 0 && hasPreview ? (
                <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-[#8b949e]">
                  {translate(lang, "tmux.noMatchingLines")}
                </div>
              ) : previewEmpty ? (
                <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-[#8b949e]">
                  {translate(lang, "tmux.previewEmpty")}
                </div>
              ) : (
                <div className="font-mono-code text-xs leading-relaxed text-[#e6edf3]">
                  {visibleLines.length === 0 && previewLoading ? (
                    <div className="flex h-full min-h-[180px] items-center justify-center text-[#8b949e]">
                      {translate(lang, "vault.loading")}
                    </div>
                  ) : (
                    visibleLines.map((line, index) => renderLine(line, index))
                  )}
                </div>
              )}
            </div>

            {!atBottom && hasPreview && !previewError && (
              <button
                type="button"
                onClick={scrollToBottom}
                title={translate(lang, "tmux.scrollToBottom")}
                aria-label={translate(lang, "tmux.scrollToBottom")}
                className="absolute bottom-3 right-3 inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-surface-overlay px-2.5 py-1 text-[11px] text-foreground shadow-popover transition-colors hover:bg-item-hover"
              >
                <ChevronDown className="size-3.5" />
                <span>{translate(lang, "tmux.scrollToBottom")}</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2">
            {SPECIAL_KEYS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => void handleSendKey(item.key)}
                disabled={sendingKey !== null}
                title={translate(lang, "tmux.sendKey", { key: item.label })}
                className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2 font-mono-code text-[11px] text-muted transition-colors hover:bg-item-hover hover:text-foreground disabled:cursor-default disabled:opacity-50"
              >
                {sendingKey === item.key ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  item.label
                )}
              </button>
            ))}
          </div>

          <form
            onSubmit={handleSend}
            className="space-y-2 border-t border-border p-3"
          >
            <textarea
              value={sendText}
              onChange={(event) => {
                setSendText(event.target.value);
                setHistoryIndex(null);
              }}
              onKeyDown={handleInputKeyDown}
              rows={2}
              placeholder={translate(lang, "tmux.sendPlaceholder")}
              className="np-input w-full resize-y rounded-lg px-2.5 py-1.5 font-mono-code text-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={sendEnter}
                  onChange={(event) => setSendEnter(event.target.checked)}
                  className="accent-primary"
                />
                <span>{translate(lang, "tmux.pressEnter")}</span>
              </label>
              <button
                type="submit"
                disabled={sending || (!sendText && !sendEnter)}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                {sending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Send className="size-3.5" />
                )}
                <span>{translate(lang, "tmux.send")}</span>
              </button>
            </div>
          </form>
        </>
      ) : (
        <div className="flex min-h-[240px] flex-1 items-center justify-center p-6 text-xs text-muted">
          {translate(lang, "tmux.noPaneSelected")}
        </div>
      )}
    </div>
  );
};
