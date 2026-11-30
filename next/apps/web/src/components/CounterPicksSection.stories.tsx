import type { Meta, StoryObj } from "@storybook/react-vite";
import { DEFAULT_SETTINGS } from "@lol-viewer/core";
import { LANES, type Lane } from "@lol-viewer/protocol";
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
const Connected = ({ failing = [], width, favorites = favs, sc = scene }: { failing?: number[]; width?: number; favorites?: Partial<Record<Lane, number[]>>; sc?: Scene }) => (
  <Harness
    match={sc.match}
    settings={{ ...DEFAULT_SETTINGS, favoritePicks: { ...DEFAULT_SETTINGS.favoritePicks, ...favorites } }}
    bridgeOptions={{ counters: mockCounters({ delayMs: 100, fail: failing }) }}
    height="auto"
    width={width ?? 300}
  >
    <Frame width={width}>
      <CounterPicksSection ws={sc.ws} onOpen={() => {}} notify={() => {}} />
    </Frame>
  </Harness>
);

/** Only the first `n` enemies (TOP, JG, ...) are known. */
const fewEnemies = (n: number): Scene => ({ ...scene, ws: { ...scene.ws, rows: scene.ws.rows.map((r, i) => (i < n ? r : { ...r, enemy: null })) } });

const view = (model: CounterPicksModel, props: Partial<CounterPicksViewProps> = {}, width = 300) => (
  <Harness match={scene.match} height="auto" width={width}>
    <Frame width={width}>
      <CounterPicksView model={model} auto onLane={() => {}} onOpen={() => {}} onToggleFavorite={() => {}} {...props} />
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
/** One enemy's page could not be read (Zed, my Mid opponent): dim with a warning in the `vs` strip (click: retry that one); the rows use the others. */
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
/** My lane is not known (no assigned position, I am not in the table): five rows without an emphasized one, and "Lane?" next to the choice. */
export const NoLane: Story = { render: () => view(counterModel(scene, null)) };
/** A manual lane choice (Jungle) instead of Auto: only the emphasis moves, nothing is fetched again. */
export const ManualLane: Story = { render: () => view(counterModel(scene, "jungle", { favorites: favs }), { auto: false }) };
