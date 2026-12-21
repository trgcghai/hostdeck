import { ContainerView } from "../containers/ContainerView";
import { useAppStore } from "../../stores/appStore";

export function PodmanView() {
  const serverId = useAppStore((state) => state.selectedServerId);
  return <ContainerView key={serverId} engine="podman" />;
}
