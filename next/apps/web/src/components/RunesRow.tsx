import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { runeReadiness, runeResultMessage } from "@lol-viewer/core";
import { useBridge, useMatchState, useViewStatus } from "../bridge/context.tsx";
import { useRunesStatus } from "../state/runes.ts";
import type { ToastKind } from "../state/toasts.tsx";
import { IconCopy, IconInfo, IconRunes, IconWarn } from "../ui/icons.tsx";
import { reasonsPopoverPlacement, type PopoverPlacement } from "./runes-placement.ts";

const CLOSE_DELAY_MS = 150;

export type RunesRowProps = {
  viewId: string;
  /** viewerUrl() of the viewer: used while the view has no status yet. */
  fallbackUrl: string | null;
  notify: (text: string, kind?: ToastKind) => void;
  copy: (text: string) => void;
  /** Stories: start in the "Runes…" state. */
  initialApplying?: boolean;
  /** Stories: start with the reasons popover open (pinned). */
  initialOpen?: boolean;
};

/**
 * The Runes row of a viewer pane header (setting runeImport, M-044): the Runes button, why it is blocked (⚠) or worth a note (ⓘ),
 * and a popover with every current reason. Everything it shows comes from core.runeReadiness.
 */
export function RunesRow({ viewId, fallbackUrl, notify, copy, initialApplying = false, initialOpen = false }: RunesRowProps) {
  const bridge = useBridge();
  const api = bridge.runes;
  const match = useMatchState();
  const view = useViewStatus(viewId);
  const runes = useRunesStatus(api);
  const [applying, setApplying] = useState(initialApplying);

  const r = runeReadiness({
    connection: match.connection,
    phase: match.phase,
    myChampionId: match.self?.championId ?? null,
    view: view ? { url: view.url, failed: view.status === "error" } : null,
    fallbackUrl,
    runes,
    viewId,
    applying,
  });
  const firstBlock = r.reasons.find((x) => x.kind === "block");

  const ids = useId();
  const detailId = `${ids}-detail`;
  const listId = `${ids}-list`;
  const group = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(initialOpen);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const open = r.reasons.length > 0 && (hover || focus || pinned);
  const [place, setPlace] = useState<PopoverPlacement | null>(null);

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

  // Esc closes everything; a click outside the row and the popover unpins.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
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

  const apply = () => {
    if (r.disabled || !api) return;
    setApplying(true);
    api.apply({ viewId }).then(
      (result) => {
        const m = runeResultMessage(result);
        notify(m.text, m.kind);
      },
      () => notify("The League Client did not answer. Nothing was changed.", "warn"),
    ).finally(() => setApplying(false));
  };

  const ariaLabel = applying ? "Applying runes" : r.label === "Runes" ? "Apply runes" : `Apply runes: ${r.label.slice(8)}`;
  const StatusIcon = r.icon === "warn" ? IconWarn : IconInfo;

  return (
    <div
      className="runes-row"
      data-ready={!firstBlock && r.ready ? "true" : undefined}
      data-blocked={firstBlock?.code}
      data-applying={applying ? "true" : undefined}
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
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocus(false);
        }}
      >
        <button
          type="button"
          className="runes-btn"
          aria-label={ariaLabel}
          aria-disabled={r.disabled}
          aria-describedby={r.reasons.length > 0 ? `${detailId} ${listId}` : detailId}
          data-disabled={r.disabled ? "true" : undefined}
          onClick={apply}
        >
          <IconRunes size={14} />
          <span className="runes-btn-label">{r.label}</span>
        </button>
        {r.icon && (
          <span
            className="runes-status"
            data-kind={r.icon}
            tabIndex={0}
            role="img"
            aria-label={r.summary}
            aria-describedby={listId}
            onClick={() => setPinned((p) => !p)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setPinned((p) => !p);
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
          className="icon-btn"
          aria-label="Copy rune detection diagnostics"
          title="Copy diagnostics"
          onClick={() => copy(`LoL Viewer rune import: ${r.diag}`)}
        >
          <IconCopy size={14} />
        </button>
      )}
      {r.reasons.length > 0 &&
        createPortal(
          <div
            id={listId}
            ref={pop}
            role="tooltip"
            className="runes-reasons"
            hidden={!open}
            style={place ? { left: place.left, bottom: place.bottom, maxHeight: place.maxHeight, width: place.width } : undefined}
            onMouseEnter={enter}
            onMouseLeave={leave}
          >
            {r.reasons.map((x) => (
              <div key={x.code} className="runes-reason" data-kind={x.kind} data-code={x.code}>
                <span className="runes-reason-icon">{x.kind === "block" ? <IconWarn size={13} /> : <IconInfo size={13} />}</span>
                <span className="runes-reason-body">
                  <strong>{x.label}</strong> <span>{x.text}</span>
                  {x.codeText && <code className="runes-code"> · {x.codeText}</code>}
                </span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
