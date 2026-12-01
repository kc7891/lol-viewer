import { MAX_VIEWERS, getChampion, type Viewer, type Workspace } from "@lol-viewer/core";
import { ChampionIcon } from "./ChampionIcon.tsx";
import { IconClose, IconEye, IconEyeOff, IconPlus, IconTrash } from "../ui/icons.tsx";
import { MODE_LABEL } from "../ui/labels.ts";

export type ViewersSectionProps = {
  ws: Workspace;
  onAdd: () => void;
  onCloseAll: () => void;
  onClose: (id: number) => void;
  onToggleHidden: (id: number) => void;
  /** Row click: scroll to the pane. */
  onFocus: (id: number) => void;
};

function viewerName(v: Viewer): string {
  return getChampion(v.championId)?.name ?? "New tab";
}

/** The sidebar's Tabs (the open viewers). M-006: a row is the icon, the name and the page type. Nothing about hidden state or the opponent. */
export function ViewersSection({ ws, onAdd, onCloseAll, onClose, onToggleHidden, onFocus }: ViewersSectionProps) {
  return (
    <>
      <section className="side-section viewers" aria-label="Tabs">
        <header className="section-head">
          <h2>
            Tabs <span className="count">{ws.viewers.length}/{MAX_VIEWERS}</span>
          </h2>
          <div className="head-actions">
            <button type="button" className="icon-btn" aria-label="Add tab" title="Add tab" onClick={onAdd}>
              <IconPlus />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close all tabs"
              title="Close all tabs"
              disabled={ws.viewers.length === 0}
              onClick={onCloseAll}
            >
              <IconTrash />
            </button>
          </div>
        </header>
        {ws.viewers.length === 0 ? (
          <p className="hint">No tabs.</p>
        ) : (
          <ul className="row-list">
            {[...ws.viewers.filter((v) => v.picked), ...ws.viewers.filter((v) => !v.picked)].map((v) => (
              <li key={v.id} className="row" data-viewer-id={v.id}>
                <button
                  type="button"
                  className="row-main"
                  title="Click: go to the pane. Double-click: show / hide"
                  onClick={() => onFocus(v.id)}
                  onDoubleClick={() => onToggleHidden(v.id)}
                >
                  <ChampionIcon id={v.championId} size={28} />
                  <span className="name">{viewerName(v)}</span>
                  <span className="kind" data-mode={v.mode}>
                    {MODE_LABEL[v.mode]}
                  </span>
                </button>
                <span className="row-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`${v.hidden ? "Show" : "Hide"} ${viewerName(v)}`}
                    title={v.hidden ? "Show" : "Hide"}
                    onClick={() => onToggleHidden(v.id)}
                  >
                    {v.hidden ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Close ${viewerName(v)}`} title="Close" onClick={() => onClose(v.id)}>
                    <IconClose size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

    </>
  );
}
