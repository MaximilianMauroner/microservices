import { useEffect, useState } from "react";

/** How much of the screen the on-screen keyboard covers, so a sheet can sit on top of it. */
export function useKeyboard(active: boolean): { inset: number; height: number } | undefined {
  const [state, setState] = useState<{ inset: number; height: number }>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      setState(inset > 80 ? { inset, height: viewport.height } : undefined);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      setState(undefined);
    };
  }, [active]);
  return state;
}
