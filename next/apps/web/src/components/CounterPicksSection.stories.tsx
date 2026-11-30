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

const Frame = ({ children, width = 300 }: { children: React.ReactNode; width?: number }) => (
  <div className="story-sidebar" style={{ width, background: "var(--bg-1)" }}>
    {children}
  </div>
);

/** The connected section: the real hook, the mock bridge's synthetic tables. */
const Connected = ({ failing = [], width, favorites = fav.all, sc = scene }: { failing?: number[]; width?: number; favorites?: number[]; sc?: Scene }) => (
  <Harness
    match={sc.match}
    settings={{ ...DEFAULT_SETTINGS, favoritePicks: { ...DEFAULT_SETTINGS.favoritePicks, middle: favorites } }}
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

/** One row per enemy; I am Mid, so the Mid opponent's row is emphasized (LANE). Favorites are framed in gold; one is after the divider at the end of each row. Each strip scrolls sideways. */
export const Results: Story = { render: () => <Connected /> };
/** The smallest sidebar (240px): every row stays one line. */
export const ResultsNarrow: Story = { render: () => <Connected width={240} /> };
/** The widest sidebar (480px). */
export const ResultsWide: Story = { render: () => <Connected width={480} /> };
/** No favorites registered yet: the hint under the rows. */
export const NoFavorites: Story = { render: () => <Connected favorites={[]} /> };
/** Only two enemies are known: two rows. */
export const TwoEnemies: Story = { render: () => <Connected sc={fewEnemies(2)} /> };
/** One enemy's page could not be read (Zed, my Mid opponent): that row says so and has its own retry; the others stay. */
export const OneEnemyFailed: Story = { render: () => <Connected failing={[champ("Zed")]} /> };
/** First load: every row shows six skeletons, a spinner next to the title. */
export const Loading: Story = {
  render: () => view(counterModel(scene, "middle", { states: { top: "loading", jungle: "loading", middle: "loading", bottom: "loading", support: "loading" } })),
};
/** Only the Bot row is still loading. */
export const OneRowLoading: Story = { render: () => view(counterModel(scene, "middle", { favorites: fav.all, states: { bottom: "loading" } })) };
/** Only the Jungle row failed: text and a small retry button on that row. */
export const OneRowFailed: Story = { render: () => view(counterModel(scene, "middle", { favorites: fav.all, states: { jungle: "failed" } })) };
/** Every row failed: the message under the rows. */
export const AllFailed: Story = {
  render: () => view(counterModel(scene, "middle", { states: Object.fromEntries(LANES.map((l) => [l, "failed"])) as Record<Lane, "failed"> })),
};
/** No lane is known (no assigned position, I am not in the table): only the lane choice. */
export const NoLane: Story = { render: () => view(counterModel(scene, null)) };
/** A manual lane choice (Jungle) instead of Auto: the Jungle opponent's row is emphasized. */
export const ManualLane: Story = { render: () => view(counterModel(scene, "jungle", { favorites: fav.all }), { auto: false }) };
