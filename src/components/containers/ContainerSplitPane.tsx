import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../lib/i18n";

const minTable = 160;
const minInspector = 144;
const divider = 12;

export function ContainerSplitPane({ children }: { children: [ReactNode, ReactNode] }) {
  const { t } = useT();
  const layout = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; y: number; height: number } | null>(null);
  const [preferred, setPreferred] = useState(256);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const node = layout.current!;
    const measure = () => setAvailable(node.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const maxInspector = Math.max(minInspector, available - minTable - divider);
  const clamp = (value: number) => Math.min(maxInspector, Math.max(minInspector, value));
  const height = clamp(preferred);
  const [table, inspector] = children;
  return (
    <div
      ref={layout}
      className="grid flex-1 min-h-0 overflow-y-auto"
      style={{ gridTemplateRows: `minmax(${minTable}px, 1fr) ${divider}px ${height}px` }}
    >
      {table}
      <div
        role="separator"
        tabIndex={0}
        aria-label={t("containers.resizeInspector")}
        aria-orientation="horizontal"
        aria-valuemin={minInspector}
        aria-valuemax={maxInspector}
        aria-valuenow={height}
        title={t("containers.resizeInspector")}
        className="group flex cursor-row-resize touch-none select-none items-center justify-center rounded focus-visible:outline-primary"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, y: event.clientY, height };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.pointer === event.pointerId) {
            setPreferred(clamp(start.height + start.y - event.clientY));
          }
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={(event) => {
          const targets: Record<string, number> = {
            ArrowUp: height + 16, ArrowDown: height - 16, Home: minInspector, End: maxInspector,
          };
          if (Object.hasOwn(targets, event.key)) {
            event.preventDefault();
            setPreferred(clamp(targets[event.key]));
          }
        }}
      >
        <span className="h-1 w-10 rounded-full bg-border-strong group-hover:bg-primary group-focus-visible:bg-primary" />
      </div>
      {inspector}
    </div>
  );
}
