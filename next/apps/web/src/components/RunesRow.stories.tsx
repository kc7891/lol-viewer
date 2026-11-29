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
  applying?: boolean;
  /** Open the reasons popover (the reasons stories). */
  open?: boolean;
  /** Frames: the wide one first (it carries the open popover), then the 300px one. */
  frames?: (300 | 560)[];
};

/** The Runes row in a 560px and a 300px pane header (the narrowest pane), as the viewer pane would draw it. */
function RowStory({ scene, url = AATROX_URL, page, pages = "has-app-page", view = "ready", match, applying = false, open = false, frames = [560, 300] }: Spec) {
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
          <div key={w} className="pane-head story-frame" data-runes="true" style={{ width: w, flex: "none", gridTemplateAreas: '"runes"', gridTemplateColumns: "minmax(0, 1fr)" }}>
            <RunesRow
              viewId={viewId}
              fallbackUrl={url}
              notify={() => {}}
              copy={() => {}}
              initialApplying={applying}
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
const ready = RUNE_PAGE_STATUSES.ready;
const cs = runesScenes.champSelect;

/** Every reason has a story, with its popover open. */
export const NotConnected = story({ scene: runesScenes.disconnected, page: ready, open: true });
export const InGame = story({ scene: runesScenes.inGame, page: ready, open: true });
export const PhaseNotAllowed = story({ scene: cs, page: ready, match: { phase: "CheckedIntoTournament" }, open: true });
export const NotBuildPage = story({ scene: cs, url: "https://u.gg/lol/champions/aatrox/build", page: null, open: true });
/** No result for this URL yet: neutral, no warning. */
export const Reading = story({ scene: cs, page: null });
/** The main-frame load failed (ad iframes never cause this). */
export const PageFailed = story({ scene: cs, page: null, view: "error", open: true });
export const UnknownChampion = story({ scene: cs, url: "https://lolalytics.com/lol/newchamp/build/", page: RUNE_PAGE_STATUSES["unknown-champion"], open: true });
export const ScanFailed = story({ scene: cs, page: RUNE_PAGE_STATUSES["scan-failed"], open: true });
export const TabNotFound = story({ scene: cs, page: RUNE_PAGE_STATUSES["tab-not-found"], open: true });
export const TabAmbiguous = story({ scene: cs, page: RUNE_PAGE_STATUSES["tab-ambiguous"], open: true });
export const SummaryNotFound = story({ scene: cs, page: RUNE_PAGE_STATUSES["summary-not-found"], open: true });
export const SummaryHidden = story({ scene: cs, page: RUNE_PAGE_STATUSES["summary-hidden"], open: true });
export const RunesIncomplete = story({ scene: cs, page: RUNE_PAGE_STATUSES["runes-incomplete"], open: true });
export const SpellsIncomplete = story({ scene: cs, page: RUNE_PAGE_STATUSES["spells-incomplete"], open: true });
export const ValidationFailed = story({ scene: cs, page: RUNE_PAGE_STATUSES["validation-failed"], open: true });
/** I picked Darius; this is Aatrox's page. Always stops. */
export const WrongChampion = story({ scene: runesScenes.wrongChampion, page: ready, open: true });
export const PagesFull = story({ scene: cs, page: ready, pages: "full", open: true });
/** A note only (outside champ select): the button works, ⓘ explains. */
export const SpellsSkippedNote = story({ scene: runesScenes.lobby, page: ready, open: true });

/** Darius' page without a rune summary (layout changed), I am Aatrox, and the rune pages are full: three reasons, in order. */
export const MultipleReasons = story({ scene: cs, url: DARIUS_URL, page: DARIUS_BROKEN_STATUS, pages: "full", open: true });
/** The same at the narrowest pane (300px), popover open. */
export const MultipleReasonsNarrow = story({ scene: cs, url: DARIUS_URL, page: DARIUS_BROKEN_STATUS, pages: "full", open: true, frames: [300] });

/** Ready: Highest Win. No popover (nothing to explain). */
export const Ready = story({ scene: cs, page: ready });
export const ReadyMostCommon = story({ scene: cs, page: RUNE_PAGE_STATUSES["ready-pick"] });
export const Applying = story({ scene: cs, page: ready, applying: true });
