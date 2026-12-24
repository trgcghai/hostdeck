import { useEffect } from "react";
import { checkInterval, useUpdateStore } from "../stores/updateStore";

export function useAppUpdate() {
  const lastAttempt = useUpdateStore((state) => state.lastAttempt);
  const check = useUpdateStore((state) => state.check);
  useEffect(() => {
    const elapsed = Date.now() - lastAttempt;
    const delay = elapsed < 0 ? 0 : Math.max(0, checkInterval - elapsed);
    const timer = window.setTimeout(() => void check(), Math.max(1500, delay));
    return () => window.clearTimeout(timer);
  }, [lastAttempt, check]);
}
