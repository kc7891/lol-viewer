import type { Meta, StoryObj } from "@storybook/react-vite";
import { DEFAULT_SETTINGS, rankCounterPicks, counterRequests, type CounterRanking } from "@lol-viewer/core";
import { mockCounterTable, mockCounters } from "../bridge/mock.ts";
import { CounterPicksSection, CounterPicksView, type CounterPicksViewProps } from "./CounterPicksSection.tsx";
import { champ, counterFavorites, scenes } from "../fixtures.ts";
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
const Connected = ({ failing = [], width, favorites = fav.all }: { failing?: number[]; width?: number; favorites?: number[] }) => (
  <Harness
    match={scene.match}
    settings={{ ...DEFAULT_SETTINGS, favoritePicks: { ...DEFAULT_SETTINGS.favoritePicks, middle: favorites } }}
    bridgeOptions={{ counters: mockCounters({ delayMs: 100, fail: failing }) }}
    height="auto"
    width={width ?? 300}
  >
    <Frame width={width}>
      <CounterPicksSection ws={scene.ws} onOpen={() => {}} notify={() => {}} />
    </Frame>
  </Harness>
);

const tables = counterRequests(scene.ws, "middle").map((r) => mockCounterTable({ championId: r.enemyId, lane: r.enemyLane, vsLane: "middle" }));
const enemyIds = scene.ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : []));
const allyIds = scene.ws.rows.flatMap((r) => (r.ally != null ? [r.ally] : []));
const rank = (favorites: number[], max?: number): CounterRanking => rankCounterPicks({ tables, laneOpponentId: null, favorites, enemyIds, allyIds, ...(max ? { max } : {}) });
const enemies = (status: "ok" | "loading" | "failed", failedIds: number[] = []) =>
  counterRequests(scene.ws, "middle").map((r) => ({ id: r.enemyId, lane: r.enemyLane, status: failedIds.includes(r.enemyId) ? ("failed" as const) : status }));

const view = (over: Partial<CounterPicksModel>, props: Partial<CounterPicksViewProps> = {}) => (
  <Harness match={scene.match} height="auto" width={300}>
    <Frame>
      <CounterPicksView
        model={{ lane: "middle", enemies: enemies("ok"), ranking: rank(fav.all), loading: false, allFailed: false, anyOk: true, laneOpponentId: null, refresh: () => {}, ...over }}
        auto
        onLane={() => {}}
        onOpen={() => {}}
        onToggleFavorite={() => {}}
        {...props}
      />
    </Frame>
  </Harness>
);

const meta = { title: "Components/CounterPicks", parameters: { layout: "centered" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** The five enemies' tables are loaded: 15 counters, my favorites framed in gold with a star, one favorite outside the top under Your picks. */
export const Results: Story = { render: () => <Connected /> };
/** The smallest sidebar (240px). */
export const ResultsNarrow: Story = { render: () => <Connected width={240} /> };
/** No favorites registered yet. */
export const NoFavorites: Story = { render: () => <Connected favorites={[]} /> };
/** One enemy's page could not be read: the list uses the others; that enemy's icon is dim with a warning. */
export const OneEnemyFailed: Story = { render: () => <Connected failing={[champ("Zed")]} /> };
/** First load: skeletons, a spinner next to the title, the enemies dim. */
export const Loading: Story = {
  render: () => view({ loading: true, anyOk: false, enemies: enemies("loading"), ranking: { top: [], favoritesOutside: [] } }),
};
/** A refresh: the previous list stays, dimmed by the spinner only. */
export const Refreshing: Story = { render: () => view({ loading: true }) };
export const AllFailed: Story = {
  render: () => view({ allFailed: true, anyOk: false, enemies: enemies("failed"), ranking: { top: [], favoritesOutside: [] } }),
};
/** No lane is known (no assigned position, I am not in the table): only the lane choice. */
export const NoLane: Story = { render: () => view({ lane: null, enemies: [], ranking: { top: [], favoritesOutside: [] }, anyOk: false }) };
/** Little data: only six counters. */
export const FewResults: Story = { render: () => view({ ranking: rank(fav.inTop, 6) }) };
/** A manual lane choice (Jungle) instead of Auto. */
export const ManualLane: Story = { render: () => view({ lane: "jungle" }, { auto: false }) };
