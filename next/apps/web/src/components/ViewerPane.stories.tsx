import type { Meta, StoryObj } from "@storybook/react-vite";
import { useReducer } from "react";
import { DEFAULT_SETTINGS, viewerUrl, workspaceReducer } from "@lol-viewer/core";
import type { RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import { act, champ, DARIUS_BROKEN_STATUS, RUNE_PAGE_STATUSES, runesNotDetected, runesScenes, runesStatusOf, scenes, viewStatusOf, type Scene } from "../fixtures.ts";
import { Harness } from "../storyHelpers.tsx";
import { ViewerPane, viewIdOf, type PanelKind } from "./ViewerPane.tsx";

type RunesDemo = {
  /** What main pushed for this pane's view. */
  page: RunesPageStatus | null;
  pages?: RunesStatus["pages"];
  /** Open the reasons popover. */
  open?: boolean;
};

/** A pane wired to a real workspace reducer, so the buttons work in Storybook too. */
function PaneDemo({ scene, initialPanel, qrEnabled = true, runes }: { scene: Scene; initialPanel?: PanelKind; qrEnabled?: boolean; runes?: RunesDemo }) {
  const [ws, dispatch] = useReducer(workspaceReducer, scene.ws);
  const viewer = ws.viewers[0]!;
  const viewId = viewIdOf(viewer);
  const url = viewerUrl(viewer, DEFAULT_SETTINGS.urls);
  return (
    <Harness
      match={scene.match}
      height={runes?.open ? 640 : 460}
      width={560}
      {...(runes && url
        ? { viewStatuses: [viewStatusOf(viewId, url)], bridgeOptions: { runes: { status: runesStatusOf(viewId, runes.page, runes.pages) } } }
        : {})}
    >
      <div className="story-frame" style={{ flex: 1, minHeight: 0, display: "flex", marginTop: runes?.open ? 180 : 0 }}>
        <ViewerPane
          viewer={viewer}
          ws={ws}
          dispatch={dispatch}
          templates={DEFAULT_SETTINGS.urls}
          qrEnabled={qrEnabled}
          notify={() => {}}
          initialPanel={initialPanel}
          runeImport={runes !== undefined}
          initialRunesOpen={runes?.open ?? false}
        />
      </div>
    </Harness>
  );
}

const build = act(scenes.champSelectComplete);
const matchup = act(
  scenes.champSelectComplete,
  { type: "addViewer" },
  { type: "setChampion", id: 1, championId: champ("Darius") },
  { type: "setOpponent", id: 1, opponentId: champ("Garen") },
  { type: "setLane", id: 1, lane: "top" },
);
const aram = act(
  scenes.idle,
  { type: "addViewer" },
  { type: "setChampion", id: 1, championId: champ("Ahri") },
  { type: "setMode", id: 1, mode: "aram" },
);
const empty = act(scenes.champSelectComplete, { type: "closeAll" }, { type: "addViewer" });

const meta = { title: "Components/ViewerPane", parameters: { layout: "centered" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** My pick. The quick-pick buttons offer the enemies of the matchup table. */
export const Build: Story = { render: () => <PaneDemo scene={build} /> };
export const Matchup: Story = { render: () => <PaneDemo scene={matchup} /> };
/** ARAM disables Lane and Opponent. */
export const Aram: Story = { render: () => <PaneDemo scene={aram} /> };
/** No champion yet: the picker is open from the start. */
export const NoChampion: Story = { render: () => <PaneDemo scene={empty} /> };
export const NoQrButton: Story = { render: () => <PaneDemo scene={build} qrEnabled={false} /> };

/** Rune import on (M-044): the Runes row is the fourth row of the header. Aatrox's Highest Win page is ready. */
export const RunesRowReady: Story = { render: () => <PaneDemo scene={runesScenes.champSelect} runes={{ page: RUNE_PAGE_STATUSES.ready }} /> };
/** In game the button stops and the reason says why. */
export const RunesRowInGame: Story = { render: () => <PaneDemo scene={runesScenes.inGame} runes={{ page: RUNE_PAGE_STATUSES.ready, open: true }} /> };
/** Darius' page lost its rune summary (layout changed), I am Aatrox and the rune pages are full: every reason is listed, above the page. */
export const RunesRowNotDetected: Story = { render: () => <PaneDemo scene={runesNotDetected} runes={{ page: DARIUS_BROKEN_STATUS, pages: "full", open: true }} /> };
