import { translate } from "../../lib/translations";
import React, { useState } from "react";
import { ShieldAlert, ShieldQuestion, Check, X, Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";

export const HostKeyModal: React.FC = () => {
  const { hostKeyPrompt, setHostKeyPrompt, refreshServers, pushToast } = useAppStore();
  const { lang } = useT();
  const [busy, setBusy] = useState(false);

  if (!hostKeyPrompt) return null;

  const isMismatch = hostKeyPrompt.result.hostKeyStatus === "mismatch";

  const handleTrust = async () => {
    setBusy(true);
    try {
      const res =
        hostKeyPrompt.action === "connect"
          ? await api.connectServer(hostKeyPrompt.serverId, true)
          : await api.testConnection(hostKeyPrompt.serverId, true);
      await refreshServers();
      setHostKeyPrompt(null);
      if (res.ok) {
        pushToast(
          "success",
          translate(lang, "hostKeyModal.hostKeySavedConnectedToServernameLatencymsMs", { serverName: hostKeyPrompt.serverName, latencyMs: res.latencyMs })
        );
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-modal">
        <div className="flex items-start gap-3">
          <div
            className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${
              isMismatch ? "bg-error-bg text-error-strong" : "bg-warning-bg text-warning"
            }`}
          >
            {isMismatch ? <ShieldAlert className="size-4" /> : <ShieldQuestion className="size-4" />}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">
              {isMismatch
                ? translate(lang, "hostKeyModal.sshHostKeyChanged")
                : translate(lang, "hostKeyModal.verifySshHostKey")}
            </h3>
            <p className="mt-1 text-xs text-muted">
              {isMismatch
                ? translate(lang, "hostKeyModal.fingerprintForServernameDiffersFromTheSavedKey", { serverName: hostKeyPrompt.serverName })
                : translate(lang, "hostKeyModal.firstConnectionToServernameConfirmSha256Below", { serverName: hostKeyPrompt.serverName })}
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          <div className="rounded-xl bg-background p-3">
            <div className="mb-1 text-[11px] font-medium text-muted">SHA-256</div>
            <div className="break-all font-mono-code text-xs text-foreground">
              {hostKeyPrompt.result.fingerprint || "—"}
            </div>
          </div>

          {isMismatch && hostKeyPrompt.result.previousFingerprint && (
            <div className="rounded-xl bg-error-bg p-3">
              <div className="mb-1 text-[11px] font-medium text-error-strong">
                {translate(lang, "hostKeyModal.previous")}
              </div>
              <div className="break-all font-mono-code text-xs text-error-strong">
                {hostKeyPrompt.result.previousFingerprint}
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setHostKeyPrompt(null)}
            disabled={busy}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-secondary px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <X className="size-3.5" />
            {translate(lang, "common.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void handleTrust()}
            disabled={busy}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
              isMismatch
                ? "bg-danger-bg text-danger hover:bg-danger-bg-hover"
                : "bg-primary text-primary-foreground hover:bg-primary-hover"
            }`}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
            {isMismatch
              ? translate(lang, "hostKeyModal.replaceKey")
              : translate(lang, "hostKeyModal.trust")}
          </button>
        </div>
      </div>
    </div>
  );
};
