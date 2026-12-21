import { ContainerView } from "../containers/ContainerView";
import { useAppStore } from "../../stores/appStore";

export function DockerView() {
  const serverId = useAppStore((state) => state.selectedServerId);
  return <ContainerView key={serverId} engine="docker" />;
}
