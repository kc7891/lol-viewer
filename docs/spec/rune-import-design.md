# ルーンとサモナースペルの自動セット（Rune import）設計書

アプリの外部ビューで開いている **LoLalytics のビルドページに表示されているルーンページとサモナースペル**を、ボタン 1 つで League Client に設定する。Blitz / Porofessor / Mobalytics と同じく、クリックの再現ではなく League Client のローカル API（LCU）に書き込む。

- 状態: **実装済み（2026-11-28。実機は未確認）。差異は末尾の「実装メモ」**。持ち主の判断（§15、2026-11-28）を反映した。決定 M-044（§16）。この文書から実装する。
- ゾーン: `packages/lcu`（🔴）と `apps/desktop`（🔴）に手を入れる。**注意深くレビューする**。アプリで初めての LCU への書き込みになる（§4 のポリシーの変更）。
- 実装の順番: §13.5 の順（fixture → core → lcu / fake-lcu → story → desktop → E2E）。

---

## 1. 結論（先に要点）

| 論点 | 方針 |
|---|---|
| 置き場所 | 設定 `runeImport`（Settings の Rune import カード、**既定 OFF**）が ON のとき、ビューアのペインのヘッダーに 4 段目の **Runes の行**を出す（全ペイン同じ高さ）。ボタンの文字は短く（`Runes` / `Runes · Highest Win`）、横に一番大事な理由か要約。問題があれば **⚠**（止める理由）か **ⓘ**（注意だけ）を出し、ホバー / フォーカスで**今の理由を全部**一覧にした吹き出しを、外部ビューに重ならない**上向き**に出す（§10.4） |
| 事前の検出 | main が、表示中の LoLalytics のビルドページを**出来事があったときだけ**読み直す（読むだけ）: 読み込みの完了、ページ内の移動、そのビューの中でのクリック / キー（`input-event` の `mouseUp` / `keyUp`。250ms 後と、変わらなければ 1 秒後にもう 1 回）、ビューが見えたとき、設定を ON にしたとき。**定期的なポーリングはしない**。結果（準備 OK / 理由のコード）を renderer に送る。押したときは必ず読み直す（押したときの結果が正） |
| 読み取り | 固定の読み取りスクリプト（core の `LOLALYTICS_SCAN_SCRIPT`）を `executeJavaScriptInIsolatedWorld` で実行。**今開いているタブ**（Highest Win Build / Most Common Build）の要約の枠だけを読む。判定と検査は core の純粋関数。DOM が変わったときは、どこが壊れたか分かる理由のコード（`tab-not-found`、`summary-not-found` …）を出す |
| 書き込み | `packages/lcu` に**書き込みを 3 つだけ**足す: ルーンページの作成（POST、名前は `LoL Viewer` 固定）、ルーンページの削除（DELETE、**アプリのページだけ**）、サモナースペルの変更（PATCH）。汎用の `request()` は作らない。本文は zod で検査 |
| ルーンページ | アプリのページは**常に 1 つだけ**で、**必ずそれを使い回す**（DELETE → POST）。2 つ目は作らない。アプリのページが無く空きも無いときは何も上書きせず、1 つ空けてもらう（その後はその 1 つを使い回すと伝える） |
| スペル | チャンピオンセレクト中だけ。今 Flash を置いている側（D / F）を保つ。セレクトの外ではルーンだけ（行にそう出す） |
| 試合中 | **書き込まない（固い規則）**。`packages/lcu` が書き込みの**直前に毎回** gameflow-phase を GET し直し、許可リストのフェーズでだけ送る。ゲームの Live Client Data API のポート（127.0.0.1:2999）が開いていても送らない（§5） |
| チャンピオン違い | **常に止める**（確認は出さない）。行に `Wrong champion` |
| データ | ルーンの系統・スロット・名前、スペルの ID と名前は Data Dragon から**生成したファイル**（`pnpm champion-data` に足す）。実行時の取得はしない |
| テスト | core の単体テスト（保存した LoLalytics の HTML を jsdom で読む。理由の優先順位と文言の表）、fake-lcu の統合テスト（フェーズごとに送られないこと）、理由ごとの story、Electron の E2E（外部ビューに fixture を出す。壊した fixture、タブの切り替え、試合中） |

---

## 2. 目的 / 範囲

### 2.1 やること
- ペインの Runes の行。押すと、そのペインで表示中の LoLalytics のビルドページ（`/lol/<champ>/build/`、`/lol/<champ>/vs/<champ2>/build/`、クエリ付きも可）から、開いているタブのルーン 9 個とスペル 2 個を読み、League Client に設定する。
- 押す前から、使えるか・使えないならなぜかを行に出す（事前の検出、§10）。DOM の変化で読めなくなったことも分かる。
- 書き込みの安全の規則（§5）、`packages/lcu` の書き込み 3 つ（§9）、fake-lcu の書き込みの再現（§7.5）。
- 設定 `runeImport`（Settings の Rune import カード、既定 OFF）。OFF のときは行を出さず、main は事前の検出もせず、押されても断る。
- 生成データ `runes.json` / `spells.json`（§7.4）。

### 2.2 やらないこと
- **自動での設定**（ピックしたら勝手に入れる、など）。必ずユーザーがボタンを押したときだけ（§3.3）。事前の検出は読むだけで、LCU にも書かない。
- アイテムセット（予定なし、§15.2）、LoLalytics 以外のサイト、ARAM のページ（アプリの ARAM は u.gg）。
- スキルの上げ順、試合中の操作、`PUT`、`/lol-perks/v1/currentpage` への書き込み。
- ユーザーのルーンページの削除・上書き（上書きのオプションも作らない。持ち主の判断）。
- チャンピオン違いのときの「それでも適用」。

---

## 3. 調査の結果

### 3.1 LCU の API（非公式。コミュニティの文書。変更の保証なし）
出典: [hextechdocs: How to set runes using the LCU](https://hextechdocs.dev/how-to-set-runes-using-lcu/)、[CommunityDragon / awesome-league](https://github.com/CommunityDragon/awesome-league)（LCU の API 一覧・ツール）。

| 用途 | 要求 | メモ |
|---|---|---|
| ページの一覧 | `GET /lol-perks/v1/pages` | 配列。各要素に `id, name, isEditable, isDeletable, current, primaryStyleId, subStyleId, selectedPerkIds` |
| 持てるページ数 | `GET /lol-perks/v1/inventory` | `ownedPageCount` |
| ページの作成 | `POST /lol-perks/v1/pages` | 本文 `{name, primaryStyleId, subStyleId, selectedPerkIds: [9], current: true}`。9 個の順は「メイン 4（キーストーンが先頭）、サブ 2、ステータス 3」。空きが無いと失敗する |
| 変更 / 削除 | `PUT /lol-perks/v1/pages/{id}` / `DELETE /lol-perks/v1/pages/{id}` | `currentpage` に直接書いてもクライアントの表示が変わらないことがある。よく使われるのは「消して作る」 |
| スペル | `PATCH /lol-champ-select/v1/session/my-selection` | 本文 `{spell1Id, spell2Id}`（spell1 = D、spell2 = F）。チャンピオンセレクト中だけ有効 |

- 系統（`primaryStyleId` / `subStyleId`）は送る側が決める。ルーン ID から系統を引く表が要る。ステータスのかけら（stat shard、5001〜5013）は系統を持たない。
- **系統の表は Data Dragon の `runesReforged.json` から生成して同梱する**（§7.4）。LCU の `GET /lol-perks/v1/styles` は使わない。理由: (1) リポジトリの規則「生成データ、実行時に取りに行かない」と同じ、(2) LCU に GET のルートを増やさずに済む（🔴 の差分が小さい）、(3) オフラインで単体テストできる。パッチでルーンが変わったら週次のワークフローで作り直す。Data Dragon にはかけらが無いので、かけらは ID の範囲（5001〜5099）と行ごとに 1 つだけを検査し、細かい妥当性は LCU に任せる。
- 2026-11-28 の Data Dragon 16.23.1 で確認した系統: 8000 Precision、8100 Domination、8200 Sorcery、8300 Inspiration、8400 Resolve。各系統のスロットは 4 段（0 段目がキーストーン、3〜4 個）。スペルの `summoner.json` には同じ名前の別 ID（`2202` Flash（Arena）、`74` Flash など）がある。LoLalytics が出すのは `4` Flash、`14` Ignite などのふつうの ID。

### 3.2 LoLalytics のページ（2026-11-28 に `https://lolalytics.com/lol/aatrox/build/` を保存して確認）
- Qwik の SSR。ルーン・かけら・スペルは `<img src="https://cdn5.lolalytics.com/rune68/8010.webp">`、`statmod32/5008.webp`、`spell64/4.webp`。同じ URL が HTML に 2 回出るのは `srcset` と `src` の両方に書かれているため（要素は 1 つ）。
- **選ばれていないものだけ** class に `grayscale` がある（ルーンは `grayscale opacity-70`、かけらは `grayscale opacity-40`）。
- タブ: `div.grid.grid-cols-2` の中に `<div data-type="win" class="… bg-[#3a7e93] …">Highest Win Build</div>` と `<div data-type="pick" class="… bg-[#214753] …">Most Common Build</div>`。開いているタブが明るい `bg-[#3a7e93]`。`hover:` の class は両方同じなので使わない。
- タブの直後に要約の枠。その直前に Qwik の仮想ノードのコメント `<!--qv q:id=5l q:key=AT8n:summary_win-->` がある（キーは属性ではなく**コメント**）。表示されている要約だけが描かれているらしい（Most Common のときは `summary_pick` と推測。§14）。
- 要約の枠の中の列: 見出し（自分の文字が `Primary Runes` / `Secondary` / `Stat Mods` / `Summoner Spells` の `div`）と、その親の列の子が行。Aatrox の実例:

| 列 | 行（選ばれたものに ★） |
|---|---|
| Primary Runes | `8005 8008 8021 8010★` / `9101 9111★ 8009` / `9104★ 9105 9103` / `8014 8017 8299★` |
| Secondary | `8446 8463 8401` / `8429 8444★ 8473` / `8451★ 8453 8242` |
| Stat Mods | `5008★ 5005 5007` / `5008★ 5010 5001` / `5011 5013★ 5001` |
| Summoner Spells | `4★ 14★`（選ばれた 2 つだけが出る） |

  → Precision（8000）+ Resolve（8400）、`[8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013]`、Flash + Ignite。正しい 9 個のページになる。
- ページの下の方に別の表「Overview / Highest Win Rune Page / Most Picked Rune Page」（同じ `data-type="win"` / `"pick"` を使う）がある。**読むのは要約の枠の中だけ**にする。
- 試作した読み取りスクリプト（§8.2）を jsdom で保存した HTML と、切り詰めた HTML（§8.4）に流し、上の表どおりの結果になることを確かめた。

### 3.3 Riot のポリシー
出典: [Riot Developer Portal: League of Legends](https://developer.riotgames.com/docs/lol)、[General Policies](https://developer.riotgames.com/policies/general)。
- LCU は「サードパーティのアプリには公式にはサポートされていない」。プレイヤー向けの製品は登録（Developer Portal）するのが前提。
- Game Integrity: 「製品はゲームの判断を取り除いてはならない」「プレイヤーの判断を指示するアプリ」は不可。
- したがって: **明示的なユーザー操作（ボタン）でだけ**書き込み、自動では行わない。何を入れるかはユーザーが LoLalytics の画面で見て選んだもの（タブを含む）。**試合中は一切書き込まない**（持ち主の指示。チートに見えうる操作を避ける）。既定 OFF の設定にする。

### 3.4 採らなかった方法
| 方法 | 採らない理由 |
|---|---|
| LoLalytics の非公開 JSON API（`https://a1.lolalytics.com/mega/?…`）を main から取る | ユーザーが画面で選んだタブを反映しない。非公開で形が変わる。要求が増える |
| main から HTML を取り直して読む | 同上（画面の状態と違う）。要求が増える |
| 外部ビューの通信を横取りして JSON を読む | (1) `session.webRequest` はヘッダーしか見えない。本文は `webContents.debugger`（CDP の `Network.getResponseBody`）か `protocol.handle` での中継が要り、どちらも重く、第三者のページにデバッガを付け、🔴 の面を広げる。(2) LoLalytics は Qwik の SSR で、最初の表示のデータは HTML の `<script type="qwik/json">` に内部参照つきで埋め込まれている（fixture の状態には `{"overview","win","pick"}` があり、両方のビルドが同時に入っている）。横取りする JSON の要求そのものが無い可能性が高く、形式も非公開・難読。(3) 開いているタブは結局 DOM からしか分からない |
| ページの中の `MutationObserver` で変化を知らせてもらう | ページから main へ知らせる経路が要る（preload や IPC）。外部ビューに何も渡さない規則に反する。§10.1 の出来事（読み込み、移動、クリック）で足りる |
| 定期的なポーリング（例: 2 秒ごと） | 持ち主の判断で採らない（見えている間ずっとタイマーが動く）。タブの切り替えはクリックなので、`input-event` で拾える（§10.1） |
| クリックの再現（League Client の画面を操作） | 不安定で、Riot の方針にも反する |
| 外部ビューに preload を足す | 規則「外部ビューに preload や Node 権限を渡さない」に反する |

`executeJavaScriptInIsolatedWorld` は規則に反しない: ページには何も渡さない（preload なし、Node なし、IPC なし、`contextBridge` なし）。スクリプトはページのレンダラ（サンドボックスのまま）の**別の JS の世界**で動き、ページの JS からはスクリプトの変数が見えない。DOM はページと共有なので、ページは表示を偽れるが、それはページの内容そのもの。結果は**信用しない入力**として main と core で zod と構造の検査をする（§8.3）。

---

## 4. ポリシーの変更（実装者が書き換える文言）

持ち主は「読み取り専用」の方針を変えてよいと言っている。書き込みの面を最小にする。

### 4.1 `next/CLAUDE.md` のゾーンの規則
現:
```
  - `packages/lcu` に書き込み系（POST/PUT/PATCH/DELETE）の API を足さない
  - 外部ビューに preload や Node 権限を渡さない。iframe は使わない
```
案（この文に置き換える）:
```
  - `packages/lcu` の書き込みは `WRITE_ROUTES` の 3 つ（ルーンページの作成・アプリのページの削除・サモナースペルの変更。M-044）だけ。汎用の `request()` は作らない。書き込みを足す・広げるときは decisions.md に決定を書き、持ち主の承認を得る
  - LCU への書き込みは、ユーザーがボタンを押したときだけ。**試合中は書き込まない**: `packages/lcu` が書き込みの直前に毎回 gameflow-phase を GET し直し、許可リスト（ルーン: None / Lobby / Matchmaking / ReadyCheck / ChampSelect、スペル: ChampSelect）のフェーズでだけ送る。それ以外と不明なフェーズ、ゲームの Live Client Data API のポートが開いているときは送らない。この確認を外す・緩める変更は 🔴 扱い
  - 外部ビューに preload や Node 権限を渡さない。iframe は使わない。外部ビューで実行してよいのは core の `LOLALYTICS_SCAN_SCRIPT`（読み取りだけ、isolated world）だけ
```

### 4.2 「書き込みはしません」の文言
| ファイル | 現 | 案 |
|---|---|---|
| `README.md`（リポジトリ直下、3 行目） | 「…読み取るだけで、書き込みはしません。」 | 「…読み取ります。Settings の Rune import カードで ON にしてボタンを押したときだけ、ルーンページとサモナースペルを書き込みます（試合中は書き込みません）。」 |
| `next/README.md`（75 行目） | 「LCU には GET と購読しかできない（汎用の `request()` は存在しない）。偽 LCU は書き込み要求を記録し、E2E で「0 件」を確認している。」 | 「LCU には GET と購読、それと `WRITE_ROUTES` の 3 つの書き込み（M-044）しかできない（汎用の `request()` は存在しない）。書き込みは直前のフェーズの確認つき。偽 LCU は許可外の書き込みを記録し、E2E で「0 件」を確認している。」 |
| `docs/spec/new-app-spec.md` §1（17 行目） | 「LCU への操作は GET と WAMP の購読だけ。書き込み系は持たない…」 | 実装後に「…購読。書き込みは Rune import（M-044、§2.2 と §3.9）の 3 つだけ」に直し、§2.2（ペイン）と新しい §3.9 に仕様を書く。§9.1 に実機の確認項目（§14）を足す |
| `docs/spec/new-app-design.md` §1 の表と §5 | 「読み取り専用の LCU 接続（GET と WAMP 購読だけ）」 | 「LCU 接続（GET と WAMP 購読、M-044 の書き込み 3 つ）」。§5 に書き込みのパスと事前の検出を足す |
| `packages/lcu/src/index.ts` の先頭のコメント | 「The ONLY HTTP verb … is GET」 | §7.3 の文に置き換える |
| `docs/spec/progress.md` | — | 新機能として 1 行足す |

---

## 5. 試合中は書き込まない（安全の規則）

### 5.1 フェーズの許可リスト（既定は拒否）
`packages/protocol` に置き、`packages/lcu`（強制）と UI（行の表示）が同じものを使う。

```ts
export const RUNE_WRITE_PHASES = ["None", "Lobby", "Matchmaking", "ReadyCheck", "ChampSelect"] as const;
export const SPELL_WRITE_PHASES = ["ChampSelect"] as const;
/** UI wording only (the "In game" reason). Not used to allow anything. */
export const IN_GAME_PHASES = ["GameStart", "InProgress", "Reconnect", "WaitingForStats", "PreEndOfGame", "EndOfGame"] as const;
export type LcuWriteRoute = "createPerkPage" | "deletePerkPage" | "setSummonerSpells";
/** Default deny: true only for a phase string in the route's list (createPerkPage / deletePerkPage: RUNE_WRITE_PHASES; setSummonerSpells: SPELL_WRITE_PHASES). */
export function writeAllowedInPhase(route: LcuWriteRoute, phase: unknown): boolean
```
- `GameStart`、`InProgress`、`Reconnect`、`WaitingForStats`、`PreEndOfGame`、`EndOfGame`、`CheckedIntoTournament`、`TerminatedInError`、空文字、文字列以外、知らない値は**すべて拒否**。

### 5.2 強制する場所: `packages/lcu` の `LcuClient.write()`
書き込みのたびに、この順で確かめ、1 つでも外れたら**要求を送らずに**失敗を返す。
1. 入力を `LcuWriteSchema`（§7.1）で検査。外れ → `invalid`。
2. **gameflow-phase を GET し直す**（`this.get("/lol-gameflow/v1/gameflow-phase")`、キャッシュした MatchState は使わない）。文字列でない（失敗、404） → `phase-unknown`。`writeAllowedInPhase(route, phase)` が false → `phase`（`phase` を添える）。
3. **ゲームの Live Client Data API のポートを確かめる**（`liveClientPortState()`、§9.3）。`closed`（接続を拒否された）のときだけ進む。`open` または `unknown`（時間切れ、その他のエラー） → `game-running`。
   - 採用の理由: ローカルの TCP 接続 1 回（数 ms）で、フェーズとは**独立した**「ゲームが動いている」証拠になる。LCU のフェーズが古い・おかしい場合の保険。HTTP の要求は送らない（ゲームの API に負荷をかけない）。
4. `deletePerkPage` だけ: `GET /lol-perks/v1/pages` をし直し、その `id` のページの `name` が `RUNE_PAGE_NAME_PREFIX`（`"LoL Viewer"`）で始まり、`isDeletable === true` であることを確かめる。外れ → `not-app-page`。**ユーザーのページを消せないことを 🔴 の層で保証する**。
5. 要求を送る。

フェーズの GET と書き込みの間は数 ms の隙間が残る（LCU にトランザクションは無い）。この隙間は受け入れる（§14 に記す）。

### 5.3 複数の書き込みの途中
1 回の Apply の書き込みは最大 3 回（DELETE → POST → PATCH）。**各書き込みの前に §5.2 の確認が毎回走る**ので、途中でフェーズが変わると、その後は何も送られない。
| どこで止まったか | 状態 | 結果 |
|---|---|---|
| DELETE の前 | 何も変わっていない | `error: game-in-progress` |
| DELETE の後、POST の前 | アプリのページだけ消えた（ユーザーのページは無事。空きが 1 つできたので、次の Apply はそこに作る） | `error: game-in-progress`、`afterDelete: true`（通知で伝える） |
| POST の後、PATCH の前 | ルーンは設定済み | `applied`、`spells: failed (game-in-progress)` |
- 失敗した書き込みは再試行しない。

### 5.4 UI と事前の検出
- 行は `MatchState.phase` が `RUNE_WRITE_PHASES` に無ければ無効（理由 `in-game` など。§10.3）。
- 事前の検出（§10.1）は**読むだけ**（外部ビューの DOM と LCU の GET）。書き込みには一切つながらない。
- UI は便宜であって守りではない。守りは §5.2（main が `runes:apply` を直接呼ばれても lcu が断る。E2E で確かめる）。

---

## 6. 全体の流れ

```
(setting ON) main: RunesMonitor (core scheduler, timers injected; event-driven, no polling)
  ├─ view events from ExternalViewManager: loaded · navigated · input (mouseUp / keyUp) · shown · hidden · destroyed
  │     → debounce 250 ms (input: + one follow-up 1 s later if unchanged) → at most one scan in flight per view
  │     views.scanLolalytics(viewId) → core.pageReadiness(url, raw) → { ready, build, ids } | { unavailable, reason, diag }
  ├─ setting ON, connection / phase change, after apply, window focus while "full": GET pages + inventory → pages state
  └─ on change: push runes:status { enabled, pages, views } (renderer)  · log once per reason change

renderer: core.runeReadiness(MatchState, ViewStatus, runes:status, applying) → reasons[] (ordered), label, detail, icon
[Runes · Highest Win] click
  └─ bridge.runes.apply({ viewId })                                   IPC runes:apply (zod, fromApp)
       main: setting ON? not busy?
         └─ core.applyLolalyticsBuild(deps, req)        (click time: everything read again; this is the source of truth)
              1. get(gameflow-phase) ─ status 0 → not-connected; not RUNE_WRITE_PHASES → game-in-progress
              2. scan() → parseLolalyticsBuildUrl + readLolalyticsBuild → build | page-not-ready(reason)
              3. ChampSelect: get(champ-select session) → my champion ≠ page champion → champion-mismatch (no write)
              4. get(perks pages), get(perks inventory) → planRunePage → unchanged | replace(app page) | create | full
              5. write(deletePerkPage) → write(createPerkPage)      ← lcu: fresh phase GET + port check (+ app-page check) before each
              6. ChampSelect: arrangeSpells → unchanged | write(setSummonerSpells)
         └─ monitor.afterApply(viewId) · log (outcome only) → RuneApplyResult → toast
```

- 書き込みはすべて `connector.write`（lcu）を通る。core はフェーズを先に見るが（親切な通知のため）、守るのは lcu。
- 読み（GET）は既存の `connector.probe`（GET 専用、パスは許可リスト）を使う。

---

## 7. 各パッケージの変更

### 7.1 `packages/protocol`（🟡）`src/index.ts`
足すもの（MatchState・`PROTOCOL_VERSION` は変えない）:

```ts
// ── Rune import (M-044) ──
export const RUNE_WRITE_PHASES / SPELL_WRITE_PHASES / IN_GAME_PHASES, type LcuWriteRoute, function writeAllowedInPhase   // §5.1

/** Every rune page this app creates has exactly this name. A page whose name starts with it counts as the app's page. */
export const RUNE_PAGE_NAME = "LoL Viewer";
export const RUNE_PAGE_NAME_PREFIX = RUNE_PAGE_NAME;
const PerkIdSchema = z.number().int().min(1).max(99_999);
const StyleIdSchema = z.number().int().min(8000).max(8999);
const SpellIdSchema = z.number().int().min(1).max(99_999);

export const PerkPageBodySchema = z
  .strictObject({
    name: z.literal(RUNE_PAGE_NAME),
    primaryStyleId: StyleIdSchema,
    subStyleId: StyleIdSchema,
    selectedPerkIds: z.array(PerkIdSchema).length(9),
    current: z.literal(true),
  })
  .refine((b) => b.primaryStyleId !== b.subStyleId);
export type PerkPageBody = z.infer<typeof PerkPageBodySchema>;

export const SummonerSpellsBodySchema = z
  .strictObject({ spell1Id: SpellIdSchema, spell2Id: SpellIdSchema })
  .refine((b) => b.spell1Id !== b.spell2Id);
export type SummonerSpellsBody = z.infer<typeof SummonerSpellsBodySchema>;

export const LcuWriteSchema = z.discriminatedUnion("route", [
  z.strictObject({ route: z.literal("createPerkPage"), body: PerkPageBodySchema }),
  z.strictObject({ route: z.literal("deletePerkPage"), pageId: z.number().int().positive().max(2 ** 53 - 1) }),
  z.strictObject({ route: z.literal("setSummonerSpells"), body: SummonerSpellsBodySchema }),
]);
export type LcuWrite = z.infer<typeof LcuWriteSchema>;

export type LcuWriteFailure =
  | "invalid" | "not-connected" | "phase-unknown" | "phase" | "game-running" | "not-app-page" | "http" | "network" | "timeout";
export type LcuWriteResult = { ok: true; status: number } | { ok: false; reason: LcuWriteFailure; status?: number; phase?: string };

export const RuneApplyRequestSchema = z.strictObject({ viewId: ViewIdSchema });
export type RuneApplyRequest = z.infer<typeof RuneApplyRequestSchema>;

export type RuneBuildTab = "win" | "pick";
/** Why a page cannot be used (§8.3, §10.3). The DOM ones tell which part of LoLalytics' layout changed. */
export const RUNE_PAGE_REASONS = [
  "unknown-champion", "scan-failed", "tab-not-found", "tab-ambiguous", "summary-not-found", "summary-hidden",
  "runes-incomplete", "spells-incomplete", "validation-failed",
] as const;
export type RunePageReason = (typeof RUNE_PAGE_REASONS)[number];
export const RUNE_PARTS = ["primary", "secondary", "shards", "spells"] as const;
export type RunePart = (typeof RUNE_PARTS)[number];

export type RuneApplyError =
  | "disabled" | "busy" | "not-connected" | "no-view" | "not-build-page" | "page-not-ready" | "champion-mismatch"
  | "game-in-progress" | "pages-full" | "lcu-rejected" | "lcu-unavailable";
export type RunesOutcome = { status: "written" | "unchanged"; replaced: boolean; keystoneId: number; primaryStyleId: number; subStyleId: number };
export type SpellsOutcome =
  | { status: "written" | "unchanged"; spellIds: [number, number] }
  | { status: "skipped"; reason: "not-in-champ-select" }
  | { status: "failed"; error: "game-in-progress" | "lcu-rejected" | "lcu-unavailable"; httpStatus?: number };
export type RuneApplyResult =
  | { status: "applied"; build: RuneBuildTab; championId: number; runes: RunesOutcome; spells: SpellsOutcome }
  | {
      status: "error";
      error: RuneApplyError;
      /** page-not-ready */ pageReason?: RunePageReason; part?: RunePart;
      /** champion-mismatch */ pageChampionId?: number; myChampionId?: number;
      httpStatus?: number;
      afterDelete?: boolean;
    };

// Readiness pushed by main (§10.1). Validated by the renderer with safeParse (a bad push is ignored).
const ScanUrlSchema = z.string().max(2048);
export const RunesPageStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("ready"),
    /** wc.getURL() when scanned; the renderer treats the status as stale (loading) when the view's URL differs. */
    url: ScanUrlSchema,
    build: z.enum(["win", "pick"]),
    championId: z.number().int().positive(),
    keystoneId: PerkIdSchema,
    primaryStyleId: StyleIdSchema,
    subStyleId: StyleIdSchema,
    /** As the page lists them. */
    spellIds: z.tuple([SpellIdSchema, SpellIdSchema]),
  }),
  z.strictObject({
    state: z.literal("unavailable"),
    url: ScanUrlSchema,
    reason: z.enum(RUNE_PAGE_REASONS),
    part: z.enum(RUNE_PARTS).optional(),
    /** Counts only (core.scanDiagnostics): what "Copy diagnostics" copies and what the log gets. */
    diag: z.string().max(600),
  }),
]);
export type RunesPageStatus = z.infer<typeof RunesPageStatusSchema>;
export const RunesStatusSchema = z.strictObject({
  enabled: z.boolean(),
  /** From GET pages + inventory; "unknown" when they could not be read (not connected, error). */
  pages: z.enum(["has-app-page", "free-slot", "full", "unknown"]),
  views: z.record(ViewIdSchema, RunesPageStatusSchema),
});
export type RunesStatus = z.infer<typeof RunesStatusSchema>;

export interface RunesApi {
  /** Setting runeImport (from the renderer's settings). Main neither scans nor applies while false. */
  setEnabled(enabled: boolean): void;
  /** Current readiness, then every change (like TeamsApi.onState: a push that arrives first wins). */
  onStatus(cb: (s: RunesStatus) => void): () => void;
  apply(req: RuneApplyRequest): Promise<RuneApplyResult>;
}
// LolViewerBridge: `readonly runes?: RunesApi;` — present only in the desktop app (and the mock bridges for stories).

// Generated data (tools/champion-data)
export const RuneDataSchema = z.object({
  source: z.literal("Data Dragon"),
  patch: z.string().regex(/^\d+\.\d+\.\d+$/),
  styles: z.array(z.object({
    id: StyleIdSchema,
    name: z.string().min(1),
    /** slots[0] = keystones; slots[1..3] = the rows below. */
    slots: z.array(z.array(PerkIdSchema).min(1)).length(4),
  })).min(5),
  /** perk id -> English name (keystones and minor runes). */
  names: z.record(z.string().regex(/^\d+$/), z.string().min(1)),
});
export const SpellDataSchema = z.object({
  source: z.literal("Data Dragon"),
  patch: z.string().regex(/^\d+\.\d+\.\d+$/),
  /** spell id (summoner.json `key`) -> English name. Every id of summoner.json. */
  spells: z.record(z.string().regex(/^\d+$/), z.string().min(1)),
});
```
- `PROBE_ROUTE_IDS` に `"perkPages"`, `"perkInventory"` を足す（§7.3）。
- テスト `src/rune-import.test.ts`（🟢）: §13.1。

### 7.2 `packages/core`（🟢）
新しいディレクトリ `src/runes/`。`src/index.ts` に `export * from "./runes/index.ts";`（`test-helpers.ts` は index から出さない）。

| ファイル | 中身 |
|---|---|
| `data/runes.json`, `data/spells.json` | 生成物（§7.4）。手で編集しない |
| `runes/data.ts` | `RUNE_DATA = RuneDataSchema.parse(...)`、`SPELL_DATA`。`perkSlot(id): { styleId: number; slot: number } \| null`、`perkName(id)`, `styleName(id)`, `spellName(id)`（無ければ `#<id>`）、`isSpellId(id)`、`isStatShardId(id)`（5001〜5099）、`FLASH_ID = 4` |
| `runes/url.ts` | `parseLolalyticsBuildUrl(url: string): { slug: string; championId: number \| null } \| null`（null = ビルドページでない、`championId: null` = 知らない slug）、`isLolalyticsBuildUrl(url): boolean` |
| `runes/scan-script.ts` | `LOLALYTICS_SCAN_SCRIPT: string`（§8.2 の全文。`String.raw` のテンプレートで、関数の `toString()` は使わない（esbuild の変換で壊れるため）） |
| `runes/scan.ts` | `LolalyticsScanSchema`（§8.3）、`readLolalyticsBuild(raw)`、`pageReadiness(url, scanResult)`、`scanDiagnostics(url, raw)` |
| `runes/plan.ts` | `PerkPageSchema`, `findAppPage(...)`, `pagesState(...)`, `planRunePage(...)`, `mySelection(...)`, `arrangeSpells(...)`（§9.4〜9.6） |
| `runes/apply.ts` | `applyLolalyticsBuild(deps, req)`（§9.7） |
| `runes/monitor.ts` | `createRunesMonitor(deps)`（§10.1。出来事で動くスケジューラ。タイマーは引数で受け取る。Electron に依存しない） |
| `runes/readiness.ts` | `runeReadiness(input)`、`RUNE_REASON_TEXT`（§10.3 の表）、`runeSummary(...)` |
| `runes/message.ts` | `runeResultMessage(result)`（§11） |
| `runes/test-helpers.ts` | テストと E2E 用: `scanHtml(html, url)`、`PICK_MUTATION_SCRIPT`、`toPickVariant(html)`、`withoutSummary(html)`（§8.4） |
| `runes/fixtures/lolalytics-aatrox-build-win.html` | 切り詰めた実ページ（§8.4） |
| `runes/fixtures/lolalytics-aatrox-build-win.scan.json` | 上の HTML を `LOLALYTICS_SCAN_SCRIPT` で読んだ結果（Storybook がブラウザで使う。テストが HTML から作り直して一致を確かめるので、ずれない） |
| `scripts/trim-lolalytics.ts` | fixture を作るスクリプト（§8.4） |
| `champions.ts` | `getChampionBySlug(slug: string): Champion \| undefined` を足す |
| `settings.ts` | `runeImport`（§10.2） |

```ts
export type PageBuild = {
  build: RuneBuildTab;
  primaryStyleId: number;
  subStyleId: number;
  /** [keystone, primary 1-3, secondary a, secondary b, shard 1-3] */
  perkIds: number[];
  /** As the page lists them (left to right). */
  spellIds: [number, number];
};
```
- `package.json` の devDependencies に `jsdom`（例 `26.1.0`、固定のバージョン）と `@types/jsdom` を足す（テストと E2E だけで使う。実行時の依存にしない）。`pnpm-lock.yaml` を更新する。

### 7.3 `packages/lcu`（🔴、差分を最小に）`src/index.ts`
1. 先頭のコメントを置き換える:
   ```
    *  - HTTP verbs: GET to READ_ONLY_PATHS / PROBE_ROUTES, and the three WRITE_ROUTES (M-044) through write() only.
    *    There is deliberately no generic `request()`; adding a write means changing WRITE_ROUTES here (human review).
    *  - Every write first re-reads the gameflow phase (fresh GET) and is refused outside its allowed phases,
    *    and while the game's Live Client Data port is open (never during a game). deletePerkPage also re-reads
    *    the pages and only deletes a page whose name starts with RUNE_PAGE_NAME_PREFIX.
   ```
2. `PROBE_ROUTES` に GET を 2 つ: `perkPages: { path: "/lol-perks/v1/pages" }`, `perkInventory: { path: "/lol-perks/v1/inventory" }`。
3. 書き込みのルート:
   ```ts
   /** The only non-GET requests this module can issue (M-044). */
   export const WRITE_ROUTES = {
     createPerkPage: { method: "POST", path: "/lol-perks/v1/pages" },
     deletePerkPage: { method: "DELETE", path: "/lol-perks/v1/pages/{id}" },
     setSummonerSpells: { method: "PATCH", path: "/lol-champ-select/v1/session/my-selection" },
   } as const satisfies Record<LcuWriteRoute, { method: "POST" | "DELETE" | "PATCH"; path: string }>;
   ```
4. `LcuClient.write(w: LcuWrite, opts?: { liveClientUrl?: string }): Promise<LcuWriteResult>` — §5.2 の手順。要求は `#auth`、`Content-Type: application/json`（DELETE は本文なし）、`rejectUnauthorized: false`（既存と同じく、この要求だけ）、タイムアウト 5 秒、応答の本文は読み捨て（1 MB で打ち切り）。2xx → `{ ok: true, status }`、それ以外 → `{ ok: false, reason: "http", status }`、接続エラー → `network`、時間切れ → `timeout`。トークンは結果にもエラーにも入れない。
5. `export async function liveClientPortState(baseUrl = "https://127.0.0.1:2999", timeoutMs = LIVE_CLIENT_PORT_TIMEOUT_MS /* 3000 */): Promise<"open" | "closed" | "unknown">` — `node:net` の `connect` だけ。ホストが `127.0.0.1` 以外なら `unknown`（= 拒否）。`connect` → `open`（すぐ `destroy`）、`ECONNREFUSED` → `closed`、それ以外 → `unknown`。ポートが URL に無ければ https 443 / http 80。
6. `LcuConnectorOptions` に `liveClientUrl?: string`（テスト用）。`LcuConnector` に `write: (w: LcuWrite) => Promise<LcuWriteResult>`（接続していなければ `{ ok: false, reason: "not-connected" }`）。
7. `READ_ONLY_PATHS`、購読、`get()`、`probe()` は変えない（ルーンページは購読しない。購読すると記録や resync にも乗るため）。

### 7.4 `tools/champion-data`（🟡）と週次のワークフロー
- `src/index.ts`: `transformRunes(file: DDragonRuneStyle[], version: string): RuneData`（系統を ID 順、`slots` は `runes[].id` の配列、`names` は全ルーン）、`transformSpells(file: DDragonSummonerFile): SpellData`（`data[*].key` → `name`、ID 順）、`formatRunes` / `formatSpells`（`JSON.stringify(d, null, 2) + "\n"`）、要約の 1 行 `Runes: 5 styles, 63 perks` / `Spells: 34`。
- `src/cli.ts`: `runesReforged.json` と `summoner.json`（どちらも `en_US`、同じ `version`）を取り、`packages/core/data/runes.json` / `spells.json` を書く。`summoner.json` の `version` が championFull と違えば失敗（items と同じ）。`runesReforged.json` には版の欄が無いので、取った URL の版を `patch` にする。
- `.github/workflows/next-champion-data.yml` の `add-paths` に 2 つのファイルを足す。
- テスト（`index.test.ts`）: §13.1。

### 7.5 `tools/fake-lcu`（🟡）`src/server.ts`
既存の動き（書き込みは全部 405 で `rejectedWrites` に記録）は**既定のまま**。新しいテストだけが明示して書き込みを受け付ける。
```ts
export type FakeWrite = { method: string; path: string; body: unknown; status: number };
FakeLcuOptions += {
  /** Accept exactly the three M-044 write routes (default false: every write is rejected and recorded, as before). */
  acceptWrites?: boolean;
  /** Tests: answer an accepted route with this status instead of applying it. */
  writeStatus?: (w: { method: string; path: string; body: unknown }) => number | undefined;
  /** Tests: called after an accepted write was applied (e.g. to change the phase between two writes). */
  onWrite?: (w: FakeWrite) => void;
};
FakeLcu += {
  /** Requests to the three write routes, in order, with the status answered. */
  acceptedWrites: FakeWrite[];
  /** Set (or with null, delete) one path's current value now and push it over WAMP like a scenario line. */
  set: (uri: string, data: unknown | null) => void;
};
```
- 受け付けるのは完全一致の `POST /lol-perks/v1/pages`、`DELETE /lol-perks/v1/pages/<数字>`、`PATCH /lol-champ-select/v1/session/my-selection` だけ。それ以外の書き込み、または `acceptWrites` が false なら、今と同じく `rejectedWrites` と 405。
- 本文は 64 KB まで読み、JSON でなければ 400。
- `POST`: `current` の `/lol-perks/v1/pages`（配列。無ければ `[]`）を書き換える。`/lol-perks/v1/inventory` があり、`isDeletable` のページ数 ≥ `ownedPageCount` なら 400 `{"message":"max pages"}`。本文が `{name: string, primaryStyleId: number, subStyleId: number, selectedPerkIds: number[9]}` でなければ 400。新しいページは `id = max + 1`、`isEditable/isDeletable: true`、`current: body.current === true`（true なら他を false）。200 で新しいページを返す。
- `DELETE`: 見つからなければ 404、`isDeletable` でなければ 400、消して 204。
- `PATCH`: `/lol-champ-select/v1/session` が無ければ 404。本文のキーが `spell1Id` / `spell2Id`（数値）以外なら 400。`localPlayerCellId` の `myTeam` の行を書き換え、WAMP で Update を流して 204。
- `FakeLcu.set` は `emit` を使う（WAMP の購読者に流す）。

シナリオ `scenarios/rune-import.jsonl`（新規、合成データだけ。`pnpm test` の個人情報の検査を通す。PUUID などは `player-<n>` / 1000001 の形）:
| t | uri | data |
|---|---|---|
| 0 | `/lol-gameflow/v1/gameflow-phase` | `"Lobby"` |
| 0 | `/lol-perks/v1/inventory` | `{"ownedPageCount": 2}` |
| 0 | `/lol-perks/v1/pages` | `[{id:1,name:"Preset 1",isEditable:false,isDeletable:false,current:false,…}, {id:50,name:"Page A",isEditable:true,isDeletable:true,current:true,primaryStyleId:8100,subStyleId:8300,selectedPerkIds:[…9]}, {id:51,name:"LoL Viewer",isEditable:true,isDeletable:true,current:false,…}]`（空きなし → アプリのページ 51 を使い回す） |
| 1000 | `/lol-gameflow/v1/gameflow-phase` | `"ChampSelect"` |
| 1000 | `/lol-champ-select/v1/session` | `{gameId: 1, localPlayerCellId: 0, myTeam: [{cellId:0, championId:266, assignedPosition:"top", spell1Id:12, spell2Id:4, summonerId:1000001, puuid:"player-1"}], theirTeam: []}`（Aatrox、Teleport + **F に Flash**） |
| 5000 | `/lol-champ-select/v1/session` | 同じで `championId: 122`（Darius をホバー。チャンピオン違い用） |
| 9000 | `/lol-gameflow/v1/gameflow-phase` | `"InProgress"`（+ gameflow session の最小の行） |

### 7.6 `apps/desktop`（🔴、配線だけ）
1. `src/external-views.ts`: 次を足す。任意のコードを受け取る形にはしない。
   ```ts
   const SCAN_WORLD_ID = 1001; // isolated world (0 = page, 999 = Electron's preload world)
   const SCAN_TIMEOUT_MS = 3000;
   export type ViewEventKind = "loaded" | "navigated" | "input" | "shown" | "hidden" | "destroyed";
   /** Run the fixed LoLalytics read-only script in an isolated world of an attached view. Runs nothing unless the view's URL is a LoLalytics build page. */
   async scanLolalytics(viewId: string): Promise<{ url: string; raw: unknown } | { error: "no-view" | "timeout" | "script-error" }>
   /** Attached, visible (not hidden by a panel, another page or clipping), not destroyed, and showing a LoLalytics build page now. */
   isScanTarget(viewId: string): boolean
   /** Every view id for which isScanTarget is true now (used only when the setting turns on and when the window is shown again). */
   scanTargets(): string[]
   /** Rune import (M-044): report view events. While off (the default) no input-event listener is attached to any view. */
   setViewEvents(listener: ((viewId: string, kind: ViewEventKind) => void) | null): void
   ```
   - `scanLolalytics`: 見つからない・外れている・破棄済み → `no-view`。`url = wc.getURL()`。`!isLolalyticsBuildUrl(url)` → `{ url, raw: null }`（スクリプトは実行しない）。`wc.executeJavaScriptInIsolatedWorld(SCAN_WORLD_ID, [{ code: LOLALYTICS_SCAN_SCRIPT }], false)` を 3 秒で打ち切る（`timeout`）。例外 → `script-error`。終わった後に `wc.getURL() !== url`（途中で移動した）→ `script-error`。
   - `isScanTarget`: `attached && visible && !wc.isDestroyed() && isLolalyticsBuildUrl(wc.getURL())`。`visible` は renderer の `setVisible`（パネル、他のページ、ダイアログ、スクロールで隠れた）をそのまま使う。
   - `setViewEvents(listener)`: listener があるときだけ出来事を知らせる。null にしたら全部止める。
     | kind | いつ |
     |---|---|
     | `loaded` | 既存の `did-stop-loading`（失敗していないとき） |
     | `navigated` | 既存の `did-navigate-in-page`（メインフレーム） |
     | `input` | `wc.on("input-event", (_e, input) => …)` で `input.type === "mouseUp"` または `"keyUp"`。この listener は `setViewEvents` に listener があり、**かつその view の URL が LoLalytics のビルドページのとき**だけ付け、そうでなくなったら外す（`did-navigate` / `did-navigate-in-page` で付け外しを見直す）。マウスの移動など他の型は捨てる |
     | `shown` / `hidden` | `setVisible` / `attach` / `detach` で、見える ↔ 見えないが変わったとき |
     | `destroyed` | キャッシュから追い出して `close()` したとき |
   - Electron 45.2.2 の `electron.d.ts` で確かめた型: `WebContents.on('input-event', (event: Event, inputEvent: InputEvent) => void)`、`InputEvent.type` は `'mouseDown' | 'mouseUp' | … | 'keyDown' | 'keyUp' | …`（`modifiers?` 付き）。`executeJavaScriptInIsolatedWorld(worldId: number, scripts: WebSource[], userGesture?: boolean): Promise<any>`。
   - ファイル先頭のコメントに「the fixed scan script (M-044) runs in an isolated world; pages still get no preload / Node」を足す。
2. `src/runes.ts`（新規、`teams.ts` と同じ書き方）:
   ```ts
   export function setupRunes(deps: {
     connector: Pick<LcuConnector, "probe" | "write">;
     views: Pick<ExternalViewManager, "scanLolalytics" | "isScanTarget" | "scanTargets" | "setViewEvents">;
     fromApp: (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean;
     /** The window is shown and not minimized (no scans otherwise). */
     windowVisible: () => boolean;
     push: (s: RunesStatus) => void;
   }): {
     matchChanged(s: MatchState): void;
     windowShown(): void;
     windowFocused(): void;
     /** For the E2E diagnostics object (__lolViewer, LOL_VIEWER_E2E=1 only). */
     readonly stats: { scans: number; pageReads: number };
     dispose(): void;
   }
   ```
   - `createRunesMonitor` に Node の `setTimeout` / `clearTimeout`、`log`、`push`、`isTarget: (id) => windowVisible() && views.isScanTarget(id)`、`targets: () => (windowVisible() ? views.scanTargets() : [])` を渡して作る。設定が ON の間だけ `views.setViewEvents((id, kind) => monitor.viewEvent(id, kind))`、OFF で `setViewEvents(null)`。`matchChanged` は接続かフェーズが変わったときだけ `monitor.lcuChanged()`。
   - `ipcMain.on("runes:set-enabled", (e, v) => { if (fromApp(e) && typeof v === "boolean") { enabled = v; monitor.setEnabled(v); } })`（既定 false）。
   - `ipcMain.handle("runes:get-status", (e) => (fromApp(e) ? monitor.status : null))`。
   - `ipcMain.handle("runes:apply", (e, raw) => …)`: `fromApp` でなければ `null`。`RuneApplyRequestSchema.safeParse` に外れたら `{status:"error", error:"no-view"}`。`enabled` でなければ `disabled`。実行中なら `busy`（同じ Promise は返さない。M-039 と同じ理由）。`applyLolalyticsBuild({ scan: () => views.scanLolalytics(viewId), get: connector.probe, write: connector.write, buildPath: buildProbePath }, req)`。終わったら `monitor.afterApply(viewId)`。予期しない例外は `lcu-unavailable` にしてログに残す。ログは §12。
3. `src/main.ts`（数行）: `setupRunes({ connector, views, fromApp, windowVisible: () => win.isVisible() && !win.isMinimized(), push: (s) => win.webContents.send("runes:status", s) })` を `setupTeams` の後に置き、`hub.subscribe((s) => runes.matchChanged(s))`、`win.on("restore", runes.windowShown)`・`win.on("show", runes.windowShown)`・`win.on("focus", runes.windowFocused)`、終了時に `runes.dispose()`。既存の E2E 用の診断（`LOL_VIEWER_E2E=1` のときの `globalThis.__lolViewer`）に `runes` を足す（新しい仕組みは作らない）。新しい環境変数は無い。
4. `src/preload.ts`: `runes` を `bridge` に足す（`teams.onState` と同じ形）:
   ```ts
   const runes: RunesApi = {
     setEnabled: (v: boolean) => ipcRenderer.send("runes:set-enabled", v === true),
     onStatus(cb) { /* on("runes:status") + invoke("runes:get-status"); a push that arrived first wins */ },
     apply: (req: RuneApplyRequest) => ipcRenderer.invoke("runes:apply", req) as Promise<RuneApplyResult>,
   };
   ```
- 権限・パッケージング（`electron-builder.yml`）・新しい環境変数・テスト用の抜け道は**足さない**（E2E の fixture は §13.4 のとおりテストの側から出す）。

### 7.7 `apps/web`（🟢）
| ファイル | 変更 |
|---|---|
| `src/App.tsx` | `const runesOn = settings.runeImport`、`useEffect(() => bridge.runes?.setEnabled(runesOn), [bridge, runesOn])`。`PaneStrip` に `runeImport={runesOn && !!bridge.runes}` を渡す |
| `src/state/runes.ts`（新規） | `useRunesStatus(): RunesStatus \| null`（`bridge.runes.onStatus`、`RunesStatusSchema.safeParse` に外れた push は捨てる） |
| `src/components/PaneStrip.tsx` | `runeImport` を `ViewerPane` へ渡すだけ |
| `src/components/ViewerPane.tsx` | `runeImport` のとき、ヘッダーの 4 段目に `<RunesRow>`。props に story 用の `initialRunesApplying?: boolean` |
| `src/components/RunesRow.tsx`（新規） | 行（ボタン、⚠ / ⓘ、詳細、Copy diagnostics）と理由の吹き出し。`runeReadiness` の結果を描くだけ。押したら `bridge.runes.apply` → `notify(runeResultMessage(result))` |
| `src/components/runes-placement.ts`（新規） | 吹き出しの位置の純粋関数 `reasonsPopoverPlacement(anchor, viewport, width)`（§10.4） |
| `src/ui/icons.tsx` | `IconRunes`（線の単純なアイコン）、`IconInfo`、`IconCopy` が無ければ足す（`IconWarn` は既存） |
| `src/styles.css` | `.runes-row`, `.runes-btn`, `.runes-status`, `.runes-detail`, `.runes-reasons`（§10.4） |
| `src/bridge/mock.ts` | `createMockBridge` に `runes`（status は Aatrox の `ready` 固定、apply は 600ms 後に合成の `applied`）。`StaticBridgeOptions.runes?: { status: RunesStatus; result?: RuneApplyResult }` |
| `src/fixtures.ts` | §13.3 の場面と `RUNE_PAGE_STATUSES` / `RUNE_RESULTS` |
| stories | §13.3 |

---

## 8. LoLalytics の読み取り

> **M-045 で §17.2・§17.5・§17.6 に置き換え（DOM は読まない。外部ビューでスクリプトは実行しない）。以下は M-044 の記録であり、コードには残っていない。**

### 8.1 対象の URL（`parseLolalyticsBuildUrl`）
- `https:`、ホストが `lolalytics.com` か `www.lolalytics.com`。
- パスが `/^\/lol\/([a-z0-9]+)\/build\/?$/` か `/^\/lol\/([a-z0-9]+)\/vs\/[a-z0-9]+\/build\/?$/`。クエリ（`?lane=top&tier=…`）とハッシュは見ない。
- 1 つ目の slug を `getChampionBySlug` で引く。引けなければ `championId: null`（→ 理由 `unknown-champion`。新しいチャンピオンでデータが古いとき）。
- renderer は `ViewStatus.url`（無ければ `viewerUrl`）で、main は `wc.getURL()` で判定する（main が正）。

### 8.2 読み取りスクリプト（`LOLALYTICS_SCAN_SCRIPT`、全文）
読むだけ。DOM を変えない、要求を送らない、ページのイベントを起こさない、ページの関数を呼ばない。最後の式の値（素の JSON）が結果。jsdom と本物の Chromium の両方で動く書き方にする（`checkVisibility` は無ければ true）。事前の検出（§10.1）と押したときで同じものを使う。

```js
(() => {
  const ACTIVE_TAB_BG = "bg-[#3a7e93]";
  const HEADINGS = { "Primary Runes": "primary", "Secondary": "secondary", "Stat Mods": "shards", "Summoner Spells": "spells" };
  const KIND_OF_SECTION = { primary: "rune", secondary: "rune", shards: "statmod", spells: "spell" };
  const IMG_RE = /\/(rune|statmod|spell)\d*\/(\d{1,5})\.(?:webp|png|jpe?g)(?:[?#]|$)/;
  const LIMIT = 8;
  const visible = (el) => (typeof el.checkVisibility === "function" ? el.checkVisibility() : true);
  const nextElement = (n) => {
    let x = n.nextSibling;
    while (x && x.nodeType !== 1) x = x.nextSibling;
    return x;
  };
  const ownText = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join("").trim();
  const cellOf = (img, kind) => {
    const m = IMG_RE.exec(img.getAttribute("src") || "");
    if (!m || m[1] !== kind) return null;
    const cs = getComputedStyle(img);
    const op = Number.parseFloat(cs.opacity);
    return {
      id: Number(m[2]),
      gray: img.classList.contains("grayscale"),
      filterGray: /grayscale\((?!0(?:%|\)))/.test(cs.filter || ""),
      opacity: Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1,
    };
  };
  const rowsOf = (column, kind) => {
    const rows = [];
    for (const row of Array.from(column.children)) {
      if (rows.length >= LIMIT) break;
      const cells = [];
      for (const img of Array.from(row.querySelectorAll("img"))) {
        const c = cellOf(img, kind);
        if (c && cells.length < LIMIT) cells.push(c);
      }
      if (cells.length) rows.push(cells);
    }
    return rows;
  };
  const sectionsOf = (block) => {
    const out = { primary: null, secondary: null, shards: null, spells: null };
    for (const el of Array.from(block.querySelectorAll("div"))) {
      const key = HEADINGS[ownText(el)];
      if (!key || out[key] !== null || !el.parentElement) continue;
      out[key] = rowsOf(el.parentElement, KIND_OF_SECTION[key]);
    }
    return out;
  };
  const scan = { v: 1, url: String(location.href).slice(0, 2048), markers: [], activeTabs: [], tabsFound: false, blocks: [] };
  const targets = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
  for (let n = walker.nextNode(); n && scan.markers.length < LIMIT; n = walker.nextNode()) {
    const m = /\bq:key=\S*:summary_(win|pick)\b/.exec(n.data);
    if (!m) continue;
    scan.markers.push(m[1]);
    const el = nextElement(n);
    if (el) targets.push({ via: "marker", build: m[1], el });
  }
  for (const win of Array.from(document.querySelectorAll('[data-type="win"]'))) {
    const p = win.parentElement;
    const kids = p ? Array.from(p.children) : [];
    if (kids.length !== 2 || kids[0] !== win || kids[1].getAttribute("data-type") !== "pick") continue;
    if (!/Build\s*$/.test(win.textContent || "") || !/Build\s*$/.test(kids[1].textContent || "")) continue;
    if (scan.tabsFound) { scan.activeTabs = ["win", "pick"]; break; } // a second build tab bar: ambiguous
    scan.tabsFound = true;
    for (const t of kids) if (t.classList.contains(ACTIVE_TAB_BG)) scan.activeTabs.push(t.getAttribute("data-type"));
    const after = nextElement(p);
    if (after && !targets.some((x) => x.el === after)) targets.push({ via: "after-tabs", build: null, el: after });
  }
  for (const t of targets.slice(0, 4)) scan.blocks.push({ via: t.via, build: t.build, visible: visible(t.el), ...sectionsOf(t.el) });
  return scan;
})()
```
- 試作を jsdom 26 で保存した HTML に流した結果（約 2 KB）: `markers: ["win"]`, `activeTabs: ["win"]`, `tabsFound: true`、ブロック 1 つ（`via: "marker"`）、行の長さ primary `[4,3,3,3]` / secondary `[3,3,3]` / shards `[3,3,3]` / spells `[2]`、選ばれたものは §3.2 の表どおり。
- 下の「Highest Win Rune Page」の表は、タブの組の条件（子が 2 つ、win → pick の順、文字が `Build` で終わる）に合わないので拾わない（その組は Overview を含む 3 つ）。

### 8.3 結果の検査と理由のコード（`readLolalyticsBuild`、core）
```ts
export function readLolalyticsBuild(raw: unknown):
  | { ok: true; build: PageBuild }
  | { ok: false; reason: Exclude<RunePageReason, "unknown-champion">; part?: RunePart }
```
上から順に確かめ、最初に外れたものを理由にする。**どれかが外れたら何も書き込まない**（部分的な書き込みは無い）。

| # | 確かめること | 外れたときの理由 |
|---|---|---|
| 1 | `LolalyticsScanSchema.safeParse(raw)`（下） | `scan-failed`（main の `timeout` / `script-error` も同じ理由） |
| 2 | タブ: `markers` が 0 かつ `activeTabs` が 0 | `tab-not-found` |
| 3 | タブ: `markers` が 2 つ以上、`activeTabs` が 2 つ、または `markers` 1 つ（M）と `activeTabs` 1 つ（T）で M ≠ T | `tab-ambiguous` |
| 4 | 要約の枠: `markers` が 1 つなら `via: "marker"` のブロック、0 なら `via: "after-tabs"` のブロックがある | `summary-not-found` |
| 5 | そのブロックの `visible` | `summary-hidden` |
| 6 | 形: `primary` が 4 行・`secondary` が 3 行・`shards` が 3 行あり、選ばれた数が primary 各行 1、secondary 合計 2（各行 1 まで）、shards 各行 1 | `runes-incomplete`（`part` = 最初に外れた列） |
| 7 | 形: `spells` があり、選ばれたものが全部でちょうど 2 つ | `spells-incomplete` |
| 8 | データ: primary の 1 行目がスロット 0 の系統 S、2〜4 行目が S のスロット 1〜3 | `validation-failed`（`part: "primary"`） |
| 9 | データ: secondary の 2 つが同じ系統 T（T ≠ S）、スロット 1〜3 の別のスロットで行の順 | `validation-failed`（`secondary`） |
| 10 | データ: shards が `isStatShardId` | `validation-failed`（`shards`） |
| 11 | データ: spells が違う ID で、どちらも `isSpellId` | `validation-failed`（`spells`） |
- 選ばれた = `!gray && !filterGray && opacity >= 0.9`。
- タブ: 2・3 を通れば、`markers` の 1 つ、無ければ `activeTabs` の 1 つ。
- `perkIds = [メイン 4, サブ 2（行の順）, かけら 3（行の順）]`。

```ts
const ScanCellSchema = z.strictObject({ id: z.number().int().min(1).max(99_999), gray: z.boolean(), filterGray: z.boolean(), opacity: z.number().min(0).max(1) });
const ScanRowsSchema = z.array(z.array(ScanCellSchema).max(8)).max(8);
const ScanBlockSchema = z.strictObject({
  via: z.enum(["marker", "after-tabs"]), build: z.enum(["win", "pick"]).nullable(), visible: z.boolean(),
  primary: ScanRowsSchema.nullable(), secondary: ScanRowsSchema.nullable(), shards: ScanRowsSchema.nullable(), spells: ScanRowsSchema.nullable(),
});
export const LolalyticsScanSchema = z.strictObject({
  v: z.literal(1), url: z.string().max(2048),
  markers: z.array(z.enum(["win", "pick"])).max(8),
  activeTabs: z.array(z.enum(["win", "pick"])).max(2),
  tabsFound: z.boolean(),
  blocks: z.array(ScanBlockSchema).max(4),
});
```

事前の検出の 1 つ分（main が送る）:
```ts
/** scanResult = what views.scanLolalytics returned. */
export function pageReadiness(viewUrl: string, scanResult: { url: string; raw: unknown } | { error: "no-view" | "timeout" | "script-error" }): RunesPageStatus | null
```
- `no-view`、またはビルドページでない → `null`（その view の項目を消す。renderer は URL から `not-build-page` を出す）。
- `championId: null` → `unavailable / unknown-champion`。`timeout` / `script-error` → `unavailable / scan-failed`。`readLolalyticsBuild` の失敗 → `unavailable / reason, part`。成功 → `ready`（`keystoneId = perkIds[0]`）。
- `diag = scanDiagnostics(url, raw)`。

```ts
/** One line, counts only: "/lol/aatrox/build/ summary-not-found markers=win activeTabs=win tabsFound=yes blocks=0 rows=-/-/-/- selected=-/-/-/-" */
export function scanDiagnostics(url: string, raw: unknown, reason?: string): string
```
- URL はパスだけ（クエリは出さない）。行の長さ・選ばれた数を `primary/secondary/shards/spells` の順で（無ければ `-`、例 `rows=4,3,3,3/3,3,3/3,3,3/2 selected=1,1,1,1/0,1,1/1,1,1/2`）。600 文字まで。ID も名前も出さない（公開ページの情報だが、短く保つため）。

### 8.4 fixture（コミットするもの）
- `packages/core/src/runes/fixtures/lolalytics-aatrox-build-win.html`（約 43 KB）。公開ページで個人情報は無い（ログインなし、Cookie なしで取ったもの）。
- 作り方: `packages/core/scripts/trim-lolalytics.ts`（ルートの `package.json` に `"lolalytics-fixture": "tsx packages/core/scripts/trim-lolalytics.ts"`）。`pnpm lolalytics-fixture <保存した.html> <出力.html>`。jsdom で読み、
  1. ビルドのタブの組（§8.2 の条件）と、`summary_(win|pick)` のコメント、その次の要素（要約の枠）を探す。どれか無ければ失敗で終わる。
  2. 2 つの要素から `<script>`、`<q:template>`、`<svg>` を消し、`on:*` と `srcset` の属性を消す。
  3. `<!doctype html><html><head><meta charset="utf-8"><title>(元の title)</title><link rel="canonical" href="(元の canonical)"></head><body><div class="m-auto">` + タブ + `<!--(コメント)-->` + 要約 + `</div></body></html>` を書く。
  4. 同じスクリプトで `.scan.json`（`LOLALYTICS_SCAN_SCRIPT` の結果、`url` は `https://lolalytics.com/lol/aatrox/build/`）も書く。
- 元にする HTML: 調査で保存したもの（`/tmp/claude-0/-home-user-lol-viewer/c5c95e6e-9dfc-5cd0-a1bc-829c6612217b/scratchpad/lola/aatrox.html`。消えていたら `curl -L https://lolalytics.com/lol/aatrox/build/ -o aatrox.html` で取り直す。取り直すとパッチで中身が変わるので、テストの期待値は fixture から読み直して書く）。同じ手順の試作（Python）で 42,926 バイト、アイコン 33 個（ルーン 22、かけら 9、スペル 2）、`summary_win` 1 つになることを確かめた。
- `test-helpers.ts`（単体テストと E2E で共用）:
  - `scanHtml(html, url)`: jsdom（`runScripts: "outside-only"`）で開き `window.eval(LOLALYTICS_SCAN_SCRIPT)`。
  - `PICK_MUTATION_SCRIPT`（文字列。ページの中で実行すると Most Common に切り替わったように DOM を変える）: (a) `summary_win` のコメントを `summary_pick` に、(b) 2 つのタブの `bg-[#3a7e93]` と `bg-[#214753]` を入れ替え、(c) メイン 2 行目の選択を `9111` → `9101`（`9111` に `grayscale opacity-70` を足し、`9101` から外す）、(d) スペルの `spell64/14.webp` を `spell64/12.webp`（alt `Teleport`）に。期待値: `build: "pick"`、`[8010, 9101, 9104, 8299, 8444, 8451, 5008, 5008, 5013]`、`[4, 12]`。
  - `toPickVariant(html)`: jsdom で `PICK_MUTATION_SCRIPT` を流して HTML に戻す。
  - `withoutSummary(html)`: 要約の枠（コメントの次の要素）を消す。期待値: `summary-not-found`。
- 本物の Most Common の DOM は持ち主に取ってもらう（§14）: ふつうのブラウザでページを開き、`Most Common Build` を押し、DevTools のコンソールで `copy(document.documentElement.outerHTML)` → ファイルに保存 → `pnpm lolalytics-fixture` → `lolalytics-aatrox-build-pick.html` としてコミットし、`toPickVariant` の代わりに単体テストで使う（E2E のタブの切り替えは `PICK_MUTATION_SCRIPT` のまま）。

---

## 9. LCU への書き込み

### 9.1 書き込みは 3 つ（§7.3 の `WRITE_ROUTES`）
| route | 要求 | 許可フェーズ | 追加の確認 |
|---|---|---|---|
| `createPerkPage` | `POST /lol-perks/v1/pages` | `RUNE_WRITE_PHASES` | 本文の名前はちょうど `LoL Viewer`（スキーマ） |
| `deletePerkPage` | `DELETE /lol-perks/v1/pages/{id}` | `RUNE_WRITE_PHASES` | GET し直して、その id が `LoL Viewer` で始まり `isDeletable` |
| `setSummonerSpells` | `PATCH /lol-champ-select/v1/session/my-selection` | `SPELL_WRITE_PHASES` | — |
すべて §5.2 のフェーズとポートの確認の後。

### 9.2 アプリのページは 1 つ、常に使い回す
- **名前は固定の `LoL Viewer`**（チャンピオン名を付けない）。理由: (1) ページは 1 つしか持たないので、名前で区別する必要が無い（中身はクライアントで見える）、(2) 名前の長さの上限（未確認）や記号の扱いの心配が無い、(3) 一目でアプリのものと分かる。見分けは**接頭辞**（`startsWith("LoL Viewer")`）で行う（ユーザーが `LoL Viewer (old)` などと名前を変えても、アプリのページとして使い回す）。
- アプリのページ = 接頭辞が合い、`isEditable && isDeletable` のもの。**いつもそれを作り直す**（DELETE → POST）。アプリのページがある限り、新しいページは作らない（= 2 つ目はできない）。
- 接頭辞が合うページが複数あるとき: **`id` が最も小さいもの**を使い回す（GET の並び順に頼らない、決まった選び方）。**残りは触らない**。理由: 消すと書き込みが増える。ユーザーが自分で付けた名前かもしれない。残っていても害は無い（使うのは常に同じ 1 つ）。ログに `extras=n` を書く。
- PUT ではなく DELETE → POST の理由: hextechdocs の手順と同じ（実績のある方法）。`PUT` で中身を変えたときにクライアントの表示が変わるかは未確認（§14）。`POST` の `current: true` で「作る」と「今のページにする」が 1 回で済む。消すのはアプリのページだけで、それを lcu が GET し直して確かめる（§5.2 の 4）。途中で止まっても失うのはアプリのページだけ（§5.3）。欠点は書き込みが 2 回。
- アプリのページが無い: 空きがあれば `LoL Viewer` を POST（以後これを使い回す）。**空きが無ければ何も上書きせず**止め、1 つ空けてもらう（§11 の `pages-full`）。上書きのオプションは作らない（持ち主の判断）。

### 9.3 ポートの確認（`liveClientPortState`）
§7.3 の 5。既定の接続先は固定の `https://127.0.0.1:2999` で、環境変数は読まない（変数で門を無効にできないように）。E2E で動かせるのは `LOL_VIEWER_E2E=1` のときの `LOL_LIVE_CLIENT_URL` だけで、書き込みを試すテストではこの変数を偽 LCU に向けない（向けると `open` になり、書き込みが断られる。それ自体は §13.2 で確かめる）。

### 9.4 ページの計画（`planRunePage`、`pagesState`）
```ts
export const PerkPageSchema = z.looseObject({
  id: z.number().int(), name: z.string(), isEditable: z.boolean(), isDeletable: z.boolean(), current: z.boolean().default(false),
  primaryStyleId: z.number().optional(), subStyleId: z.number().optional(), selectedPerkIds: z.array(z.number()).optional(),
});
/** The app's page: name starts with RUNE_PAGE_NAME_PREFIX, editable and deletable; the lowest id when several. extras = the other matches. */
export function findAppPage(pages: PerkPage[]): { page: PerkPage | null; extras: number }
/** For the readiness row: has-app-page / free-slot / full; unknown when pages could not be read. */
export function pagesState(pages: unknown, inventory: unknown | null): RunesStatus["pages"]
export type RunePlan =
  | { kind: "unchanged" }
  | { kind: "create"; body: PerkPageBody }
  | { kind: "replace"; deleteId: number; body: PerkPageBody }
  | { kind: "full" }
  | { kind: "bad-pages" };
export function planRunePage(pages: unknown, inventory: unknown | null, want: { primaryStyleId: number; subStyleId: number; perkIds: number[] }): RunePlan
```
- `pages` が配列でない、または要素が 1 つでも `PerkPageSchema` に外れる → `bad-pages`（`pagesState` は `unknown`）。
- アプリのページがあり、`current` で、系統 2 つと `selectedPerkIds`（順序も）が同じ → `unchanged`（名前は比べない）。
- アプリのページがある → `replace`（空きは要らない）。`pagesState` は `has-app-page`。
- 無い: `inventory` が `{ownedPageCount: number}` で、`isDeletable` のページ数 ≥ `ownedPageCount` → `full`。それ以外（空きあり）→ `create`（`free-slot`）。inventory が読めない → `create`（LCU に任せる。断られたら `lcu-rejected`）、`pagesState` は `unknown`。
- `body = { name: RUNE_PAGE_NAME, primaryStyleId, subStyleId, selectedPerkIds: perkIds, current: true }`。

### 9.5 自分の選択（`mySelection`）
```ts
/** From GET /lol-champ-select/v1/session: my champion (championId > 0, hover included; the same rule as MatchState.self) and spells. null when the body is not a session. */
export function mySelection(session: unknown): { championId: number | null; spells: [number, number] | null } | null
```
- `localPlayerCellId` の `myTeam` の行。`championPickIntent` は使わない（MatchState と同じ規則にして、行の表示と押したときの判定を揃える）。`spell1Id` / `spell2Id` が正の数でなければ `spells: null`。名前・PUUID は読まない（返さない）。

### 9.6 スペルの並べ方（`arrangeSpells`）
```ts
/** Order the page's two spells for [D, F]: keep a spell the user already has in the same slot; Flash counts double. Tie: the page's order. */
export function arrangeSpells(page: [number, number], current: [number, number] | null): [number, number]
```
- 候補 X = `[a, b]`、Y = `[b, a]`。点 = 各スロットで現在と同じなら 1（Flash なら 2）。Y の点が X より大きければ Y、そうでなければ X。`current` が null なら X。
- 例: ページ `[4, 14]`、現在 `[12, 4]` → `[14, 4]`（F の Flash を保つ）。現在 `[4, 12]` → `[4, 14]`。現在 `[14, 4]` → `[14, 4]`。現在 `[7, 3]` → `[4, 14]`。ページ `[4, 12]`、現在 `[14, 4]` → `[12, 4]`。
- 結果が現在と同じなら書かない（`unchanged`）。

### 9.7 押したとき（`applyLolalyticsBuild`）
```ts
export type RuneApplyDeps = {
  scan(): Promise<{ url: string; raw: unknown } | { error: "no-view" | "timeout" | "script-error" }>;
  get(path: string): Promise<ProbeResponse>;     // connector.probe (GET only)
  write(w: LcuWrite): Promise<LcuWriteResult>;   // connector.write (gated in packages/lcu)
  buildPath(id: ProbeRouteId): string;           // buildProbePath (core does not import packages/lcu)
};
export async function applyLolalyticsBuild(deps: RuneApplyDeps, req: RuneApplyRequest): Promise<RuneApplyResult>
```
事前の検出の結果は使わず、全部読み直す。どこかで `error` を返したら、その後の要求は一切しない。
1. `get("/lol-gameflow/v1/gameflow-phase")`: status 0 → `not-connected`。200 以外か文字列でない → `lcu-unavailable`。`RUNE_WRITE_PHASES` に無い → `game-in-progress`。
2. `scan()`: `no-view` → `no-view`。ビルドページでない（`raw === null` か URL が合わない）→ `not-build-page`。`pageReadiness` が `unavailable` → `page-not-ready`（`pageReason`, `part`）。
3. フェーズが `ChampSelect`: `get("/lol-champ-select/v1/session")`（`READ_ONLY_PATHS` のパス）→ `mySelection`。自分のチャンピオンが決まっていてページのチャンピオンと違う → **`champion-mismatch`**（`pageChampionId`, `myChampionId`。書き込まない。確認は出さない）。セッションが読めなければチャンピオンの確認なし・スペルは飛ばす（`skipped`）。
4. `get(perkPages)`（200 以外 → `lcu-unavailable`）、`get(perkInventory)`（200 以外なら null として続ける）→ `planRunePage`。`full` → `pages-full`、`bad-pages` → `lcu-unavailable`。
5. `replace`: `write({route:"deletePerkPage", pageId})` → `write({route:"createPerkPage", body})`。`create`: POST だけ。失敗の対応（`afterDelete` は DELETE が成功した後の失敗のとき true）:
   | `LcuWriteResult.reason` | 結果 |
   |---|---|
   | `phase`, `phase-unknown`, `game-running` | `game-in-progress` |
   | `http` | `lcu-rejected`（`httpStatus`） |
   | `not-app-page`, `invalid` | `lcu-rejected`（ふつうは起きない。計画の後にページが変わった場合） |
   | `not-connected` | `not-connected` |
   | `network`, `timeout` | `lcu-unavailable` |
6. スペル: 手順 1 のフェーズが `ChampSelect` で、手順 3 で `spells` が読めたときだけ。`arrangeSpells(page.spellIds, current)` が現在と同じ → `unchanged`。違えば `write({route:"setSummonerSpells", body:{spell1Id, spell2Id}})`。失敗は上の表と同じ対応で `spells: { status: "failed", error, httpStatus? }`（ルーンは済んでいるので全体は `applied`）。セレクトの外 → `{ status: "skipped", reason: "not-in-champ-select" }`。
7. `{ status: "applied", build, championId, runes: { status, replaced, keystoneId: perkIds[0], primaryStyleId, subStyleId }, spells }`。

---

## 10. UI と事前の検出

### 10.1 事前の検出（`createRunesMonitor`、core のスケジューラ。main が動かす）

> **M-045 で §17.7 に置き換え（きっかけは URL の変化だけ。タイマー・`input-event`・読み込みの出来事は無い）。以下は M-044 の記録。**
**定期的なポーリングはしない**（持ち主の判断）。出来事があったときだけ、決まった遅れの後に 1 回読む。

```ts
export const RUNES_SCAN_DEBOUNCE_MS = 250;
export const RUNES_FOLLOW_UP_MS = 1000;
export const RUNES_PAGES_FOCUS_MIN_MS = 5000;
export type RunesViewEvent = "loaded" | "navigated" | "input" | "shown" | "hidden" | "destroyed";
export type RunesMonitorDeps = {
  /** windowVisible() && views.isScanTarget(viewId) */
  isTarget(viewId: string): boolean;
  /** windowVisible() ? views.scanTargets() : [] — only for setEnabled(true) and windowShown(). */
  targets(): string[];
  scan(viewId: string): ReturnType<RuneApplyDeps["scan"]>;
  get(path: string): Promise<ProbeResponse>;
  buildPath(id: ProbeRouteId): string;
  push(s: RunesStatus): void;
  log(level: "info" | "warn", msg: string): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  now(): number;
};
export function createRunesMonitor(deps: RunesMonitorDeps): {
  readonly status: RunesStatus;
  readonly stats: { scans: number; pageReads: number };
  setEnabled(on: boolean): void;
  viewEvent(viewId: string, kind: RunesViewEvent): void;
  /** The main window was restored / shown: schedule a scan of every target (like `shown`). */
  windowShown(): void;
  /** The main window got focus: re-read the pages state, only while it is "full" and at most every 5 s. */
  windowFocused(): void;
  /** Connection or gameflow phase changed: re-read the pages state. */
  lcuChanged(): void;
  /** After runes:apply: re-read the pages state and scan the view (debounced like loaded). */
  afterApply(viewId: string): void;
  dispose(): void;
}
```

**読み直すきっかけ**（これ以外では読まない）:
| きっかけ | 何をするか |
|---|---|
| 設定を ON にした | ページの状態を読み、`targets()`（今見えている LoLalytics のビルドページ）をそれぞれ `shown` と同じく 250ms 後に読む。ON にすると行が増えてヘッダーが高くなるが、それは `setBounds` で `shown` ではないため、ここで読む |
| `loaded`（読み込みの完了）、`navigated`（ページ内の移動。`?lane=` の変更など）、`shown`（パネルを閉じた、ページを戻した、スクロールで見えた） | 250ms 後に 1 回読む（その view の予定があれば延ばす = まとめる） |
| `input`（その view の中で `mouseUp` / `keyUp`。タブの切り替えはこれ） | 最後の入力から 250ms 後に 1 回読む。その結果が**入力の前と同じ**なら、1 秒後に**もう 1 回だけ**読む（Qwik が遅れて描き直すことがあるため）。2 回目の結果は何であっても終わり（それ以上は読まない） |
| main ウィンドウが元に戻った / 表示された（`windowShown`） | `targets()` をそれぞれ 250ms 後に読む（最小化の間は `isTarget` が false で読まないため） |
| `hidden` | その view の予定（250ms / 1 秒）を取り消す。読んでいる途中のものは結果を捨てない（状態は残す） |
| `destroyed` | 予定を取り消し、`views` からその view を消して送る |
| 接続・フェーズの変化（`lcuChanged`）、`afterApply` | ページの状態（GET `perkPages` / `perkInventory`）を読む |
| main ウィンドウのフォーカス（`windowFocused`） | ページの状態が `full` のときだけ、前回から 5 秒以上なら読む（ユーザーが League Client でページを消して戻ってきたとき、行が直る） |
| Runes を押した | `applyLolalyticsBuild` が全部読み直す（モニターとは別。押したときの結果が正）。その後 `afterApply` |

**守る上限**（単体テストで確かめる）:
- 1 つの view で、読んでいる途中のものは**最大 1 つ**。途中に予定の時刻が来たら「もう 1 回」の印だけ付け、終わってから 1 回だけ読む。
- 予定（タイマー）は view ごとに最大 1 つ。`hidden` / `destroyed` / 設定 OFF / `dispose` で**全部取り消す**（残るタイマーは無い）。出来事が無ければタイマーも無い（何もしていないときは何も動かない）。
- 読む直前に `isTarget(viewId)` を確かめ、false（隠れた、外れた、LoLalytics のビルドページでない、ウィンドウが最小化）なら読まない。LoLalytics 以外のページでは `input` の listener 自体が付かない（§7.6）。
- 設定 OFF: `setViewEvents(null)`、タイマーを全部取り消し、`status = { enabled: false, pages: "unknown", views: {} }` を送る。
- 読んだ結果は `pageReadiness` に通し、前と違うときだけ `views[viewId]` を更新して送る（JSON で比べる）。`pageReadiness` が null（ビルドページでなくなった）なら、その view を `views` から消す。
- ページの状態は、上の表のきっかけ以外では LCU に問い合わせない（読めなければ `unknown`。行を止めない）。
- `stats.scans` / `stats.pageReads` は読んだ回数（E2E の診断とログ用）。
- 負荷: 1 回の読み取りは、ページ全体のコメントを 1 回走査し、要約の枠の中だけを読む。結果は約 2 KB。きっかけ 1 つにつき 1〜2 回。通信も LCU への要求も無い。1 回の時間は E2E で測って注記に残す（§13.4、§14）。

**Plan B（`input-event` が WebContentsView のマウスの出来事を届けないと分かったときだけ）**: 読み込みの完了（`loaded`）のとき、同じ isolated world に「キャプチャの click の listener を 1 つ登録し、固定の印 `__lolviewer_runes_rescan__` を `console.log` する」短いスクリプトを 1 回実行し（isolated world の変数で二重登録を防ぐ）、main は `wc.on("console-message")` でその印の行だけを `input` として扱う。印は**再スキャンのお願い**としてだけ使い、中身は読まない（ページの JS も同じ文字を出せるので、データとして信用しない。250ms のまとめで回数も抑えられる）。採るときは §4.1 の「外部ビューで実行してよいのは `LOLALYTICS_SCAN_SCRIPT` だけ」をこのスクリプトも含むように直す。既定ではない。

### 10.2 設定 `runeImport`
- `settings.runeImport: boolean`（`core/settings.ts`、既定 `false`）。Settings の **Rune import** カード（In-game overlay カードの次）のスイッチ `Show a Runes button on LoLalytics build pages`。変えるとすぐ効く（再起動は要らない）: renderer が `bridge.runes.setEnabled(settings.runeImport)` を送る（`inGameOverlay` と同じ配線）。
- カードの説明: 「Adds a Runes row to viewers. On a LoLalytics build page it sets the runes and summoner spells shown in the open tab in the League Client, reusing one rune page named "LoL Viewer". It writes to the League Client only when you press the button, and never during a game. While on, LoL Viewer reads an open LoLalytics build page when it loads and after you click in it, to show whether this works. Off: nothing is read or written.」
- 既定 OFF（持ち主の判断）。アプリで初めての LCU への書き込みなので、使う人が自分で ON にする。Feature Flag の仕組みは M-043 でやめたため、`inGameOverlay`（M-034）と同じ設定にした。旧 `featureFlags.runeImport` は公開前だったので引き継がない（古い設定の読み込みは寛容なまま）。

### 10.3 理由の一覧（`runeReadiness`、core の純粋関数）

> **M-045 で §17.9 に置き換え（14 種。`loading` と DOM の理由は無く、`page-failed`・`fetch-failed`・`state-not-found`・`url-mismatch`・ビルドごとの理由が入った）。以下は M-044 の記録。**
```ts
export type RuneReasonCode =
  | "not-connected" | "in-game" | "phase-not-allowed" | "not-build-page" | "loading"
  | RunePageReason                      // unknown-champion, scan-failed, tab-not-found, tab-ambiguous, summary-not-found, summary-hidden, runes-incomplete, spells-incomplete, validation-failed
  | "wrong-champion" | "pages-full"
  | "spells-skipped";                   // a note, not a block
export type RuneReasonItem = { code: RuneReasonCode; kind: "block" | "note"; label: string; text: string; /** shown after the text: the code (with /part) for page and DOM reasons */ codeText: string | null };
export function runeReadiness(i: {
  connection: ConnectionStatus;
  phase: string;
  /** MatchState.self?.championId (hover included) */
  myChampionId: number | null;
  /** ViewStatus of the view (or null): url and status. */
  view: { url: string; status: "loading" | "ready" | "error" } | null;
  /** viewerUrl() when there is no ViewStatus yet. */
  fallbackUrl: string | null;
  runes: RunesStatus | null;
  viewId: string;
  applying: boolean;
}): {
  /** Every current reason, blocks first in the order below, then notes. */
  reasons: RuneReasonItem[];
  /** Any block, or applying. */
  disabled: boolean;
  icon: "warn" | "info" | null;          // warn: at least one block; info: notes only; null: nothing to say
  label: string;                          // "Runes" | "Runes · Highest Win" | "Runes · Most Common" | "Runes…"
  /** The text next to the button: the first block (label, and its code for page / DOM reasons) and "+N" for more; or the rune summary when ready. */
  detail: string;
  /** For aria-label of the status icon: "2 problems: Wrong champion; Rune pages full". */
  summary: string;
  ready: { build: RuneBuildTab; keystoneId: number; subStyleId: number; spellIds: [number, number] } | null;
  diag: string | null;
}
```
**集め方**（全部を独立に調べて並べる。前の理由で意味が無くなるものだけ省く）:
1. `connection !== "connected"` → `not-connected`。このときフェーズ・チャンピオン・ページの空きは古いので調べない（2〜4 と 6 を飛ばす）。
2. `phase` が `IN_GAME_PHASES` → `in-game`、それ以外で `RUNE_WRITE_PHASES` に無い → `phase-not-allowed`。
3. 今の URL（`view.url` ?? `fallbackUrl`）が `parseLolalyticsBuildUrl` で null → `not-build-page`（このとき 4・5 を飛ばす）。
4. URL の `championId` が null → `unknown-champion`。あり、`phase === "ChampSelect"`、`myChampionId` があり、違う → `wrong-champion`（URL のチャンピオンで決めるので、DOM が壊れていても出る）。
5. ページの状態: `view` が無い / `view.status === "loading"` / `runes.views[viewId]` が無い / その `url` が今の URL と違う → `loading`。`unavailable` → その `reason`（`unknown-champion` は 4 と重ねない）。`ready` → `ready` に値を入れる。
6. `runes.pages === "full"` → `pages-full`。
7. 止める理由が無く、`ready` があり、`phase !== "ChampSelect"` → 注意 `spells-skipped`。

**並び順**（一覧の順。ボタンの横の詳細と `summary` は先頭の止める理由を使う）。考え方: 先に直すべきもの（接続、試合中）→ 開いているページ → ページの読み取り（DOM の変化。アプリの更新が要る）→ チャンピオン違い → ルーンページの空き → 注意。

| # | code | 種類 | label（短い） | text（全文） | codeText |
|---|---|---|---|---|---|
| 1 | `not-connected` | block | `No League Client` | `Connect to the League Client first.` | — |
| 2 | `in-game` | block | `In game` | `Not available during a game. LoL Viewer never changes runes or summoner spells while a game is running.` | — |
| 3 | `phase-not-allowed` | block | `Not available now` | `Not available in the current League Client state ({phase}).` | — |
| 4 | `not-build-page` | block | `Not a build page` | `Open a LoLalytics build page (lolalytics.com/lol/<champion>/build/) in this viewer to use its runes.` | — |
| 5 | `loading` | block | `Loading…` | `Waiting for the LoLalytics page to load.` | — |
| 6 | `unknown-champion` | block | `Unknown champion` | `This champion is not in LoL Viewer's data yet. Update LoL Viewer.` | `unknown-champion` |
| 7 | `scan-failed` | block | `Page did not answer` | `Couldn't read this LoLalytics page (it did not answer).` | `scan-failed` |
| 8 | `tab-not-found` | block | `Build tabs not found` | `Couldn't find the Highest Win / Most Common tabs on this LoLalytics page (the layout may have changed).` | `tab-not-found` |
| 9 | `tab-ambiguous` | block | `Build tab unclear` | `Couldn't tell whether Highest Win or Most Common is open (the layout may have changed).` | `tab-ambiguous` |
| 10 | `summary-not-found` | block | `Rune summary not found` | `Rune summary not found on this LoLalytics page (the layout may have changed).` | `summary-not-found` |
| 11 | `summary-hidden` | block | `Rune summary hidden` | `The rune summary on this page is hidden. Make the viewer wider or scroll to it.` | `summary-hidden` |
| 12 | `runes-incomplete` | block | `Runes incomplete` | `Couldn't read a full rune page (primary, secondary, stat shards) on this page (the layout may have changed).` | `runes-incomplete/{part}` |
| 13 | `spells-incomplete` | block | `Spells incomplete` | `Couldn't read two summoner spells on this page (the layout may have changed).` | `spells-incomplete` |
| 14 | `validation-failed` | block | `Invalid rune page` | `The runes on this page don't make a valid rune page (the layout or the rune data may have changed).` | `validation-failed/{part}` |
| 15 | `wrong-champion` | block | `Wrong champion` | `This page is for {Page}, but your champion is {Mine}. Open {Mine}'s build page.` | — |
| 16 | `pages-full` | block | `Rune pages full` | `Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.` | — |
| 17 | `spells-skipped` | note | `Spells skipped` | `Outside champ select: summoner spells will be skipped (only the runes are set).` | — |

- ボタンの `label`: `applying` → `Runes…`。止める理由がある → `Runes`。`ready` → `Runes · Highest Win` / `Runes · Most Common`。
- `detail`: 止める理由があるとき `"{label} · {codeText}"`（codeText が無ければ label だけ）、2 つ以上なら後ろに ` +{n}`（例 `Rune summary not found · summary-not-found +1`）。止める理由が無いとき `{Keystone} + {SubStyle} · {Spell1} + {Spell2}`（スペルはページの順）。
- 全部の文言は `RUNE_REASON_TEXT: Record<RuneReasonCode, { label: string; text: string; code: boolean }>` にまとめ（`{…}` の差し込みは `runeReadiness`）、テストで全部を確かめる。
- `diag` は #6〜#14 のどれかがあるとき、ページの状態の `diag`。それ以外は null。
- `phase`・`connection`・`myChampionId` は renderer の MatchState から取る（LCU に追加の問い合わせはしない）。ルーンページの空きだけが main からの `runes.pages`。

### 10.4 行と吹き出し（`RunesRow`）

> **M-045 で §17.9・§17.13 に置き換え（2 つのボタン、Reload、ヘッダーの grid の `runes` の枠）。以下は M-044 の記録。**
- 置き場所: ヘッダーの **4 段目**（`.pane-row.runes-row`、最後の段）。設定 ON のとき**全ペインに**出す（`.pane-row` は折り返さず、全ペインのヘッダーが同じ高さという既存の規則を保つ）。Live Game ページには出さない。
- 3 段目に入れない理由: ペインの最小幅は 300px（`MIN_PANE_WIDTH`）。3 段目はすでにクイックピック（最大 5 個）と `◀ ▶ ⟳ QR ↗`（約 170px）で埋まり、`overflow: hidden` で切れる。専用の行は外部ビューの高さを約 30px 減らすが、設定 ON のときだけ。
```
┌ .runes-row (data-ready="true") ─────────────────────────────────────────────┐
│ [◆ Runes · Highest Win]  Conqueror + Resolve · Flash + Ignite               │
├ .runes-row (data-ready="true", note) ───────────────────────────────────────┤
│ [◆ Runes · Highest Win] ⓘ  Conqueror + Resolve · Flash + Ignite             │
├ .runes-row (data-blocked="summary-not-found") ──────────────────────────────┤
│ [◆ Runes] ⚠  Rune summary not found · summary-not-found +1            [⧉]   │
└─────────────────────────────────────────────────────────────────────────────┘
```
- ボタン: `<button type="button" className="runes-btn" aria-label={label === "Runes" ? "Apply runes" : \`Apply runes: ${label.slice(8)}\`} aria-disabled={disabled} aria-describedby={\`${detailId} ${listId}\`}>` に `IconRunes` と `label`。`disabled` 属性は使わず `aria-disabled`（フォーカスとホバーを受けるため）。無効のときのクリックは無視する。止められているときは `--text-3`、使えるときはアクセントの色。
- 状態のアイコン: `icon` が `warn` なら `IconWarn`（`--warn` の色）、`info` なら `IconInfo`（`--text-2`）。`<span className="runes-status" tabIndex={0} role="img" aria-label={summary} aria-describedby={listId}>`。
- 詳細: `<span id={detailId} className="runes-detail">{detail}</span>`（1 行、`text-overflow: ellipsis`、`flex: 1 1 0`、`min-width: 0`）。
- Copy diagnostics: `diag` があるときだけ、行の右端に `icon-btn`（`IconCopy`、`aria-label="Copy rune detection diagnostics"`、`title="Copy diagnostics"`）。押すと `copyText(\`LoL Viewer rune import: ${diag}\`, notify)`（既存の関数）。
- 行の要素に `data-ready="true"` か `data-blocked={先頭の止める理由の code}`（テスト用）。
- 押したら `applying` にし、`bridge.runes.apply({ viewId })` → `notify(text, kind)`（§11）→ 戻す。

**理由の吹き出し**（`reasons` が 1 つ以上のとき）:
- 開く: 行の**グループ全体**（ボタン・アイコン・詳細を包む `<div className="runes-group">`）に `mouseenter`、または中の要素にフォーカス（`focusin`）。無効のボタンでもホバーを受ける（`aria-disabled` なので）が、受けない環境のために、ホバーの対象はボタンではなくグループにする。閉じる: グループと吹き出しの両方から外れて 150ms（吹き出しへポインタを動かす間に閉じないため）、`focusout`、Esc。アイコンをクリック（Enter / Space）すると開いたまま固定 / 解除（タッチやクリックで見たい人のため。teams の `useDismiss` を使い、外のクリックで閉じる）。
- 中身: `<div id={listId} role="tooltip" className="runes-reasons">` に `reasons` を並び順で 1 行ずつ: アイコン（block は ⚠、note は ⓘ）、**label**、text、`codeText`（等幅、`--text-3`）。例: `⚠ Rune summary not found — Rune summary not found on this LoLalytics page (the layout may have changed). · summary-not-found`。止める理由が無く `ready` だけのときは開かない。
- `aria-describedby` で読み上げられるように、閉じている間も DOM に置く（`hidden` 属性）。
- **外部ビューに重ねない**: 外部ビュー（WebContentsView）はネイティブで HTML より上に描かれる（§4.1 の new-app-design.md）。既存の対処は、モーダルでは全ビューを隠す、ペインのパネルはビューと入れ替える（`active=false`）。吹き出しのためにビューを隠す・縮めるとホバーのたびにページがちらつく / 動くので、ここでは**吹き出しを行の上向きに出す**: 外部ビューはヘッダーの下にしかなく、行（ヘッダーの最後の段）より上は、このペインと隣のペインのヘッダー、トップバー、サイドバー（すべて HTML）だけなので、上向きなら決して重ならない。
  - `createPortal(…, document.body)` で `position: fixed`（ペインの列は横にスクロールし、`.pane-row` は `overflow: hidden` なので、その中に置くと切れる）。`z-index` はトップバーより上。
  - 位置は純粋関数 `reasonsPopoverPlacement(anchor: DOMRect, viewport: { width: number; height: number }, width = 360): { left: number; bottom: number; maxHeight: number; width: number }`: `bottom = viewport.height - anchor.top + 4`（行の上端の 4px 上に吹き出しの下端）、`maxHeight = anchor.top - 8`、`width = min(360, viewport.width - 16)`、`left = clamp(anchor.left, 8, viewport.width - width - 8)`。中身が `maxHeight` を超えたら吹き出しの中でスクロール。開くたびと、開いている間の `resize` / スクロールで計算し直す。
  - 行の上には最低でもトップバーとヘッダーの 3 段（約 140px）があり、理由 4 行ほどは収まる。それ以上はスクロール（ふつう同時に出る理由は 1〜3 つ）。

---

## 11. 押した後の通知の文言（`runeResultMessage`）

名前: ルーン `R` = `perkName(keystoneId) + " + " + styleName(subStyleId)`（例 `Conqueror + Resolve`）、スペル `S` = `spellName(D) + " + " + spellName(F)`（書いた順。例 `Ignite + Flash`）、タブ `Tab` = `Highest Win Build` / `Most Common Build`。

| 結果 | kind | 文 |
|---|---|---|
| applied、ルーン・スペルとも `unchanged` | info | `Already set: R, S` |
| applied、スペル written / unchanged | success | `Applied Tab: R, S` |
| applied、スペル skipped | success | `Applied Tab runes: R. Summoner spells can only be set in champ select.` |
| applied、スペル failed（game-in-progress） | warn | `Applied Tab runes: R. Summoner spells were not set: a game is starting.` |
| applied、スペル failed（lcu-rejected） | warn | `Applied Tab runes: R. Summoner spells were not set: the League Client refused (HTTP n).` |
| applied、スペル failed（lcu-unavailable） | warn | `Applied Tab runes: R. Summoner spells were not set: the League Client did not answer.` |
| error `disabled` | warn | `Rune import is off. Turn it on in Settings > Rune import.` |
| error `busy` | warn | `Already applying runes. Wait a moment.` |
| error `not-connected` | warn | `Connect to the League Client first.` |
| error `no-view` | warn | `The page is not open any more.` |
| error `not-build-page` | warn | `Open a LoLalytics build page first.` |
| error `page-not-ready` | warn | `RUNE_REASON_TEXT[pageReason].title`（`{part}` を差し込む）+ ` Nothing was changed.` |
| error `champion-mismatch` | warn | `This page is for {Page}, but your champion is {Mine}. Nothing was changed.` |
| error `game-in-progress` | warn | `Not available during a game. Nothing was changed.`（`afterDelete`: `A game started while applying: the LoL Viewer rune page was removed and not created again. It will be created on the next apply.`） |
| error `pages-full` | warn | `Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.` |
| error `lcu-rejected` | warn | `The League Client refused the rune page (HTTP n). Nothing was changed.`（`afterDelete`: `The League Client refused the rune page (HTTP n). The LoL Viewer page was removed; it will be created on the next apply.`） |
| error `lcu-unavailable` | warn | `The League Client did not answer. Nothing was changed.`（`afterDelete` は lcu-rejected と同じ後半）。要求を送った後の timeout / 接続切れ（`noAnswer`）は `The League Client did not answer in time. The change may have been applied. Check your rune page.`（`afterDelete`: `… The LoL Viewer page was removed and the new one may or may not have been created. Check your rune page.`） |

---

## 12. ログ
main（`runes.ts` と monitor）だけが書く。PUUID・名前・ルーンページの名前・URL のクエリは書かない。ID・件数・コード・結果だけ。
- 事前の検出（view ごとに状態が**変わったときだけ** 1 行）: `log.info("runes", "viewer-3 ready build=win champion=266")`、`log.warn("runes", "viewer-3 summary-not-found /lol/aatrox/build/ markers=win activeTabs=win tabsFound=yes blocks=0 …")`（`diag` をそのまま）。ページの状態の変化: `log.info("runes", "pages full")`。
- 押したとき: `log.info("runes", "apply started viewer-3")`、成功 `log.info("runes", "applied build=win champion=266 runes=written replaced=true extras=0 styles=8000/8400 spells=written")`、失敗 `log.warn("runes", "error page-not-ready/validation-failed/secondary")`、`log.warn("runes", "error game-in-progress phase=InProgress")`（フェーズの文字列は LCU の決まった語なので書いてよい）、`log.warn("runes", "error champion-mismatch page=266 mine=122")`、`log.warn("runes", "error lcu-rejected http=400 afterDelete=false")`。
- `packages/lcu` はログを書かない（今と同じ）。

---

## 13. テスト

### 13.1 単体テスト（`pnpm test`）

> **M-045 で §17.16 に置き換え。以下の DOM（jsdom）のテストは無くなった。**
- protocol `src/rune-import.test.ts`:
  - `writeAllowedInPhase`: 3 つの route × 全フェーズの表（`None, Lobby, Matchmaking, ReadyCheck, ChampSelect, GameStart, InProgress, Reconnect, WaitingForStats, PreEndOfGame, EndOfGame, CheckedIntoTournament, TerminatedInError, "", "champselect", null, 1`）。許可はルーン 5 つ、スペル `ChampSelect` だけ。
  - `PerkPageBodySchema`: 9 個でない、名前が `LoL Viewer` 以外（`LoL Viewer: Aatrox` も拒否）、系統が同じ、余計なキー、`current: false` を拒否。`SummonerSpellsBodySchema`: 同じ ID、余計なキーを拒否。`LcuWriteSchema` の 3 種。`RuneApplyRequestSchema` が余計なキー（`confirmChampionId` など）を拒否。`RunesStatusSchema` / `RunesPageStatusSchema` の正常と異常。
- core `src/runes/*.test.ts`（`scanHtml` で fixture を読む）:
  - `.scan.json` が HTML から作り直した結果と一致する（fixture のずれ防止）。
  - win → `build: "win"`、styles 8000 / 8400、`[8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013]`、spells `[4, 14]`。`toPickVariant` → `build: "pick"`、§8.4 の期待値。
  - **理由のコード**（jsdom で DOM を変えるか、scan の JSON を直接変える。§8.3 の表の各行が 1 つ以上）: コメントを消す（→ タブから win で成功）、コメントとタブの class の両方を消す（`tab-not-found`）、`summary_pick` のコメントを足す（`tab-ambiguous`）、コメントは win でタブは pick（`tab-ambiguous`）、`withoutSummary`（`summary-not-found`）、`visible: false`（`summary-hidden`）、見出し `Stat Mods` を変える（`runes-incomplete/shards`）、メインの行で 2 つ選ぶ（`runes-incomplete/primary`）、サブを 3 つ選ぶ（`runes-incomplete/secondary`）、スペルを 1 つにする（`spells-incomplete`）、キーストーンを別の系統の ID に（`validation-failed/primary`）、サブがメインと同じ系統（`validation-failed/secondary`）、かけらを 4999（`validation-failed/shards`）、未知のスペル ID（`validation-failed/spells`）、スキーマ外（文字列の `id`、9 個超の行、`v: 2`）（`scan-failed`）。
  - 下の「Highest Win Rune Page」の表のタブ（3 つ組）を fixture に足しても結果が変わらない。
  - `pageReadiness`: no-view / ビルドページでない → null、知らない slug → `unknown-champion`、timeout → `scan-failed`、成功 → `ready`。`scanDiagnostics` が URL のクエリと ID を含まない、600 文字以内。
  - `parseLolalyticsBuildUrl`: build、クエリ付き、vs ページ、`www.`、http（null）、counters（null）、`lolalytics.com.evil.example`（null）、知らない slug（`championId: null`）、`wukong`。
  - `findAppPage` / `pagesState` / `planRunePage`: アプリのページあり（replace）、接頭辞のページが 2 つ（id の小さい方、`extras: 1`）、名前を変えた `LoL Viewer (old)` も対象、同じ中身で current（unchanged）、同じ中身で current でない（replace）、プリセットの名前が `LoL Viewer…`（`isDeletable: false` なので対象外）、空きあり（create / `free-slot`）、満杯でアプリのページなし（full / `full`）、満杯でアプリのページあり（replace / `has-app-page`）、inventory なし（create / `unknown`）、壊れた配列（bad-pages / `unknown`）。
  - `arrangeSpells`: §9.6 の例。`mySelection`: ホバー、未選択（`championPickIntent` だけでは null）、spells なし、壊れた本文。
  - `applyLolalyticsBuild`（偽の deps。呼ばれた順を記録）: 成功（GET の順、DELETE → POST → PATCH の本文）、`unchanged` は書かない、フェーズ InProgress なら scan も書き込みもしない、`champion-mismatch` で書かない（GET pages もしない）、セレクトの外はスペル `skipped`、DELETE の後の POST が `phase` → `game-in-progress` + `afterDelete`、PATCH が `http 400` → `applied` + spells failed、`pages-full` で書かない、`page-not-ready` の各理由が `pageReason` / `part` で返る。
  - **`runeReadiness`**: §10.3 の 17 の理由それぞれを単独で（`reasons` の label・text・codeText、ボタンの `label`、`detail`、`icon`、`disabled` を完全一致で）。**複数の理由を全部並べる**こと: ChampSelect で `summary-not-found` + `wrong-champion` + `pages-full` → 3 つがこの順で並び、`detail` は `Rune summary not found · summary-not-found +2`、`summary` は `3 problems: …`。**省くもの**: not-connected のときはフェーズ・チャンピオン・空きの理由を出さない、not-build-page のときはページの理由・チャンピオンの理由を出さない、ChampSelect の外ではチャンピオン違いを出さない、`unknown-champion` は 2 回出さない。in-game + not-build-page → 両方（in-game が先）。注意だけ（Lobby で ready）→ `disabled: false`、`icon: "info"`、`spells-skipped` 1 つ。ChampSelect で ready → `reasons: []`、`icon: null`、`label: "Runes · Highest Win"`。ready + pages `unknown` → ready。古い状態（`url` が今の URL と違う）→ `loading`。`applying` → `label: "Runes…"`、`disabled: true`、理由はそのまま。`diag` は #6〜#14 があるときだけ。
  - **`createRunesMonitor`**（偽のタイマー。すべて `stats.scans` と、生きているタイマーの数で確かめる）:
    - **きっかけが無ければ読まない**: ON にしたとき `targets()` が 1 つなら 250ms 後に 1 回だけ読み、その後は何秒進めても `scans` が増えず、タイマーは 0。`targets()` が空なら 0 回。`windowShown` も同じ（`targets()` を 1 回ずつ）。
    - `loaded` / `navigated` / `shown` → 250ms 後に 1 回。250ms 以内に同じ view の出来事が 5 回来ても 1 回（まとめる）。
    - `input` → 最後の入力の 250ms 後に 1 回。結果が入力の前と同じなら 1 秒後にもう 1 回だけ、違えば追加なし。追加の 1 回の結果が同じでも、それ以上は読まない（その後 10 秒進めても増えない）。
    - 読んでいる途中（scan の Promise が未解決）に予定の時刻が来たら、終わってから 1 回だけ読む（同時に 2 つ走らない）。
    - `hidden` / `destroyed` / 設定 OFF / `dispose` で予定が取り消され、タイマーが 0 になる。`destroyed` は `views` から消して送る。`isTarget` が false なら予定の時刻が来ても読まない。
    - 同じ結果では送らない・ログも書かない。理由が変わると 1 回だけ送り、ログを 1 行。
    - ページの状態は ON・`lcuChanged`・`afterApply` で読む。`windowFocused` は `full` のときだけ、5 秒に 1 回まで（`free-slot` / `has-app-page` では読まない）。それ以外では `pageReads` が増えない。
    - 設定 OFF で空の状態を送る。OFF の間の出来事は全部無視する。
  - `runeResultMessage`: §11 の全行（文を完全一致で）。
  - `settings.runeImport` の既定が false、保存した値を保つ、真偽以外は既定に戻る、旧 `featureFlags.runeImport` は引き継がない（`settings.test.ts`）。
- lcu `src/lcu.test.ts`（偽 LCU を使う）:
  - `WRITE_ROUTES` がちょうど 3 つで、method と path が §9.1 どおり（スナップショット）。`PROBE_ROUTES` の数の既存テストを 15 に。モジュールに `request` という export が無い。
  - `write` が入力を検査し、外れたら偽 LCU に何も届かない（`acceptedWrites` も `rejectedWrites` も空）。
  - **フェーズの門**: 偽 LCU（`acceptWrites: true`）のフェーズを protocol のテストの表の各値にして、3 つの route で `write` → 許可外は `reason: "phase"`（値なしなら `phase-unknown`）で、**偽 LCU に書き込みが届かない**（`acceptedWrites` と `rejectedWrites` が空）。許可の組だけ届く。
  - **ポートの門**: `liveClientUrl` を別に立てた TCP サーバー（`node:net`）に向けると `game-running` で届かない。使っていないポート（listen して close した番号）なら届く。ホストが `127.0.0.1` 以外なら `game-running`。
  - `deletePerkPage`: 名前が接頭辞なし、`isDeletable: false`、存在しない id → `not-app-page` で DELETE が届かない。
  - 応答の対応: 偽 LCU の `writeStatus` で 400 / 500 → `http`。接続していないとき `not-connected`。
- fake-lcu `src/server.test.ts`（新規）: 既定ではどの書き込みも 405 で `rejectedWrites`（今と同じ）。`acceptWrites` で 3 つだけ受け付け、`PUT /lol-perks/v1/pages/1` や `POST /lol-lobby/...` は `rejectedWrites`。POST / DELETE / PATCH の状態の変化と、満杯の 400、PATCH の WAMP の Update。`set()`。
- champion-data `src/index.test.ts`: `transformRunes`（小さな入力から、系統・スロット・名前、`RuneDataSchema` に合う）、`transformSpells`。生成済みの `runes.json` / `spells.json` がスキーマに合い、5 系統あり、§3.2 の Aatrox の ID がすべて引ける（`perkSlot(8010)` が `{8000, 0}` など）、`spellName(4) === "Flash"`。
- 既存の `fake.rejectedWrites` が空であることを確かめているテストはそのまま通る（既定で書き込みを受け付けないため）。

### 13.2 統合テスト（偽 LCU + 本物の connector + core）
`packages/hub/src/runes-integration.test.ts`（hub は core・lcu・fake-lcu に依存できる）。scan は fixture を `scanHtml` で読んだ結果を返す偽物。
1. `scenarios/rune-import.jsonl` を ChampSelect まで進めて `applyLolalyticsBuild` → `acceptedWrites` が `DELETE /lol-perks/v1/pages/51`、`POST`（本文 `{name:"LoL Viewer", primaryStyleId:8000, subStyleId:8400, selectedPerkIds:[8010,9111,9104,8299,8444,8451,5008,5008,5013], current:true}`）、`PATCH`（`{spell1Id:14, spell2Id:4}`）の 3 つ。偽 LCU のページは 3 つのまま（アプリのページが入れ替わっただけ）。もう一度 → `Already set`、書き込みは増えない。
2. フェーズを `InProgress` にして → `game-in-progress`、`acceptedWrites` も `rejectedWrites` も空。
3. `onWrite` で DELETE の直後に `fake.set("/lol-gameflow/v1/gameflow-phase", "GameStart")` → POST と PATCH は届かず、`game-in-progress` + `afterDelete: true`。
4. `liveClientUrl` を偽 LCU のポートに向けると（ポートが開いている）→ `game-in-progress`、何も届かない。
5. フェーズ `Lobby`（セッションなし）→ ルーンだけ書かれ、スペルは `skipped`。
6. アプリのページを消し、満杯にしたシナリオ（`Page A`, `Page B`、`ownedPageCount: 2`）→ `pages-full`、何も届かない。`pagesState` も `full`。
7. `createRunesMonitor` を本物の connector の `probe` で動かし（scan は偽物）、`pages` が `has-app-page` → 6 の状態で `full` → `Page B` を `fake.set` で消し、`windowFocused()` を呼ぶと `free-slot`（呼ばなければ `full` のまま。定期的には読まない）。

### 13.3 Storybook（`pnpm storybook:build && pnpm e2e:storybook`）

> **M-045 で §17.16 に置き換え。**
「fixture → story → 実装」の順。
- fixture（`apps/web/src/fixtures.ts`）:
  - 場面（本物の reducer で作る）: `scenes.runesChampSelect`（`scenes.champSelectComplete` に Aatrox の Build ビューア、lane top を `act` で足す）、Lobby の場面、InProgress の場面（既存）。自分のチャンピオンが Aatrox と違う場面は、`champSelectComplete` の自分のピック（Aatrox でなければそのまま使い、Aatrox なら別のチャンピオンのビューアにする）で作る。
  - `RUNE_PAGE_STATUSES: Record<RunePageReason | "ready" | "ready-pick", RunesPageStatus>`: 本物の `pageReadiness` に、`.scan.json`（core の fixture）とそれを少し変えた JSON（タブを消す、ブロックを消す、など。§13.1 と同じ変え方）を通して作る。
  - `RUNE_RESULTS: Record<string, RuneApplyResult>`（§11 の各結果。型どおりの合成値）。
- `RunesRow.stories.tsx`（新規）。各 story は fixture の場面と状態を `runeReadiness` に通した結果を描く。行の上に 160px の余白を取り（吹き出しが上向きに出るため）、幅 300px と 560px の 2 つの枠を並べて狭い枠で切れ方を確かめる。吹き出しを開いた形でスクショを撮るため `initialOpen` を渡せるようにする。
  - **理由ごとに 1 つ**（§10.3 の 17 行すべて、吹き出しを開いた形）: `NotConnected`, `InGame`, `PhaseNotAllowed`, `NotBuildPage`, `Loading`, `UnknownChampion`, `ScanFailed`, `TabNotFound`, `TabAmbiguous`, `SummaryNotFound`, `SummaryHidden`, `RunesIncomplete`, `SpellsIncomplete`, `ValidationFailed`, `WrongChampion`, `PagesFull`, `SpellsSkippedNote`（注意だけ。ⓘ、ボタンは有効）。
  - **複数の理由**: `MultipleReasons`（ChampSelect、Darius の壊れたページで自分は Aatrox、満杯: `summary-not-found` + `wrong-champion` + `pages-full` が並ぶ。⚠ と `+2`）。
  - **使える**: `Ready`（Highest Win、吹き出しなし）、`ReadyMostCommon`、`Applying`（`Runes…`）。
- `ViewerPane.stories.tsx` に追加: `RunesRowReady`（ペイン全体、設定 ON）、`RunesRowInGame`、`RunesRowNotDetected`。`PaneDemo` に `runeImport` と `bridgeOptions.runes` を渡せるようにする。
- `Toasts.stories.tsx`（新規）`RuneMessages`: `RUNE_RESULTS` の全部を `runeResultMessage` に通したトーストの一覧。
- `SettingsCards.stories.tsx` に `RuneImport`（既定 OFF）と `RuneImportOn` を追加する。Storybook E2E で説明文とスイッチの切り替えを確かめる。
- `e2e/storybook.spec.ts`: 全 story のスクショは自動。操作のテスト: `Ready` で押す → `Runes…` → モックの結果のトースト。`InGame` のボタンが `aria-disabled="true"`、⚠ にフォーカスすると `role="tooltip"` が見え `In game` を含む。`MultipleReasons` の吹き出しに 3 行がこの順で並ぶ。`SpellsSkippedNote` はボタンが有効で ⓘ。`SummaryNotFound` の Copy diagnostics が見え、`Ready` では見えない。`web` の単体テスト `runes-placement.test.ts`: 吹き出しの下端が常に行の上端より上（`viewport.height - bottom <= anchor.top`）、左右が画面に収まる、`maxHeight = anchor.top - 8`。
- スクショ（`e2e/screenshots/storybook/`）は**自分で開いて確認する**（特に 300px の枠で文字が読めるか、吹き出しが行より上にあるか）。

### 13.4 Electron の E2E（`e2e/electron-runes.spec.ts`、新規）

> **M-045 で §17.16 に置き換え（ローカルの https サーバー）。**
- 偽 LCU: `startFakeLcu({ lines: rune-import.jsonl, autoplay: false, acceptWrites: true })`。`LOL_LIVE_CLIENT_URL` は**渡さない**（CI の 2999 は閉じている）。`LOL_VIEWER_E2E=1`、`LOL_VIEWER_USER_DATA_DIR` は既存と同じ。
- **外部ビューへの fixture の出し方**: アプリのコードは変えず、テストが main で外部ビューの session に https の処理を登録する（本番の動きは何も変わらない。抜け道を作らない）:
  ```ts
  import { withoutSummary, PICK_MUTATION_SCRIPT } from "../packages/core/src/runes/test-helpers.ts";
  const win = readFileSync(`${root}/packages/core/src/runes/fixtures/lolalytics-aatrox-build-win.html`, "utf8");
  const pages = { aatrox: win, darius: withoutSummary(win) }; // Darius: a page whose layout "changed"
  await app.evaluate(({ session }, pages) => {
    session.fromPartition("persist:external").protocol.handle("https", (req) => {
      const u = new URL(req.url);
      const m = /^\/lol\/([a-z0-9]+)\/build\/?$/.exec(u.pathname);
      const html = u.hostname === "lolalytics.com" && m ? (pages as Record<string, string>)[m[1]!] : undefined;
      if (html) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response("", { status: 404 }); // icons, ads, scripts: nothing leaves the machine
    });
  }, pages);
  ```
  ビューのパーティション名は `external-views.ts` の `persist:external`（変わったらこのテストも直す）。登録はシナリオを進める前（ビューが開く前）に行う。`Darius` の HTML は中身が Aatrox のままだが、要約の枠が無いので読み取りの前に `summary-not-found` で止まる（チャンピオンは URL から決まる）。
- **タブのクリックの再現**（ポーリングなしで表示が変わることを確かめる）:
  1. テストだけが、Aatrox のビューのページの世界に「`[data-type="pick"]` をクリックしたら `PICK_MUTATION_SCRIPT` を実行する」listener を入れる（Qwik のクリックの代わり。fixture には JS が無いため）: `app.evaluate(({ webContents }, code) => lv().executeJavaScript(\`document.querySelector('[data-type="pick"]').addEventListener('click', () => { ${code} })\`), PICK_MUTATION_SCRIPT)`（`lv()` = `webContents.getAllWebContents().find((w) => w.getURL().startsWith("https://lolalytics.com/lol/aatrox/build"))!`）。
  2. タブの位置をページから取る（`lv().executeJavaScript("JSON.stringify(document.querySelector('[data-type=\"pick\"]').getBoundingClientRect())")`）。
  3. 本物の入力としてクリックする: `lv().sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 })` → `{ type: "mouseUp", … }`。これで main の `input-event`（`mouseUp`）が出て、250ms 後に読み直される。
- **読み取りの回数**: 既存の E2E 用の診断に足した `__lolViewer.runes.stats.scans`（§7.6）を `app.evaluate` で読む（本番に新しい仕組みは足さない）。
- 行の読み方: `pane.locator(".runes-row")` の `data-ready` / `data-blocked`、ボタンの文字、`.runes-detail` の文字、⚠ / ⓘ（`.runes-status`）、吹き出し（`.runes-status` にフォーカス → `page.getByRole("tooltip")`）。
- 手順:
  1. 設定 OFF: Runes の行が無い。`page.evaluate(() => window.lolViewer.runes.apply({ viewId: "viewer-1" }))` → `error: disabled`。`stats.scans` は 0。
  2. Settings → Rune import カードのスイッチ `Show a Runes button on LoLalytics build pages` を ON。
  3. `fake.advanceTo(1000)`（ChampSelect、Aatrox）→ picked のビューア（`viewer-1`）が `https://lolalytics.com/lol/aatrox/build/?lane=top`（fixture）を開く → 行が `Loading…` を経て `data-ready="true"`、ボタン `Runes · Highest Win`、詳細 `Conqueror + Resolve · Flash + Ignite`、⚠ も ⓘ も無い。
  4. **何もしなければ読まない**: その時の `stats.scans` を控え、3 秒待っても増えていない。
  5. 押す → トースト `Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash`。`fake.acceptedWrites` が §13.2 の 1 と同じ 3 つ、`fake.rejectedWrites` が空。全画面のスクショ（`grabScreen("runes-ready")`）。
  6. もう一度押す → `Already set: …`、書き込みは増えない。
  7. タブのクリックの再現（上）→ 2 秒以内にボタンが `Runes · Most Common`、詳細 `Conqueror + Resolve · Flash + Teleport`。`stats.scans` の増えは 1 か 2（250ms 後と、変わらなかったときの 1 秒後）で、その後 3 秒待っても増えない。押す → `Applied Most Common Build: Conqueror + Resolve, Teleport + Flash`。新しく届いたのは DELETE（直前に作ったページの id）、POST（`[8010,9101,9104,8299,8444,8451,5008,5008,5013]`）、PATCH（`{spell1Id:12, spell2Id:4}`）。偽 LCU の `LoL Viewer` のページは 1 つだけ。
  8. `fake.advanceTo(5000)`（Darius をホバー。新しい picked ビューアが左に出て Darius の URL（要約の無い fixture）を開く）→ Darius のペインの行が `data-blocked="summary-not-found"`、ボタン `Runes`（`aria-disabled="true"`）、**⚠ がある**、詳細 `Rune summary not found · summary-not-found`。⚠ にフォーカス（とホバー）すると吹き出しが開き、`summary-not-found` と `Rune summary not found on this LoLalytics page` を含む。吹き出しの下端が行の上端より上にある（`boundingBox` で比べる。外部ビューに重ならない）。Copy diagnostics を押す → `app.evaluate(({ clipboard }) => clipboard.readText())` が `summary-not-found` と `/lol/darius/build/` を含み、`?lane` を含まない。Aatrox のペインの行は `data-blocked="wrong-champion"`、詳細 `Wrong champion`。**UI を通さず** `apply({ viewId: "viewer-1" })` → `error: champion-mismatch`、書き込みは増えない。全画面のスクショ（`grabScreen("runes-not-detected")`、吹き出しを開いたまま）。
  9. `fake.advanceTo(9000)`（InProgress）→ 両方の行が `data-blocked="in-game"`。Darius のペインの吹き出しは `In game` と `Rune summary not found` の 2 行（この順）。**UI を通さず** `apply({ viewId: "viewer-1" })` → `error: game-in-progress`。**`fake.acceptedWrites` の数が増えていない**、`rejectedWrites` が空（試合中に書き込みが送られない）。
  10. 1 回の読み取りの時間: main で `scanLolalytics` を 10 回呼んで測った中央値を `test.info().annotations` に残す（負荷の確認。合否には使わない）。
- `sendInputEvent` で `input-event` が出ないと分かったら（§14）、Plan B（§10.1）に切り替えるか、この手順だけ `page.mouse` で外部ビューの位置（`views.describe()` の bounds + タブの位置）をクリックする形にする。
- `e2e/playwright.electron.config.ts` の `testMatch`（`/electron(-[a-z-]+)?\.spec\.ts/`）は `electron-runes.spec.ts` を拾うので変更なし。
- 既存の `electron.spec.ts` などは `acceptWrites` を使わず、設定も OFF なので、`rejectedWrites` が空の確認はそのまま「何も書かない」を意味する（事前の検出も動かない）。

### 13.5 実装の順番と完了の定義
1. fixture（`trim-lolalytics.ts`、win の HTML と `.scan.json`）、生成データ（`pnpm champion-data`）、protocol。
2. core（scan / url / plan / apply / monitor / readiness / message、test-helpers）とその単体テスト。
3. lcu の書き込みと門、fake-lcu、統合テスト。
4. web の fixture → story（`RunesRow` の理由ごと、複数の理由、注意だけ、使える）→ 行と吹き出しの実装（Storybook の E2E とスクショの確認）。
5. desktop の配線、Electron の E2E。
6. 文言の更新（§4）、new-app-spec.md / new-app-design.md / progress.md、decisions.md の M-044 に「実装済み」と差異。

```bash
cd next
pnpm typecheck && pnpm test && pnpm storybook:build && pnpm e2e:storybook
pnpm desktop:build && xvfb-run -a pnpm e2e:electron
```
- PR にはペインの変更前後のスクショ（Storybook と E2E の全画面）を貼る。
- 🔴 の差分（`packages/lcu/src/index.ts`、`apps/desktop/src/{external-views,main,preload,runes}.ts`）を PR の本文に列挙し、人間のレビューを依頼する。

---

## 14. 未確認のこと（本物の League Client / 本物のサイトでしか確かめられない）

> M-045 で、LoLalytics の DOM に関する項目（Most Common のときの DOM、Qwik のコメント、CSP、`input-event`）は不要になった。代わりに **§17.19** の項目が未確認。LCU の項目は変わらず未確認。
- `POST /lol-perks/v1/pages` の `current: true` で、クライアントの表示（チャンピオンセレクトのルーン欄）がすぐ変わるか。
- `PUT /lol-perks/v1/pages/{id}` が使えるか（使えれば書き込みを 1 回に減らせる）。
- `ownedPageCount` にプリセットのページが含まれるか。空きの数え方（`isDeletable` のページ数）が合っているか。満杯で POST したときの応答。
- `my-selection` の PATCH の応答（204 か 200 か）と、ARAM・カスタム・ARAM Mayhem などのモードで使えないスペル（Smite、Mark）を送ったときの応答。
- チャンピオンセレクトの最後（確定の後、`GameStart` の直前）にルーンを変えたときの扱い。
- フェーズの GET と書き込みの間の数 ms の隙間（実害は無いと見ている）。
- ゲームの Live Client Data API のポート（2999）が、ロード画面・試合後・クライアントだけのときに開いているか（開いていれば書き込みを断るので、安全側に倒れる）。
- LoLalytics:
  - `Most Common Build` を押した後の DOM（コメントのキーが `summary_pick` になるか、タブの class が入れ替わるか、要約の枠が置き換わるか）。持ち主に §8.4 の手順で取ってもらい、fixture にする。合わなければ行に `tab-ambiguous` などが出るので、それで気付ける。
  - Qwik の仮想ノードのコメントが、ハイドレーションの後の本物の DOM に残っているか（残らなければタブの class だけで決まる。§8.3 の 2・3）。
  - vs ページ（`/lol/<a>/vs/<b>/build/`）の要約の枠が同じ形か（違えば行に理由が出る。書き込みはしない）。
  - 狭いペイン（300px）で要約の枠が隠れたり 2 つになったりしないか（`summary-hidden` / `tab-ambiguous` で分かる）。
  - ページの CSP が isolated world のスクリプトを止めないか（止めれば `scan-failed`）。
  - 本物のページ（広告つき）で、1 回の読み取りの時間（E2E は切り詰めた fixture なので、本物より軽い）。
  - タブをクリックしてから Qwik が描き直すまでの時間。250ms 後と 1 秒後の 2 回で足りるか（足りなければ行は前のタブのままで、押したときの読み直しで正しく入る。押したときの結果が正）。
- Electron: WebContentsView のページの中のクリックで `input-event`（`mouseUp`）が本物の Windows でも出るか、E2E の `sendInputEvent` でも出るか（型は 45.2.2 の `electron.d.ts` で確かめた。出なければ Plan B、§10.1）。
- Riot の扱い: この機能のためにアプリを Developer Portal に登録する必要があるか。

## 15. 持ち主の判断

### 15.1 決まったこと（2026-11-28）
1. 設定 `runeImport` は**既定 OFF**。
2. ルーンページは **`LoL Viewer` の 1 つだけを常に使い回す**。アプリのページが無く空きも無いときは何も上書きせず、1 つ空けてもらう（その後はそのページを使い回すと伝える）。上書きのオプションは作らない。
3. チャンピオン違いは**常に止める**（確認は出さない）。
4. この改訂の後に実装へ進む。
5. **なぜ押せないかを常に見せる**。DOM が変わって読めなくなったことも分かるようにする（事前の検出 §10.1、理由の一覧 §10.3、理由のコード、Copy diagnostics、ログ）。
6. 事前の検出に**定期的なポーリングを使わない**。出来事（読み込み、移動、ビューの中のクリック / キー、見えたとき）でだけ読み直す。
7. 問題があればボタンの横に ⚠（止める理由）/ ⓘ（注意）を出し、ホバー / フォーカスで**全部の理由**を一覧にする。ボタンの文字は短く（`Runes` / `Runes · Highest Win`）。

### 15.2 持ち主の回答（実装の途中、2026-11-28）
1. **PUT**: 承認。実機で `PUT /lol-perks/v1/pages/{id}` が使えると確かめられたら、DELETE → POST を PUT 1 回に置き換えてよい（書き込みのルートが 1 つ増えて 1 つ減る。別の変更として、decisions.md に決定を書いて行う）。未確認なので今は行わない（DELETE → POST のまま）。
2. **Riot Developer Portal への登録**: 持ち主は**登録しない**と決めた。§3.3 のポリシーの参照はそのまま残す。
3. **アイテムセット**: 範囲外。今のところ予定は無い（§2.2 の「やらないこと」にだけ残す）。

---

## 16. 決定: M-044（decisions.md に追記済み）

## M-044 ルーンとサモナースペルの自動セット（Rune import、設定 `runeImport`、2026-11-28）
- 外部ビューで開いている LoLalytics のビルドページ（開いているタブ: Highest Win Build / Most Common Build）のルーンページとサモナースペルを、ペインの Runes の行のボタンで League Client に設定する。押したときだけ行い、自動では行わない。設定 `runeImport`（Settings の Rune import、既定 OFF）（OFF なら main は読みも書きもしない）。
- 読み取りは、main がそのビューに固定の読み取りスクリプト（core の `LOLALYTICS_SCAN_SCRIPT`）を isolated world で実行し、要約の枠のアイコンの選択を JSON で受け取る。外部ビューには引き続き preload も Node も渡さない。結果は zod と構造の検査を通ったときだけ使う。タブが決まらない・形が合わないときは何も書かない。
- **押せるか・押せないならなぜかを常に見せる。** 設定 ON の間、main は見えている LoLalytics のビルドページを出来事があったときだけ読み直し（読み込みの完了、ページ内の移動、そのビューの中のクリック / キー（`input-event`）の 250ms 後と、変わらなければ 1 秒後にもう 1 回、ビューが見えたとき。**定期的なポーリングはしない**。読むだけ）、準備 OK か理由のコード（`tab-not-found`、`summary-not-found`、`validation-failed` など）を renderer に送る。行には短いボタン（`Runes` / `Runes · Highest Win`）、一番大事な理由、⚠（止める理由）/ ⓘ（注意）を出し、ホバー / フォーカスで今の理由を全部、決まった順で一覧にする（外部ビューに重ならないよう上向き）。ログには理由が変わったときだけ 1 行（コードと件数だけ）。押したときは必ず読み直す。
- **「packages/lcu に書き込み系を足さない」を改訂する**: 書き込みは `WRITE_ROUTES` の 3 つ（`POST /lol-perks/v1/pages`（名前は `LoL Viewer` 固定）、`DELETE /lol-perks/v1/pages/{id}`（名前が `LoL Viewer` で始まる消せるページだけ。lcu が GET し直して確かめる）、`PATCH /lol-champ-select/v1/session/my-selection`）だけ。汎用の `request()` は作らない。本文は zod で検査する。
- **試合中は書き込まない**: `packages/lcu` が各書き込みの直前に gameflow-phase を GET し直し、ルーンは None / Lobby / Matchmaking / ReadyCheck / ChampSelect、スペルは ChampSelect でだけ送る（それ以外・不明は拒否）。ゲームの Live Client Data API のポート（127.0.0.1:2999）が開いているときも送らない。途中でフェーズが変わったら、その後の書き込みは送らない。
- ルーンページは `LoL Viewer` の 1 つだけを常に使い回す（DELETE → POST。複数あれば id の最も小さいもの、残りは触らない）。無ければ空きに作り、空きが無ければ何も上書きせず 1 つ空けてもらう。ユーザーのページとプリセットには触れない。スペルは今 Flash を置いている側を保つ。チャンピオンセレクトで自分のチャンピオンとページが違えば常に止める。セレクトの外ではルーンだけ設定する。
- ルーンの系統とスペルの表は Data Dragon から生成して同梱する（`pnpm champion-data`、`runes.json` / `spells.json`）。
- **オン・オフは設定にする（持ち主の決定、2026-11-28）**: Feature Flag の仕組みは M-043 でやめたので、`runeImport` はゲーム内オーバーレイ（M-034）と同じ Settings の設定（`settings.runeImport`、既定オフ、Settings の **Rune import** カード）にする。説明は「ボタンを押したときだけ League Client に書き込み、試合中は書き込まない」。切り替えは再起動なしで効き、OFF の間の保証（Runes の行なし、`runes:apply` は断る、`input-event` の listener もタイマーも走査も無し）は変わらない。旧 `featureFlags.runeImport` は公開前だったので引き継がない。
- 設計: [rune-import-design.md](./rune-import-design.md)。

---

## 実装メモ（2026-11-28）

設計どおりに実装した。差異と、実装で決めたことは次のとおり。

1. **`ScanResult` の `url`**: `views.scanLolalytics` の失敗（`timeout` / `script-error`）は、そのとき見ていた URL を `url` に添えて返す（`{ error, url? }`）。monitor が「どのページが答えなかったか」を状態に出すため。`pageReadiness(viewUrl, result)` は `result.url ?? viewUrl` を使う。`no-view` は URL なし。
2. **`runeResultMessage`（page-not-ready）**: §11 は `RUNE_REASON_TEXT[pageReason].title` と書いたが、`RUNE_REASON_TEXT` に `title` は無いので `.text` + ` Nothing was changed.` にした。`{part}` の差し込みは文言に無いので不要だった。
3. **`runeResultMessage`（ルーンが unchanged でスペルが skipped）**: 「Applied … runes」ではなく `Already set: R. Summoner spells can only be set in champ select.`（info）にした（何も変えていないのに Applied と言わないため）。ルーンが written のときは §11 のとおり。
4. **`runeReadiness`**: URL の champion が知らない slug のとき、main の状態を待つ間に `loading` を重ねない（`unknown-champion` は URL から分かるため）。`diag` は状態が届いていれば付ける。
5. **ログ**: 適用の成功ログに `extras=n` は入れていない（結果の型に無いため）。理由の変化のログは `viewer-N <diag>`（diag の先頭がパス、次が理由のコード）。
6. **`planRunePage`**: `unchanged` / `create` / `replace` に `extras`（他の接頭辞一致の数）を持たせた（ログ用に使える形にしたが、今は使っていない）。
7. **fake-lcu**: `acceptedWrites` には、3 つの route への要求を、400 / 404 などで断った分も含めて記録する（`status` つき）。`onWrite` は 2xx で適用した書き込みだけに呼ぶ。
8. **Storybook**: `Harness` に `viewStatuses`（ネイティブビューの状態を story から与える）、`ViewStatusProvider` に `initial` を足した。`ViewerPane` に `initialRunesOpen` も足した（スクショで吹き出しを開くため）。story の各枠は 560px を先頭にして吹き出しを開き、300px は閉じた形で並べる（2 つの吹き出しが重なるため）。300px で開いた形は `MultipleReasonsNarrow`。
9. **E2E**: `input-event` は `sendInputEvent`（`mouseDown` → `mouseUp`）で Linux の Electron 45.2.2 でも出た（Plan B は不要）。`stats.scans` の増えは 1 か 2。1 回の読み取りの時間は `scan-median-ms` の注記に残る（切り詰めた fixture での値）。
10. **jsdom**: `packages/core` の devDependencies に `jsdom` 26.1.0 と `@types/jsdom` 21.1.7（jsdom 26 に合う版）を固定で足した。
11. 実機でしか確かめられないこと（§14）は、すべて未確認のまま。
12. **PR #180 のレビュー指摘への修正（2026-11-28）**:
    - **ポートの確認（`packages/lcu`）**: Windows では閉じた 127.0.0.1 のポートへの接続が拒否されるまで 1〜2 秒かかる（SYN の再送）ため、500 ms の打ち切りではすべての書き込みが `game-running` になる。`LIVE_CLIENT_PORT_TIMEOUT_MS = 3000` にした（`ECONNREFUSED` だけが `closed`。`open` と `unknown` は拒否のまま）。`write()` は新しい gameflow-phase の GET とポートの確認を `Promise.all` で同時に走らせ、両方通らなければ何も送らない。理由の順は変えない（invalid → phase-unknown / phase → game-running → not-app-page）。待ちが最大 3 秒 × 書き込み 3 回になるので、E2E の適用待ちを 20 秒にした（適用そのものにタイムアウトは無い）。拒否の時間は Windows の CI でも確かめる: `e2e/electron-runes.spec.ts` の先頭の 1 件が、閉じたループバックのポートで `liveClientPortState` が 3 秒未満で `closed` を返すことを確かめる（`next-windows.yml` は全 Electron spec を流すので、ワークフローは変えていない）。
    - **環境変数**: 書き込みの門の既定の接続先は固定の `https://127.0.0.1:2999`（`LOL_LIVE_CLIENT_URL` は読まない）。変えられるのは呼び出し側が渡す `liveClientUrl` だけで、`apps/desktop` は `LOL_VIEWER_E2E=1` のときだけ `LOL_LIVE_CLIENT_URL` を渡す（`e2e-env.ts`、`e2eSavePath` と同じ形）。Live Client Data のポーラーは別の処理で、従来どおり環境変数を読む。
    - **monitor**: 進行中の scan / pages 読み取りに epoch（と view の世代）を付け、古いものが新しいものの進行中フラグを消さないようにした。同じ id で作り直された view の「待っている再スキャン」は捨てない。`navigated` の後は、結果に関わらず 1 秒後に 1 回だけ読み直す（URL が変わるので「変わらなかったら」を判定できない）。DOM と URL のチャンピオンの照合は、scan の結果に DOM 側のチャンピオンの印が無いため入れていない。`loaded` / `navigated` / `shown` / `input` はスキャン対象でない view（隠れている、キャッシュ中、ウィンドウが最小化）ではタイマーを作らず、あるタイマーは消す。
    - **メッセージ**: 書き込みを送った後の timeout / 接続切れは `noAnswer`（`RuneApplyResult` と `SpellsOutcome.failed`）で、「変更されたかもしれない」と伝える（上の §11 の表）。
13. **スクリーンショット（変更前後）**: [screenshots/rune-import/](./screenshots/rune-import/)（1200px 幅に縮小）。変更前は main の同じ画面（Runes の行が無い）、変更後はこのブランチの Storybook / E2E の画像。E2E のページの中身が素の HTML なのは、LoLalytics の fixture に CSS が無いため（アプリの表示ではない）。
    - 変更前: `before-storybook-viewerpane-build.png`（ViewerPane / Build、行なし）、`before-electron-viewers.png`（Electron の 3 ペイン）
    - 変更後: `after-storybook-viewerpane-runes-ready.png`（ready）、`after-storybook-viewerpane-runes-not-detected.png`（検出できない理由 3 つ、吹き出しつき）、`after-storybook-runesrow-multiple-reasons.png`（560px と 300px）、`after-electron-runes-ready.png`、`after-electron-runes-not-detected.png`（吹き出しを開いた形）、`after-electron-runes-in-game.png`

---

## 17. 改訂（M-045、2026-11-29）: ページのデータからビルドを読む、2 つのボタン、ペインのヘッダー

この節は §8（LoLalytics の読み取り）、§10.1（事前の検出）、§10.3（理由の一覧）、§10.4（行）、§13 の該当部分を**置き換える**。書き込み（§9、`WRITE_ROUTES`、試合中の門、ページの使い回し、チャンピオン違い）、通知（§11）の考え方、ログの規則（§12）は変えない。実装者は §17.17 の文書の更新も行う。

（この節は 2026-11-29 に 3 回書き直した。1 回目の「DOM を読む・2 秒後」案、2 回目の「DOM が落ち着くのを待つ」案は採らない。§17.18。）

### 17.1 背景
1. **不具合**（持ち主の報告、本物の Windows とライブの LoLalytics）: LoLalytics が落ち着いているのに、Runes のボタンがときどき `Loading…`（`Waiting for the LoLalytics page to load.`）になって押せなかった。広告の iframe の読み込みで出る `did-start-loading` を ViewStatus の `loading` にし、それを止める理由にしていたため。`did-stop-loading` での読み直しも広告で走っていた。
2. **見つけたこと**: LoLalytics のビルドページの SSR の HTML は、`<script type="qwik/json">`（`{refs, ctx, objs, subs}`）に **Highest Win と Most Common の両方のビルド**を持っている。サイトの中の移動（Qwik City の SPA）で読む `…/build/q-data.json`（`{"_entry": "…", "_objs": [...]}`）も同じ形。だから、開いているタブを DOM から推測する必要は無い（§17.2）。
3. **持ち主の決定**: 読み込みの出来事は使わない。外部ビューでスクリプトを動かさない。**ビューが自分で受け取った応答**を読む（追加の要求を出さない）。ボタンは `Highest Win` と `Most Common` の 2 つにする。

### 17.2 データの形（2026-11-29 に保存したページで確かめた）
保存したページ（`aatrox.html`、約 710 KB、`<script type="qwik/json">` は 1 つ、本文 427,470 文字、`objs` 15,231 個）を調べた結果:
- **参照の規則**: `objs` は配列。**オブジェクトと配列の中身はすべて文字列**（27,373 個を調べて例外なし）で、それは `objs` の添字の **36 進数**（`"1ex"` → 1869）。`objs` の要素そのものは数値・真偽・null・文字列・オブジェクト・配列。
- **特別な文字列**: 先頭が制御文字（0x00〜0x1F）の文字列は Qwik の特別な値（見つかったもの: `\u0001` undefined、`\u0002` QRL（`q-xxx.js#s_…`）、`\u0003` task、`\u0005` URL、`\u0011` 派生シグナル、`\u0012` シグナル、`\u0013` コンポーネント）。**ビルドの読み取りでは、数値・配列・オブジェクトが要る場所に特別な文字列があれば「無い」とみなす**（追いかけない・評価しない）。
- **ビルドのある場所**（`objs[1881]`。添字は固定にしない）: キー `win` と `pick` を持つオブジェクトで、それぞれが
  `{ sums: { ids: [4, 14], n, wr }, runes: { page: { pri: 0, sec: 3 }, set: { pri: [...4], sec: [...2], mod: [...3] }, wr, n }, skillorder, skillpriority, items }`。
  - win: `sums.ids [4,14]`、`runes.set.pri [8010,9111,9104,8299]`、`sec [8451,8444]`、`mod [5008,5008,5013]`（DOM と同じ）。
  - pick: `sums.ids [4,14]`、`pri [8010,9111,9105,8299]`、`sec [8453,8473]`、`mod [5008,5008,5001]`。
  - `runes.page.pri / sec` は系統の**順番**で ID ではない。使わない。系統は今と同じく perk の ID から `runes.json`（`perkSlot`）で決める。
  - `sec` の並びは**スロットの順とは限らない**（win は `[8451 (slot 3), 8444 (slot 2)]`）。LCU に送る前にスロットの順に並べる（今の DOM の読み取りの結果と同じ `[8444, 8451]` になる）。
  - キー `win` / `pick` を持つオブジェクトはほかにも 2 つある（`{win: "Highest Win Build", pick: "Most Common Build"}` などの文言）。形で見分ける。
- **ビルドの親**: キー `summary` でビルドを指すオブジェクト（`objs[11743]`）は `header`、`summary`、`graph`、`nav`、`response` などを持ち、`header` = `{ patch: "16.23", defaultLane: "top", cid: 266, lane: "top", queue: 420, … }`、`response` = `{ valid: true, … }`。**`header.cid` を URL のチャンピオンと、`header.lane` を URL の `lane` と照らし合わせられる**。
- ページの文脈のオブジェクト（キー `path`、`cid`、`champion`、`lane`、`vs`、`tier`、`patch` …）もあるが、`lane` が `all` など URL の既定に依るので照合には使わない（`header` を使う）。
- q-data.json（持ち主の調査: `https://lolalytics.com/lol/darius/build/q-data.json`、`application/json`、約 209 KB）は `{_entry, _objs}` で、同じ 36 進の参照。`win` / `pick` のオブジェクトがある。`header` があるかは**未確認**（§17.19）。

### 17.3 結論
- **主な読み取り = ビューの通信を覗く**: Rune import が ON の間だけ、LoLalytics のビューに `webContents.debugger` を付け、CDP の **Fetch ドメインだけ**を、決まった狭いパターン・応答の段階で有効にする。ビューが受け取った**ビルドページの HTML**と **q-data.json** の本文を読み（`Fetch.getResponseBody`）、**応答は変えずにそのまま流す**（`Fetch.continueRequest`）。要求は増えない。本文は core の純粋な関数が解析する（§17.5）。
- **予備 = main が 1 回取りに行く**: 今の URL のデータが覗けていないとき（設定を ON にしたときにすでに開いていたページ、debugger が付けられない / 外れた、キャッシュから戻ったページなど）だけ、main がそのビューの session で今の URL の HTML を 1 回 `session.fetch` する。理由のコードをログに書く（§17.7）。
- **きっかけ = URL の変化だけ**: main frame の文書の移動（`did-navigate`）と、main frame のページ内の移動で正規化した URL が変わったとき（`did-navigate-in-page`）。クリック、`input-event`、読み込みの出来事、DOM の読み取り、待ち時間は**すべて使わない**。ポーリングもしない。
- **外部ビューではスクリプトを一切実行しない**（`LOLALYTICS_SCAN_SCRIPT` と `executeJavaScriptInIsolatedWorld` は消す）。preload・Node も今と同じく渡さない。
- **ボタンは 2 つ**: `Highest Win` と `Most Common`。押した方のビルドを適用する。片方だけ壊れていれば、その方だけ押せず、自分の理由を出す。共通の止める理由（試合中、チャンピオン違い、ページが満杯など）は両方を止める。読めないときは `Reload`（ページを読み込み直す）を出す。読んでいる間は `Reading the page…`。同じ正規化 URL の間は最後の結果を出し続ける。
- 同じ PR で、ペインのヘッダーを 4 段から**ふつうの幅で 2 段**に作り直し、相手の選択の横に**敵のピックのアイコン**を出す（§17.13。実装済み）。

### 17.4 URL の正規化（`packages/core/src/runes/url.ts`）
```ts
/** The cache key of a LoLalytics build page: null unless parseLolalyticsBuildUrl accepts it. */
export function normalizeLolalyticsUrl(url: string): string | null;
/** "https://lolalytics.com/lol/darius/build/q-data.json?lane=top" -> the page URL "https://lolalytics.com/lol/darius/build/?lane=top" (null otherwise). */
export function pageUrlOfQData(url: string): string | null;
```
- `https:` だけ。ホストは `lolalytics.com`（`www.` は外す）。パスは `parseLolalyticsBuildUrl` が受け付けるもの（`/lol/<slug>/build/`、`/lol/<a>/vs/<b>/build/`）で、末尾の `/` をそろえる。
- クエリは**全部残し**（データがクエリで変わるため。安全側）、キーの順に並べる。`#` 以降、`utm_*`、Qwik の内部の `qaction` / `qfunc` / `qdata` は外す。
- 例: `https://www.lolalytics.com/lol/Aatrox/build?tier=diamond&lane=top#x` → `https://lolalytics.com/lol/aatrox/build/?lane=top&tier=diamond`。

### 17.5 解析（`packages/core/src/runes/lolalytics-state.ts`、新規、🟢、純粋）
```ts
export const LOLALYTICS_LIMITS = { htmlChars: 4_000_000, jsonChars: 3_000_000, objs: 100_000, members: 1_000_000, depth: 8 } as const;
/** The text of the first <script type="qwik/json"> (attributes in any order), or null. indexOf only: no regex over the page. */
export function extractQwikJson(html: string): string | null;
export type BuildRead = { ok: true; build: PageBuild } | { ok: false; reason: "build-not-found" | "validation-failed"; part?: RunePart };
export type StateRead =
  | { ok: true; championId: number; lane: string | null; patch: string | null; win: BuildRead; pick: BuildRead; checked: "header" | "single"; stats: { objs: number } }
  | { ok: false; reason: "state-not-found"; detail: "no-script" | "too-large" | "bad-json" | "bad-shape" | "no-builds" | "ambiguous" }
  | { ok: false; reason: "url-mismatch"; detail: "champion" | "lane" };
/** One parser for both containers: an HTML page (qwik/json `objs`) or a q-data.json body (`_objs`). */
export function readLolalyticsState(text: string, kind: "document" | "q-data", pageUrl: string): StateRead;
```
手順:
1. 大きさ: `kind === "document"` は `htmlChars` を超えたら `too-large`。`extractQwikJson`: `type="qwik/json"` を `indexOf` で探し、その前の `<script` とその後の `>` を確かめ、次の `</script>` までを取る（無ければ `no-script`）。中身が `jsonChars` を超えたら `too-large`。q-data は本文そのもの（`jsonChars` まで）。
2. `JSON.parse`（失敗 → `bad-json`）。最上位がオブジェクトで、`objs`（document）か `_objs`（q-data）が配列で、長さが `objs` 以内（違えば `bad-shape`）。
3. **参照の解決** `deref(v)`: 文字列で、`/^[0-9a-z]{1,6}$/` に合い、36 進の値が `objs` の範囲内 → `objs[i]`。それ以外（特別な文字列、範囲外、数値など）→ `undefined`。**再帰で全体を作り直さない**。必要な場所だけ、深さ `depth` までたどる（循環しても深さで止まる）。
4. **ビルドの候補**: `objs` を 1 回だけ走査し（メンバーの数が `members` を超えたら `too-large`）、キー `win` と `pick` を両方持つオブジェクトのうち、`isBuild(deref(o.win)) || isBuild(deref(o.pick))` のもの。`isBuild(b)` = `b` がオブジェクトで、`deref(b.sums)` に `ids`、`deref(deref(b.runes).set)` に `pri`・`sec`・`mod` のキーがある。
5. **親と照合**: 同じ走査で、キー `summary` が候補を指すオブジェクト `P` を探し、`deref(P.header)` の `cid`（正の整数）と `lane`（文字列）を取る。
   - URL のチャンピオン（`parseLolalyticsBuildUrl(pageUrl).championId`）と `cid` が合う候補が 1 つ以上 → その最初のもの（`checked: "header"`）。同じ cid の候補で中身が違うものが 2 つ以上 → `ambiguous`。URL に `lane` があり、`header.lane` が違う → `url-mismatch / lane`。
   - `header` を持つ候補があるが、どれも cid が合わない → `url-mismatch / champion`。
   - `header` を持つ候補が 1 つも無い（q-data で header が無い場合など）→ 候補がちょうど 1 つなら使う（`checked: "single"`）、2 つ以上なら `ambiguous`、0 なら `no-builds`。
6. **ビルドごとに独立に**（win / pick）: `deref` で `sums.ids`（2 個）、`runes.set.pri`（4 個）、`sec`（2 個）、`mod`（3 個）を取り、どれも整数の配列でなければ `build-not-found`。数値は `deref` した値（数値の要素）だけ。続けて `validateBuild`（下）。
7. `validateBuild({ pri, sec, mod, spells }): { ok: true; build: PageBuild } | { ok: false; reason: "validation-failed"; part: RunePart }`（今の `readLolalyticsBuild` の後半の検査を移す）:
   - primary: `perkSlot(pri[0])` が系統 S のスロット 0（キーストーン）、`pri[1..3]` が同じ系統 S のスロット 1・2・3 を 1 つずつ（スロットの順に並べ直す）。
   - secondary: 2 つとも同じ系統 T（T ≠ S）、スロットは 1〜3 で違うもの。**スロットの順に並べる**。
   - shards: `isStatShardId` が 3 つ（順はそのまま）。spells: 2 つ、違う、`isSpellId`。
   - `PageBuild = { build: "win" | "pick"; primaryStyleId; subStyleId; perkIds: number[9]; spellIds: [number, number] }`（今と同じ型）。
- 速さの目安: 427 KB の JSON の `JSON.parse` と 1 回の走査は数 ms〜10 ms。解析は `Fetch.continueRequest` の**後**に行うので、ページを止めない。
- 結果は renderer に送る形（§17.8 の `RunesPageStatus`）に `pageStatusOf(read, url, source)` で変え、`diag`（件数とコードだけ、600 文字以内）を付ける: `"/lol/aatrox/build/ source=page objs=15231 candidates=1 checked=header win=ok pick=validation-failed/secondary"`。

### 17.6 覗き見（`apps/desktop/src/lolalytics-intercept.ts`、新規、🔴）
**実験で確かめたこと**（2026-11-29、Electron 45.2.2、Linux、xvfb、使い捨ての app と自分で立てた https サーバー。scratchpad。リポジトリには入れていない）:
- `debugger.attach("1.3")` → `Fetch.enable({ patterns })` で、パターンに合う応答の段階の要求で `Fetch.requestPaused` が来る。本文は `Fetch.getResponseBody` で、**HTML でも `base64Encoded: true`** で返った。`Fetch.continueRequest({ requestId })`（ほかの値は付けない）で、ページは**元の本文をそのまま**受け取った（ページの JS が読んだ q-data の長さ・題が元どおり）。`Fetch.continueResponse` は応答を書き換えるための（実験的な）命令なので使わない。
- **ディスクキャッシュから返った応答**（2 回目の `fetch`、同じ URL をもう一度 `loadURL`）、**Back**、**reload** でも止まった。
- ページの JS の `fetch()` は `resourceType: "XHR"` で来た（`Fetch` ではない）→ q-data のパターンには `resourceType` を付けない。
- パターン `https://lolalytics.com/lol/*`・`resourceType: "Document"` では、**同じホストの `/lol/` の下の子 frame の文書（iframe）も止まった**（`frameId` が違う）。main frame の `frameId` は `Target.getTargetInfo().targetInfo.targetId` と同じだった → 文書は `frameId === targetId` のときだけ読む。パスも `/build/` に絞る。
- 別ホストの広告の iframe（`ads.example`）は止まらなかった。
- DevTools を開いても debugger は外れず、止まり続けた。2 回目の `attach` は `Debugger is already attached to the target` を投げた。ビューを閉じると `detach`（`target closed`）。
- **`protocol.handle("https")` で返した応答は、CDP の Fetch では一度も止まらなかった**（今の E2E の fixture の出し方では試せない → §17.16）。
- （実験の最初の 2 回で、プロキシの都合で本物の lolalytics.com のページを数回読んでしまった。そのとき service worker（`/service-worker.js`、Qwik の先読み用）が登録されたが、その後の文書の読み込みもすべて止まった。）

**パターン**（この 4 つだけ。`?` は CDP のパターンでは 1 文字の wildcard なので使わない）:
```ts
const PATTERNS = [
  { urlPattern: "https://lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
  { urlPattern: "https://www.lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
  { urlPattern: "https://lolalytics.com/lol/*/build/q-data.json*", requestStage: "Response" },
  { urlPattern: "https://www.lolalytics.com/lol/*/build/q-data.json*", requestStage: "Response" },
];
```
**送ってよい命令**（これ以外は送れない関数にする）: `Target.getTargetInfo`、`Fetch.enable`、`Fetch.disable`、`Fetch.getResponseBody`、`Fetch.continueRequest`（`requestId` だけ）。Network・Runtime・DOM・Page などのドメインは有効にしない。スクリプトは実行しない。

**止まった要求の扱い**（core の純粋な関数で決める。単体テストする）:
```ts
// packages/core/src/runes/intercept.ts
export type PausedInfo = { url: string; resourceType: string; frameId: string; status?: number; headers?: { name: string; value: string }[]; errorReason?: string };
export type PausedAction =
  | { action: "continue" }                                                         // not ours: continue at once, read nothing
  | { action: "status"; kind: "document"; pageUrl: string; http: number }          // our main-frame document, not 200: record fetch-failed/http-N, read nothing
  | { action: "read"; kind: "document" | "q-data"; pageUrl: string; maxChars: number };
export function classifyPaused(p: PausedInfo, mainFrameId: string): PausedAction;
```
- `errorReason` がある、または 3xx → `continue`。
- 文書: `resourceType === "Document"`、`frameId === mainFrameId`、`normalizeLolalyticsUrl(url)` が null でない。200 で `content-type` が `text/html` → `read`（`maxChars = htmlChars`）。200 以外 → `status`。それ以外 → `continue`。
- q-data: `pageUrlOfQData(url)` が null でない、200、`content-type` が `application/json` → `read`（`jsonChars`）。それ以外 → `continue`。
- `content-length` があり、上限を超える → `continue`（読まない。行は §17.7 の予備で直る）。

**流れ**（`requestPaused` 1 つにつき）:
```ts
const a = classifyPaused(info, mainFrameId);
if (a.action !== "read") { void cont(); if (a.action === "status") onStatus(viewId, a.pageUrl, a.http); return; }
const body: Promise<string | null> = (async () => {
  try {
    const r = await withTimeout(send("Fetch.getResponseBody", { requestId }), 5000);  // never hold the page longer than 5 s
    if (r.body.length > Math.ceil(a.maxChars * 4 / 3) + 4) return null;            // check the base64 size before decoding
    const text = r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body;
    return text.length <= a.maxChars ? text : null;
  } catch { return null; }
  finally { await cont(); }                                                         // always continue, unchanged
})();
onBody(viewId, a.kind, a.pageUrl, body);   // the monitor registers it as "in flight" now, parses after the page went on
```
`cont = () => send("Fetch.continueRequest", { requestId }).catch(() => {})`。

**付け外し**（`LolalyticsInterceptor`。`ExternalViewManager` が持つ）:
```ts
export class LolalyticsInterceptor {
  constructor(onBody: OnBody, onStatus: OnStatus, onLost: (viewId: string, reason: string) => void, log: Log);
  /** Attach + Fetch.enable (once per view; resolves within 1 s or gives up). false: not available (logged once). */
  ensure(viewId: string, wc: Electron.WebContents): Promise<boolean>;
  release(viewId: string, wc: Electron.WebContents): void;   // Fetch.disable + detach (if we attached)
  active(viewId: string): boolean;
  readonly stats: { paused: number; read: number; continued: number };
}
```
- 付ける: 設定 ON のとき、LoLalytics のホストのビュー。(a) `#attach` で URL のホストが lolalytics なら、`await ensure()`（最大 1 秒）してから `loadURL`（最初の文書を覗けるように）。(b) main frame の文書の移動の開始（`did-start-navigation`、`isMainFrame && !isSameDocument`）の行き先が lolalytics。(c) 設定を ON にしたとき、今 lolalytics を表示しているビュー全部。
- 外す: 設定 OFF（全ビュー）、`did-navigate` の行き先が lolalytics 以外、ビューの破棄（`wc.close()` の前）。
- `attach` が失敗した（ほかの何かがすでに付けている）→ `active = false`、ログ `runes intercept viewer-3 unavailable`（1 回）。予備（§17.7）で動く。
- `debugger.on("detach")`（DevTools 以外の理由、クラッシュなど）→ `active = false`、`onLost(viewId, reason)`。次の main frame の文書の移動の開始でもう一度 `ensure` する（ページ内の移動では付け直さない）。
- 止めるのは**応答の段階**だけで、`getResponseBody` は最大 5 秒で諦めて必ず続ける。解析は続けた後。

### 17.7 monitor（`packages/core/src/runes/monitor.ts`、書き直し、🟢）
```ts
export const RUNES_CACHE_SIZE = 16;
export const RUNES_CACHE_TTL_MS = 10 * 60_000;
export const RUNES_FETCH_MIN_INTERVAL_MS = 10_000;  // per key, except Reload
export const RUNES_PAGES_FOCUS_MIN_MS = 5000;        // unchanged
export type RunesViewEvent = "navigated" | "in-page" | "shown" | "hidden" | "destroyed";
export type FetchPageResult = { status: number; text: string } | { error: "timeout" | "too-large" | "network" | "not-html" };
export type RunesMonitorDeps = {
  isTarget(viewId: string): boolean;          // window visible && view shown && LoLalytics build URL
  targets(): string[];                        // window visible ? views.scanTargets() : [] (setEnabled(true), windowShown)
  url(viewId: string): string | null;         // wc.getURL()
  intercepting(viewId: string): boolean;      // interceptor.active(viewId)
  fetchPage(url: string): Promise<FetchPageResult>;
  reloadView(viewId: string): void;           // wc.reload(): the page loads again and the interceptor reads it
  get(path: string): Promise<ProbeResponse>; buildPath(id: ProbeRouteId): string;
  push(s: RunesStatus): void; log(level: "info" | "warn", msg: string): void; now(): number;
};
export type CurrentBuilds = { url: string; championId: number; source: "page" | "fetch"; win: BuildRead; pick: BuildRead };
export type RunesMonitor = {
  readonly status: RunesStatus;
  readonly stats: { intercepted: number; fetches: number; pageReads: number };
  setEnabled(on: boolean): void;
  viewEvent(viewId: string, kind: RunesViewEvent): void;
  /** A body the view itself received (interceptor). Registered as in flight at once; parsed when it resolves. */
  intercepted(viewId: string, kind: "document" | "q-data", pageUrl: string, body: Promise<string | null>): void;
  /** The view's own main-frame document came back with a non-200 status. */
  documentStatus(viewId: string, pageUrl: string, http: number): void;
  interceptionLost(viewId: string): void;
  /** The Reload button. */
  reload(viewId: string): Promise<void>;
  /** For runes:apply: the builds for the view's current URL (fetches once when there are none). */
  current(viewId: string): Promise<CurrentBuilds | { error: RunePageReason; detail?: string } | null>;
  windowShown(): void; windowFocused(): void; lcuChanged(): void;
  afterApply(viewId: string): void;           // pages state only (no page read)
  dispose(): void;
};
```
**キャッシュ**: 正規化 URL → `{ at, source: "page" | "fetch", read: StateRead | FetchFailure }`。LRU で最大 16。`at` から 10 分を過ぎたものは表示には使わない（その URL を表示し直すとき予備で取る）。in-flight: 正規化 URL → Promise（覗いた本文の解析、または予備の取得）。

**view ごと**: `key`（今表示している正規化 URL）、`dirty`。

| 出来事 | すること |
|---|---|
| `intercepted(view, kind, pageUrl, body)` | `key = normalize(pageUrl)`。in-flight に登録 → 本文が来たら `readLolalyticsState`、`stats.intercepted++`、キャッシュに入れる（`source: "page"`）→ **今その `key` を表示しているビュー全部**に送る。本文が null（大きすぎる・取れなかった）なら何も入れない（そのビューの `navigated` が予備を使う）。q-data の先読み（ホバーで読んだもの）もこれでキャッシュに入り、後で URL が変わったときに使われる |
| `documentStatus(view, pageUrl, http)` | キャッシュに `fetch-failed / http-N` を入れ、そのビューに送る（予備の取得はしない） |
| `navigated`（main frame の文書の移動。同じ URL の reload も） | `evaluate(view, force = true)` |
| `in-page`（main frame のページ内の移動） | 正規化 URL が `key` と違うときだけ `evaluate(view)` |
| `evaluate(view)`（内部） | `key = normalize(url(view))`。null → そのビューを `views` から消して送る（ビルドページでない）。`views[view].key = key`。キャッシュに 10 分以内のものがある → 送る。in-flight がある → それを待って送る。どちらも無い: 見えていなければ `dirty`（何もしない）。見えていれば**予備の取得**（下）。`navigated` で `intercepting(view)` が true なのにデータが無いとき、理由は `no-intercept` |
| `shown` / `windowShown` | `dirty` か、`views` に状態が無いビューだけ `evaluate` |
| `hidden` | 何もしない（予備の取得もしない。覗き見は続く） |
| `destroyed` | `views` から消して送る |
| `interceptionLost(view)` | 印を付けるだけ。次の `navigated` / `in-page` で、データが無ければ予備を使う（理由 `no-debugger`） |
| `reload(view)` | `intercepting(view)` → キャッシュの `key` の分を消し、そのビューの状態を消して送り（`Reading the page…`）、`reloadView(view)`（ページを読み込み直す。覗き見が新しい文書を読み、続く `navigated` で表示する。**追加の要求は無い**）。覗き見できない → 予備の取得（間隔の制限なし、理由 `reload`）。resolve はどちらも「始めた」時点 |
| `setEnabled(true)` | 空の状態を送り、ページの状態を読み、見えている LoLalytics のビュー全部を `evaluate`（そのページはすでに読み込み済みで覗けていないので、ビューごとに予備の取得が 1 回。理由 `attached-late`）。見えていないビューは `shown` のとき |
| `setEnabled(false)` / `dispose` | 状態と in-flight の印を全部捨てる（キャッシュも捨てる）。OFF は空の状態を送る |
| `lcuChanged` / `windowFocused` / `afterApply` | ページの状態（今と同じ） |

**予備の取得** `fallback(key, reason)`: 同じ `key` の in-flight があれば待つ。前回の予備の取得から 10 秒以内（Reload を除く）なら、キャッシュの結果（無ければ `fetch-failed / network`）を使う。それ以外 → `stats.fetches++`、ログ `runes fallback viewer-3 reason=<attached-late|no-intercept|no-debugger|reload|stale|apply>`（パスとクエリは書かない）、`fetchPage(key)` → 200 なら `readLolalyticsState(text, "document", key)`、それ以外は `fetch-failed / http-N` か `/timeout` など。キャッシュに `source: "fetch"` で入れて送る。

**どのくらい予備を使うか**（ふつうは少ない）: (1) 設定を ON にした瞬間に開いていた LoLalytics のビューごとに 1 回。(2) debugger が付けられない / 外れた間の URL の変化ごとに 1 回。(3) ビューの文書が要求を出さずに表示されたとき（Back の bfcache などで、覗き見に応答が来なかった。実験では Back でも止まったので稀のはず）。(4) Qwik がページ内の移動で URL を先に変えて q-data を後で読む場合（§17.19。順番は未確認）。(5) 10 分より古いデータの URL を表示し直したとき。ログの `reason=` で数えられる。

**apply 用の `current(view)`**: `key = normalize(url(view))`。キャッシュにあり、`source === "page"` なら**古さに関わらず**それを返す（**ページが表示しているものそのもの**。本物のサイトがその後に更新されていても、ユーザーが見ているのはこれ）。`source === "fetch"` で 10 分以内ならそれ。in-flight なら待つ。どれも無ければ予備の取得（理由 `apply`）をしてから返す。

**守ること**（単体テストで確かめる）: monitor にタイマーは無い。ポーリングしない。見えていないビューのために取りに行かない。正規化 URL ごとに in-flight は最大 1 つ。設定 OFF の間は何も読まない・取りに行かない。

### 17.8 renderer に送る状態（`packages/protocol`、🟡）
```ts
export const RUNE_PAGE_REASONS = ["unknown-champion", "fetch-failed", "state-not-found", "url-mismatch"] as const;
export const RUNE_BUILD_REASONS = ["build-not-found", "validation-failed"] as const;
export const RUNE_READ_DETAILS = ["http-400", /* … any "http-NNN" … */ "timeout", "too-large", "network", "not-html",
  "no-script", "bad-json", "bad-shape", "no-builds", "ambiguous", "champion", "lane"] as const; // http-NNN: z.string().regex(/^http-[1-5]\d\d$/)
const RuneBuildStatusSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), keystoneId: PerkIdSchema, primaryStyleId: StyleIdSchema, subStyleId: StyleIdSchema, spellIds: z.tuple([SpellIdSchema, SpellIdSchema]) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(RUNE_BUILD_REASONS), part: z.enum(RUNE_PARTS).optional() }),
]);
export const RunesPageStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("read"), url: ScanUrlSchema, championId: z.number().int().positive(), source: z.enum(["page", "fetch"]),
    win: RuneBuildStatusSchema, pick: RuneBuildStatusSchema, diag: z.string().max(600) }),
  z.strictObject({ state: z.literal("unavailable"), url: ScanUrlSchema, reason: z.enum(RUNE_PAGE_REASONS),
    detail: RuneReadDetailSchema.optional(), diag: z.string().max(600) }),
]);
export const RuneApplyRequestSchema = z.strictObject({ viewId: ViewIdSchema, build: z.enum(["win", "pick"]) });
export const RuneReloadRequestSchema = z.strictObject({ viewId: ViewIdSchema });
// RunesApi: + reload(req: RuneReloadRequest): Promise<void>
// RuneApplyResult (page-not-ready): pageReason: RunePageReason | RuneBuildReason; part?; detail?
```
`RunesStatus`（`enabled`、`pages`、`views`）の形は今と同じ。`url` は正規化した URL（renderer も `normalizeLolalyticsUrl` で ViewStatus の URL を正規化して比べる）。

### 17.9 readiness と Runes の行（`readiness.ts`、`RunesRow.tsx`、🟢）
**理由の一覧**（§10.3 を置き換える。並び順も表の順）:

| # | code | 範囲 | label | text | codeText |
|---|---|---|---|---|---|
| 1 | `not-connected` | 共通 | `No League Client` | （今と同じ） | — |
| 2 | `in-game` | 共通 | `In game` | （今と同じ） | — |
| 3 | `phase-not-allowed` | 共通 | `Not available now` | （今と同じ） | — |
| 4 | `not-build-page` | 共通 | `Not a build page` | （今と同じ） | — |
| 5 | `page-failed` | 共通 | `Page didn't load` | `The LoLalytics page didn't load. Press Reload to try again.` | — |
| 6 | `unknown-champion` | 共通 | `Unknown champion` | （今と同じ） | `unknown-champion` |
| 7 | `fetch-failed` | 共通 | `Page data not loaded` | `Couldn't load this LoLalytics page's data ({why}). Press Reload to try again.`（why: `HTTP 503` / `no answer` / `too large` / `not a web page`） | `fetch-failed/{detail}` |
| 8 | `state-not-found` | 共通 | `Build data not found` | `Couldn't find the build data in this LoLalytics page (the site may have changed). Update LoL Viewer.` | `state-not-found/{detail}` |
| 9 | `url-mismatch` | 共通 | `Data for another page` | `The page's data is for a different {champion\|lane} than its address. Press Reload.` | `url-mismatch/{detail}` |
| 10 | `build-not-found` | ビルド | `{Build}: not found` | `The {Build} build is not in this page's data (the site may have changed).` | `build-not-found/{win\|pick}` |
| 11 | `validation-failed` | ビルド | `{Build}: invalid rune page` | `The {Build} runes on this page don't make a valid rune page (the site or the rune data may have changed).` | `validation-failed/{win\|pick}/{part}` |
| 12 | `wrong-champion` | 共通 | `Wrong champion` | （今と同じ） | — |
| 13 | `pages-full` | 共通 | `Rune pages full` | （今と同じ） | — |
| 14 | `spells-skipped` | 注意 | `Spells skipped` | （今と同じ） | — |

`{Build}` は `Highest Win` / `Most Common`。消すもの: `loading`、`scan-failed`、`tab-not-found`、`tab-ambiguous`、`summary-not-found`、`summary-hidden`、`runes-incomplete`、`spells-incomplete`。

```ts
export type RuneReadinessInput = {
  connection: ConnectionStatus; phase: string; myChampionId: number | null;
  view: { url: string; failed: boolean } | null;    // ViewStatus: failed = status === "error" ("loading" is not an input)
  fallbackUrl: string | null; runes: RunesStatus | null; viewId: string;
  applying: "win" | "pick" | null; reloading: boolean;
};
export type RuneButton = {
  build: "win" | "pick"; label: "Highest Win" | "Most Common"; ariaLabel: string;
  disabled: boolean; ready: RuneBuildSummary | null;  // keystone, sub style, spells
  /** For title and the detail text on hover: "Conqueror + Resolve · Flash + Ignite", or this build's first reason label. */
  line: string;
};
export type RuneReadiness = {
  reasons: RuneReasonItem[];          // shared blocks, then build blocks (each with build), then notes
  buttons: [RuneButton, RuneButton];  // always win, pick
  mode: "ready" | "partial" | "reading" | "reload" | "blocked";
  showReload: boolean; reloadDisabled: boolean;
  icon: "warn" | "info" | null; detail: string; summary: string; diag: string | null;
};
```
集め方: 1〜4・12・13 は今と同じ。URL がビルドページで championId があるとき —
`view?.failed` → `page-failed`（状態は見ない）。そうでなく `runes.views[viewId]` が無い、またはその `url` が今の正規化 URL と違う → **reading**。`unavailable` → その理由（共通）。`read` → `win` / `pick` をそれぞれ見て、`ok: false` ならそのビルドの理由。

ボタンと表示:
- 共通の止める理由がある → 両方 `disabled`。`detail` は先頭の止める理由（今の形、`+N`）。
- reading → 両方 `disabled`、`detail = "Reading the page…"`、`icon: null`。
- それ以外 → 各ボタンは自分のビルドが ok なら押せる。片方だけ ok → `mode: "partial"`、⚠、`detail` は押せない方の理由の label（例 `Most Common: invalid rune page`）。両方 ok → `mode: "ready"`、`detail` はホバー / フォーカスしているボタンの `line`（どちらでもなければ Highest Win の `line`）。
- `showReload`: `page-failed`・`fetch-failed`・`state-not-found`・`url-mismatch` のどれかがある、または両方のビルドが ok でない。Reload は試合中・未接続でも押せる（ページを読み込み直すだけ）。`reloading` の間は押せず、文字は `Reloading…`。
- `applying` の間: 押したボタンの文字が `Applying…`、両方 `disabled`、Reload も押せない。
- `aria-label`: `Apply runes: Highest Win` / `Apply runes: Most Common`（押せなくても同じ名前。`aria-disabled`）、適用中は `Applying runes`。Reload は `Reload the LoLalytics page`。
- 吹き出し（今の上向きの吹き出し）: 理由があれば理由を、無ければ**両方のビルドの要約**を 2 行で出す（`Highest Win — Conqueror + Resolve · Flash + Ignite`）。各ボタンの `title` は自分の `line`。
- 行の属性: `data-mode`、`data-blocked`（先頭の止める理由の code）、各ボタンに `data-build="win|pick"` と `data-ready`。

```
┌ .runes-row (data-mode="ready") ───────────────────────────────────────────────┐
│ [◆ Highest Win] [◆ Most Common]  Conqueror + Resolve · Flash + Ignite         │
├ .runes-row (data-mode="partial") ─────────────────────────────────────────────┤
│ [◆ Highest Win] [◇ Most Common] ⚠ Most Common: invalid rune page              │
├ .runes-row (data-mode="reload", data-blocked="state-not-found") ──────────────┤
│ [◇ Highest Win] [◇ Most Common] [⟳ Reload] ⚠ Build data not found · state-… │
└───────────────────────────────────────────────────────────────────────────────┘
```
ボタンの見た目: 今の `.runes-btn`（押せる: アクセントの色、押せない: `--text-3`）を 2 つ。高さ 1.7rem、間 0.25rem。Reload は `.icon-btn.text`（`IconRefresh` + `Reload`）。

### 17.10 適用（`apply.ts`、`runes.ts`）
- `applyLolalyticsBuild(deps, req: { viewId, build })`: `deps.scan` を `deps.builds(): ReturnType<RunesMonitor["current"]>` に替える。返ったもののうち `req.build` のビルドを取り、**もう一度 `validateBuild` を通してから**（念のため）、今と同じ流れ（フェーズの確認 → チャンピオン違い → ページの計画 → 書き込み）。ビルドが無い・壊れている・共通の理由 → `page-not-ready`（`pageReason` と `part` / `detail`）で何も書かない。
- 使うデータは §17.7 の `current`: そのビューが表示しているページから覗いたもの（古さに関わらず。**画面に出ているもの = 書くもの**）。無ければ 1 回取りに行ってから。
- 書き込みの安全の規則は全部そのまま（各書き込みの直前のフェーズの GET とポートの確認、`WRITE_ROUTES` の 3 つ、試合中は書かない、チャンピオン違いは止める、設定 OFF なら何もしない）。
- `RuneResultMessage` の `Applied {Tab}` は `Applied Highest Win Build` / `Applied Most Common Build` のまま。

### 17.11 IPC・preload・desktop の配線（🔴）
- `runes:apply`（`{ viewId, build }`）、`runes:reload`（`{ viewId }`、本体ウィンドウからだけ、zod、設定 OFF なら何もしない）。`runes:set-enabled` で `views.setRuneImport(on, listener)`（覗き見の付け外しと出来事の listener を一度に）。
- `external-views.ts`: 一時的に残っている `did-stop-loading` の listener（monitor の `loaded`）を消す（`did-start-loading` はすでに使っていない）。`input-event` の listener、`scanLolalytics`、`SCAN_WORLD_ID` を消す（`isScanTarget` / `scanTargets` は monitor の `isTarget` / `targets` のために残す）。出来事は `navigated`（`did-navigate`）、`in-page`（main frame の `did-navigate-in-page`）、`shown` / `hidden` / `destroyed`。`fetchPage(url)`: `normalizeLolalyticsUrl(url)` が null なら `network` で断る。そのビューの session（`persist:external`）の `session.fetch(url, { headers: { accept: "text/html" }, signal })`、10 秒で打ち切り、`content-type` が `text/html` でなければ `not-html`、本文はストリームで読み 4,000,000 文字を超えたら中止して `too-large`。リダイレクトの後の URL も正規化して同じでなければ `fetch-failed / network`。`reloadView(viewId)` = `wc.reload()`。
- `preload.ts`: `apply(req)`、`reload(req)`。mock（`apps/web/src/bridge/mock.ts`）: `reload: () => new Promise((r) => setTimeout(r, 400))`。
- E2E 用の診断（`__lolViewer.runes`、`LOL_VIEWER_E2E=1` のときだけ）: `stats`（monitor の `intercepted` / `fetches` / `pageReads`）と、覗き見の `stats`（`paused` / `read` / `continued`）、`intercepting(viewId)`。

### 17.12 ViewStatus（読み込みの状態）の扱い
**実装済み**（0ad1844）。この改訂で残っている作業は、monitor の `loaded` のために一時的に残した `did-stop-loading` の listener（`external-views.ts`）を消すことだけ（§17.11）。

- renderer で `ViewStatus.status` を読むのは Runes の行だけ（2026-11-29 に確認）。これからは `error` だけを読む。
- `external-views.ts` の作り方を main frame だけにする（広告で変わらない）:
  - `loading`: attach（URL が変わった / `force`）と、main frame の文書の移動の開始（`did-start-navigation` で `isMainFrame && !isSameDocument`）から、その `did-navigate` か main frame の `did-fail-load` まで。
  - `error`: main frame の `did-fail-load`（code ≠ -3）から、次の main frame の文書の移動の開始まで（今と同じ）。
  - それ以外は `ready`。`did-start-loading` / `did-stop-loading` は使わない。`page-title-updated` と `did-navigate(-in-page)` は今の状態のまま URL・題・Back/Forward を送る（`did-navigate-in-page` は main frame のときだけ送る）。
- main frame の読み込みに失敗したとき（`error`）は、readiness がページの状態を見ずに `page-failed` を出し、Reload を出す（失敗の前のデータで押せてしまわない）。


### 17.13 ペインのヘッダーの作り直し（`ViewerPane.tsx`、`styles.css`、🟢）
**実装済み**（80bec29、スクショ 046d249）。下は設計の記録。この改訂で変えるのは、grid area `runes`（`.runes-row`）の中身を §17.9 の 2 つのボタンにすることと、吹き出しの中身（理由か両方のビルドの要約）だけ。grid・段の数・敵のアイコン・`reasonsPopoverPlacement` は今のまま使う。

持ち主の声: 4 段に積まれていて見た目が悪い。コンパクトにする。相手の選択の横に、チャンピオンセレクトで敵チームが選んだチャンピオンのアイコンを出す。

**変更前**（今。幅 986px でも 4 段、3 段目はほぼ空）
```
┌─────────────────────────────────────────────────────────────────────────────┐
│ [◉ Yasuo ▾] VS [◉ Ahri ▾]                                                ✕ │
│ [Build|Counter|ARAM] [Mid ▾]                                                │
│ (vs ◉◉◉◉ quick picks)                                      ◀ ▶ ⟳ ⊞QR ↗    │
│ [◆ Runes · Most Common] ⓘ Lethal Tempo + Resolve · Flash + Ignite           │
└─────────────────────────────────────────────────────────────────────────────┘
```
**変更後: 広い（ペインの幅 ≥ 760px）— 2 段**
```
┌─────────────────────────────────────────────────────────────────────────────┐
│ [◉ Yasuo ▾] vs [◉ Ahri ▾]  ◉ ◉ [◉] ◉ ◉                  ◀ ▶ ⟳ ⊞QR ↗   ✕ │
│ [Build|Counter|ARAM] [Mid ▾]  [◆ Highest Win] [◆ Most Common]  Lethal Tem… │
└─────────────────────────────────────────────────────────────────────────────┘
   ident                        enemies（[◉] = 今の相手）     nav          close
   page                         runes（enemies と左端がそろう）
```
**中くらい（480〜759px）— 3 段**（Runes が OFF なら 2 段）
```
┌──────────────────────────────────────────────────────────┐
│ [◉ Yasuo ▾] vs [◉ Ahri ▾]  ◉ ◉ [◉] ◉ ◉                ✕ │
│ [Build|Counter|ARAM] [Mid ▾]             ◀ ▶ ⟳ ⊞QR ↗    │
│ [◆ Highest Win] [◆ Most Common]  Lethal Tempo + Resol…   │
└──────────────────────────────────────────────────────────┘
```
**狭い（< 480px、最小 300px）— 4 段**（Runes が OFF なら 3 段）
```
┌──────────────────────────────┐
│ [◉ Yasu… ▾] vs [◉ Ahri ▾]  ✕ │
│ ◉ ◉ [◉] ◉        ◀ ▶ ⟳ ⊞QR ↗ │   ← 入らないアイコンは丸ごと隠す（途中で切らない）
│ [Build|Counter|ARAM] [Mid ▾] │
│ [◆ Highest Win][◆ Most Common]│
└──────────────────────────────┘
```

**DOM**（並びは全部の幅で同じ。幅による段の組み替えは CSS の grid とコンテナクエリだけで行い、要素を作り直さない。Runes の行の `applying` などの状態が幅の変化で消えないため）:
```tsx
<header className="pane-head" data-runes={runeImport ? "true" : undefined} style={{ "--enemies-min": `${enemiesMin}px` } as CSSProperties}>
  <div className="ph-ident">{/* Champion select · "vs" · Opponent select: the current buttons, unchanged */}</div>
  {enemies.length > 0
    ? <div className="enemy-picks" role="group" aria-label="Enemy picks">{/* buttons below */}</div>
    : <div className="enemy-picks" data-empty="true" />}
  <div className="nav-group" role="group" aria-label="Page navigation">{/* Back, Forward, Reopen page, QR, Open in browser: unchanged */}</div>
  <button type="button" className="icon-btn ph-close" aria-label="Close viewer" title="Close viewer">…</button>
  <div className="ph-page">{/* .seg "Page type" + Lane select: unchanged */}</div>
  {runeImport && <RunesRow … />}   {/* root: <div className="runes-row"> (no "pane-row") */}
</header>
```
- `enemiesMin = n === 0 ? 0 : n * 24 + (n - 1) * 2`（n = アイコンの数。広い・中くらいの段で、敵のアイコンの列がこれより狭くならない。名前のラベルが先に省略される）。
- `.pane-row` と `.foot-row`、`.quick-picks`、`.quick-pick`、`.quick-vs` のクラスと CSS は消す。

**CSS**（値はこのまま使う。既存のトークン・部品: `.select-btn`、`.seg`、`.icon-btn`、`--enemy`、`--enemy-soft`、`--line`、`--radius-s`）:
```css
.viewer-pane { container: pane / inline-size; }
.pane-head {
  display: grid;
  column-gap: 0.4rem;
  row-gap: 0.3rem;
  padding: 0.35rem 0.5rem;
  grid-auto-rows: 1.9rem;            /* every row has the same fixed height: headers of side-by-side panes stay equal */
  align-items: center;
  background: var(--bg-2);
  border-bottom: 1px solid var(--line);
  /* wide (>= 760px) */
  grid-template-columns: minmax(0, max-content) minmax(var(--enemies-min, 0px), 1fr) max-content max-content;
  grid-template-areas: "ident enemies nav close" "page runes runes runes";
}
.pane-head:not([data-runes]) { grid-template-areas: "ident enemies nav close" "page . . ."; }
@container pane (max-width: 759.98px) {
  .pane-head { grid-template-areas: "ident enemies enemies close" "page page nav nav" "runes runes runes runes"; }
  .pane-head:not([data-runes]) { grid-template-areas: "ident enemies enemies close" "page page nav nav"; }
}
@container pane (max-width: 479.98px) {
  .pane-head { grid-template-columns: minmax(0, 1fr) max-content max-content;
    grid-template-areas: "ident ident close" "enemies nav nav" "page page page" "runes runes runes"; }
  .pane-head:not([data-runes]) { grid-template-areas: "ident ident close" "enemies nav nav" "page page page"; }
}
.ph-ident { grid-area: ident; } .enemy-picks { grid-area: enemies; } .nav-group { grid-area: nav; justify-self: end; }
.ph-close { grid-area: close; justify-self: end; } .ph-page { grid-area: page; } .runes-row { grid-area: runes; }
.ph-ident, .ph-page, .runes-row, .nav-group { display: flex; align-items: center; gap: 0.3rem; min-width: 0; overflow: clip; overflow-clip-margin: 3px; }
.ph-ident > .select-btn { flex: 0 1 auto; max-width: 11rem; min-width: 3.6rem; }  /* the icon and the chevron stay visible */
.ph-page > .select-btn.lane { flex: 0 1 auto; min-width: 0; }
.enemy-picks { display: flex; flex-wrap: wrap; align-content: flex-start; gap: 4px 2px; height: 24px; min-width: 0; overflow: hidden; }
.enemy-pick { flex: none; width: 24px; height: 24px; padding: 1px; background: var(--enemy-soft); border: 1px solid transparent; border-radius: var(--radius-s); line-height: 0; }
.enemy-pick:hover:not(:disabled) { border-color: var(--enemy); }
.enemy-pick[aria-pressed="true"] { border-color: var(--enemy); box-shadow: 0 0 0 1px var(--enemy); }
.enemy-pick:disabled { opacity: 0.35; }
```
- 1 列目（`minmax(0, max-content)`）は ident と page の広い方。広いときは敵のアイコンと Runes の左端がそろう。
- 狭いとき、敵のアイコンが入らなければ、折り返した分は `height: 24px; overflow: hidden` で**丸ごと**隠れる（途中で切れない）。300px・QR あり・5 体なら 3 体見える（実測。§17.15。全員は Opponent の一覧にある）。
- ヘッダーの高さ（border を除く）: 広い 4.8rem（2 段）、中くらい 7.0rem（3 段）、狭い 9.2rem（4 段）。今はどの幅でも約 8.9rem。全ペインは同じ幅（`PaneStrip` の等分）なので、同じ段の数になり、外部ビューの上端がそろう（今の規則を保つ）。

**敵のピックのアイコン**:
- 出すもの: core の新しい純粋関数 `enemyPicks(match: Pick<MatchState, "phase" | "enemies">): number[]`（`workspace.ts`）= `phase` が `ChampSelect` か `IN_GAME_PHASES` のとき `distinct(match.enemies).slice(0, MAX_ENEMY_PICKS)`、それ以外は `[]`。`MAX_ENEMY_PICKS = 5`。`match.enemies` は theirTeam の順（＝ピックの順）で、LCU が見せるのは**決定（ロック）した敵だけ**（敵のホバーは LCU に出ない）。ブラインドピックでは試合が始まるまで空。Lobby などでは出さない（前の試合の敵を出さない）。
- 今の `quickPicks`（matchup の表の敵、今の相手を除く）と `MAX_QUICK_PICKS` は消し、`enemyPicks` に置き換える（テストも）。Opponent の一覧の「Suggested」（`opponentSuggestions`）は変えない。
- ボタン: `<button type="button" className="enemy-pick" aria-label={\`Set ${name} as opponent\`} aria-pressed={id === viewer.opponentId} title={id === viewer.opponentId ? \`${name} (current opponent)\` : \`Set ${name} as opponent\`} disabled={aram} onClick={() => pickOpponent(id)}>` に `<ChampionIcon id={id} size={20} />`。今の相手も**出して強調する**（前は除いていた）。押す処理は Opponent の一覧で選ぶときと同じ `pickOpponent`（`setOpponent` の 1 つの経路）。今の相手を押しても変わらない（reducer が同じ値を無視する）。
- ViewerPane は `useMatchState()` で MatchState を取る（RunesRow と同じ）。

**Runes の理由の吹き出し**: 広いとき Runes は 2 段目にあり、上にはこのペインの 1 段目とトップバーしか無いので、上向きの空きが狭くなる（約 80px）。2 つのボタンの行では、要約 2 行か理由 1〜3 つが出る。吹き出しは**外部ビューの上端（ヘッダーの下端）より下には決して出さない**まま、入らなければヘッダーの上に下へ伸ばす:
```ts
export function reasonsPopoverPlacement(
  anchor: { left: number; top: number },        // the .runes-group rect
  viewport: { width: number; height: number },
  floorY: number,                               // the pane header's bottom = the native view's top
  contentHeight: number,                        // the popover's scrollHeight (0 on the first pass)
  width = 420,
): PopoverPlacement {
  const w = Math.max(0, Math.min(width, viewport.width - 16));
  const bottomY = Math.min(floorY - 2, Math.max(anchor.top - 4, 8 + contentHeight));
  return { left: Math.max(8, Math.min(anchor.left, viewport.width - w - 8)), bottom: viewport.height - bottomY, maxHeight: Math.max(0, bottomY - 8), width: w };
}
```
入るとき（理由が 1〜2 つ）は今と同じく行の上。入らないときだけ行に少し重なる（HTML の上なので許される。ネイティブのビューには重ならない）。`RunesRow` は開いたとき `floorY = group.closest(".pane-head")?.getBoundingClientRect().bottom ?? anchor.top`、`contentHeight = pop.current.scrollHeight` で 2 回目の計算をする（`useLayoutEffect`）。

**変わらないアクセシブルな名前**: `Champion`、`Opponent`、`Close viewer`、`Page type`（group）、`Lane`、`Back`、`Forward`、`Reopen page`、`QR`、`Open in browser`、`Set <name> as opponent`。Runes の行の名前は §17.9 のとおり変わる。**変わるもの**: group `Quick opponents` → `Enemy picks`（参照しているテストは無い）、group `Page navigation` を足す、Runes の行の `.pane-row` クラスを外す。

- 狭いとき（300px）の Runes の段: 2 つのボタン（各約 100px）を先に置き、詳細の文は残りの幅で省略する。Reload があるときは `[◇ Highest Win] [◇ Most Common] [⟳]`（Reload は文字を隠してアイコンだけ。`aria-label` は同じ）。ボタンの文字は省略しない（`flex: none`）。300px で `Highest Win` + `Most Common` + Reload のアイコン + ⚠ ≈ 270px で入る。

### 17.14 ファイルごとの変更
| ファイル | 変更 |
|---|---|
| `packages/core/src/runes/url.ts` | `normalizeLolalyticsUrl`、`pageUrlOfQData`（§17.4） |
| `packages/core/src/runes/lolalytics-state.ts`（新規） | §17.5（`extractQwikJson`、`readLolalyticsState`、`validateBuild`、`pageStatusOf`、`LOLALYTICS_LIMITS`） |
| `packages/core/src/runes/intercept.ts`（新規） | `classifyPaused`（§17.6） |
| `packages/core/src/runes/scan.ts`、`scan-script.ts` | **消す**（`PageBuild` と検査は `lolalytics-state.ts` へ移す）。`LOLALYTICS_SCAN_SCRIPT` は無くなる |
| `packages/core/src/runes/monitor.ts` | §17.7 に書き直し |
| `packages/core/src/runes/readiness.ts`、`message.ts` | §17.9、§17.10（理由の表、2 つのボタン、`page-not-ready` の文） |
| `packages/core/src/runes/apply.ts` | §17.10 |
| `packages/core/src/runes/test-helpers.ts` | DOM の関数（`scanHtml`、`PICK_MUTATION_SCRIPT`、`withoutSummary`、`toPickVariant`）を消し、§17.16 の fixture を作る関数に替える。jsdom は要らなくなるので `packages/core` の devDependencies から外す |
| `packages/core/scripts/trim-lolalytics.ts` | 保存したページから §17.16 の state の fixture を作るように書き直す |
| `packages/core/src/runes/fixtures/` | 古い `lolalytics-aatrox-build-win.html` と `.scan.json` を消し、§17.16 の fixture に替える |
| `packages/core/src/workspace.ts` | （実装済み: `enemyPicks`。§17.13）変更なし |
| `packages/protocol/src/index.ts`（🟡） | §17.8、`ViewStatusSchema.status` の注釈（§17.12） |
| `apps/desktop/src/lolalytics-intercept.ts`（新規、🔴） | §17.6 |
| `apps/desktop/src/external-views.ts`（🔴） | §17.11、§17.12。覗き見の付け外し |
| `apps/desktop/src/runes.ts`、`preload.ts`、`main.ts`（🔴） | §17.11 |
| `apps/web/src/components/RunesRow.tsx`、`runes-placement.ts` | §17.9、§17.13 の吹き出し |
| `apps/web/src/components/ViewerPane.tsx`、`styles.css` | ヘッダーは実装済み（§17.13）。Runes の段の CSS（2 つのボタン、Reload、狭いときの Reload のアイコンだけの形）と、`RunesRow` に渡すものだけ |
| `apps/web/src/bridge/mock.ts`、`fixtures.ts`、stories、`storyHelpers.tsx` | §17.16 |
| `packages/hub/src/runes-integration.test.ts` | scan の偽物を `builds` の偽物に、monitor の deps を §17.7 に |
| `e2e/electron-runes.spec.ts`、`e2e/lolalytics-server.ts`（新規、テストだけ）、`e2e/fixtures/tls/`（新規）、`e2e/electron.spec.ts`、`e2e/storybook.spec.ts` | §17.16 |

### 17.15 実装メモ（M-045、2026-11-29）
**実測**（Electron 45.2.2、Linux、`executeJavaScriptInIsolatedWorld`。この方法は使わなくなったので参考）: 待たされるのは最初の読み込み（main frame の load。sub-frame を含む）が終わるまでだけで、その後は広告 iframe が読み込み直していても約 1ms で返った。

**実装した差異**（設計との違いと、その理由）:
- ヘッダー（§17.13）: 300px・QR あり・5 体で、敵のアイコンは 3 体が見える（設計は 4 体）。300px の Runes の段は、2 つのボタンの文字だけ（アイコンを隠す）にして、`Reload`（アイコンだけ）と ⚠ まで 284px に収めた。`Copy diagnostics` の行のボタンは 480px 未満では隠し、吹き出しの中に同じボタン（`Copy diagnostics`）を足した。
- `RuneApplyResult`（エラー）に `build` を足した（`page-not-ready` のとき、押した方のビルド。文言の `{Build}` のため）。`RunesApi.reload` と `RuneReloadRequestSchema` は設計どおり。
- `monitor.current(viewId)` は、URL が LoLalytics のビルドページでなければ `{ error: "not-build-page" }`（`null` は「ビューが無い」）。`apply` はそれを `not-build-page` にする。
- 予備の取得の理由 `attached-late`: 設定を ON にした時点で見えていなかったビュー（Settings のタブを開いている間は、ふつうこうなる）の最初の読み取りも `attached-late` にする（`shown` のとき、その設定の間に一度も評価していないビューなら）。`navigated` などで評価済みのビューは `no-intercept`。
- `session.fetch` の応答の `url` は Electron では空のことがあったので、リダイレクトの確認は `response.redirected` のときだけ URL を比べる。
- E2E: 証明書と鍵（`e2e/fixtures/tls/`、テスト専用）をコミットした。ホストの解決は `--host-resolver-rules`（`lolalytics.com` はローカルのサーバー、ほかは `~NOTFOUND`、127.0.0.1 と localhost は除く）、プロキシは `setProxy({ mode: "direct" })`、証明書は `setCertificateVerifyProc` の指紋の一致だけ。どれもテストのコードだけで、本番のコードにテスト用の切り替えは無い。
- 保存した本物のページ（`aatrox.html`）の解析は `LOLALYTICS_SAVED_PAGE=<パス>` を付けたときだけ走る（CI では skip）。手元で実行して、win / pick の値が §17.2 のとおりになることを確かめた。fixture（`.state.html`、`.q-data.json`）は `pnpm lolalytics-fixture <保存したページ>` で作る（q-data の fixture は合成）。
- `jsdom` と `@types/jsdom` は `packages/core` の devDependencies から外した。
- **レビュー指摘の修正**（PR #183）:
  - 覗き見（`lolalytics-intercept.ts`）: 設定を OFF にしたとき、まだ待っている attach（`getTargetInfo` / `Fetch.enable` の途中）は、`dispose` / `release` の世代で取り消され、待ちの後に Fetch を無効にして detach する（付いたままにならない）。`release` は読み取り中の本文が終わるまで `Fetch.disable` / detach を待つ。`getResponseBody` が 5 秒で終わらなくても、**読み終わるまで `continueRequest` を送らない**（ページを壊さない・切り詰めない）。monitor には 5 秒で null を渡す（遅い本文は捨てる）。detach のとき `message` / `detach` の listener を外す（再 attach で二重に処理しない）。
  - `external-views.ts`: LoLalytics の読み込みを attach 待ちで遅らせたときは、ビューごとの連番（`loadSeq`）が最新のときだけ `loadURL` する（後から別の URL に attach したページを上書きしない）。設定を ON にしたとき、移動の途中（`getURL` がまだ LoLalytics でない）のビューも、その URL が LoLalytics なら attach する。LoLalytics の文書が commit されて、まだ attach されていなければ attach する。main frame の読み込みが `ERR_ABORTED` で終わったときも `loading` のままにしない。
  - monitor: `Reload` は**必ずビューを読み込み直す**（`page-failed` を消すため）。覗き見できないときは、それに加えて 1 回取る。間隔の制限で取れなかったとき、データが無ければ何も作らない（以前は 10 分有効の `fetch-failed` を入れていた）。
  - UI: ボタンの横の要約は、どのビルドの説明か分かるよう `Highest Win: …` / `Most Common: …`（ボタンにホバー / フォーカスしたビルドのもの。既定は Highest Win）。吹き出しは `role="dialog"`（非モーダル）で、フォーカスが中にある間は開いたまま。キーボードで ⚠ に Enter すると開いて `Copy diagnostics` にフォーカスが移り、Esc で ⚠ に戻る。300px の Runes の段は、文字幅が +18% でも収まる余白（35px）を持たせた（ボタンの文字を小さく、縮められるように）。
  - ドキュメント: `new-app-spec.md` §2.2 のヘッダーを grid の 2〜4 段と Enemy picks に直した。

### 17.16 テスト
**fixture**（`packages/core/src/runes/fixtures/`。合成か、公開ページから作ったもので、個人のデータは無い）:
- `lolalytics-aatrox-build.state.html`: `pnpm lolalytics-fixture <保存したページ>` が作る。保存したページの qwik/json から、ビルドの親（`header`、`summary`）と文脈のオブジェクトから**たどれる部分だけ**を残して添字を振り直した `objs` を、同じ形式（36 進の参照、特別な文字列はたどれた分そのまま）で `<!doctype html><html><head><title>…</title></head><body><h1>Aatrox</h1><script type="qwik/json">…</script></body></html>` に入れる（数 KB〜数十 KB）。win / pick の値は §17.2 のとおり。
- `lolalytics-aatrox-build.q-data.json`: 同じ部分を `{"_entry": "<data object>", "_objs": [...]}` にした合成の q-data（`header.lane` を `jungle` にし、win と pick を入れ替えた変種。q-data を読んだことがボタンの要約の変化で分かるように）。本物の q-data を持ち主が保存したら置き換える（§17.19）。
- `test-helpers.ts`（テストだけ）: `stateHtml(opts?: { championId?: number; lane?: string; mutate?: (objs: unknown[]) => void })`（fixture を読み、`header.cid` などを変えた変種を作る）、`qData(opts?)`、`withoutState(html)`（qwik/json を消す）、`withAdFrame(html, src = "/ad-frame.html")`、`AD_FRAME_HTML`（`<meta http-equiv="refresh" content="1">` だけ。JS なしで 1 秒ごとに読み込み直す）。

**core の単体（`pnpm test`）**
- `lolalytics-state.test.ts`:
  1. state の fixture → `ok`、`checked: "header"`、`championId 266`、win の `perkIds` が `[8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013]`（secondary はスロットの順）・`spellIds [4, 14]`、pick が `[8010, 9111, 9105, 8299, 8473, 8453, 5008, 5008, 5001]`・`[4, 14]`。系統は 8000 / 8400。
  2. q-data の fixture（`kind: "q-data"`、page URL `…/build/?lane=jungle`）→ win と pick が入れ替わった値。`header` を消した q-data → `checked: "single"`。
  3. 保存した本物のページ（`aatrox.html`）がローカルにあれば同じ値（`describe.skipIf(!exists)`。CI では skip。コミットはしない）。
  4. 壊れた入力: qwik/json が無い → `state-not-found/no-script`。壊れた JSON → `bad-json`。`objs` が配列でない → `bad-shape`。pick の `runes` を消す → win は ok、pick は `build-not-found`。pick の `sec` を同じ系統に → `validation-failed/secondary`（win は ok）。数値の場所に特別な文字列（`"\u0001"`）→ `build-not-found`。
  5. 守り: 自分を指すオブジェクト（`objs[i] = { win: "<i>", pick: "<i>" }`）・1 万段の入れ子・100,001 個の `objs`・4 MB を超える HTML・3 MB を超える JSON → 止まらずに（各 100ms 以内）`build-not-found` か `too-large`。`</script>` の無い巨大な HTML の走査も 100ms 以内。
  6. 照合: `header.cid` を 122 に → `url-mismatch/champion`。URL に `?lane=jungle`、`header.lane: "top"` → `url-mismatch/lane`。同じ cid で中身の違う候補が 2 つ → `ambiguous`。文言だけの `{win: "Highest Win Build", pick: …}` は候補にならない。
  7. `extractQwikJson`: 属性の順が違う（`<script q:container type="qwik/json">`）、script が 2 つ（最初のもの）。
  8. `pageStatusOf` の `diag` に名前・ID・クエリが入らず、600 文字以内。
- `url.test.ts`: §17.4 の例、`utm_*` と `#` と `qaction` を外す、クエリの順、`www.`、http は null、counters は null、`pageUrlOfQData`（クエリを保つ、`q-data.json` 以外は null）。
- `intercept.test.ts`（`classifyPaused`）: main frame の build の文書 200 → `read`。子 frame の文書（`frameId` 違い）・`/lol/adslot.html`・3xx・`errorReason`・`content-length` 超え・`text/html` でない → `continue`。main frame の文書 404 → `status`。q-data 200 `application/json` → `read`（page URL つき）。広告のホストの URL → `continue`（念のため。パターンで止まらないはず）。
- `monitor.test.ts`（書き直し。タイマーなし。`fetchPage`・`intercepted` の本文は手で解決できる Promise）:
  1. 覗いた文書（`intercepted`）→ `navigated` → 送られる。`fetches` は 0。
  2. 覗けていない URL へ `navigated` → `fetchPage` がちょうど 1 回（理由 `no-intercept`）。
  3. 覗いた本文の解決前に `navigated` → 待つ。`fetches` は 0。
  4. q-data の先読み（今と違う URL）→ 状態は変わらない。その後その URL へ `in-page` → キャッシュから送られる。`fetches` 0。
  5. 正規化で同じ URL への `in-page`（`#` や `utm_` の違い）→ 何もしない。
  6. 見えていないビュー → 取りに行かない。`shown` → 1 回。
  7. 設定 OFF → `intercepted`・出来事は無視、`fetchPage` は呼ばれない。ON → 見えているビューごとに 1 回（`attached-late`）。
  8. `interceptionLost` → 次の `in-page` で 1 回（`no-debugger`）。
  9. `reload`: 覗き見あり → `reloadView` が呼ばれ、`fetchPage` は呼ばれず、状態が消える（reading）。覗き見なし → `fetchPage` 1 回（10 秒の制限を受けない）。
  10. `documentStatus(…, 503)` → `fetch-failed/http-503`、`fetchPage` は呼ばれない。
  11. 予備の取得の 10 秒の制限、LRU の 16、10 分の期限（`now` を進める）。
  12. `current`: `source: "page"` は 1 時間たっても取りに行かない。無ければ 1 回取ってから返す（`apply`）。
  13. ページの状態（`lcuChanged`・`windowFocused`・`afterApply`）のテストは今のものを残す。
- `readiness.test.ts`: 14 の理由の表（label・text・codeText を完全一致）。2 つのボタン: 両方 ok（`ready`、`detail` は Highest Win の要約、`hover: "pick"` で Most Common の要約）、片方だけ（`partial`、押せない方だけ `disabled`、⚠、`detail`）、両方壊れている（`reload`、`showReload`）、reading（両方 `disabled`、`Reading the page…`、icon なし、Reload なし）、共通の理由（試合中 + 片方壊れている → 両方 `disabled`、理由は両方並ぶ）、`page-failed`（状態を見ない、Reload あり）、`applying: "pick"`（Most Common が `Applying…`、両方 `disabled`）、`reloading`。**ちらつかない**: 入力に読み込みの状態が無い。同じ正規化 URL の `read` は常に使う。
- `apply.test.ts`: `build: "pick"` で pick の ID を書く。ビルドが壊れている → `page-not-ready`（`validation-failed`、`part`）で書かない。`builds()` が `fetch-failed` → 書かない。今の安全のテスト（フェーズ、チャンピオン違い、満杯など）はそのまま。
- `message.test.ts`: 新しい理由の `page-not-ready` の文。
- `workspace.test.ts`: `enemyPicks`（§17.13）。
- web `runes-placement.test.ts`: §17.13。

**Storybook**
- fixture（`apps/web/src/fixtures.ts`）: `RUNE_PAGE_STATUSES` を、本物の `readLolalyticsState` + `pageStatusOf` に state の fixture とその変種を通して作る（`read`、`read-partial`（pick が `validation-failed`）、`state-not-found`、`fetch-failed`（`http-503`）、`url-mismatch`、`unknown-champion`）。
- `RunesRow.stories.tsx`: 理由ごとの story（14 行のうち状態から作れるもの全部）、`Ready`、`ReadyHoverMostCommon`、`Partial`、`Reading`、`Reload`（state-not-found）、`Reloading`、`ApplyingMostCommon`、`MultipleReasons`、`MultipleReasonsNarrow`。行の枠は `className="pane-head story-frame" data-runes="true"` に `style={{ gridTemplateAreas: '"runes"', gridTemplateColumns: "minmax(0, 1fr)" }}`。
- `ViewerPane.stories.tsx`: §17.13 の `HeaderWide`・`HeaderMedium`・`HeaderNarrow`・`HeaderNarrowRunesReasons`・`HeaderNoChampSelect`・`HeaderAram`（`PaneDemo` に `width`）。
- `e2e/storybook.spec.ts`: §17.13 のレイアウトの確認（重ならない、段の数、敵のアイコン、狭いときアイコンが切れない、吹き出しはヘッダーの下端より下に出ない）は実装済み。2 つのボタンの Runes の段でも通ることを確かめる（重ならない確認に `.runes-row` の中のボタンも足す）。Runes: `Ready` で `Apply runes: Most Common` を押す → `Applying…` → モックのトースト。`Partial` で Most Common だけ `aria-disabled="true"`。`Reload` で `Reload the LoLalytics page` を押す → `Reloading…` → 戻る。`Reading` で両方 `aria-disabled`、`Reading the page…`。古い理由（`summary-not-found` など）の story を参照するテストを直す。
- スクショを自分で開いて確かめる（300px で 2 つのボタンが読めるか）。PR に変更前後を貼る。

**Electron の E2E**（`e2e/electron-runes.spec.ts` を書き直す）
- **fixture の出し方を変える**: CDP の Fetch は `protocol.handle` の応答を見ない（§17.6 の実験）ので、テストは**本物の https のサーバー**を立てる（アプリのコードは変えない）:
  - `e2e/lolalytics-server.ts`（テストだけ）: `node:https` で 127.0.0.1 の空きポート。証明書は `e2e/fixtures/tls/lolalytics-test.crt` / `.key`（テスト専用の自己署名。CN / SAN `lolalytics.com`、`www.lolalytics.com`。10 年。README に「テスト専用。何の秘密でもない」と書く。GitHub の push protection が鍵を止めたら、テストの開始時に `openssl` で作る形に替える）。道: `/lol/aatrox/build/` → `withAdFrame(stateHtml())`、`/lol/darius/build/` → 切り替えられる（最初は `withoutState(...)`、後で `stateHtml({ championId: 122 })`）、`/lol/aatrox/build/q-data.json` → クエリの `lane` に応じて `qData(...)`、`/ad-frame.html` → `AD_FRAME_HTML`、ほか 404。道ごとの回数を数える。
  - 起動の引数に `--host-resolver-rules=MAP lolalytics.com 127.0.0.1:<port>,MAP www.lolalytics.com 127.0.0.1:<port>` を足す（サーバーを先に立てる。`LOL_VIEWER_EXE` のときも）。
  - ビューを開く前に、テストが main で `session.fromPartition("persist:external")` に `setProxy({ mode: "direct" })`（環境のプロキシを通らず、本物のサイトに行かない）と `setCertificateVerifyProc((req, cb) => cb(req.hostname.endsWith("lolalytics.com") && req.certificate.fingerprint === FP ? 0 : -3))` を設定する（テストの証明書だけを受け入れ、ほかは Chromium の判断のまま）。予備の `session.fetch` も同じ session なので同じサーバーに行く。
  - 本番には何も足さない（環境変数による切り替えも要らない）。
- 手順:
  1. 設定 OFF: Runes の行なし、`apply` → `disabled`。Aatrox のビューの `debugger.isAttached()` は false。`stats.intercepted` / `fetches` は 0。
  2. 設定 ON → ビューに debugger が付く。すでに読み込み済みなので予備の取得がちょうど 1 回（`fetches === 1`、サーバーの Aatrox の文書の回数 +1）→ `data-mode="ready"`、`Apply runes: Highest Win` / `Apply runes: Most Common` が押せる、詳細 `Conqueror + Resolve · Flash + Ignite`。
  3. **Reopen（⟳）**: 押す → 覗き見で読む（`intercepted` +1、`fetches` は増えない）。renderer に入れた MutationObserver（`.runes-row` の属性）の記録は空（同じ URL なので最後の結果を出し続ける）。
  4. **広告**: 5 秒待つ → サーバーの `/ad-frame.html` の回数は 3 以上増え、覗き見の `paused` は増えず、`intercepted` / `fetches` も増えず、記録は空。
  5. `Highest Win` を押す → DELETE → POST（`[8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013]`）→ PATCH（`{spell1Id: 14, spell2Id: 4}`）。もう一度 → `Already set`。`Most Common` を押す → DELETE → POST（`[8010, 9111, 9105, 8299, 8473, 8453, 5008, 5008, 5001]`）。スペルは同じなので PATCH は無い（`unchanged`）。`LoL Viewer` のページは 1 つ。
  6. **サイトの中の移動（SPA）**: テストがビューの main world で（テストのコードだけ）`fetch("/lol/aatrox/build/q-data.json?lane=jungle").then(() => history.pushState({}, "", "/lol/aatrox/build/?lane=jungle"))` を実行 → `intercepted` +1、`fetches` 増えず、Highest Win の要約が q-data の値（入れ替えた方）に変わる。続けて先読み: `fetch("…/q-data.json?lane=support")` だけ → 行は変わらない（`intercepted` +1）。その後 `pushState(…?lane=support)` → `intercepted`・`fetches` とも増えずに `?lane=support` のデータに変わる。
  7. **壊れたページ**（Darius、`advanceTo(5000)`）: 覗き見で読む → `data-blocked="state-not-found"`、両方 `aria-disabled="true"`、⚠、`Reload the LoLalytics page` が見える。吹き出しは `state-not-found/no-script` を含み、ヘッダーの下端より上。Copy diagnostics は `/lol/darius/build/` を含みクエリを含まない。Aatrox の行は `wrong-champion`、UI を通さない `apply({ viewId: "viewer-1", build: "win" })` → `champion-mismatch`、書き込みは増えない。サーバーの Darius を `stateHtml({ championId: 122 })` に替え、1.5 秒待っても行は変わらない（ポーリングしない）。Reload を押す → ビューが読み込み直され、覗き見で読む（`intercepted` +1、`fetches` は増えない）→ `data-mode="ready"`。
  8. **debugger が外れたとき**: テストが main で Darius のビューの `debugger.detach()` → `pushState(…?lane=top)`（ページ内の移動。付け直さない）→ 予備の取得がちょうど 1 回（`fetches` +1）、行は ready。
  9. 試合中: 両方の行が `in-game`、`apply` は `game-in-progress`、書き込みは増えない（今と同じ）。
  10. 設定 OFF → 全ビューの `debugger.isAttached()` が false。その後 Reopen しても `paused` / `intercepted` / `fetches` は増えない。
  11. 解析の時間: main で `readLolalyticsState` を fixture で 10 回測った中央値を注記に残す（合否には使わない）。
- `e2e/electron.spec.ts`: §17.13 のヘッダーの確認は実装済み。変更なし。
- 書き込みの門のポートのテスト（今の spec の先頭の 1 件）はそのまま残す。

### 17.17 文書の更新（実装者）
- この設計書: §8 の先頭に「M-045 で §17.2・§17.5・§17.6 に置き換え（DOM は読まない）」、§10.1 に「§17.7 に置き換え」、§10.3 に「§17.9 に置き換え」、§10.4 に「§17.9・§17.13 に置き換え」、§13 の該当箇所に「§17.16」と書き、古い本文は消すか打ち消し線にする。§14 に §17.19 を足す。実装メモに差異を足す。
- `new-app-spec.md`: §2.2 の Runes の行（2 つのボタン、Reload、`Reading the page…`、ヘッダーの 2 段と敵のピック）、§3.9（覗き見・予備の取得・きっかけ・IPC `runes:reload`）、§9.1 の未確認。
- `new-app-design.md` の §187 付近: 「外部ビューの LoLalytics ページには、固定の読み取りスクリプトだけを isolated world で実行し」を「外部ビューではスクリプトを実行しない。Rune import が ON の間だけ、ビューが受け取ったビルドページの HTML と q-data.json を CDP の Fetch ドメインで読み取る（応答は変えない）」に直す。
- `next/CLAUDE.md` の 🔴 の項目の 3 つ目を次に置き換える: 「外部ビューに preload や Node 権限を渡さない。iframe は使わない。**外部ビューではスクリプトを一切実行しない。** Rune import（設定 ON）の間だけ、LoLalytics のビューに `webContents.debugger` を付け、CDP の **Fetch ドメインだけ**を、ビルドページの文書と `q-data.json` のパターン・応答の段階で使い、ビューが受け取った本文を読み取る（応答は変えずに `Fetch.continueRequest` で流す。送ってよい命令は `Target.getTargetInfo` / `Fetch.enable` / `Fetch.disable` / `Fetch.getResponseBody` / `Fetch.continueRequest` だけ）。覗けなかったときだけ、main が今の URL のビルドページを 1 回 `session.fetch` してよい。この範囲を広げる変更は 🔴 扱い。」
- `progress.md`: Rune import の行に M-045。ヘッダーの作り直し。
- decisions.md の M-044 の「読み取りは…isolated world で実行し…」と「事前の検出」の文の後に「（M-045 で置き換え）」を足す。

### 17.18 採らなかった案
- **DOM のタブを読む**（M-044 の方法と、この改訂の 1 回目・2 回目の案）: どちらのタブが開いているかを DOM から推測するしかなく、Qwik の描き直しの時間に左右される。ビューでスクリプトを実行する必要もある。ページのデータには両方のビルドがあるので要らない。
- **固定の 2 秒後に読む / アクションの後の最初の `did-stop-loading` で読む / `did-finish-load`**: 待ち時間に根拠が無い。`did-stop-loading` は全 frame（広告）の集計で、タブのクリックや SPA の移動では読み込みが起きない。`did-finish-load` は広告の iframe を待つ。
- **今の DOM の中の qwik/json を読む**: サイトの中の移動（SPA）の後は古いままのことがあり、ビューでスクリプトを実行する必要がある。
- **main が毎回自分で取りに行く**（主な方法として）: URL ごとに要求が 1 つ増える。持ち主の判断で、予備にだけ使う。
- **`protocol.handle("https")` を view の session に付けて中継する**: 広告を含むビューの**すべての**通信が main の JS を通る。
- **`webRequest`**: 本文が取れない。
- **CDP の Network ドメイン（`Network.getResponseBody`）**: すべての要求の記録を有効にすることになり、範囲が広い。Fetch ドメインはパターンで絞れる。
- **`Network.setBypassServiceWorker`**: service worker を避けられるが、ページの動きを変える。
- **Rescan を押したら読み直して適用 / ボタン 1 つ**: 何を書くか見えない。2 つのボタンなら、どちらを書くかが押す前に分かる。
- **ヘッダーの段の組み替えを React で行う**: Runes の行が作り直され、適用中の状態や吹き出しが消える。
- **isolated world で読み取りスクリプトを実行する（待ちの問題）**: 実測（§17.15）では、`executeJavaScriptInIsolatedWorld` が待たされるのはページの最初の読み込み（sub-frame を含む）が終わるまでだけで、その後は広告の iframe が読み込み直していても約 1ms で返った。待ちは問題にならなかったが、スクリプトの実行そのものをやめたので、この点は関係なくなった。

### 17.19 未確認（本物の Windows と LoLalytics でだけ確かめられる）
- 本物の LoLalytics で、Qwik City のサイトの中の移動が `q-data.json` を**URL を変える前に**読むか（後なら、その移動ごとに予備の取得が 1 回。ログの `reason=no-intercept` で分かる）。q-data に `header` があるか（無ければ `checked: "single"`）。
- service worker（Qwik の先読み用）が文書や q-data を返すことがあるか（あれば覗き見に来ない → 予備。実験では文書は止まり続けた）。
- Back / Forward で bfcache から戻ったとき覗き見に来るか（実験の Back では止まった）。
- `vs` ページ（`/lol/<a>/vs/<b>/build/`）の state の形（`header.cid` は自分のチャンピオンのはず）。
- ARAM・ほかのモードのページで `summary` の形が同じか（違えば `state-not-found` / `build-not-found` が出る。書き込みはしない）。
- Windows の本物の Electron で、DevTools を開いたときも debugger が付いたままか（Linux の実験では付いたまま）。
- 敵のピックの表示: ドラフトで敵の決定がいつ `theirTeam` に出るか、ブラインドピックでは出ないこと。
- §14 のうち LCU の項目は変わらず未確認。LoLalytics の DOM の項目（Most Common のときの DOM、Qwik のコメント、CSP、`input-event`）は、DOM を読まなくなったので不要。
