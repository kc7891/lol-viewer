# Counter picks（得意ピックの登録と、敵 5 体へのカウンター候補の表示）設計

決定 M-048。状態: **実装済み（2026-11-30。本物の LoLalytics では未確認）**。new-app-spec.md に反映済み。差異は末尾の実装メモ。

## 1. 要望（持ち主、2026-11-30）

- 自分の得意ピック（Favorite picks）を事前に登録できる。
- 相手がピックした（最大）5 チャンピオンに対するカウンターピックを、**10〜15 体アイコンで**表示する。
- 得意ピックの枠は目立たせる。
- カウンターの判定は **LoLalytics** を使う。
- 表示場所は、今のカウンター（Enemy picks → Counter ビューア）の導線のあたり（サイドバー）。
- レーンごとに違うので、**今予想しているレーン**で表示する。レーンが変わったら取り直す。

## 2. 調査: LoLalytics のカウンターのデータ（2026-11-30 に確認）

- カウンターのページ `https://lolalytics.com/lol/{slug}/counters/?lane={L1}&vslane={L2}` の文書（HTML、約 1.4MB）の `<script type="qwik/json">` に、表の全部の行が入っている（ビルドページと同じ Qwik の状態 `{"objs": [...]}`）。サイトの中の移動で読まれる `.../counters/q-data.json?...`（約 30KB）にも同じものが `{"_entry", "_objs"}` で入る。
- **JSON を直接取りに行くのはマナーが悪いので使わない（持ち主、2026-11-30）。** ルーン（M-045）と同じく、アプリのビューが普通にページを開き、そのビューが受け取った文書の本文を CDP の Fetch ドメインで覗いて読む（§3.3）。
- 形: `objs`（HTML）/ `_objs`（q-data.json）。そのオブジェクト・配列の値は `_objs` への 同じ配列への 36 進の参照（文字列）。数値はそのまま入っていることも、参照で入っていることもある（どちらも受ける）。
- 行（カウンターの 1 体）: キーがちょうど `{cid, vsWr, n, d1, d2, allWr, defaultLane}` のオブジェクト。参照を解くと例えば
  `{cid: 9, vsWr: 63.55, n: 107, d1: 16.12, d2: 11.4, allWr: 47.43, defaultLane: "jungle"}`。
  - `cid`: その行のチャンピオンの LCU id（`vslane` のレーンで使われたもの）。
  - `vsWr`: その行のチャンピオンの、`{slug}`（`lane` のレーン）に対する勝率（%）。大きいほど `{slug}` へのカウンター。
  - `n`: 試合数。`allWr`: その行のチャンピオンの全体の勝率。`d1 = vsWr - allWr`。`d2` は使わない。
  - 並びは `vsWr` の降順。件数は数十〜百数十（サイトが少なすぎる組を落としている）。
- ヘッダー: `counters` と `lane` と `vsLane` と `cid` を持つオブジェクト（HTML でも q-data.json でも 1 つ）（例 `{cid: 103, lane: "middle", vsLane: "top", ...}`）。**`cid`・`lane`・`vsLane` が要求と合うことを確かめる**（合わなければ使わない）。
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

### 3.3 取得（main）: 裏のビューで開いて覗く

- main が、ウィンドウに付けない**裏のビュー**（`WebContentsView`、id `counters-bg`、外部ビューと同じ session `persist:external`、同じ webPreferences: preload なし・Node なし・sandbox、音は消す）を 1 つだけ持つ。設定 `counterPicks` が ON で、要求が来たときに作り、要求が 30 秒来なければ閉じる（`webContents.close()`）。OFF にしたらすぐ閉じる。
- 要求 1 件 = `(enemySlug, enemyLane, myLane)`。ビューで `https://lolalytics.com/lol/{slug}/counters/?lane={enemyLane}&vslane={myLane}` を `loadURL` する（固定のホストと固定の形だけ。設定の URL テンプレートは使わない。`slug` は core の `CHAMPIONS` にある slug、レーンは `LaneSchema` だけ。main でもう一度検査）。人がそのページを開いたのと同じ通信で、要求を増やさない。
- 覗き方は Rune import と同じ `LolalyticsInterceptor`（`webContents.debugger`、CDP の **Fetch ドメインだけ**、送る命令は `ALLOWED_COMMANDS` の 5 つだけ、応答は変えずに `Fetch.continueRequest`、ページではアプリのスクリプトを一切実行しない）。パターンはビューごとに渡せるようにし、裏のビューには counters の文書だけを渡す:
  `{ urlPattern: "https://lolalytics.com/lol/*/counters/*", resourceType: "Document", requestStage: "Response" }`（と `www.`）。ビルドページのパターンは今までどおり普通のビューだけ。どの本文を読むかは core の `classifyPaused` を counters 用に広げる（main frame の文書で、パスが `/lol/{slug}/counters/` のものだけ）。
- 1 件ずつ順番に開く（同時 1 件）。次を開くのは、前のページの `did-finish-load`（または 15 秒）の後、さらに 1.5 秒あけてから。ページは最後まで普通に読み込ませる（途中で止めない）。
- 文書の本文を読んだら core の `parseCounterPage(text, "document", expect)`（§4）で解析する。文書の HTTP の状態が 200 でない、10 秒たっても本文が読めない、debugger が付けられない / 外れた → その要求は失敗（`timeout` / `http` / `intercept-unavailable`）。**直接取りに行く代わりの手段（`session.fetch`）は使わない。**
- main はその結果（`CounterTable`）だけを renderer に返す。生の本文は返さない。
- キャッシュ: main のメモリに `key = slug|enemyLane|myLane` で 12 時間（M-051。当初は 30 分）、100 件まで。失敗はキャッシュしない（次の要求で取り直す）。同じキーの要求が並んでいる / 開いている間は同じ Promise を返す。待ち行列が 10 件を超えたら古いものから `superseded` で捨てる（レーンを何度も切り替えたとき）。
- 取りに行くきっかけは renderer の要求だけ。**定期的なポーリングはしない**。
- ついで: 人が自分で開いた Counter のビューア（モード counter）は覗かない（Rune import の範囲を広げない）。
- 設定 `counterPicks`（既定 ON）が OFF の間は、renderer は要求せず、main も `counters:get` を断る（`{ ok: false, reason: "disabled" }`）。裏のビューも debugger も無い。

### 3.4 取り直し

renderer は `(myLane, [enemyId+enemyLane]...)` が変わったとき（敵が増えた、表で敵の行を入れ替えた、自分のレーンが変わった）に、足りないキーだけを要求する（main 側のキャッシュがあるので、全部要求し直しても実害は無いが、renderer も直近の結果を key ごとに持つ）。手動の `⟳` ボタンで、そのレーンの全キーを `force: true`（main のキャッシュを無視）で取り直す。

チャンピオンセレクトの後は自動で取り直さない（§13）。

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

- `parseCounterPage(text, kind: "document" | "q-data", expect: { championId, lane, vsLane })`（文書は `extractQwikJson` で取り出して `objs`、q-data は `_objs`。今は document だけ使うが、q-data も受ける） → { ok: true, table: CounterTable } | { ok: false, reason: CounterReadReason }`
  - `CounterTable = { championId, lane, vsLane, patch: string | null, rows: { championId, vsWr, n, allWr }[] }`
  - 制限: 文字数（文書 4,000,000、q-data 1,000,000。`LOLALYTICS_LIMITS` に合わせる）、`_objs` 50,000 要素、行 300 件。`JSON.parse` だけ。値は全部検査（`cid` は整数で `getChampion` にあるもの、`vsWr` / `allWr` は 0〜100、`n` は 0 以上の整数）。合わない行は捨てる。ヘッダーが無い / 2 つ以上 / 要求と合わないなら失敗。
  - `reason`: `too-large` / `bad-json` / `bad-shape` / `header-mismatch`。行 0 件は成功（空の表）。
  - 参照の解き方は runes/lolalytics-state.ts の q-data の扱いと揃える（共通にできるところは小さな関数に切り出してよい。ただし既存のテストを壊さない）。
- `counterPageUrl(slug, lane, vsLane): string`（固定の形 `https://lolalytics.com/lol/{slug}/counters/?lane=..&vslane=..`）と、その逆 `parseCounterPageUrl(url)`（覗いた文書の URL が要求と同じかを確かめる）。
- `classifyPaused` を counters の文書も見分けるように広げる（既存のビルドページの判定は変えない。テストを足す）。
- `predictedLane(ws, override)`（§3.1）、`counterRequests(ws, myLane)` → `{ enemyId, enemyLane, key }[]`（§3.2）。
- `rankCounterPicks(...)`（§3.5）。
- 得意ピックの設定の schema と寛容な読み方（settings.ts）。
- テスト: 合成の fixture（`test-helpers` に作り手 `counterStateHtml({...})` / `counterQData({...})` を置き、合成データで書く。実データはコミットしない）、ヘッダー不一致、壊れた JSON、参照の循環 / 範囲外、行の検査、点数の計算（重み・K・除外・同点）、`predictedLane` の優先順。

## 5. protocol

```ts
export const CounterRequestSchema = z.object({ championId: z.number().int(), lane: LaneSchema, vsLane: LaneSchema, force: z.boolean().optional() });
export type CounterResult =
  | { ok: true; table: CounterTable }
  | { ok: false; reason: "disabled" | "invalid" | "timeout" | "http" | "intercept-unavailable" | "superseded" | "too-large" | "no-script" | "bad-json" | "bad-shape" | "header-mismatch" };
export type CountersApi = { get(req: CounterRequest): Promise<CounterResult> };
// LolViewerBridge に counters?: CountersApi を足す（任意。browser / hub の bridge には無い）
```

`CounterTable` の zod schema も protocol に置き、main → renderer の返り値を renderer 側でも `safeParse` する。

## 6. desktop（🔴）

- `lolalytics-intercept.ts`: `attach(viewId, wc, patterns)` のように、パターンをビューごとに渡せるようにする。今の呼び出しはビルドページのパターンのまま。`ALLOWED_COMMANDS` は増やさない。
- `apps/desktop/src/counters.ts`（新規）: `setupCounters({ fromApp, partition, log })`。裏のビューの作成・破棄、待ち行列、`counters:get` / `counters:set-enabled` の IPC（`fromApp` でなければ断る。`CounterRequestSchema` で検査、`getChampion` で slug を引けなければ `invalid`）。
- Electron に依存しない部分（キャッシュ 12 時間・100 件、重複の束ね、待ち行列と間隔、上限 10、タイムアウト、force、disabled）は `counters-core.ts` に置き、`counters-core.test.ts` でテストする（`teams-core.ts` と同じ分け方。ビューの操作は注入する: `open(url)`、`onDocument`、`onFinished`）。
- preload に `counters: { get, setEnabled }` を足す。
- ログ: 失敗のときだけ 1 行（`counters: failed <reason> <slug> <lane>/<vsLane>`）。成功はログしない。
- E2E 用の診断（`LOL_VIEWER_E2E` のときだけ）: 裏のビューの有無と、開いた URL の数。
- next/CLAUDE.md の 🔴 の項を直す: 「Counter picks（設定 ON）の間だけ、ウィンドウに付けない裏のビュー 1 つで LoLalytics の counters のページを開き、同じ Fetch ドメインで counters の文書だけを覗く（M-048）」。

## 7. web

- `state/counters.ts`: フック `useCounterPicks(ws, settings, override)`。要求の組み立て（`counterRequests`）、bridge への要求、結果の保持（key → `CounterResult | "loading"`）、`rankCounterPicks` の結果を返す。レーンや敵の組が変わったら足りないキーを要求。古い要求の結果は key で引くので混ざらない。
- `components/CounterPicksSection.tsx`（新規）と `.stories.tsx`: 状態ごとの story（読み込み中、結果あり（得意ピック 2 体入り、外の得意ピックあり）、一部失敗、全部失敗、レーン未定、データ少（6 件））。
- `bridge/mock.ts`: `counters.get` が合成の表を返す（stories / browser の確認用。敵の id とレーンから決定的に作る）。
- Settings に **Counter picks** カード（§3.6）。`SettingsCards.stories.tsx` に追加。
- App.tsx で ViewersSection の後ろ（Enemy picks の直下）に置く。クリックでビューアを開く動作は既存の dispatch（`addViewer` + `setChampion` + `setLane` + `setOpponent`、または新しいアクション `openCounterPick { championId, lane, opponentId }` を workspace に足す。後者を推奨: 1 回の dispatch で、位置は picked のビューアの右（`openPending` と同じ）、モード build）。

## 8. テストと確認

- core: §4 のテスト。workspace の `openCounterPick`。
- desktop: `counters-core.test.ts`（キャッシュ 12 時間・100 件、失敗はキャッシュしない、重複の束ね、同時 2 件、force、disabled）。
- e2e storybook: CounterPicksSection の story のスクショ（得意ピックの枠が見えること）と、クリックでビューアができること、右クリックで得意ピックが切り替わること。
- e2e electron: `e2e/lolalytics-server.ts` に `/lol/{slug}/counters/` の文書（合成の qwik/json 入り HTML）を足し、Debug で敵を足す → サイドバーに Counter picks のアイコンが出る、サーバーへの counters の文書の要求が敵の数だけ（同じ組で 2 回目は来ない）、`q-data.json` への直接の要求が 0、レーンを変えると取り直す、設定 OFF で裏のビューが消える。
- 完了の定義（next/CLAUDE.md）を全部通す。スクショを自分で開いて確認する。

## 9. やらないこと

- `q-data.json` や HTML を main が直接取りに行くこと（`session.fetch` / `net.fetch`）。代わりの手段も作らない。
- 人が開いた Counter のビューアの覗き取り。
- 試合中（InProgress）の取得: セクションはチャンピオンセレクトの間と、試合前に表がある間だけ。`ws.last.phase` が試合中のフェーズ（`IN_GAME_PHASES`）なら出さず、要求もしない。
- ARAM（`state.isAram`）では出さない（レーンが無い）。
- 自動のピック / LCU への書き込み（表示だけ）。

## 10. 改訂: 敵ごとに 1 行ずつ出す（持ち主、2026-11-30）

**経緯:** 最初は「全レーンを 1 行ずつ」と考えたが、全部のレーンを取ると 25 ページ（最大 9 ページに絞る案も）になる。持ち主の判断で、**取得は今までどおり予想レーン（§3.1）だけ**にし、表示を**敵ごとに 1 行**にする。手でレーンを変えたら、そのレーンの分（最大 5 ページ）を取り直す（前に取ったレーンはキャッシュから）。全レーン案の途中のコミット（`counterRequestsAllLanes`、待ち行列の上限 15）は取り消す（上限は 10 に戻す）。

### 10.1 データ

- 取得は §3.2〜3.4 のまま（`counterRequests(ws, myLane)`、敵ごとに `lane={敵のレーン}&vslane={自分のレーン}`）。
- 行ごとの順位: 敵 e の行は、e の表 1 つだけで `rankCounterPicks`（敵 1 体、重み 1、`laneOpponentId` = e）。除外（敵 5 体・味方がピック済み・`n < 30`・`score <= 0`）は同じ。各行 最大 15。
- 全体の順位（§3.5 の敵全員の平均）は表示しない（関数とテストは残してよい。使わないなら消す）。

### 10.2 表示

```
COUNTER PICKS · vs your Mid        [Auto (Mid) ▾] ⟳
TOP [Garen]    [i][i][i][i][i][i]… │ ★[i]      →
JG  [Nidalee]  [i][i][i][i][i]…
MID [Zed] 対面 ★[i][i]★[i][i][i]…              ← 自分のレーンの対面。行を強調
BOT [Cait]     (skeleton …)
SUP [Leona] ⚠  Could not load ⟳
```

- 行は表の敵の順（Matchup と同じ TOP→SUP の並び）。左端に、その敵のレーンの略記（`TOP` / `JG` / `MID` / `BOT` / `SUP`）と敵のアイコン（22px）。
- **自分のレーンの対面の行**（敵のレーン == 自分のレーン）は、背景を薄い強調色、ラベルを強調色にし、小さな札 `LANE` を付ける。
- 右側は 1 行の帯（アイコン 30px、下に点数）。**横スクロール**（`overflow-x: auto`、`scroll-snap-type: x proximity`、細いスクロールバー）。帯の上でマウスのホイールを縦に回すと横に送る（はみ出しているときだけ。端まで行ったらページの縦スクロールに渡す）。続きがある側の端を背景色へのグラデーションで薄くする。幅 240〜480px で折り返さない。
- 得意ピック: 自分のレーンの得意ピック（`favoritePicks[自分のレーン]`）を、各行で金の枠＋★。その行の上位 15 に入らない得意ピックは、**同じ帯の末尾に区切り線の後ろに**並べる（その敵への点数。データが無ければ `—`）。セクション下の Your picks の行は無くす。
- クリック: Build ビューアを、自分のレーンと、**その行の敵**を対面にして開く。右クリック: 自分のレーンの得意ピックに足す / 外す（今と同じ）。
- アイコンのホバー: `Name — +3.4 pt vs Zed` と `vs Zed 56.2% (812)`。
- 行ごとの状態: 読み込み中（その行だけスケルトン 6 個）、失敗（`Could not load` と小さな ⟳（その敵だけ `force`））、結果なし（`No counters found`）。全部の行が失敗のときだけ、セクションの下に `Could not load LoLalytics counters.`。
- 自分のレーンが決まらない: 今までどおり `Pick a lane to see counters.`（行は出さない）。
- 見出しのホバーの説明を、行ごとの意味に合わせて直す（「各行: その敵に勝率が高いチャンピオン（あなたのレーンで）。数字は勝率の差（% ポイント）」）。
- 得意ピックがまだ無いときのヒント（UX の確認で足したもの）は残す。
- 高さ: 5 行 × 約 52px ＋ 見出しで約 300px。Cooldowns の下の位置のままで 1280×800 に収まること。

### 10.3 テスト

- core: 行ごとの順位（敵 1 体の表で 15 件、除外、得意ピックの末尾の並び）。
- Storybook: 敵 5 体（対面の行の強調、得意ピックが行の中と末尾）、1 行だけ読み込み中、1 行だけ失敗、敵 2 体だけ、幅 240px。e2e で、帯が横にスクロールできる（`scrollWidth > clientWidth`）、スクロールした後のアイコンのクリックで、その行の敵を対面にしたビューアが開く、右クリックで得意ピックが切り替わる、行の ⟳ がその敵だけを取り直す。
- Electron: 今の `electron-counters.spec.ts` の要求の数（敵の数だけ、2 回目は来ない、レーン変更で取り直す）がそのまま通ること。行の見た目のスクショ。

## 11. 改訂: 敵のビルドページ 1 枚で全レーンを取り、レーンごとに 1 行（持ち主、2026-11-30）

**経緯:** 持ち主の指摘で、ビルドページ `https://lolalytics.com/lol/{slug}/build/` の「Weak Against」のタブは全レーン分を出し、そのデータは最初の HTML（`qwik/json`）にもう入っていることが分かった（Ekko で確認、2026-11-30）。**敵 1 体 = 1 ページで全レーン分**が取れるので、取得をこちらに替え、表示を**レーンごとに 1 行**にする（持ち主の選択）。§10 の「敵ごとに 1 行」と counters ページの取得は、この節で置き換える。

### 11.1 データ（確認した形）

- ビルドページの `qwik/json` の `objs` に、キー `enemy` と `enemy_h` などを持つオブジェクトが 1 つある（ルーンのビルドと同じページの状態）。
  - `enemy_h`: `["id", "wr", "d1", "d2", "pr"]`（列の名前。`id` と `wr` が 0 番目と 1 番目であることを確かめる）。
  - `enemy`: キーがちょうど `top / jungle / middle / bottom / support` のオブジェクト。値は行の配列で、行は数値 6 つ `[id, wr, d1, d2, pr, n]`（例 `[103, 52.68, 5.72, 0.06, 5.77, 7864]`）。各レーン 150〜170 行。
  - `wr` は**ページのチャンピオン（敵）の、そのレーンの X に対する勝率**。例: Ekko（Mid）の Weak Against の Talon / TF / Akali が、`enemy.middle` の `wr` の低い順の上位と一致した。だから X の敵への勝率は `100 - wr`。`n` は試合数。
- ヘッダー: キー `counters`、`lane`、`cid`、`defaultLane` を持つオブジェクト（例 `{cid: 245, lane: "middle", defaultLane: "middle", counters: {strong, weak}, ...}`）。`cid` と `lane` が要求（敵の id と敵のレーン）と合うことを確かめる。
- 敵のレーンは URL の `?lane={敵のレーン}` で決める（表の敵の行のレーン）。

### 11.2 取得

- 要求 1 件 = `(敵の id, 敵のレーン)`。裏のビュー（§3.3 のまま: 1 件ずつ、1.5 秒あける、キャッシュ 12 時間（M-051）、上限 10、ポーリングなし、直接の fetch なし）で `https://lolalytics.com/lol/{slug}/build/?lane={敵のレーン}` を開く。
- 裏のビューの覗きのパターンは、counters の文書をやめ、**ビルドページの文書（main frame の Document）だけ**にする（`q-data.json` は裏のビューでは読まない）。読んだ本文は counters の解析に回す（ルーンの解析には回さない。人が開いたビューは今までどおりルーンの scope のまま）。`ALLOWED_COMMANDS` は増やさない。
- キャッシュのキーは `敵の id|敵のレーン`。**自分のレーンを変えても取り直さない**（行の強調が動くだけ）。敵が表の別の行に移ったとき（入れ替え）だけ、新しいレーンで取り直す。
- 最大 5 ページ（敵の数）。
- counters ページ用のコード（`parseCounterPage`、`counterPageUrl` / `parseCounterPageUrl`、counters の Document のパターン、`counterRequests` の自分のレーンの組み合わせ）は消す（テストも置き換える）。

### 11.3 点数（レーンごと）

- 行 L の候補 = 各敵 e の表の `enemy[L]` に出てくるチャンピオン。`xWr = 100 - wr`、`adj = (xWr * n + 50 * 150) / (n + 150)`。
- 重み: **そのレーン L の対面の敵**（表の行 L の敵）は 2、ほかの敵は 1。`score = Σ w (adj - 50) / Σ w`（表に無い組は 0。分母には入れる）。全部の行で同じ式（自分のレーンだけ特別にしない）。
- 除外（敵 5 体・味方がピック済み・どの表でも `n < 30` しか無い・`score <= 0`）、並び、上位 15 は §3.5 のまま。
- 行 L の対面がまだいなくても、ほかの敵の表から出す（重みは全部 1）。敵が 1 体もいなければセクションを出さない（今と同じ）。

### 11.3a 点数の改訂（本物のデータで確かめて、2026-11-30）

本物のビルドページ（Ekko Mid、Ahri Mid、Ekko Top）で、作った解析と点数を確かめて、次の 3 つを直した。

1. **列は名前で探す**: 本物の `enemy_h` は `["id", "wr", "d1", "d2", "pr", "n"]` の **6 列**（合成のデータは 5 列で作っていたので、本物では `bad-shape` で全部失敗していた）。`id` / `wr` / `n` を名前で探し、行はその位置で読む。列の数と合わない行は捨て、1 行も合わなければ `bad-shape`。
2. **基準は 50% ではなく、そのレーンの平均**: Ekko（勝率 54%）は、ほとんどの相手に勝ち越している。「Ekko に 50% より勝つ」だと 1 体しか残らなかった。点数を `counterEdge = (vsWr - レーンの平均) × n / (n + 150)` に替えた。レーンの平均は、その敵の表のそのレーンの `vsWr` を試合数で重み付けした平均（`laneBaseline`）。重み（対面 2 倍）と平均の取り方は同じ。これで Ekko の MID の行は Talon / Twisted Fate / Akali の順（LoLalytics の Weak Against と同じ）になり、どのレーンも 14〜15 体出る。
3. **そのレーンで使われないチャンピオンを除く**: 少ない試合数で勝率の高いオフメタ（Ekko の TOP の行の Orianna 35 試合、Katarina、Azir）が上位に来ていた。候補は、そのレーンの適性（`champion_lane.csv` の 0〜5）が 1 以上のチャンピオンだけにした（適性はほぼ 0 か 5 の二択）。最低の試合数も 30 → **100** に上げた。得意ピックは、適性が 0 でも行の末尾には出す。

### 11.4 表示

```
COUNTER PICKS                 [Auto (Mid) ▾] ⟳
TOP [Garen]    [i][i][i][i][i][i]… │ ★[i]   →
JG  [Nidalee]  [i][i][i][i][i]…
MID [Zed] YOU  ★[i][i]★[i][i][i]…           ← 自分のレーン。行を強調
BOT [Cait]     [i][i][i]…
SUP —          [i][i]…                       ← 対面がまだいない
```

- 行は TOP→SUP。左にレーンの略記と、そのレーンの対面の敵のアイコン（いなければ `—`）。**自分の予想レーンの行**を強調（薄い強調色の背景、強調色のラベル、`YOU` の札。Matchup の YOU と同じ見た目）。§10 で作った横スクロールの帯（1 行、ホイールで横、端のグラデーション、得意ピックを末尾に区切って並べる）はそのまま使う。
- 得意ピック: 行 L で `favoritePicks[L]` を金の枠＋★。上位 15 に入らない得意ピックは同じ帯の末尾（区切りの後ろ）。右クリックは**行のレーン**の得意ピックに足す / 外す。
- クリック: Build ビューアを、**行のレーン**と**行の対面の敵**（いなければ対面なし）で開く。
- ホバー: `Name — +3.4 pt (Top)` と、敵ごとに `vs Garen 56.2% (812)`（X の敵への勝率 = `100 - wr`）。
- 状態: 敵ごとに読み込み中 / 失敗がある。行は、その行に効く表（全部の敵）が 1 つでも取れていれば出し、取れていない敵があれば行の左の敵のアイコン…ではなく、見出しの下の小さな `vs` の並び（敵のアイコン。読み込み中は薄く、失敗は薄く + ⚠ と、押すとその敵だけ取り直す）で示す。全部の敵が読み込み中ならスケルトン（各行 6 個）、全部失敗なら `Could not load LoLalytics counters.` と ⟳。
- レーンの選択（`Auto (Mid)` / 5 レーン）は、強調する行（YOU）を決めるだけ。取り直しは起きない。自分のレーンが決まらないときは、強調なしで 5 行とも出し、選択の横に小さく `Lane?`。
- 見出しのホバーの説明: 「各行: そのレーンで、敵に勝率が高いチャンピオン（LoLalytics）。数字は勝率の差（% ポイント）。その行の対面は 2 倍」。
- 得意ピックがまだ無いときのヒント（自分のレーンの行の得意ピックが 0 のとき）は残す。
- 高さは §10 と同じく約 300px（`vs` の並び 1 段を足しても 1280×800 で Cooldowns の下に収まること）。

### 11.5 テスト

- core: ビルドページの解析（`enemy` / `enemy_h` の検査、ヘッダーの `cid` / `lane` の不一致、行の検査、壊れた JSON、上限）を合成の fixture で。レーンごとの点数（対面 2 倍、`100 - wr`、対面なしの行、除外、得意ピックの末尾）。
- desktop: 裏のビューの scope がビルドの文書だけを読み、ルーンの scope と混ざらないこと（`classifyPaused` / interceptor のテスト）。キャッシュのキーとレーン変更で取り直さないこと。
- Storybook: 5 行（YOU の行、得意ピックが 2 つのレーン、末尾の得意ピック）、対面がいない行、1 体だけ失敗、全部読み込み中、自分のレーン未定、幅 240px。e2e: 横スクロール、クリックで行のレーンと対面のビューア、右クリックで行のレーンの得意ピック、レーンの選択で強調が動き要求が増えないこと。
- Electron: `lolalytics-server.ts` に合成のビルドページ（`enemy` 入り）を足す。敵 2 体 → ビルドページの要求が 2 つだけ、counters のページと `q-data.json` の要求は 0、レーンを変えても増えない、敵の入れ替えで取り直す、設定 OFF で裏のビューが消える。

## 12. 改訂: 期間を「Patch / 7d」から選ぶ、薄いデータは自動で 7d、VS の段とレーンの選択を消す、見出しは Counter（持ち主、2026-11-30）

**要望:** パッチが更新された直後は試合数が少なく、急に何も出なくなると困る。持ち主の案で、**データの期間を「今のパッチ（`Patch`）」と「直近 7 日（`7d`）」から選べる**ようにし、パッチ直後（薄いデータ）は自動で 7d に切り替える。あわせて、見出しの下の VS の段と**レーンの選択（`Auto (Mid)`）を消し**、見出しは `Counter` だけにする。行の高さは今のまま。

最初に考えた「読み込んだ結果を端末に保存して使う」案は**やめた**（7d の切り替えで足りるため）。その途中のコミット（`chooseCounterTable` など、`bd05541`）は取り消した（revert）。期間を設定に保存する案（`counterPeriod`、Settings のラジオ）も、持ち主の指示で**やめた**（試合ごとの画面の状態にする）。

### 12.1 データ（確かめた、2026-11-30）

- `https://lolalytics.com/lol/{slug}/build/?lane={敵のレーン}&patch=7` で直近 7 日の同じページになる。中の形は今のパッチのときと同じ（`enemy` / `enemy_h` / ヘッダー）。ヘッダーの `patch` が `"7"` になる（今のパッチのときは `"16.23"` のような番号）。
- 例: Jinx Bot の全レーンの試合数の合計は、今のパッチ（16.23 の途中）で約 124 万、7 日で約 61 万。

### 12.2 期間と取得

- 期間は `"patch" | "7d"`（`CounterPeriod`。protocol）。**設定には保存しない**。renderer の試合ごとの状態（`useCounterPicks`）。
- `"7d"` のときだけ URL に `&patch=7` を付ける。URL の形はこの 2 つだけ（`enemyPageUrl(slug, lane, period)`。`parseEnemyPageUrl` / `normalizeEnemyPageUrl` は `patch` が無いか `7` ちょうどのときだけ受け、ほかの `patch=`・複数の `patch` は断る。結果に `period` が入る）。覗く対象（裏のビューのビルドページの文書）は変えない。
- キャッシュと要求のキーに期間を入れる（`counterKey(敵の id, 敵のレーン, 期間)` = `id|lane|period`）。`CounterRequest` は `period`（既定 `"patch"`）を持つ。期間を切り替えたら、その期間の分（敵の数、最大 5 ページ）を取る。前の期間の結果はキャッシュ（main も renderer も 12 時間、M-051）に残るので、戻すときは取り直さない。
- 解析: `parseEnemyPage(text, { championId, lane, period })` が、ヘッダーの `patch` が `"7d"` なら `"7"`、`"patch"` なら `"7"` でないことを確かめる（違うページを読まないため。違えば `header-mismatch`）。
- **自動の切り替え（純関数）**: `nextCounterPeriod({ current, manual, tables })`（core）。`manual` か `current` が `"7d"` なら `current` のまま。`current` が `"patch"` で、`tables`（読めた `Patch` の表）のどれかが `isThinTable`（全レーンの試合数の合計が `COUNTER_THIN_GAMES` = 20,000 未満）なら `"7d"`。それ以外は `"patch"`。
- **試合ごとの状態**: 試合は自動の `Patch` で始まる。自動のとき、薄い `Patch` の表が来たら一度だけ `7d` に切り替える（7d のページを取る。**取れるまでは `Patch` の行をそのまま見せる**。敵ごとに、その期間の表が読み込み中の間だけ、もう一方の期間の表を使う。空にちらつかない）。利用者がトグルを押したら `manual` になり、その試合の間はもう自動で切り替えない。新しい試合（`ws.seenEnemies` が空でなくなった後に空に戻る。今までの「新しい試合」の検出と同じ）で、自動の `Patch` に戻る。

### 12.3 表示

- 見出しの行: `Counter`（`aria-label` も）、期間の切り替え（小さな 2 つのボタン `Patch` / `7d`。選ばれている方を強調。`aria-pressed`）、`⟳`。**レーンの選択は無い**。幅 240px でも 1 行に収める。ホバー: `Patch: this patch only (LoLalytics default)` / `7d: the last 7 days (more games right after a new patch)`。見出しのホバーの説明はそのまま。
- **自分のレーン（YOU の行）は常に自動の予想**（`predictedLane(ws)`。手動の上書きは無い）。予想できないときは、どの行も強調せず、ほかには何も出さない（`Lane?` の表示は無い）。
- **自動で 7d にしたときの案内**: 見出しの下に 1 行だけ小さく `New patch, few games: showing 7d.`（ボタンは無い。トグルがすぐ上にある）。利用者が選んだ後は出さない。パニックにならないよう、行は薄いデータのままでも出す（最低の試合数 100 で空になった行は、今までどおり `No counters found`）。
- **VS の段を消す。** 敵ごとの状態は、各行の左の**対面の敵のアイコン**（22px）に出す（敵はどれか 1 つの行にいる）:
  - 読み込み中: アイコンを薄く + 小さなスピナー。
  - 失敗: 薄く + ⚠。クリックでその敵だけ取り直す。ホバー `Could not load counters for X. Click to retry.`
- 全部の敵が失敗したときだけ、今の `Could not load LoLalytics counters.` と ⟳。
- 行の高さは変えない。Settings の Counter picks カードに期間の選択は置かない（保存しないため）。

### 12.4 テスト

- core: URL（`patch=7` の有無、ほかの `patch=` は受けない）、ヘッダーの `patch` と期間の照合、`isThinTable`（20,000）、`nextCounterPeriod`（薄い表で 7d、手動は変えない、7d のまま）、`predictedLane`（手動なし）。
- desktop: キャッシュのキーに期間が入る（`&patch=7` の別ページを開く、戻すと開かない、違う期間のページは `header-mismatch`）。
- Storybook: 期間の切り替え（`7d` を押すと要求の期間が変わり、戻すと増えない）、薄いデータの自動の切り替えと案内、手動の `Patch` が続く、新しい試合で自動に戻る、行の敵のアイコンの状態（読み込み中・失敗とクリックでの取り直し）、VS の段とレーンの選択が無いこと、見出しが `Counter`、幅 240px / 300px で見出しと案内が 1 行。
- Electron: `lolalytics-server.ts` が `patch=7` の要求に `patch: "7"` のページを返し、薄い `Patch` のページ（`counterThin`）も返す。薄い敵を足す → `&patch=7` の要求が敵の数だけ自動で続く（案内が出る）。手動で `Patch` に戻すと自動では切り替わらず、戻したり進めたりしても要求は増えない。

## 13. 改訂: 試合の後は取り直さない（持ち主、2026-12-06）

**要望:** 試合が終わった後に取り直すのは無駄なのでやめる（M-050）。

**原因:** セクションは `IN_GAME_PHASES` と ARAM の間だけ消える。試合の後は Lobby / None に戻り（続けて Matchmaking / ReadyCheck）、また出る。`ws.rows` は新しい `matchSeq`（ChampSelect に入ったとき）まで消えないので、終わった試合の敵が残っている。試合中は `requests` が空になり、戻ると keySig が元に戻って取得の effect が走る。試合は 30 分を超えるので、期限切れと失敗した表が全部対象になり、main の 30 分のキャッシュも切れていて、最大 5 ページを開き直していた。30 分ごとの tick も同じ。

### 13.1 振る舞い

- `counterAutoRefresh(ws)`（core）: `ws.last == null` か `ws.last.phase === "ChampSelect"` のときだけ true。
- true（ChampSelect）: 今までどおり。足りない・期限切れ・失敗した表を自動で取り、期限の tick も動く。
- false（それ以外でセクションが出るフェーズ）: 持っている表はそのまま（期限切れでも失敗でも取り直さない）、tick も止める。**一度も持っていないキーだけ**取る。
- どのフェーズでも動く: `⟳`（force）、敵ごとの取り直し、期間の切り替え（まだ持っていない期間は取る）。
- main（🔴）は変えない。

### 13.2 端ケース

- 新しい試合: ChampSelect に入ると新しい `matchSeq` で `ws.rows` が空になり、敵が決まるたびに通常どおり取る。
- ドッジ: ロビーに戻る。持っている表をそのまま出し、取り直さない。
- 試合の途中や後にアプリを起動: `ws.last` が無い間は自動の取り直し（持っている表が無いので取るだけ）。フェーズが分かった後で、持っていないキーだけ取る。
- 試合の後に設定を ON にした: 表を一度も持っていないので取る。
- 期間の切り替え: 持っていない期間は取る。持っている期間は取り直さない。

### 13.3 テスト

- core: `counterAutoRefresh` のフェーズ別の表。ChampSelect → InProgress → Lobby で `counterRequests` が 2 件のまま、`counterPicksActive` が true、`counterAutoRefresh` が false。新しい `matchSeq` で要求が空になり true に戻る。
- Storybook `AfterTheGame` と e2e: ChampSelect で 31 分後に取り直す（5 → 10）、試合中は出ない、試合の後は 5 行（Zed は失敗のまま）で呼び出しが増えない、Zed の取り直しで 11、`⟳` で 16。

## 実装メモ（2026-11-30）

設計どおりに実装した。差異と補足:

- **ファイル**: core は `packages/core/src/counters/`（`url.ts`、`parse.ts`、`rank.ts`、`test-helpers.ts`）。desktop は `counters-core.ts`（Electron 非依存。テストあり）、`counters.ts`（ビューと IPC）。web は `state/counters.ts`（フック）、`components/CounterPicksSection.tsx`（`CounterPicksView` と、フック・設定・レーン選択をつなぐ `CounterPicksSection`）。
- **protocol**: `CountersApi` に `setEnabled(enabled)` を足した（設計は `get` だけ。renderer が設定を main に伝える入口が要るため。IPC は `counters:set-enabled`）。`CounterResult` の失敗の理由は設計の一覧どおり（`no-script` は `parseCounterPage` の失敗にも使う）。
- **キー**: キャッシュと重複の束ねのキーは `championId|敵のレーン|自分のレーン`（設計の `slug|...` ではなく ID。renderer と main で同じ `counterKey`）。
- **`classifyPaused`**: 第 3 引数 `scope`（`"build"` 既定 / `"counters"`）を足した。counters の scope は、メインフレームの counters の Document だけを `{ kind: "counters" }` で読み（200 以外は `status`）、ビルドページと `q-data.json` は読まない。ビルドの scope は counters の文書を読まない（どちらもテストあり）。`LolalyticsInterceptor.ensure(viewId, wc, scope)` でビューごとに scope とパターン（`COUNTERS_PATTERNS`）を決め、counters の本文は 4 つ目のコンストラクタ引数 `onCounters` に渡す。`ALLOWED_COMMANDS` は増やしていない。
- **制限**: `parseCounterPage` の `objs` の上限は、文書が 100,000 要素（設計は 50,000）、q-data が 50,000。約 1.4MB の文書の要素数を実物で確かめていないので、文書は `LOLALYTICS_LIMITS.objs` に合わせて広くした（文字数の上限 4,000,000 / 1,000,000 は設計どおり）。
- **間隔**: ページごとに、本文が読めた（または失敗した）後、`did-finish-load` / `did-fail-load`（または開いてから 15 秒）の 1.5 秒後に次を開く。本文が 10 秒で読めなければ `timeout`。裏のビューは、キューが空になって 30 秒後に閉じる。裏のビューは LoLalytics 以外へのナビゲーション（`will-navigate` / `will-redirect`）を止め、ポップアップは断る。`open` は固定の URL の形（`parseCounterPageUrl`）だけ読み込む。
- **renderer**: 取得済みの表は 12 時間（M-051。当初は 30 分）、60 件まで持つ。失敗は、まだ有効な表を置き換えない。設定を OFF → ON にしても renderer の表は残る（main のキャッシュは OFF で捨てるので、`⟳` で開き直す）。レーンの手動の選択は、`ws.seenEnemies` が空でなくなった後に空に戻ったとき（新しい試合）に Auto に戻す。
- **操作**: 行の `☆` ボタンは作らず、右クリックと、アイコンにフォーカスして `F` キーで得意ピックを切り替える（キーボードの代わり）。10 体いっぱいのレーンに足そうとすると警告を出す。`openCounterPick` は未知のチャンピオンも断る。
- **表示**: `Auto` の選択肢は、予想できているとき `Auto (Mid)`、できていないとき `Auto`。表に敵がいればレーンが決まらなくてもセクションを出す（`Pick a lane to see counters.`）。`--fav`（金）はこの機能のために CSS の変数を足した。
- **ログ**: 失敗だけ `[counters] failed <reason> <slug> <lane>/<vsLane>`（warn）。オン / オフは info。E2E の診断（`__lolViewer.counters.diagnostics()`）は裏のビューの有無・debugger・開いた数・キャッシュの命中数・失敗数・URL。
- **テスト**: core `counters.test.ts`（解析、ヘッダー不一致、行の検査、点数、`predictedLane`、`classifyPaused`、設定、`openCounterPick`）、desktop `counters-core.test.ts` と `lolalytics-intercept.test.ts`（scope とパターン）、Storybook の e2e（15 個・枠・Your picks・クリックでビューア・右クリックで切り替え・レーン変更・一部失敗・Settings の登録）、Electron の e2e `electron-counters.spec.ts`（`rune-import.jsonl` と、`lolalytics-server.ts` の合成の counters 文書。Debug で敵を足す → 要求の URL と数、キャッシュ、`q-data.json` が 0、レーン変更、`⟳`、失敗した敵、設定 OFF）。実データはコミットしていない。
- **UX の確認での修正（2026-11-30）**:
  - 場所: Enemy picks の直下だと、チャンピオンセレクトで Enemy picks が 5 行あると画面（高さ 800px）の外に出たので、**Cooldowns の直下（Viewers の上）**に移した。
  - レーンの選択: ブラウザの素の `<select>` が明るい灰色で浮いていたので、アプリの色（`--bg-3`、`--line-strong` の枠）に合わせた。
  - 分かりにくさ: そのレーンの得意ピックがまだ無いとき、リストの下に `Right-click a champion to mark it as your pick.` を出す。見出しのホバーで、数字の意味（敵への勝率の差の平均、% ポイント、対面は 2 倍）を説明する。
- **未確認**: 本物の LoLalytics のページの `qwik/json` の形（設計の調査 2026-11-30 のとおりと想定）、裏のビューでのページの読み込み（広告、Cloudflare、サービスワーカー）、本物の League Client の champ select での予想レーン。

- **敵ごとに 1 行（§10 の実装、2026-11-30）**:
  - 全レーン案のコミット（`2a58059`）は `git revert` で取り消し、取得は `counterRequests(ws, myLane)`、待ち行列の上限は 10 に戻した。`rankCounterPicks` の使い方だけ変えた（敵 1 体の表を 1 つ渡す。関数は変更なし。複数の表の平均もテストと一緒に残してある）。
  - `useCounterPicks` は `rows: CounterRow[]`（`enemyId`、`lane`、`mine`、`state` loading / failed / ok、`ranking`、`refresh`）を返す。行の `⟳` はその敵のキーだけ `force` で取り直す。`allFailed` は行があり、取得中でなく、全部失敗のとき。レーンが決まらないときは行は空で `Pick a lane to see counters.`。
  - 帯（`Strip`）は、横スクロールで縦のホイールを横に送る（端まで行ったらページへ）、端のグラデーションは `data-left` / `data-right`。得意ピックの区切りは `.cp-divider`。背景色は `--cp-bg`（対面の行は薄い強調色）に合わせてグラデーションを描く。
  - 見出しのホバーは行ごとの意味に変えた。`Your picks` の行と、`counterFavorites` の「上位外」の使い方（今は帯の末尾）を変えた。
  - テスト: core に敵ごとの順位（15 件、除外、得意ピックの末尾・データ無しは null）、Storybook は Results / 240px / 480px / 敵 2 体 / 1 行だけ読み込み中・失敗 / 全部失敗 / レーン不明、e2e は帯が横にスクロールできること、スクロール後のクリックでその行の敵を対面にした Build ビューアが開くこと、右クリックで得意ピックが切り替わること、1280×800 で Cooldowns の下に収まること。

- **改訂 2 の実装（§11、2026-11-30）**:
  - 取得は敵ごとのビルドページ 1 枚。`counterRequests(ws)` は自分のレーンを取らず、キーは `counterKey(敵の id, 敵のレーン)`。protocol の `CounterRequest` から `vsLane` を消し、`CounterTable` は `rows: { top, jungle, middle, bottom, support }`（各 `{ championId, vsWr = 100 - wr, n }`、`allWr` は消した）。
  - core: `parseCounterPage` / `counterPageUrl` / `parseCounterPageUrl` / `normalizeCounterPageUrl` と counters の Document パターンを消し、`parseEnemyPage`（`counters/parse.ts`）と `enemyPageUrl` / `parseEnemyPageUrl` / `normalizeEnemyPageUrl`（`counters/url.ts`。`/vs/` のページと `lane` 無しは断る）を足した。検査は、見出し（`cid`、`lane`、`counters` を持つ 1 つ）、`enemy` + `enemy_h` を持つ 1 つ、`enemy_h` が `id, wr, d1, d2, pr`、`enemy` のキーがちょうど 5 レーン、行は数 6 個、レーンごと 400 行まで（超えたら `bad-shape`）、出力は 1 レーン 300 行まで。行の不正は 1 行ずつ捨てる。文字数・`objs`・メンバーの上限は `LOLALYTICS_LIMITS` と同じ。文字列（列の名前）は `objs` への参照として読む（合成 fixture と同じ。本物で列の名前が参照でなく直に入っている形なら `bad-shape` になるので、本物での確認が要る）。
  - `rankCounterPicks` は `lane` を取り、各表の `rows[lane]` を使う。分母は、取れた表の重みの合計（失敗・読み込み中の敵は入れない）。
  - `classifyPaused` の counters scope は、main frame のビルドページの Document（`?lane=` あり、`/vs/` でない）だけを `counters` として読む。普通のビューの scope は同じページをルーン用に読む（counters には回さない）。`COUNTERS_PATTERNS` はビルドページの Document だけ。
  - renderer: `useCounterPicks` は `enemies`（`vs` の並び。loading / failed / ok と、その敵だけの `refresh`）と、5 行の `rows`（`opponentId`、`mine`、`ranking`）を返す。`pending`（取れた表が 0 で読み込み中がある）のときだけ行がスケルトン。`vs` の並びは見出しの下、行の左は `cp-lane-label`（`YOU` の札）と対面のアイコン。
  - テスト: core（`parseEnemyPage` の検査、レーンごとの点数、`classifyPaused` の両 scope）、desktop（`counters-core.test.ts` のキーと要求、`lolalytics-intercept.test.ts` の scope 分離）、Storybook の 5 行・1 体失敗・全部読み込み中・全部失敗・自分のレーン未定・240px、e2e、Electron（合成のビルドページ。敵 2 体で要求 2 件、counters ページと `q-data.json` は 0、レーン変更で増えない、敵の入れ替えで取り直す、設定 OFF）。

- **改訂 3 の実装（§12、2026-11-30）**:
  - 取り消し: `bd05541`（保存した表の選択）は `git revert` した。期間を設定に持つ案（`counterPeriod`）は一度実装したが、持ち主の指示（保存しない、試合ごと、薄いと自動で 7d）で外した。
  - 期間: protocol に `CounterPeriod`（`COUNTER_PERIODS`）、`CounterRequest.period`（既定 `patch`）。core に `enemyPageUrl(slug, lane, period)`、`counterKey(id, lane, period)`、`counterRequests(ws, period)`、`COUNTER_THIN_GAMES` / `isThinTable` / `nextCounterPeriod`、`parseEnemyPage` の `expect.period`。`predictedLane(ws)` は手動の引数を消した。main（`counters-core.ts`）は要求の `period` で URL とキーを作る。ログは `failed <reason> <slug> <lane> <period>`。
  - renderer: `useCounterPicks(ws, enabled, favorites, api)` が期間（`period`、`setPeriod` = 手動、`autoSwitched`）を持つ。レーンの手動の選択（`override`）と `Lane?`、`cp-vs` の段（`EnemyChip`）、`cp-lane` の選択は消した。行は `opponent`（対面の敵の状態と取り直し）を持ち、アイコンが状態を出す（`Opponent`）。見出し `Counter`、トグル `Patch` / `7d`（`.cp-period`）。
  - 切り替えの途中: 敵の表が読み込み中の間だけ、もう一方の期間の表を使うので、7d の行が来るまで `Patch` の行が残る。
  - テスト: core `counters.test.ts`（URL、キー、ヘッダー照合、`isThinTable`、`nextCounterPeriod`）、desktop `counters-core.test.ts`、Storybook（`AutoSwitched` / `AutoSwitchedNarrow` / `NewMatchResets` ほか）と e2e、Electron は合成サーバーの行を**そのレーンに適性のあるチャンピオン**（`lanes[lane] >= 1`）だけ・100 試合以上にした（`LANE_COUNTER` が各レーンの先頭）。薄いページは 1 レーン 30 行 × 100 試合。
