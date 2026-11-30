# Counter picks（得意ピックの登録と、敵 5 体へのカウンター候補の表示）設計

決定 M-047。状態: **設計（2026-11-30）**。実装を終えたら new-app-spec.md に反映し、差異は末尾の実装メモに書く。

## 1. 要望（持ち主、2026-11-30）

- 自分の得意ピック（Favorite picks）を事前に登録できる。
- 相手がピックした（最大）5 チャンピオンに対するカウンターピックを、**10〜15 体アイコンで**表示する。
- 得意ピックの枠は目立たせる。
- カウンターの判定は **LoLalytics** を使う。
- 表示場所は、今のカウンター（Enemy picks → Counter ビューア）の導線のあたり（サイドバー）。
- レーンごとに違うので、**今予想しているレーン**で表示する。レーンが変わったら取り直す。

## 2. 調査: LoLalytics のカウンターのデータ（2026-11-30 に確認）

- `https://lolalytics.com/lol/{slug}/counters/q-data.json?lane={L1}&vslane={L2}` が JSON（約 30KB、`application/json`）を返す。HTML（約 1.4MB）は使わない。
- 形はビルドページの q-data.json と同じ Qwik の状態: `{"_entry": "<36進>", "_objs": [...]}`。`_objs` のオブジェクト・配列の値は `_objs` への 36 進の参照（文字列）。数値はそのまま入っていることも、参照で入っていることもある（どちらも受ける）。
- 行（カウンターの 1 体）: キーがちょうど `{cid, vsWr, n, d1, d2, allWr, defaultLane}` のオブジェクト。参照を解くと例えば
  `{cid: 9, vsWr: 63.55, n: 107, d1: 16.12, d2: 11.4, allWr: 47.43, defaultLane: "jungle"}`。
  - `cid`: その行のチャンピオンの LCU id（`vslane` のレーンで使われたもの）。
  - `vsWr`: その行のチャンピオンの、`{slug}`（`lane` のレーン）に対する勝率（%）。大きいほど `{slug}` へのカウンター。
  - `n`: 試合数。`allWr`: その行のチャンピオンの全体の勝率。`d1 = vsWr - allWr`。`d2` は使わない。
  - 並びは `vsWr` の降順。件数は数十〜百数十（サイトが少なすぎる組を落としている）。
- ヘッダー: `counters` と `lane` と `vsLane` と `cid` を持つオブジェクト（例 `{cid: 103, lane: "middle", vsLane: "top", ...}`）。**`cid`・`lane`・`vsLane` が要求と合うことを確かめる**（合わなければ使わない）。
- `lane` と `vslane` は別のレーンでもよい（`ahri` `lane=middle&vslane=top` で 126 行）。データが無い組（`ahri` `lane=jungle`）は 200 で行 0 件。
- レーンの名前は `top / jungle / middle / bottom / support`（protocol の `Lane` と同じ）。

## 3. 振る舞い

### 3.1 予想レーン（自分のレーン）

`predictedLane(ws, override)`（core、純粋）。先に当たったものを使う:
1. 手動の上書き（セクションのレーンの選択。`Auto` のときは無し）。
2. `self.lane`（`ws.last?.self ?? ws.lastSelf` の LCU の assignedPosition）。
3. 表（`ws.rows`）で自分のチャンピオンがいる行のレーン。
4. 自分のピックのビューア（`picked`）のうち一番左のもののレーン。
5. どれも無ければ null → 「レーンを選んでください」の案内とレーンの選択だけ出す。

上書きは試合の間だけ（renderer の state。新しい試合 = `ws.seenEnemies` が空に戻ったら Auto に戻す）。保存しない。

### 3.2 敵とそのレーン

- 敵 = 表の敵（`ws.rows` の `enemy`、行の順。Debug で足した敵も表に入るので含まれる）。最大 5。
- 敵のレーン = その敵の行のレーン（`LANES[rowIndex]`）。
- 敵が 0 体ならセクションを出さない。

### 3.3 取得（main）

- 要求 1 件 = `(enemySlug, enemyLane, myLane)`。URL は固定のホスト `https://lolalytics.com` と固定の形 `/lol/{slug}/counters/q-data.json?lane={enemyLane}&vslane={myLane}` だけ。設定の URL テンプレートは使わない。`slug` は core の `CHAMPIONS` にある slug だけ、レーンは `LaneSchema` だけを受ける（main でもう一度検査）。
- `session.fromPartition(PARTITION).fetch`（外部ビューと同じ session、`external-views.ts` の `fetchPage` と同じ作り: タイムアウト 10 秒、`content-type` が `application/json` でなければ失敗、リダイレクトで別の URL になったら失敗、本文は 1,000,000 文字まで）。
- 解析は core の純粋な関数（§4）。main はその結果（`CounterTable`）だけを renderer に返す。生の本文は返さない。
- キャッシュ: main のメモリに `key = slug|enemyLane|myLane` で 30 分。失敗はキャッシュしない（次の要求で取り直す）。同じキーの要求が飛んでいる間は同じ Promise を返す（重複を送らない）。同時に送るのは 2 件まで。
- 取りに行くきっかけは renderer の要求だけ。**定期的なポーリングはしない**。
- 設定 `counterPicks`（既定 ON）が OFF の間は、renderer は要求せず、main も `counters:get` を断る（`{ ok: false, reason: "disabled" }`）。

### 3.4 取り直し

renderer は `(myLane, [enemyId+enemyLane]...)` が変わったとき（敵が増えた、表で敵の行を入れ替えた、自分のレーンが変わった）に、足りないキーだけを要求する（main 側のキャッシュがあるので、全部要求し直しても実害は無いが、renderer も直近の結果を key ごとに持つ）。手動の `⟳` ボタンで、そのレーンの全キーを `force: true`（main のキャッシュを無視）で取り直す。

### 3.5 点数とリスト（core、純粋）

`rankCounterPicks({ tables, myLane, laneOpponentId, favorites, max })`:

- 入力 `tables`: 敵ごとの `CounterTable`（取れたものだけ）。
- 各敵 e、各候補 c について、試合数で 50% に寄せた勝率 `adj = (vsWr * n + 50 * K) / (n + K)`、`K = 150`。
- 重み: 自分のレーンの対面（`laneOpponentId`、敵のレーン == 自分のレーンの敵）は `w = 2`、ほかは `w = 1`。
- 点数 `score(c) = Σ_e w_e * (adj_{e,c} - 50) / Σ_e w_e`。候補 c が e の表に無ければ `adj - 50 = 0` として足す（分母には入れる）。
- 候補から除く: 敵の 5 体と同じチャンピオン、味方がもうピックしたチャンピオン（`ws.rows` の `ally`。自分のピックは除かない）、どの表でも `n < 30` しか無いもの、`score <= 0`。
- 並び: `score` 降順、同点は合計 `n` 降順、さらに同点は id 昇順（決定的）。
- 返すもの:
  - `top`: 上位 `max = 15` 件（足りなければあるだけ）。それぞれ `{ championId, score, favorite, perEnemy: [{ enemyId, vsWr, n }] }`。
  - `favoritesOutside`: 得意ピック（そのレーンの）のうち `top` に入らなかったもの。点数があれば点数つき（score が 0 以下でも出す。除外されたもの（敵・味方と同じ）は出さない）、どの表にも無ければ `score: null`。
- 表示の最低の 10 件は保証しない（データが無ければ少なく出る）。「10〜15」は上限 15 で満たす。

### 3.6 得意ピック（設定）

- 設定 `favoritePicks: Record<Lane, number[]>`（レーンごと、各 10 体まで、重複なし、`CHAMPIONS` にある id だけ）。既定は全レーン空。壊れた値は、そのレーンだけ空に戻す（settings の寛容な読み方に合わせる）。
- レーンごとにする理由: カウンターがレーンごとなので、得意ピックもレーンごとが自然（同じ ADC をサポートでは出さない）。
- 登録の場所:
  1. Settings の新しいカード **Counter picks**: スイッチ（`counterPicks`）と、レーンごとの行（レーンのラベル、登録したチャンピオンのアイコン（×で外す）、`+` でチャンピオン検索のポップオーバー（既存のチャンピオン選択の検索 `searchChampions` を使う））。
  2. サイドバーの Counter picks のセクションで、アイコンを右クリック（または行の `☆`）で、そのレーンの得意ピックに足す / 外す（素早く登録できるように）。

### 3.7 表示（サイドバー）

場所: サイドバーの **Enemy picks（保留）セクションの直下**。保留が 0 件でも、表に敵が 1 体以上いれば出す（Viewers の後ろ）。

```
Counter picks · [Mid ▾]                       ⟳
vs  (敵のアイコン 5 つ。取れなかった敵は薄く + ⚠)
┌────────────────────────────────────────┐
│ ★[icon] ★[icon] [icon] [icon] [icon]   │  ← 1 行 5 個、最大 3 行（15）
│ [icon] [icon] ...                      │
└────────────────────────────────────────┘
Your picks: [icon +1.2] [icon —]          ← favoritesOutside（あれば）
```

- アイコン 36px（サイドバー幅に合わせて折り返し、`grid-template-columns: repeat(auto-fill, minmax(40px, 1fr))`）。アイコンの下に小さく `+3.4`（score を小数 1 桁、%pt）。
- **得意ピックの枠**: 金色の 2px の枠＋外側の光（`box-shadow`）＋右上の小さな ★。リストの中の順位は変えない（目立たせるだけ）。テーマの既存の強調色の変数があればそれを使い、無ければ CSS 変数 `--fav` を足す（ライト / ダークで読める色）。
- ホバー / フォーカスの title: `Name — +3.4 pt` と、敵ごとの `vs Ahri 56.2% (812)` の行。
- クリック: そのチャンピオンの Build ビューアを開く（既存の「ビューアを足してチャンピオンとレーンを入れる」動作。対面は自分のレーンの敵）。20 枚なら作らず既存の警告。
- 右クリック: 得意ピックに足す / 外す（今のレーン）。
- レーンの選択 `[Auto (Mid) ▾]`: `Auto` と 5 レーン。
- 状態の表示:
  - 読み込み中: 前の結果を薄く残し、見出しの横に小さなスピナー。初回は 15 個のスケルトン。
  - 一部の敵だけ失敗: 取れた分で出し、その敵のアイコンを薄く + ⚠、title に `Could not load counters for X`。
  - 全部失敗: `Could not load LoLalytics counters.` と `⟳`。
  - レーンが決まらない: `Pick a lane to see counters.`（選択だけ出す）。
  - ブラウザ / Storybook（bridge に `counters` が無い）: セクションは mock の bridge がデータを返す（stories 用）。無いときはセクションを出さない。

## 4. core（packages/core/src/counters/）

- `parseCounterQData(text, expect: { championId, lane, vsLane }) → { ok: true, table: CounterTable } | { ok: false, reason: CounterReadReason }`
  - `CounterTable = { championId, lane, vsLane, patch: string | null, rows: { championId, vsWr, n, allWr }[] }`
  - 制限: 文字数 1,000,000、`_objs` 50,000 要素、行 300 件。`JSON.parse` だけ。値は全部検査（`cid` は整数で `getChampion` にあるもの、`vsWr` / `allWr` は 0〜100、`n` は 0 以上の整数）。合わない行は捨てる。ヘッダーが無い / 2 つ以上 / 要求と合わないなら失敗。
  - `reason`: `too-large` / `bad-json` / `bad-shape` / `header-mismatch`。行 0 件は成功（空の表）。
  - 参照の解き方は runes/lolalytics-state.ts の q-data の扱いと揃える（共通にできるところは小さな関数に切り出してよい。ただし既存のテストを壊さない）。
- `counterQDataUrl(slug, lane, vsLane): string`（固定の形）。
- `predictedLane(ws, override)`（§3.1）、`counterRequests(ws, myLane)` → `{ enemyId, enemyLane, key }[]`（§3.2）。
- `rankCounterPicks(...)`（§3.5）。
- 得意ピックの設定の schema と寛容な読み方（settings.ts）。
- テスト: 実際の q-data.json を縮めた fixture（`test-helpers` に合成の作り手 `counterQData({...})` を置き、合成データで書く。実データはコミットしない）、ヘッダー不一致、壊れた JSON、参照の循環 / 範囲外、行の検査、点数の計算（重み・K・除外・同点）、`predictedLane` の優先順。

## 5. protocol

```ts
export const CounterRequestSchema = z.object({ championId: z.number().int(), lane: LaneSchema, vsLane: LaneSchema, force: z.boolean().optional() });
export type CounterResult =
  | { ok: true; table: CounterTable }
  | { ok: false; reason: "disabled" | "invalid" | "timeout" | "network" | "http" | "not-json" | "too-large" | "bad-json" | "bad-shape" | "header-mismatch" };
export type CountersApi = { get(req: CounterRequest): Promise<CounterResult> };
// LolViewerBridge に counters?: CountersApi を足す（任意。browser / hub の bridge には無い）
```

`CounterTable` の zod schema も protocol に置き、main → renderer の返り値を renderer 側でも `safeParse` する。

## 6. desktop（🔴）

- `apps/desktop/src/counters.ts`（新規）: `registerCounters({ fromApp, getEnabled })`。`ipcMain.handle("counters:get", ...)` で、`fromApp` でなければ null、`CounterRequestSchema` で検査、`getChampion` で slug を引けなければ `invalid`。§3.3 の取得・キャッシュ・同時 2 件。fetch 部分は `fetchPage` と同じ作りで、`external-views.ts` に URL を固定した `fetchCounterJson(url)` を足すか、`counters.ts` に置く（`PARTITION` を共有）。
- 取得と解析の、Electron に依存しない部分（キャッシュ、重複の束ね、同時数）は `counters-core.ts` に置き、`counters-core.test.ts` でテストする（`teams-core.ts` と同じ分け方）。
- 設定 `counterPicks` を main が知る方法: 既存の `runes:set-enabled` と同じく `counters:set-enabled` を renderer が送る。
- preload に `counters: { get, setEnabled }` を足す。
- ログ: 失敗のときだけ 1 行（`counters: fetch failed <reason> <slug> <lane>/<vsLane>`）。成功はログしない。
- CLAUDE.md の 🔴 の項に「main が LoLalytics の counters の q-data.json を、固定の URL の形で読むだけ取りに行く（M-047）」を 1 行足す。

## 7. web

- `state/counters.ts`: フック `useCounterPicks(ws, settings, override)`。要求の組み立て（`counterRequests`）、bridge への要求、結果の保持（key → `CounterResult | "loading"`）、`rankCounterPicks` の結果を返す。レーンや敵の組が変わったら足りないキーを要求。古い要求の結果は key で引くので混ざらない。
- `components/CounterPicksSection.tsx`（新規）と `.stories.tsx`: 状態ごとの story（読み込み中、結果あり（得意ピック 2 体入り、外の得意ピックあり）、一部失敗、全部失敗、レーン未定、データ少（6 件））。
- `bridge/mock.ts`: `counters.get` が合成の表を返す（stories / browser の確認用。敵の id とレーンから決定的に作る）。
- Settings に **Counter picks** カード（§3.6）。`SettingsCards.stories.tsx` に追加。
- App.tsx で ViewersSection の後ろ（Enemy picks の直下）に置く。クリックでビューアを開く動作は既存の dispatch（`addViewer` + `setChampion` + `setLane` + `setOpponent`、または新しいアクション `openCounterPick { championId, lane, opponentId }` を workspace に足す。後者を推奨: 1 回の dispatch で、位置は picked のビューアの右（`openPending` と同じ）、モード build）。

## 8. テストと確認

- core: §4 のテスト。workspace の `openCounterPick`。
- desktop: `counters-core.test.ts`（キャッシュ 30 分、失敗はキャッシュしない、重複の束ね、同時 2 件、force、disabled）。
- e2e storybook: CounterPicksSection の story のスクショ（得意ピックの枠が見えること）と、クリックでビューアができること、右クリックで得意ピックが切り替わること。
- e2e electron: `e2e/lolalytics-server.ts` に `/lol/{slug}/counters/q-data.json` を足し（合成データ）、Debug で敵を足す → サイドバーに Counter picks のアイコンが出る、サーバーへの要求が敵の数だけ（同じ組で 2 回目は来ない）、レーンを変えると取り直す。
- 完了の定義（next/CLAUDE.md）を全部通す。スクショを自分で開いて確認する。

## 9. やらないこと

- HTML のカウンターページの解析、外部ビューからの覗き取り（独立した小さな JSON で足りる）。
- 試合中（InProgress）の取得: セクションはチャンピオンセレクトの間と、試合前に表がある間だけ。`ws.last.phase` が試合中のフェーズ（`IN_GAME_PHASES`）なら出さず、要求もしない。
- ARAM（`state.isAram`）では出さない（レーンが無い）。
- 自動のピック / LCU への書き込み（表示だけ）。

## 実装メモ

（実装後に差異を書く）
