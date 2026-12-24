import { useState } from "react";
import { api } from "../../lib/api";
import { installedVersion, releasesUrl } from "../../lib/appUpdates";
import { useT } from "../../lib/i18n";
import { useUpdateStore } from "../../stores/updateStore";

export function UpdatesPanel() {
  const { t } = useT();
  const { available, skipped, checking, hasResult, manualError, check, skip } = useUpdateStore();
  const [linkFailed, setLinkFailed] = useState(false);
  const button = "np-btn rounded px-3 py-1.5 text-xs disabled:opacity-50";
  return (
    <section className="rounded-xl border border-border bg-surface p-4 space-y-3">
      <h2 className="text-xs font-semibold">{t("updates.title")}</h2>
      <p className="text-xs text-muted">{t("updates.installed", { version: installedVersion })}</p>
      <div aria-live="polite" className="text-xs">
        {available && <p>{t("updates.available", { version: available })}</p>}
        {checking ? t("updates.checking") : manualError ? t("updates.failed")
          : hasResult && !available ? t("updates.current") : null}
        {linkFailed && <p>{t("updates.openFailed")}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={checking} onClick={() => void check(true)}>{t("updates.check")}</button>
        {available && <>
          <button type="button" className={button} onClick={async () => {
            setLinkFailed(false);
            try { await api.openExternalUrl(`${releasesUrl}/tag/${encodeURIComponent(available)}`); }
            catch { setLinkFailed(true); }
          }}>{t("updates.view")}</button>
          <button type="button" className={button} disabled={available === skipped} onClick={skip}>
            {t(available === skipped ? "updates.skipped" : "updates.skip")}
          </button>
        </>}
      </div>
    </section>
  );
}
