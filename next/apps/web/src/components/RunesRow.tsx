import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { runeReadiness, runeResultMessage } from "@lol-viewer/core";
import type { RuneBuildTab } from "@lol-viewer/protocol";
import { useBridge, useMatchState, useViewStatus } from "../bridge/context.tsx";
import { useRunesStatus } from "../state/runes.ts";
import type { ToastKind } from "../state/toasts.tsx";
import { IconCopy, IconInfo, IconRefresh, IconRunes, IconWarn } from "../ui/icons.tsx";
import { reasonsPopoverPlacement, type PopoverPlacement } from "./runes-placement.ts";

const CLOSE_DELAY_MS = 150;

export type RunesRowProps = {
  viewId: string;
  /** viewerUrl() of the viewer: used while the view has no status yet. */
  fallbackUrl: string | null;
  notify: (text: string, kind?: ToastKind) => void;
  copy: (text: string) => void;
  /** Stories: start in the "Applying…" state of this build. */
  initialApplying?: RuneBuildTab | null;
  /** Stories: start in the "Reloading…" state. */
  initialReloading?: boolean;
  /** Stories: start with the popover open (pinned). */
  initialOpen?: boolean;
  /** Stories: start with the pointer on this button (its summary beside the buttons). */
  initialHover?: RuneBuildTab | null;
};

/**
 * The Runes area of a viewer pane header (setting runeImport, M-044, M-045): the Highest Win and Most Common buttons, Reload when
 * the page's data cannot be read, why a button is blocked (⚠) or worth a note (ⓘ), and a popover with every reason (or both
 * builds' summaries). Everything it shows comes from core.runeReadiness.
 */
export function RunesRow({
  viewId,
  fallbackUrl,
  notify,
  copy,
  initialApplying = null,
  initialReloading = false,
  initialOpen = false,
  initialHover = null,
}: RunesRowProps) {
  const bridge = useBridge();
  const api = bridge.runes;
  const match = useMatchState();
  const view = useViewStatus(viewId);
  const runes = useRunesStatus(api);
  const [applying, setApplying] = useState<RuneBuildTab | null>(initialApplying);
  const [reloading, setReloading] = useState(initialReloading);
  const [pointer, setPointer] = useState<RuneBuildTab | null>(initialHover);

  const r = runeReadiness({
    connection: match.connection,
    phase: match.phase,
    myChampionId: match.self?.championId ?? null,
    view: view ? { url: view.url, failed: view.status === "error" } : null,
    fallbackUrl,
    runes,
    viewId,
    applying,
    reloading,
    hover: pointer,
  });
  const firstBlock = r.reasons.find((x) => x.kind === "block");
  const summaries = r.buttons.filter((b) => b.ready);

  const ids = useId();
  const detailId = `${ids}-detail`;
  const listId = `${ids}-list`;
  const group = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(initialOpen);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPopover = r.reasons.length > 0 || summaries.length > 0;
  const open = hasPopover && (hover || focus || pinned);
  const [place, setPlace] = useState<PopoverPlacement | null>(null);
  const statusIcon = useRef<HTMLSpanElement>(null);
  const [intoPopover, setIntoPopover] = useState(false);

  const cancelClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const enter = () => {
    cancelClose();
    setHover(true);
  };
  const leave = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setHover(false), CLOSE_DELAY_MS);
  };
  useEffect(() => cancelClose, [cancelClose]);

  // Position: above the row, re-computed while open (the window or a scroller moves).
  const measure = useCallback(() => {
    const el = group.current;
    if (!el) return;
    const a = el.getBoundingClientRect();
    const floorY = el.closest(".pane-head")?.getBoundingClientRect().bottom ?? a.top;
    setPlace(
      reasonsPopoverPlacement({ left: a.left, top: a.top }, { width: window.innerWidth, height: window.innerHeight }, floorY, pop.current?.scrollHeight ?? 0),
    );
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, measure, r.reasons.length]);
  // Second pass: the popover's own height is only known once it is shown.
  useLayoutEffect(() => {
    if (open && place) measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, place === null]);

  // Opened from the keyboard: focus goes to the popover's button; Esc brings it back to the icon.
  useEffect(() => {
    if (!intoPopover || !open) return;
    setIntoPopover(false);
    pop.current?.querySelector<HTMLElement>(".runes-popover-copy")?.focus();
  }, [intoPopover, open]);

  // Esc closes everything; a click outside the row and the popover unpins.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pop.current?.contains(document.activeElement)) statusIcon.current?.focus();
      setHover(false);
      setFocus(false);
      setPinned(false);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (group.current?.contains(t) || pop.current?.contains(t)) return;
      setPinned(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const apply = (build: RuneBuildTab) => {
    const btn = r.buttons.find((x) => x.build === build)!;
    if (btn.disabled || !api) return;
    setApplying(build);
    api.apply({ viewId, build }).then(
      (result) => {
        const m = runeResultMessage(result);
        notify(m.text, m.kind);
      },
      () => notify("The League Client did not answer. Nothing was changed.", "warn"),
    ).finally(() => setApplying(null));
  };
  const reload = () => {
    if (r.reloadDisabled || !api) return;
    setReloading(true);
    api.reload({ viewId }).catch(() => {}).finally(() => setReloading(false));
  };

  const StatusIcon = r.icon === "warn" ? IconWarn : IconInfo;

  return (
    <div
      className="runes-row"
      data-mode={r.mode}
      data-blocked={firstBlock?.code}
      data-applying={applying ?? undefined}
      data-reloading={reloading ? "true" : undefined}
    >
      <div
        className="runes-group"
        ref={group}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={() => {
          cancelClose();
          setFocus(true);
        }}
        onBlur={(e) => {
          const to = e.relatedTarget as Node | null;
          if (!e.currentTarget.contains(to) && !pop.current?.contains(to)) setFocus(false);
        }}
      >
        {r.buttons.map((b) => (
          <button
            key={b.build}
            type="button"
            className="runes-btn"
            data-build={b.build}
            data-ready={b.ready ? "true" : undefined}
            aria-label={b.ariaLabel}
            aria-disabled={b.disabled}
            aria-describedby={r.reasons.length > 0 ? `${detailId} ${listId}` : detailId}
            title={b.line}
            data-disabled={b.disabled ? "true" : undefined}
            onClick={() => apply(b.build)}
            onMouseEnter={() => setPointer(b.build)}
            onMouseLeave={() => setPointer(null)}
            onFocus={() => setPointer(b.build)}
            onBlur={() => setPointer(null)}
          >
            <IconRunes size={14} />
            <span className="runes-btn-label">{b.text}</span>
          </button>
        ))}
        {r.showReload && (
          <button
            type="button"
            className="icon-btn text runes-reload"
            aria-label="Reload the LoLalytics page"
            aria-disabled={r.reloadDisabled}
            title="Reload the LoLalytics page"
            data-disabled={r.reloadDisabled ? "true" : undefined}
            onClick={reload}
          >
            <IconRefresh size={14} />
            <span className="runes-reload-label">{reloading ? "Reloading…" : "Reload"}</span>
          </button>
        )}
        {r.icon && (
          <span
            className="runes-status"
            ref={statusIcon}
            data-kind={r.icon}
            tabIndex={0}
            role="img"
            aria-label={r.summary}
            aria-describedby={listId}
            onClick={() => setPinned((p) => !p)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                // Keyboard: open it and move into it, so its button (Copy diagnostics) can be reached and pressed.
                if (!pinned) {
                  setPinned(true);
                  setIntoPopover(true);
                } else setPinned(false);
              }
            }}
          >
            <StatusIcon size={14} />
          </span>
        )}
        <span id={detailId} className="runes-detail">
          {r.detail}
        </span>
      </div>
      {r.diag && (
        <button
          type="button"
          className="icon-btn runes-copy"
          aria-label="Copy rune detection diagnostics"
          title="Copy diagnostics"
          onClick={() => copy(`LoL Viewer rune import: ${r.diag}`)}
        >
          <IconCopy size={14} />
        </button>
      )}
      {hasPopover &&
        createPortal(
          <div
            id={listId}
            ref={pop}
            role="dialog"
            aria-modal="false"
            aria-label="Rune import details"
            className="runes-reasons"
            hidden={!open}
            style={place ? { left: place.left, bottom: place.bottom, maxHeight: place.maxHeight, width: place.width } : undefined}
            onMouseEnter={enter}
            onMouseLeave={leave}
            onFocus={() => {
              cancelClose();
              setFocus(true);
            }}
            onBlur={(e) => {
              const to = e.relatedTarget as Node | null;
              if (!pop.current?.contains(to) && !group.current?.contains(to)) setFocus(false);
            }}
          >
            {r.reasons.length > 0
              ? r.reasons.map((x) => (
                  <div key={`${x.code}${x.build ?? ""}`} className="runes-reason" data-kind={x.kind} data-code={x.code} data-build={x.build}>
                    <span className="runes-reason-icon">{x.kind === "block" ? <IconWarn size={13} /> : <IconInfo size={13} />}</span>
                    <span className="runes-reason-body">
                      <strong>{x.label}</strong> <span>{x.text}</span>
                      {x.codeText && <code className="runes-code"> · {x.codeText}</code>}
                    </span>
                  </div>
                ))
              : summaries.map((b) => (
                  <div key={b.build} className="runes-reason" data-kind="summary" data-build={b.build}>
                    <span className="runes-reason-body">
                      <strong>{b.label}</strong> <span>— {b.line}</span>
                    </span>
                  </div>
                ))}
            {r.diag && (
              <button type="button" className="icon-btn text runes-popover-copy" aria-label="Copy diagnostics" onClick={() => copy(`LoL Viewer rune import: ${r.diag}`)}>
                <IconCopy size={13} />
                <span>Copy diagnostics</span>
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
