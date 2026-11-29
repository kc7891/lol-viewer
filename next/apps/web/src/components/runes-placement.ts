/**
 * Where the reasons popover of the Runes row goes (M-044, M-045). External pages are native views painted above all HTML, so the
 * popover never goes below the pane header's bottom edge (= the native view's top). It opens upward from the row; when the
 * space above the row is too small for its content (the row is on the header's second line now), it is moved down just
 * enough to fit, overlapping the header (HTML) but never the native view.
 */
export type PopoverPlacement = { left: number; bottom: number; maxHeight: number; width: number };

export function reasonsPopoverPlacement(
  anchor: { left: number; top: number }, // the .runes-group rect
  viewport: { width: number; height: number },
  floorY: number, // the pane header's bottom = the native view's top
  contentHeight: number, // the popover's scrollHeight (0 on the first pass)
  width = 420,
): PopoverPlacement {
  const w = Math.max(0, Math.min(width, viewport.width - 16));
  const bottomY = Math.min(floorY - 2, Math.max(anchor.top - 4, 8 + contentHeight));
  return { left: Math.max(8, Math.min(anchor.left, viewport.width - w - 8)), bottom: viewport.height - bottomY, maxHeight: Math.max(0, bottomY - 8), width: w };
}
