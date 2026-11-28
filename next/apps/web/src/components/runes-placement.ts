/**
 * Where the reasons popover of the Runes row goes (M-044). External pages are native views painted above all HTML, so the
 * popover opens upward from the row: nothing above the row (the top bar, the headers, the sidebar) is a native view.
 */
export type PopoverPlacement = { left: number; bottom: number; maxHeight: number; width: number };

export function reasonsPopoverPlacement(
  anchor: { left: number; top: number },
  viewport: { width: number; height: number },
  width = 360,
): PopoverPlacement {
  const w = Math.max(0, Math.min(width, viewport.width - 16));
  return {
    left: Math.max(8, Math.min(anchor.left, viewport.width - w - 8)),
    bottom: viewport.height - anchor.top + 4,
    maxHeight: Math.max(0, anchor.top - 8),
    width: w,
  };
}
