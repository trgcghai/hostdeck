import { useEffect, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { DockerOverview } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

const clients = {
  docker: { overview: api.dockerOverview, action: api.dockerContainerAction },
  podman: { overview: api.podmanOverview, action: api.podmanContainerAction },
};

interface Props {
  engine: keyof typeof clients;
  serverId: string;
}

export function ContainerOverviewPanel({ engine, serverId }: Props) {
  const { t } = useT();
  const client = clients[engine];
  const setCount = useAppStore((state) => engine === "docker" ? state.setDockerCount : state.setPodmanCount);
  const setActiveSection = useAppStore((state) => state.setActiveSection);
  const pushToast = useAppStore((state) => state.pushToast);
  const [overview, setOverview] = useState<DockerOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyContainer, setBusyContainer] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    client.overview(serverId).then((result) => {
      if (!active) return;
      setOverview(result);
      setCount(serverId, result.containers.length);
    }).catch(() => {
      if (active) setLoadFailed(true);
    });
    return () => { active = false; };
  }, [client, serverId, setCount]);

  async function handleAction(id: string, action: "restart" | "start") {
    setBusyContainer(id);
    try {
      await client.action(serverId, id, action);
      const result = await client.overview(serverId);
      setOverview(result);
      setCount(serverId, result.containers.length);
      pushToast("success", t("monitor.containerActionCompleted", { action: t(`containers.action.${action}`) }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err, t));
    } finally {
      setBusyContainer(null);
    }
  }

  const totalContainers = overview?.containers.length ?? 0;
  const runningContainers = overview?.containers.filter((c) => c.state === "running").length ?? 0;
  let emptyMessage = t("monitor.loadingContainers");
  if (loadFailed) emptyMessage = t("monitor.containerLoadFailed", { engine: t(`sec.${engine}`) });
  if (overview) {
    emptyMessage = engine === "podman" && !overview.installed
      ? t("containers.unavailable")
      : t("containers.noContainers");
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <h2 className="text-sm font-semibold text-foreground">
          {t(`sec.${engine}`)} ({runningContainers}/{totalContainers} {t("dash.running")})
        </h2>
        <button
          type="button"
          onClick={() => setActiveSection(engine)}
          className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2 text-xs font-medium text-primary hover:bg-item-hover"
        >
          {t("dash.manage")}
        </button>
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
                      <button
                        type="button"
                        disabled={busyContainer !== null}
                        onClick={() =>
                          void handleAction(
                            c.id,
                            isRunning ? "restart" : "start"
                          )
                        }
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover disabled:opacity-50"
                      >
                        {isRunning ? (
                          <RotateCcw className="size-3.5 text-muted" />
                        ) : (
                          <Play className="size-3.5 text-success" />
                        )}
                        <span>{isRunning ? t("dash.restart") : t("dash.start")}</span>
                      </button>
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
