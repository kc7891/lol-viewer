import type { Meta, StoryObj } from "@storybook/react-vite";
import { DEFAULT_SETTINGS } from "@lol-viewer/core";
import { LANES, type CounterRequest, type Lane } from "@lol-viewer/protocol";
import { useMemo, useState } from "react";
import { mockCounters } from "../bridge/mock.ts";
import { CounterPicksSection, CounterPicksView, type CounterPicksViewProps } from "./CounterPicksSection.tsx";
import { champ, counterFavorites, counterModel, scenes, type Scene } from "../fixtures.ts";
import { Harness } from "../storyHelpers.tsx";
import type { CounterPicksModel } from "../state/counters.ts";

const scene = scenes.champSelectComplete;
const fav = counterFavorites(scene, "middle");
const favJg = counterFavorites(scene, "jungle");
/** Favorites of two lanes: Mid (2 in the strip, 1 after the divider) and Jungle (same). */
const favs = { middle: fav.all, jungle: favJg.all };

const Frame = ({ children, width = 300 }: { children: React.ReactNode; width?: number }) => (
  <div className="story-sidebar" style={{ width, background: "var(--bg-1)" }}>
    {children}
  </div>
);

/** The connected section: the real hook, the mock bridge's synthetic tables. */
const Connected = ({
  failing = [],
  width,
  favorites = favs,
  sc = scene,
  thinPatch = false,
}: {
  failing?: number[];
  width?: number;
  favorites?: Partial<Record<Lane, number[]>>;
  sc?: Scene;
  /** The tables of this patch have few games (the 7-day ones do not): the section switches to 7d by itself. */
  thinPatch?: boolean;
}) => {
  // Every request main would get, for the e2e: window.__cpCalls.
  const counters = useMemo(() => {
    const calls: CounterRequest[] = [];
    (window as unknown as { __cpCalls: CounterRequest[] }).__cpCalls = calls;
    return mockCounters({ delayMs: 100, fail: failing, thinPatch, calls });
  }, [failing, thinPatch]);
  return (
    <Harness
      match={sc.match}
      settings={{ ...DEFAULT_SETTINGS, favoritePicks: { ...DEFAULT_SETTINGS.favoritePicks, ...favorites } }}
      bridgeOptions={{ counters }}
      height="auto"
      width={width ?? 300}
    >
      <Frame width={width}>
        <CounterPicksSection ws={sc.ws} onOpen={() => {}} onOpenEnemy={() => {}} notify={() => {}} />
      </Frame>
    </Harness>
  );
};

/** Only the first `n` enemies (TOP, JG, ...) are known. */
const fewEnemies = (n: number): Scene => ({ ...scene, ws: { ...scene.ws, rows: scene.ws.rows.map((r, i) => (i < n ? r : { ...r, enemy: null })) } });

const view = (model: CounterPicksModel, props: Partial<CounterPicksViewProps> = {}, width = 300) => (
  <Harness match={scene.match} height="auto" width={width}>
    <Frame width={width}>
      <CounterPicksView model={model} onOpen={() => {}} onOpenEnemy={() => {}} onToggleFavorite={() => {}} {...props} />
    </Frame>
  </Harness>
);

const meta = { title: "Components/CounterPicks", parameters: { layout: "centered" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Five rows, TOP to SUP, each with that lane's enemy. I am Mid: the Mid row is emphasized (YOU). Favorites of Mid and Jungle are framed in gold; one of each is after the divider at the end of its row. Each strip scrolls sideways. */
export const Results: Story = { render: () => <Connected /> };
/** The smallest sidebar (240px): every row stays one line. */
export const ResultsNarrow: Story = { render: () => <Connected width={240} /> };
/** The widest sidebar (480px). */
export const ResultsWide: Story = { render: () => <Connected width={480} /> };
/** No favorites registered yet: the hint under the rows. */
export const NoFavorites: Story = { render: () => <Connected favorites={{}} /> };
/** Only two enemies are known (Top, Jungle): the other lanes have no opponent (—) but still show counters from those two. */
export const TwoEnemies: Story = { render: () => <Connected sc={fewEnemies(2)} /> };
/** One enemy's page could not be read (Zed, my Mid opponent): their icon in their row is dim with a warning (click: retry that one); the rows use the others. */
export const OneEnemyFailed: Story = { render: () => <Connected failing={[champ("Zed")]} /> };
/** First load: every row shows six skeletons, a spinner next to the title. */
export const Loading: Story = {
  render: () => view(counterModel(scene, "middle", { states: { top: "loading", jungle: "loading", middle: "loading", bottom: "loading", support: "loading" } })),
};
/** One enemy (Bot) is still loading: the rows already use the other four. */
export const OneEnemyLoading: Story = { render: () => view(counterModel(scene, "middle", { favorites: favs, states: { bottom: "loading" } })) };
/** Only the Jungle enemy failed (model only). */
export const OneEnemyFailedModel: Story = { render: () => view(counterModel(scene, "middle", { favorites: favs, states: { jungle: "failed" } })) };
/** Every enemy failed: the message instead of the rows, with a retry. */
export const AllFailed: Story = {
  render: () => view(counterModel(scene, "middle", { states: Object.fromEntries(LANES.map((l) => [l, "failed"])) as Record<Lane, "failed"> })),
};
/** My lane is not known (no assigned position, I am not in the table): five rows, none emphasized, and nothing else said about it. */
export const NoLane: Story = { render: () => view(counterModel(scene, null)) };
/** Right after a new patch: the tables of this patch have few games, so the section switches to 7d by itself (the Patch rows stay until the 7d pages arrive). One calm line under the header says so; `7d` is pressed. */
export const AutoSwitched: Story = { render: () => <Connected thinPatch /> };
/** The same on the smallest sidebar (240px): the header and the note each stay one line. */
export const AutoSwitchedNarrow: Story = { render: () => <Connected thinPatch width={240} /> };
/** Model only: 7d chosen automatically. */
export const AutoSwitchedModel: Story = { render: () => view(counterModel(scene, "middle", { favorites: favs, period: "7d", autoSwitched: true })) };
/** Model only: 7d chosen by hand: pressed, no note. */
export const SevenDaysByHand: Story = { render: () => view(counterModel(scene, "middle", { favorites: favs, period: "7d" })) };

/** The same section, with a button that ends the match (the seen enemies are gone) and one that starts a new one with the same enemies: each match starts on Patch, automatic. */
const NewMatch = () => {
  const [over, setOver] = useState(false);
  // How many matches have started since the first: a new match has a new matchSeq, as the client reports it.
  const [matches, setMatches] = useState(0);
  const last = scene.ws.last ? { ...scene.ws.last, matchSeq: scene.ws.last.matchSeq + matches } : null;
  const ws = over ? { ...scene.ws, last, seenEnemies: [], rows: scene.ws.rows.map((r) => ({ ...r, enemy: null })) } : { ...scene.ws, last };
  const counters = useMemo(() => {
    const calls: CounterRequest[] = [];
    (window as unknown as { __cpCalls: CounterRequest[] }).__cpCalls = calls;
    return mockCounters({ delayMs: 100, thinPatch: true, calls });
  }, []);
  return (
    <Harness match={scene.match} bridgeOptions={{ counters }} height="auto" width={300}>
      <Frame>
        <button
          type="button"
          onClick={() => {
            if (over) setMatches((n) => n + 1); // "New match"
            setOver((o) => !o);
          }}
        >
          {over ? "New match" : "End match"}
        </button>
        <CounterPicksSection ws={ws} onOpen={() => {}} onOpenEnemy={() => {}} notify={() => {}} />
      </Frame>
    </Harness>
  );
};
/** After the game the section shows what it holds and asks for nothing on its own; ⟳ and Zed's retry still ask. */
const AfterGame = () => {
  const [phase, setPhase] = useState<"ChampSelect" | "InProgress" | "Lobby">("ChampSelect");
  const ws = useMemo(() => ({ ...scene.ws, last: scene.ws.last ? { ...scene.ws.last, phase } : null }), [phase]);
  const counters = useMemo(() => {
    const calls: CounterRequest[] = [];
    (window as unknown as { __cpCalls: CounterRequest[] }).__cpCalls = calls;
    return mockCounters({ delayMs: 100, fail: [champ("Zed")], calls });
  }, []);
  return (
    <Harness match={scene.match} bridgeOptions={{ counters }} height="auto" width={300}>
      <Frame>
        {phase !== "Lobby" && (
          <button type="button" onClick={() => setPhase(phase === "ChampSelect" ? "InProgress" : "Lobby")}>
            {phase === "ChampSelect" ? "Start game" : "End game"}
          </button>
        )}
        <CounterPicksSection ws={ws} onOpen={() => {}} onOpenEnemy={() => {}} notify={() => {}} />
      </Frame>
    </Harness>
  );
};
export const AfterTheGame: Story = { render: () => <AfterGame /> };
export const NewMatchResets: Story = { render: () => <NewMatch /> };
