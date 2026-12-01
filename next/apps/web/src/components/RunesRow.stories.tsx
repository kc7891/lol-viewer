import type { Meta, StoryObj } from "@storybook/react-vite";
import type { MatchState, RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import {
  AATROX_URL,
  DARIUS_BROKEN_STATUS,
  DARIUS_URL,
  RUNE_PAGE_STATUSES,
  runesScenes,
  runesStatusOf,
  viewStatusOf,
  viewerOfChampion,
  type Scene,
} from "../fixtures.ts";
import { Harness } from "../storyHelpers.tsx";
import { RunesRow } from "./RunesRow.tsx";
import { viewIdOf } from "./ViewerPane.tsx";

type Spec = {
  scene: Scene;
  /** The page the view shows (default: Aatrox's build page). */
  url?: string;
  /** What main pushed for this view (null: nothing yet). */
  page: RunesPageStatus | null;
  pages?: RunesStatus["pages"];
  view?: "ready" | "error";
  match?: Partial<MatchState>;
  applying?: "win" | "pick" | null;
  reloading?: boolean;
  /** The pointer is on this button. */
  hover?: "win" | "pick" | null;
  /** Open the reasons popover (the reasons stories). */
  open?: boolean;
  /** Frames: the wide one first (it carries the open popover), then the 300px one. */
  frames?: (300 | 560)[];
};

/** The Runes row in a 560px and a 300px pane header (the narrowest pane), as the viewer pane would draw it. */
function RowStory({ scene, url = AATROX_URL, page, pages = "has-app-page", view = "ready", match, applying = null, reloading = false, hover = null, open = false, frames = [560, 300] }: Spec) {
  const viewId = viewIdOf(viewerOfChampion(scene, "Aatrox"));
  const state: MatchState = { ...scene.match, ...match };
  return (
    <Harness
      match={state}
      height="auto"
      viewStatuses={[viewStatusOf(viewId, url, view)]}
      bridgeOptions={{ runes: { status: runesStatusOf(viewId, page, pages) } }}
    >
      <div style={{ display: "flex", gap: 16, padding: "170px 12px 12px", alignItems: "flex-start" }}>
        {frames.map((w, i) => (
          <div key={w} className="pane-head story-frame" data-runes="true" style={{ width: w, flex: "none", container: "pane / inline-size", gridTemplateAreas: '"runes"', gridTemplateColumns: "minmax(0, 1fr)" }}>
            <RunesRow
              viewId={viewId}
              fallbackUrl={url}
              notify={() => {}}
              copy={() => {}}
              initialApplying={applying}
              initialReloading={reloading}
              initialHover={hover}
              initialOpen={open && i === 0}
            />
          </div>
        ))}
      </div>
    </Harness>
  );
}

const meta = { title: "Components/RunesRow", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const story = (spec: Spec): Story => ({ render: () => <RowStory {...spec} /> });
const read = RUNE_PAGE_STATUSES.read;
const cs = runesScenes.champSelect;

/** Every reason has a story, with its popover open. */
export const NotConnected = story({ scene: runesScenes.disconnected, page: read, open: true });
export const InGame = story({ scene: runesScenes.inGame, page: read, open: true });
export const PhaseNotAllowed = story({ scene: cs, page: read, match: { phase: "CheckedIntoTournament" }, open: true });
export const NotBuildPage = story({ scene: cs, url: "https://u.gg/lol/champions/aatrox/build", page: null, open: true });
/** The main-frame load failed (ad iframes never cause this). */
export const PageFailed = story({ scene: cs, page: null, view: "error", open: true });
export const UnknownChampion = story({ scene: cs, url: "https://lolalytics.com/lol/newchamp/build/", page: RUNE_PAGE_STATUSES["unknown-champion"], open: true });
export const FetchFailed = story({ scene: cs, page: RUNE_PAGE_STATUSES["fetch-failed"], open: true });
/** The page has no build data (the site changed): both buttons stop and Reload appears. */
export const Reload = story({ scene: cs, page: RUNE_PAGE_STATUSES["state-not-found"], open: true });
export const UrlMismatch = story({ scene: cs, page: RUNE_PAGE_STATUSES["url-mismatch"], open: true });
/** Neither build is usable. */
export const BothBroken = story({ scene: cs, page: RUNE_PAGE_STATUSES["read-both-broken"], open: true });
/** I picked Darius; this is Aatrox's page. Always stops. */
export const WrongChampion = story({ scene: runesScenes.wrongChampion, page: read, open: true });
export const PagesFull = story({ scene: cs, page: read, pages: "full", open: true });
/** A note only (outside champ select): the buttons work and nothing else is shown (no icon, no popover). */
export const SpellsSkippedNote = story({ scene: runesScenes.lobby, page: read });

/** Darius' page lost its build data (the site changed), I am Aatrox, and the rune pages are full: three reasons, in order. */
export const MultipleReasons = story({ scene: cs, url: DARIUS_URL, page: DARIUS_BROKEN_STATUS, pages: "full", open: true });
/** The same at the narrowest pane (300px), popover open. */
export const MultipleReasonsNarrow = story({ scene: cs, url: DARIUS_URL, page: DARIUS_BROKEN_STATUS, pages: "full", open: true, frames: [300] });

/** Both builds ready: no reasons, no icon and no popover (the summary is beside the buttons). */
export const Ready = story({ scene: cs, page: read });
/** The pointer is on Most Common: its summary beside the buttons. */
export const ReadyHoverMostCommon = story({ scene: cs, page: read, hover: "pick" });
/** Most Common has an invalid rune page; Highest Win still works. */
export const Partial = story({ scene: cs, page: RUNE_PAGE_STATUSES["read-partial"], open: true });
/** The same, popover closed: it shows only while the pointer is on the buttons. */
export const PartialClosed = story({ scene: cs, page: RUNE_PAGE_STATUSES["read-partial"] });
/** Highest Win is not in the data; Most Common still works. */
export const WinMissing = story({ scene: cs, page: RUNE_PAGE_STATUSES["read-win-missing"], open: true });
/** No data for this URL yet: neutral, no warning. */
export const Reading = story({ scene: cs, page: null });
export const Reloading = story({ scene: cs, page: RUNE_PAGE_STATUSES["state-not-found"], reloading: true });
export const ApplyingMostCommon = story({ scene: cs, page: read, applying: "pick" });
export const ApplyingHighestWin = story({ scene: cs, page: read, applying: "win" });
