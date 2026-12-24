import { api } from "./api";

export const clients = {
  docker: {
    overview: api.dockerOverview,
    containerAction: api.dockerContainerAction,
    containerLogs: api.dockerContainerLogs,
    pruneSystem: api.dockerPruneSystem,
    deployCompose: api.dockerDeployCompose,
    pullImage: api.dockerPullImage,
    removeImage: api.dockerRemoveImage,
    composeAction: api.dockerComposeAction,
  },
  podman: {
    overview: api.podmanOverview,
    containerAction: api.podmanContainerAction,
    containerLogs: api.podmanContainerLogs,
    pruneSystem: api.podmanPruneSystem,
    deployCompose: api.podmanDeployCompose,
    pullImage: api.podmanPullImage,
    removeImage: api.podmanRemoveImage,
    composeAction: api.podmanComposeAction,
  },
};

export type ContainerEngine = keyof typeof clients;
