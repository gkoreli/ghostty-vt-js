import { readHostContentBox } from './geometry.ts';

type Box = { width: number; height: number };

export function hasArea(box: Box): boolean {
  return box.width > 0 && box.height > 0;
}

/**
 * An empty host and a hidden document independently suspend painting. Keep the last
 * usable measurement in TerminalGeometry. A collapsed pane has no grid to propose.
 */
export function watchHostSurface(
  root: HTMLElement,
  initial: Box,
  suspend: () => void,
  layout: (box: Box) => void,
): () => void {
  const page = root.ownerDocument;
  const read = readHostContentBox(root);
  let box = initial;
  // open() has already sized a visible canvas. ResizeObserver also reports that box on first delivery.
  let applied = !page.hidden && hasArea(initial) ? initial : undefined;
  let frame: number | undefined;
  let stopped = false;
  let growthStreak = 0;
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }
  function update(next: Box) {
    if (stopped) return;
    const previous = box;
    box = next;
    if (page.hidden || !hasArea(box)) {
      growthStreak = 0;
      // A suspended surface needs a new backing store even when it returns at the same size.
      applied = undefined;
      // Background documents can stop delivering frames altogether.
      cancel();
      suspend();
      return;
    }

    if (applied && box.width === applied.width && box.height === applied.height) {
      growthStreak = 0;
      cancel();
      return;
    }

    // An absolutely positioned canvas cannot grow its host. Keep the feedback
    // breaker in case a layout regression reintroduces a cycle.
    growthStreak = box.height > previous.height ? growthStreak + 1 : 0;
    if (growthStreak >= 20) {
      if (growthStreak === 20) console.error('[ghostty-vt] host resize feedback loop detected', { host: box });
      cancel();
      return;
    }
    // Coalesce observations and keep layout writes out of observer delivery.
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (stopped || page.hidden || !hasArea(box)) return;
      // A failed remount can leave the surface only partly configured. Allow the next
      // observation to retry, even if it reports the same size as the attempted layout.
      const target = box;
      applied = undefined;
      layout(target);
      if (target === box && !page.hidden) applied = target;
    });
  }

  // Layout may have changed while observer delivery was paused.
  const visibility = () => update(page.hidden ? box : read());
  const observer = new ResizeObserver(entries => {
    const size = entries[entries.length - 1]?.contentBoxSize?.[0];
    update(size ? { width: size.inlineSize, height: size.blockSize } : read());
  });
  observer.observe(root);
  page.addEventListener('visibilitychange', visibility);
  return () => {
    stopped = true;
    observer.disconnect();
    page.removeEventListener('visibilitychange', visibility);
    cancel();
  };
}
