import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { clients, type ContainerEngine } from "../lib/containerService";

const readOptions = {
  retry: false,
  refetchOnWindowFocus: false,
  networkMode: "always",
} as const;

function useContainerMutation<Args extends [string, ...unknown[]], Result>(
  engine: ContainerEngine,
  action: (...args: Args) => Promise<Result>,
) {
  const cache = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (args: Args) => action(...args),
    onSuccess: async (result, [serverId]) => {
      if (result && typeof result === "object" && "exitCode" in result && result.exitCode !== 0) return;
      await cache.invalidateQueries({ queryKey: ["containers", serverId, engine] });
    },
  });
}

export function useContainerOverview(serverId: string, engine: ContainerEngine, connected: boolean) {
  const client = clients[engine];
  const query = useQuery({
    ...readOptions,
    queryKey: ["containers", serverId, engine, "overview"],
    queryFn: () => client.overview(serverId),
    enabled: connected,
    staleTime: 30_000,
    gcTime: 300_000,
  });
  const actions = {
    containerAction: useContainerMutation(engine, client.containerAction),
    pruneSystem: useContainerMutation(engine, client.pruneSystem),
    deployCompose: useContainerMutation(engine, client.deployCompose),
    pullImage: useContainerMutation(engine, client.pullImage),
    removeImage: useContainerMutation(engine, client.removeImage),
    composeAction: useContainerMutation(engine, client.composeAction),
  };
  return { query, actions };
}

export function useContainerDetails(serverId: string, engine: ContainerEngine, id: string,
  visible: boolean, panel: string, follow: boolean) {
  const logs = panel === "logs";
  return useQuery({
    ...readOptions,
    queryKey: ["containers", serverId, engine, panel, id, ...(logs ? [120] : [])],
    enabled: visible && Boolean(id) && (logs || panel === "inspect" || panel === "env"),
    queryFn: () => logs ? clients[engine].containerLogs(serverId, id, 120)
      : api.containerInspect(serverId, engine, id, panel === "env"),
    staleTime: logs ? 2500 : 0,
    gcTime: logs ? 60_000 : 0,
    refetchInterval: visible && logs && follow ? 2500 : false,
  });
}
