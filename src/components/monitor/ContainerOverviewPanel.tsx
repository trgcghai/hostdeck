import { useEffect } from "react";
import { ArrowUpRight, Play, RefreshCw, RotateCcw, Square, Trash2 } from "lucide-react";
import { useContainerOverview } from "../../hooks/useContainerQueries";
import { extractErrorMessage } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { ContainerEngine } from "../../lib/containerService";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

const actionIcons = { start: Play, restart: RotateCcw, stop: Square, remove: Trash2 };
type ContainerAction = keyof typeof actionIcons;

interface Props {
  engine: ContainerEngine;
  serverId: string;
}

export function ContainerOverviewPanel({ engine, serverId }: Props) {
  const { t } = useT();
  // MonitorView mounts these panels only for a connected server.
  const { query, actions } = useContainerOverview(serverId, engine, true);
  const overview = query.data;
  const setCount = useAppStore((state) => engine === "docker" ? state.setDockerCount : state.setPodmanCount);
  const setActiveSection = useAppStore((state) => state.setActiveSection);
  const pushToast = useAppStore((state) => state.pushToast);
  useEffect(() => {
    if (overview) setCount(serverId, overview.containers.length);
  }, [overview, serverId, setCount]);

  async function handleAction(id: string, name: string, action: ContainerAction) {
    if (action === "remove") {
      const confirmed = await useAppStore.getState().askConfirm({
        title: t("containers.removeConfirm", { name }),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!confirmed) return;
    }
    try {
      await actions.containerAction.mutateAsync([serverId, id, action]);
      pushToast("success", t("monitor.containerActionCompleted", { action: t(`containers.action.${action}`) }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err, t));
    }
  }

  const totalContainers = overview?.containers.length ?? 0;
  const runningContainers = overview?.containers.filter((c) => c.state === "running").length ?? 0;
  let emptyMessage = t("monitor.loadingContainers");
  if (query.isError) emptyMessage = t("monitor.containerLoadFailed", { engine: t(`sec.${engine}`) });
  if (overview) {
    emptyMessage = engine === "podman" && !overview.installed
      ? t("containers.unavailable")
      : t("containers.noContainers");
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <h2 className="text-sm font-semibold text-foreground">
          {t(`sec.${engine}`)}
          {totalContainers > 0 && ` (${runningContainers}/${totalContainers} ${t("dash.running")})`}
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title={t("common.refresh")}
            aria-label={`${t("common.refresh")} ${t(`sec.${engine}`)}`}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-item-hover disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            title={`${t("dash.manage")} ${t(`sec.${engine}`)}`}
            aria-label={`${t("dash.manage")} ${t(`sec.${engine}`)}`}
            onClick={() => setActiveSection(engine)}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-primary hover:bg-item-hover"
          >
            <ArrowUpRight className="size-4" />
          </button>
        </div>
      </div>

      {overview && overview.containers.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs font-medium text-muted">
                <th className="px-5 py-2.5">{t("containers.container")}</th>
                <th className="px-3 py-2.5 whitespace-nowrap">{t("containers.ports")}</th>
                <th className="px-3 py-2.5 whitespace-nowrap">{t("dash.memory")}</th>
                <th className="px-3 py-2.5 whitespace-nowrap">{t("fw.status")}</th>
                <th className="px-5 py-2.5 text-right whitespace-nowrap">{t("containers.actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {overview.containers.slice(0, 6).map((c) => {
                const isRunning = c.state === "running";
                const rowActions: ContainerAction[] = isRunning ? ["restart", "stop", "remove"] : ["start", "remove"];

                return (
                  <tr key={c.id} className="transition-colors hover:bg-surface-hover">
                    <td className="px-5 py-3 font-medium whitespace-nowrap text-foreground">
                      {c.name}
                    </td>
                    <td className="max-w-35 truncate px-3 py-3 font-mono-code text-xs text-muted">
                      {c.ports || "-"}
                    </td>
                    <td className="px-3 py-3 text-xs whitespace-nowrap tabular-nums text-foreground">
                      {c.memUsage ? c.memUsage.split("/")[0].trim() : "0 MB"}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <StatusBadge tone={isRunning ? "success" : "error"}>
                        {isRunning ? (t("agent.running")) : c.state}
                      </StatusBadge>
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        {rowActions.map((action) => {
                          const Icon = actionIcons[action];
                          const label = `${t(`containers.action.${action}`)} ${c.name}`;
                          return (
                            <button
                              key={action}
                              type="button"
                              title={label}
                              aria-label={label}
                              disabled={actions.containerAction.isPending}
                              onClick={() => void handleAction(c.id, c.name, action)}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg bg-secondary hover:bg-secondary-hover disabled:opacity-50"
                            >
                              <Icon className={`size-3.5 ${action === "remove" || action === "stop" ? "text-danger" : action === "start" ? "text-success" : ""}`} />
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex h-36 items-center justify-center text-sm text-muted">
          {emptyMessage}
        </div>
      )}
    </section>
  );
}
