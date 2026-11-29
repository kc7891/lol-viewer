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

## 17. 改訂（M-045、2026-11-29）: 読み取りのきっかけ、Rescan ボタン、ペインのヘッダー

この節は §10.1（事前の検出）、§10.3 の `loading`、§10.4（行の置き場所）、§13 の該当部分を**置き換える**。ほかの節（書き込み、試合中の門、`WRITE_ROUTES`、理由の文言、ログの規則）は変えない。実装者は §17.12 の文書の更新も行う。

### 17.1 背景（持ち主の報告、本物の Windows とライブの LoLalytics）
LoLalytics が表示されて落ち着いているのに、Runes のボタンがときどき `Loading…`（`Waiting for the LoLalytics page to load.`）になり、少しの間押せない。タブを切り替えて数秒待つと出やすい。

原因: `ExternalViewManager` は `did-start-loading` のたびに ViewStatus を `loading` にし（`external-views.ts` の `report("loading")`）、`runeReadiness` は `view.status === "loading"` を止める理由 `loading` にしていた。`did-start-loading` / `did-stop-loading` は**すべての frame**（広告の iframe の読み込み・更新）で出るので、広告が動くたびに `loading` がちらつき、`did-stop-loading` の `loaded` で読み直しも走っていた（250ms + 1 秒の追加の読み取りも）。

持ち主の要望: 読み込みの出来事（`did-start-loading` / `did-stop-loading` / ViewStatus の `loading`）を、準備の判定にも読み直しのきっかけにも**使わない**。きっかけは「アプリ側の移動」と「ビューの中のクリック」だけ。見つからなければボタンを**再読み取りのボタン**にする。固定の待ち時間（「2 秒後」）にも頼らない（持ち主の追加の要望）。

### 17.2 結論
- **きっかけは 3 つだけ**（どれも広告の frame では出ない）:
  1. **新しい文書の `dom-ready`**（main frame の DOMContentLoaded。1 文書に 1 回）: アプリの loadURL（チャンピオン・相手・レーン・モードの変更、⟳ Reopen）、Back / Forward、ページ内のリンクでの文書の移動はすべてこれで拾う。LoLalytics は SSR なので、このとき要約の枠は DOM にある。
  2. **main frame のページ内の移動**（`did-navigate-in-page` で `isMainFrame`、URL が前と違うときだけ）: Qwik の SPA の移動。読み込みは起きない。
  3. **ビューの中のクリック**（`input-event` の `mouseUp`）。`keyUp` は**やめる**（検索欄の入力で読み取りが続くため。キーボードでタブを切り替えた場合は、押したときの読み直しが正しいタブを使い、通知がタブ名を言う）。
- **固定の遅れは使わない**: きっかけが来たら**すぐに 1 回**読む。読み取りスクリプトが**ページの中で DOM が落ち着くのを待ってから**読む（§17.4。静かな時間 300ms、整合していること、上限 3 秒）。monitor にタイマーは無くなる。
- 結果が `ready` → 今まで通り `Runes · Highest Win` / `Runes · Most Common`（押すと適用。適用は押したときにもう一度読む＝押したときの結果が正、は変えない）。
- 読み取りの理由（§10.3 の #7〜#14）で使えない → ボタンは **`Runes · Rescan`**（⚠ と理由の一覧はそのまま）。押すと**すぐ読み直す**だけ（適用はしない）。成功すれば `Runes · Highest Win` などになり、もう一度押すと適用する。1 回の押下で読み直し＋適用にしない理由: 書き込みは、何を書くか（タブとルーンの要約）が見えている状態でユーザーが押したときだけにする（§15.1 の 5 と同じ考え）。
- 今の URL の結果がまだ無い → 中立の **`Reading the page…`**（⚠ なし、ボタンは押せない）。**同じ URL のまま読み直している間は、前の結果（最後の良い結果）を出し続ける**。URL（チャンピオン・レーン・相手を含む）が変わった瞬間だけ前の結果を捨てる（readiness が `status.url` と今の URL を比べる。今と同じ）。
- `loading` の理由・`loaded` の出来事・250ms / 1 秒のスケジューラは**消す**。main frame の読み込みの失敗は、新しい止める理由 `page-failed` にする（広告では出ない。§17.8）。
- 同じ PR で、ペインのヘッダーを 4 段から**ふつうの幅で 2 段**に作り直し、相手の選択の横に**敵のピックのアイコン**を出す（§17.9）。

### 17.3 きっかけ（`apps/desktop/src/external-views.ts`、🔴）

| Electron の出来事 | 条件 | monitor に送る | 備考 |
|---|---|---|---|
| `dom-ready` | なし（型の説明: "Emitted when the document in the top-level frame is loaded." main frame だけ） | `dom-ready` | 新しい文書。アプリの loadURL / Back / Forward / Reopen を含む |
| `did-navigate-in-page` | `isMainFrame` かつ URL がそのビューの `lastUrl` と違う | `in-page` | `lastUrl` は `did-navigate` と main frame の `did-navigate-in-page` で更新する（同じ URL への `replaceState` では読まない） |
| `input-event` | `input.type === "mouseUp"` だけ（listener は今と同じく、設定 ON かつ LoLalytics のビルドページのときだけ付ける） | `input` | `keyUp` はやめる |
| `setVisible` / attach / detach | 見え方が変わった | `shown` / `hidden` | 今と同じ |
| キャッシュから追い出し | | `destroyed` | 今と同じ |
| `did-start-loading` / `did-stop-loading` | **listener を付けない**（消す） | — | 全 frame で出る |
| `did-navigate` | listener は残す（ViewStatus の URL・Back/Forward、`#syncInput`、`lastUrl`） | 送らない | commit の時点では DOM がまだ無い。`dom-ready` を待つ |
| `did-fail-load` | main frame、code ≠ -3 | 送らない | ViewStatus を `error` に（§17.8） |

- `ViewEventKind` は core の `RunesViewEvent` を import して使う（二重に定義しない）。
- `setViewEvents(null)`（設定 OFF）の間は、`dom-ready` などの listener は残っても `this.#events?.()` が null で何も起きない（今の `did-stop-loading` と同じ形）。`input-event` の listener は今と同じく外す。

**実装上の注意（Electron の仕様）**: `webContents.executeJavaScriptInIsolatedWorld` は、型の説明（`executeJavaScript`）にある通り "Code execution will be suspended until web page stop loading." — Electron は、ページの最初の読み込み（main frame の読み込み中）に呼ばれたスクリプトを、ページが読み込みを終える（Electron 内部の `did-stop-loading`）まで**待たせる**。私たちはその出来事を聞かないし使わないが、結果として:
- `dom-ready` で始めた最初の読み取りは、広告を含む最初の読み込みが終わるまで返らないことがある。その間、行は `Reading the page…`（新しい URL）か最後の良い結果（同じ URL の Reopen）。
- このため `scanLolalytics` の打ち切り（`SCAN_TIMEOUT_MS`）を **3 秒 → 15 秒**にする（ページの中の待ちの上限 3 秒 ＋ Electron の待ち）。打ち切られたら今まで通り `timeout` → `scan-failed` → `Runes · Rescan`。
- 読み込みが終わった後のクリックの読み取りが、広告の iframe の更新で待たされるか（Electron の `isLoadingMainFrame` が sub-frame を含むか）は未確認（§17.14）。E2E の広告の iframe（§17.11）で、待たされても結果が正しく、回数が増えないことを確かめる。
- main world で走る `webFrameMain.executeJavaScript` なら待たされないが、外部ビューで実行してよいのは isolated world の固定のスクリプトだけなので**使わない**。

### 17.4 DOM が落ち着くのを待つ読み取り（`packages/core/src/runes/scan-script.ts`）
固定の読み取りスクリプトは、すぐ読む代わりに **Promise を返し**、DOM が落ち着いてから読んだ結果で resolve する（`executeJavaScriptInIsolatedWorld` は返り値が Promise ならその値を待つ。型の説明: "A promise that resolves with the result of the executed code or is rejected if the result of the code is a rejected promise."）。DOM は変えない・要求を送らない・ページの関数を呼ばない、は変わらない。

```ts
export const RUNES_SCAN_QUIET_MS = 300;
export const RUNES_SCAN_CAP_MS = 3000;
/** Builds the fixed script. Integers 0..10000 only (throws otherwise). Tests use small values; the app uses only the constant below. */
export function lolalyticsScanScript(o: { quietMs: number; capMs: number }): string;
export const LOLALYTICS_SCAN_SCRIPT: string = lolalyticsScanScript({ quietMs: RUNES_SCAN_QUIET_MS, capMs: RUNES_SCAN_CAP_MS });
```
`apps/desktop` が使ってよいのは `LOLALYTICS_SCAN_SCRIPT` だけ（今と同じ規則）。数値は文字列に整数として埋め込む。

スクリプトの形（今の読み取りの本体は `read()` にそのまま入れる）:
```js
(() => {
  const QUIET_MS = 300, CAP_MS = 3000, KEY = "__lolViewerRunesLast";
  const read = () => { /* the current body, unchanged: returns { v: 1, url, markers, activeTabs, tabsFound, blocks } */ };
  // The tab the scan points at, or null when it cannot be told (the same rule as readLolalyticsBuild §8.3).
  const tabOf = (s) =>
    s.markers.length === 1 && s.activeTabs.length <= 1 && (s.activeTabs.length === 0 || s.activeTabs[0] === s.markers[0]) ? s.markers[0]
    : s.markers.length === 0 && s.activeTabs.length === 1 ? s.activeTabs[0] : null;
  const sig = (s) => JSON.stringify(s.blocks);
  // Settled: the tab is clear, a summary block exists, and it is not "the tab changed but the summary did not (yet)".
  const settled = (s) => {
    const tab = tabOf(s);
    if (!tab || s.blocks.length === 0) return false;
    const last = globalThis[KEY]; // isolated world only, per document: the page cannot see or set it
    return !(last && last.url === s.url && last.tab !== tab && last.sig === sig(s));
  };
  // What to watch: the nearest common ancestor of the build tab bar and the summary block(s); its parent when only one
  // of them is found; document.body when none (a page still rendering, or a changed layout: then the cap decides).
  const rootOf = () => { /* see below */ };
  const OPTS = { subtree: true, childList: true, attributes: true, characterData: true };
  return new Promise((resolve) => {
    const t0 = Date.now();
    let root = rootOf();
    let quiet = 0;
    const finish = (s, ok) => {
      obs.disconnect(); clearTimeout(quiet); clearTimeout(cap);
      s.settled = ok; s.waitedMs = Math.min(10000, Math.max(0, Date.now() - t0));
      const tab = tabOf(s);
      if (tab) globalThis[KEY] = { url: s.url, tab, sig: sig(s) };
      resolve(s);
    };
    const check = () => {
      if (!root.isConnected) { obs.disconnect(); root = rootOf(); obs.observe(root, OPTS); arm(); return; }
      const s = read();
      if (settled(s)) finish(s, true); // else: keep waiting for the next mutation, or the cap
    };
    const arm = () => { clearTimeout(quiet); quiet = setTimeout(check, QUIET_MS); };
    const obs = new MutationObserver(arm);
    obs.observe(root, OPTS);
    arm();
    const cap = setTimeout(() => { const s = read(); finish(s, settled(s)); }, CAP_MS);
  });
})()
```
- `rootOf()`: タブの組（今の `[data-type="win"]` の親で、子が win / pick の 2 つのもの）と、要約の印のコメントの次の要素（今の `targets`）を集め、2 つ以上なら共通の祖先、1 つならその `parentElement`（要約の枠が丸ごと置き換わっても `childList` で気付くため）、無ければ `document.body`。
- **広告**: 広告の iframe や広告の枠が `root` の外にあれば、その変化は待ちを延ばさない。`root` の中にあっても、上限の 3 秒で必ず終わる。
- **タブの切り替え**（Highest Win ↔ Most Common）: クリックでタブの色がすぐ変わり、要約が遅れて描き直されても、(a) 印のコメントとタブが食い違う間（`tabOf` が null）、(b) 印が無い形でも、前回の読み取り（同じ文書の `KEY`）からタブだけ変わって要約が同じ間は、「落ち着いた」としない。要約が描き直されて 300ms 静かになったら読む。両方のタブのルーンが本当に同じなら、3 秒の上限で読む（結果は正しい）。
- 出力に 2 つ足す: `settled: boolean`、`waitedMs: number`（整数 0〜10000）。`LolalyticsScanSchema` に `settled: z.boolean()`、`waitedMs: z.number().int().min(0).max(10_000)` を足す（`v` は 1 のまま。fixture の `.scan.json` は作り直す: `settled: true, waitedMs: 0` で保存し、HTML から作り直した結果との比較は `waitedMs` を 0 にしてから比べる）。`readLolalyticsBuild` は `settled` を使わない（上限で読んだ結果も同じ検査を通す。食い違えば `tab-ambiguous` など）。`scanDiagnostics` の末尾に ` settled=yes|no waited=<ms>` を足す（600 文字以内は変えない）。
- 押したときの適用（`applyLolalyticsBuild` の `scan`）も同じスクリプトなので、適用は最低 300ms 遅くなる（書き込みの門の確認のほうが長いので問題にしない）。

### 17.5 monitor（`packages/core/src/runes/monitor.ts`、🟢）
```ts
export const RUNES_PAGES_FOCUS_MIN_MS = 5000; // unchanged
// RUNES_SCAN_DEBOUNCE_MS and RUNES_FOLLOW_UP_MS are deleted.
export type RunesViewEvent = "dom-ready" | "in-page" | "input" | "shown" | "hidden" | "destroyed";
export type RunesMonitorDeps = {
  isTarget(viewId: string): boolean;
  targets(): string[];
  scan(viewId: string): Promise<ScanResult>;
  get(path: string): Promise<ProbeResponse>;
  buildPath(id: ProbeRouteId): string;
  push(s: RunesStatus): void;
  log(level: "info" | "warn", msg: string): void;
  now(): number;               // setTimeout / clearTimeout are deleted: the monitor has no timers
};
export type RunesMonitor = {
  readonly status: RunesStatus;
  readonly stats: { scans: number; pageReads: number };
  setEnabled(on: boolean): void;
  viewEvent(viewId: string, kind: RunesViewEvent): void;
  /** The Rescan button: scan now; resolves after the result was published (or nothing was scanned). */
  rescan(viewId: string): Promise<void>;
  windowShown(): void;
  windowFocused(): void;       // unchanged
  lcuChanged(): void;          // unchanged
  /** After runes:apply: re-read the pages state and scan the view once (now). */
  afterApply(viewId: string): void;
  dispose(): void;
};
```
view ごとの状態: `generation`（数）、`scanning`（進行中の印 `epoch:generation`）、`inflight`（その Promise）、`again`（進行中にきっかけが来た）、`dirty`（きっかけが来たが、見えていなかったので読めなかった）。

| 出来事 | すること |
|---|---|
| `dom-ready` / `in-page` | `generation++`（前の文書・前の URL の読み取りの結果は捨てる。進行中の印も別になるので、待たずに新しい読み取りを始められる）→ `trigger(id)` |
| `input` | `trigger(id)` |
| `trigger(id)`（内部） | OFF なら無視。`isTarget(id)` が false なら `dirty.add(id)` して終わり（タイマーも読み取りも無し）。true なら `dirty.delete(id)` → `runScan(id)` |
| `runScan(id)`（内部） | `isTarget` が false → `dirty.add`、終わり。同じ印の読み取りが進行中 → `again.add(id)`、終わり。それ以外 → `stats.scans++`、`scan`、印が今のもの（epoch と generation が同じ）なら `pageReadiness` に通し、前と違えば送ってログ 1 行（今と同じ）。最後に `again` があれば消して**すぐ** `await runScan(id)`（最大 1 回の追加。見えていなければ `dirty`） |
| `shown` | `isTarget(id) && (dirty.has(id) \|\| !(id in status.views)) && !scanning.has(id)` のとき `trigger(id)`。そうでなければ何もしない（最後の結果をそのまま使う） |
| `windowShown` | `targets()` のそれぞれに `shown` と同じ判定 |
| `hidden` | 何もしない（タイマーは無い。進行中の結果は捨てない。今と同じ） |
| `destroyed` | `generation++`、`dirty` / `again` から消す、`views` から消して送る（今と同じ） |
| `rescan(id)` | OFF または `isTarget` が false → 何もせず resolve。同じ印の読み取りが進行中 → `again.add(id)` して、その `inflight`（追加の 1 回を含む）を待つ。それ以外 → `dirty.delete(id)`、`await runScan(id)` |
| `setEnabled(true)` | 今と同じく空の状態を送り、ページの状態を読み、`targets()` をそれぞれ `trigger`（すぐ）。見えていないビューは `shown` のとき（状態が無いので）読む |
| `setEnabled(false)` / `dispose` | `epoch++`、全部の集合を空に（タイマーは無い）。OFF は空の状態を送る（今と同じ） |
| `afterApply(id)` | ページの状態を読む ＋ `trigger(id)`（適用の結果のタブ・ページを行に反映） |

守ること（単体テストで確かめる）: 1 つのきっかけで読むのは 1 回（進行中なら追加の 1 回だけ）。monitor にタイマーは無い。見えていないビューは読まない（`dirty` の印だけ）。読み込みの出来事は受け取る口も無い。

### 17.6 readiness と Runes のボタン（`readiness.ts`、`RunesRow.tsx`、🟢）
入力の変更:
```ts
export type RuneReadinessInput = {
  connection: ConnectionStatus; phase: string; myChampionId: number | null;
  /** The view's URL and whether its last main-frame load failed (ViewStatus.status === "error"). "loading" is not an input any more. */
  view: { url: string; failed: boolean } | null;
  fallbackUrl: string | null; runes: RunesStatus | null; viewId: string;
  applying: boolean;
  rescanning: boolean;          // new: the Rescan press is in flight
};
export type RuneRowMode = "ready" | "reading" | "rescan" | "blocked";
export type RuneReadiness = {
  reasons: RuneReasonItem[]; icon: "warn" | "info" | null; detail: string; summary: string;
  ready: {...} | null; diag: string | null;       // unchanged
  mode: RuneRowMode;                              // new
  /** What pressing does now; null: nothing (aria-disabled). */
  action: "apply" | "rescan" | null;              // new
  disabled: boolean;                              // === (action === null)
  label: string;
};
export const RUNE_SCAN_REASONS: readonly RunePageReason[] = ["scan-failed", "tab-not-found", "tab-ambiguous", "summary-not-found", "summary-hidden", "runes-incomplete", "spells-incomplete", "validation-failed"];
```
理由の表（§10.3）の #5 を差し替える（数は 17 のまま、順番も同じ位置）:

| # | code | 種類 | label | text | codeText |
|---|---|---|---|---|---|
| 5 | `page-failed` | block | `Page didn't load` | `The LoLalytics page didn't load. Reopen it (⟳) to try again.` | — |

`loading` は `RuneReasonCode` と `RUNE_REASON_TEXT` から消す。

集め方の 5 を次に変える: URL がビルドページで、`championId` があるとき —
- `view?.failed` → `page-failed`（ページの状態は見ない）。
- そうでなく、`runes.views[viewId]` が無い / その `url` が今の URL と違う → **reading**（理由は足さない）。
- `unavailable` → その理由（今と同じ）。理由が `RUNE_SCAN_REASONS` にあれば **scanReason**。
- `ready` → `ready`。
（`championId` が null のときは今と同じ。`unknown-champion` は読み直しても直らないので Rescan にしない。）

ボタンの決め方（上から順に最初に当てはまるもの）:

| 状態 | 条件 | `label` | `action` | `detail` | `icon` | `mode` |
|---|---|---|---|---|---|---|
| 適用中 | `applying` | `Runes…` | null | 下の行と同じ | 同じ | 下の行と同じ |
| 読み直し中 | `rescanning` | `Runes · Rescanning…` | null | 同じ | 同じ | `rescan` |
| Rescan | scanReason がある（ほかの止める理由があっても） | `Runes · Rescan` | `"rescan"` | 先頭の止める理由（今の形、`+N`） | warn | `rescan` |
| 止まっている | ほかの止める理由がある | `Runes` | null | 先頭の止める理由 | warn | `blocked` |
| 読んでいる | 止める理由が無く reading | `Runes` | null | `Reading the page…` | null | `reading` |
| 使える | 止める理由が無く ready | `Runes · Highest Win` / `Runes · Most Common` | `"apply"` | ルーンの要約（今と同じ） | note があれば info | `ready` |

- Rescan は試合中・未接続でも押せる（読むだけ。書き込みは無い）。読めたら、ほかの止める理由で `Runes`（押せない）になる。
- `RunesRow`: `useState` に `rescanning` を足す。押したとき `action === "apply"` → 今の適用、`"rescan"` → `setRescanning(true)`、`api.rescan({ viewId })` → `finally(() => setRescanning(false))`（通知は出さない。結果は行に出る）。`runes:status` の push は IPC の返事より先に届く（同じ経路で順番が保たれる）ので、`rescanning` が戻る時点で行は新しい状態になっている。
- `aria-label`: apply → `Apply runes: Highest Win` / `Apply runes: Most Common`、rescan → `Rescan the page for runes`、読み直し中 → `Rescanning the page`、適用中 → `Applying runes`、それ以外 → `Apply runes`（今と同じ）。
- 行の属性: `data-mode={mode}` を足す。`data-ready`（`mode === "ready"`）、`data-blocked`（先頭の止める理由）、`data-applying` は今と同じ。`data-rescanning="true"` を足す。
- `RunesRow` に `fallbackUrl` と ViewStatus から `view: view ? { url: view.url, failed: view.status === "error" } : null` を渡す。
- Rescan のボタンの見た目: 使えるとき（アクセントの色）と同じ枠で、色は `--warn`（`border-color: var(--warn)`、`color: var(--warn)`、背景は `--bg-3`。ホバーで背景 `--bg-4`）。アイコンは `IconRefresh`（`IconRunes` の代わり）。

### 17.7 IPC・protocol・preload・mock
- protocol（🟡）`src/index.ts`: `RuneRescanRequestSchema = z.strictObject({ viewId: ViewIdSchema })`、`RuneRescanRequest`。`RunesApi` に `rescan(req: RuneRescanRequest): Promise<void>`。`RunesPageStatusSchema.url` の注釈を「違えば renderer は reading とみなす」に直す。`ViewStatusSchema.status` の注釈を §17.8 の定義に直す（値は変えない）。
- `apps/desktop/src/preload.ts`: `rescan: (req) => ipcRenderer.invoke("runes:rescan", req) as Promise<void>`。
- `apps/desktop/src/runes.ts`: `ipcMain.handle("runes:rescan", async (e, raw) => { if (!fromApp(e)) return; const req = RuneRescanRequestSchema.safeParse(raw); if (!req.success || !enabled) return; log.info("runes", \`rescan ${req.data.viewId}\`); await monitor.rescan(req.data.viewId); })`。`createRunesMonitor` に `setTimeout` / `clearTimeout` を渡さない。`setViewEvents` の listener はそのまま `monitor.viewEvent`。
- `apps/web/src/bridge/mock.ts`: `mockRunes` に `rescan: () => new Promise((r) => setTimeout(r, 400))`。

### 17.8 ViewStatus（読み込みの状態）の扱い
- renderer で `ViewStatus.status` を読むのは Runes の行だけ（2026-11-29 に確認）。これからは `error` だけを読む。
- `external-views.ts` の作り方を main frame だけにする（広告で変わらない）:
  - `loading`: attach（URL が変わった / `force`）と、main frame の文書の移動の開始（`did-start-navigation` で `isMainFrame && !isSameDocument`）から、その `did-navigate` か main frame の `did-fail-load` まで。
  - `error`: main frame の `did-fail-load`（code ≠ -3）から、次の main frame の文書の移動の開始まで（今と同じ）。
  - それ以外は `ready`。`did-start-loading` / `did-stop-loading` は使わない。`page-title-updated` と `did-navigate(-in-page)` は今の状態のまま URL・題・Back/Forward を送る（`did-navigate-in-page` は main frame のときだけ送る）。
- 失敗したページでも Chromium のエラーページで `dom-ready` が出て読み取りが走ることがあるが、`page-failed` があるときはページの状態を見ないので、`Build tabs not found` のような誤った理由は出ない。

### 17.9 ペインのヘッダーの作り直し（`ViewerPane.tsx`、`styles.css`、🟢）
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
│ [Build|Counter|ARAM] [Mid ▾]  [◆ Runes · Most Common] ⓘ Lethal Tempo + Res… │
└─────────────────────────────────────────────────────────────────────────────┘
   ident                        enemies（[◉] = 今の相手）     nav          close
   page                         runes（enemies と左端がそろう）
```
**中くらい（480〜759px）— 3 段**（Runes が OFF なら 2 段）
```
┌──────────────────────────────────────────────────────────┐
│ [◉ Yasuo ▾] vs [◉ Ahri ▾]  ◉ ◉ [◉] ◉ ◉                ✕ │
│ [Build|Counter|ARAM] [Mid ▾]             ◀ ▶ ⟳ ⊞QR ↗    │
│ [◆ Runes · Most Common] ⓘ Lethal Tempo + Resolve · Fl…   │
└──────────────────────────────────────────────────────────┘
```
**狭い（< 480px、最小 300px）— 4 段**（Runes が OFF なら 3 段）
```
┌──────────────────────────────┐
│ [◉ Yasu… ▾] vs [◉ Ahri ▾]  ✕ │
│ ◉ ◉ [◉] ◉        ◀ ▶ ⟳ ⊞QR ↗ │   ← 入らないアイコンは丸ごと隠す（途中で切らない）
│ [Build|Counter|ARAM] [Mid ▾] │
│ [◆ Runes · Most…] ⓘ Lethal…  │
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
- 狭いとき、敵のアイコンが入らなければ、折り返した分は `height: 24px; overflow: hidden` で**丸ごと**隠れる（途中で切れない）。300px・QR あり・5 体なら 4 体見える（全員は Opponent の一覧にある）。
- ヘッダーの高さ（border を除く）: 広い 4.8rem（2 段）、中くらい 7.0rem（3 段）、狭い 9.2rem（4 段）。今はどの幅でも約 8.9rem。全ペインは同じ幅（`PaneStrip` の等分）なので、同じ段の数になり、外部ビューの上端がそろう（今の規則を保つ）。

**敵のピックのアイコン**:
- 出すもの: core の新しい純粋関数 `enemyPicks(match: Pick<MatchState, "phase" | "enemies">): number[]`（`workspace.ts`）= `phase` が `ChampSelect` か `IN_GAME_PHASES` のとき `distinct(match.enemies).slice(0, MAX_ENEMY_PICKS)`、それ以外は `[]`。`MAX_ENEMY_PICKS = 5`。`match.enemies` は theirTeam の順（＝ピックの順）で、LCU が見せるのは**決定（ロック）した敵だけ**（敵のホバーは LCU に出ない）。ブラインドピックでは試合が始まるまで空。Lobby などでは出さない（前の試合の敵を出さない）。
- 今の `quickPicks`（matchup の表の敵、今の相手を除く）と `MAX_QUICK_PICKS` は消し、`enemyPicks` に置き換える（テストも）。Opponent の一覧の「Suggested」（`opponentSuggestions`）は変えない。
- ボタン: `<button type="button" className="enemy-pick" aria-label={\`Set ${name} as opponent\`} aria-pressed={id === viewer.opponentId} title={id === viewer.opponentId ? \`${name} (current opponent)\` : \`Set ${name} as opponent\`} disabled={aram} onClick={() => pickOpponent(id)}>` に `<ChampionIcon id={id} size={20} />`。今の相手も**出して強調する**（前は除いていた）。押す処理は Opponent の一覧で選ぶときと同じ `pickOpponent`（`setOpponent` の 1 つの経路）。今の相手を押しても変わらない（reducer が同じ値を無視する）。
- ViewerPane は `useMatchState()` で MatchState を取る（RunesRow と同じ）。

**Runes の理由の吹き出し**: 広いとき Runes は 2 段目にあり、上にはこのペインの 1 段目とトップバーしか無いので、上向きの空きが狭くなる（約 80px）。吹き出しは**外部ビューの上端（ヘッダーの下端）より下には決して出さない**まま、入らなければヘッダーの上に下へ伸ばす:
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

**変わらないアクセシブルな名前**: `Champion`、`Opponent`、`Close viewer`、`Page type`（group）、`Lane`、`Back`、`Forward`、`Reopen page`、`QR`、`Open in browser`、`Set <name> as opponent`、Runes の行のすべて。**変わるもの**: group `Quick opponents` → `Enemy picks`（参照しているテストは無い）、group `Page navigation` を足す、Runes の行の `.pane-row` クラスを外す。

### 17.10 ファイルごとの変更
| ファイル | 変更 |
|---|---|
| `packages/core/src/runes/scan-script.ts` | §17.4（builder、定数、Promise、settle） |
| `packages/core/src/runes/scan.ts` | スキーマに `settled` / `waitedMs`、`scanDiagnostics` の末尾 |
| `packages/core/src/runes/monitor.ts` | §17.5 に書き直し（タイマーなし、`rescan`、`dirty`） |
| `packages/core/src/runes/readiness.ts` | §17.6（`loading` → `page-failed`、`mode` / `action`、`rescanning`、`RUNE_SCAN_REASONS`） |
| `packages/core/src/runes/test-helpers.ts` | `scanHtml(html, url, opts = { quietMs: 5, capMs: 200 })` を async に、`startScan(dom, opts): Promise<unknown>`、`PICK_TABS_SCRIPT` / `PICK_SUMMARY_SCRIPT`（`PICK_MUTATION_SCRIPT` は 2 つをつなげたもの）、`summaryBlockHtml(html)`、`restoreSummaryScript(blockHtml)`（印のコメントの直後に枠を戻す）、`withAdFrame(html, src = "/ad-frame.html")`、`AD_FRAME_HTML`（`<meta http-equiv="refresh" content="1">` だけ。JS なしで 1 秒ごとに読み込み直す） |
| `packages/core/src/runes/fixtures/*.scan.json` | 作り直す（`settled: true, waitedMs: 0`） |
| `packages/core/src/workspace.ts` | `enemyPicks`、`MAX_ENEMY_PICKS`。`quickPicks`、`MAX_QUICK_PICKS` を消す |
| `packages/core/src/index.ts`（と `runes/index.ts`） | export の追加・削除 |
| `packages/protocol/src/index.ts`（🟡） | §17.7 |
| `apps/desktop/src/external-views.ts`（🔴） | §17.3、§17.8、`SCAN_TIMEOUT_MS = 15_000` |
| `apps/desktop/src/runes.ts`、`preload.ts`（🔴） | §17.7 |
| `apps/web/src/components/RunesRow.tsx`、`runes-placement.ts` | §17.6、§17.9 の吹き出し |
| `apps/web/src/components/ViewerPane.tsx`、`styles.css` | §17.9 |
| `apps/web/src/bridge/mock.ts` | `rescan` |
| `apps/web/src/fixtures.ts`、stories、`storyHelpers.tsx` | §17.11 |
| `packages/hub/src/runes-integration.test.ts` | monitor の deps から `setTimeout` / `clearTimeout` を外す |
| `e2e/electron-runes.spec.ts`、`e2e/electron.spec.ts`、`e2e/storybook.spec.ts` | §17.11 |

### 17.11 テスト
**core の単体（`pnpm test`）**
- `scan-script.test.ts`（新規、jsdom、本物のタイマーで `quietMs: 20, capMs: 400`）:
  1. 変化の無い fixture → `settled: true`、`waitedMs` は 20 以上 400 未満。結果は今の期待値（win）。
  2. `root` の中を 10ms ごとに 300ms 変え続けてから止める → 止めてから 20ms 以上たって resolve（変化が待ちを延ばす）。
  3. 印のコメントは win のまま、タブだけ pick（`PICK_TABS_SCRIPT`）→ 静かでも resolve しない。150ms 後に `PICK_SUMMARY_SCRIPT` → resolve、`build` は pick（`readLolalyticsBuild` で §8.4 の Most Common の値）。
  4. 印のコメントを消した形: 1 回目の読み取り（win）の後、タブだけ pick → 要約が変わるまで待つ。変えなければ上限で `settled: false`。
  5. `root` の中を変え続ける → 上限（400ms）で resolve。
  6. **広告**: `root` の外の `<div id="ad">` の子を 10ms ごとに足し消しし、外の `<iframe>` 要素を作り直し続ける → 1 と同じく `quietMs` 程度で resolve（上限まで待たない）。
  7. `withoutSummary` → 上限まで待ち、結果は `summary-not-found`。`restoreSummaryScript` で戻した HTML は元と同じ結果。
  8. 要約の親を丸ごと置き換える（Qwik の描き直しの代わり）→ 置き換えた後の内容で resolve。
  9. スクリプトは DOM を変えない（前後の `serialize()` が同じ）。
  10. `LOLALYTICS_SCAN_SCRIPT` は 300 / 3000 で作られている。`lolalyticsScanScript` は整数以外・範囲外で throw。
- `scan.test.ts`: `scanHtml` を await に。`.scan.json` の一致（`waitedMs` を 0 にして比べる）。`settled` / `waitedMs` が無い・範囲外 → `scan-failed`。`scanDiagnostics` に `settled=yes waited=`。
- `monitor.test.ts`（書き直し。偽の時計は `now` だけ。読み取りは解決を手で制御できる Promise）:
  1. ON → `targets()` を 1 回ずつ読む。その後、出来事が無ければ何回 flush しても `scans` は増えない。
  2. `dom-ready` → 1 回、`in-page` → 1 回、`input` → 1 回（どれも待ち時間なし）。
  3. **連打**: 読み取りが未解決の間に `input` を 5 回 → 合計 2 回（進行中 1 + 追加 1）。送られる最後の状態は 2 回目の結果。
  4. 進行中に `dom-ready` → 前の結果は送られず（generation 違い）、新しい読み取りはすぐ始まり、その結果が送られる。
  5. **読み込みの出来事は無い**: `viewEvent(id, "loaded" as never)` → 読まない・送らない。
  6. 見えていない（`isTarget` false）で `input` / `dom-ready` → 読まない、送らない。その後 `shown` → 1 回。`dirty` でなく状態があるとき `shown` → 0 回。状態が無いとき `shown` → 1 回。`windowShown` も同じ。
  7. `rescan` → すぐ 1 回、resolve の時点で状態が送られている。進行中に `rescan` → 追加の 1 回が終わってから resolve。OFF・見えていないときは読まない。
  8. `afterApply` → ページの状態を 1 回読み、`scans` +1。
  9. 今あるテストのうち、epoch / generation、`destroyed`、設定 OFF、`dispose`、変化のときだけ送る・ログ、ビルドページでなくなったら消す、throw は失敗、ページの状態のテストはタイマーを外して残す。250ms / 1 秒 / follow-up / `navigated` のテストは消す。
- `readiness.test.ts`: 17 の理由の表（`loading` → `page-failed`）。**reading**: 状態なし / URL が古い / `view: null` + fallback → `mode: "reading"`、`reasons: []`、`icon: null`、`disabled: true`、`detail: "Reading the page…"`、`label: "Runes"`。**ちらつかない**: 同じ URL の `ready` は、入力に読み込みの状態が無いので常に `ready`。**Rescan**: `RUNE_SCAN_REASONS` の 8 つそれぞれ → `label: "Runes · Rescan"`、`action: "rescan"`、`disabled: false`、`icon: "warn"`、`detail` は今の形。未接続 + `summary-not-found` → `action: "rescan"`、理由は 2 つ。`unknown-champion` → `blocked`。`page-failed` → ページの状態を見ない（`summary-not-found` があっても出さない）、`blocked`。`rescanning` → `Runes · Rescanning…`、`disabled: true`。`applying` は今と同じ。
- `workspace.test.ts`: `quickPicks` のテストを `enemyPicks` に（ChampSelect でピックの順、最大 5、重複なし、Lobby / None では空、InProgress では出す）。
- web `runes-placement.test.ts`: 入るとき下端が行の上（`viewport.height - bottom <= anchor.top - 4`）、入らないとき `bottomY <= floorY - 2` で `maxHeight = bottomY - 8`、左右が画面に入る。

**Storybook**（fixture → story → 実装）
- `RunesRow.stories.tsx`: `Loading` を消し、`Reading`（状態なし）、`ReadingKeepsLastResult`（同じ URL の ready = 見た目は `Ready`。読んでいる間も前の結果を出すことの記録）、`Rescan`（= `SummaryNotFound` の形。読み取りの 8 つの理由の story はすべて `Runes · Rescan` になる）、`Rescanning`（`initialRescanning` を足す）、`PageFailed`（`viewStatusOf(..., "error")`）を足す。行の枠は `className="pane-head story-frame" data-runes="true"` に `style={{ gridTemplateAreas: '"runes"', gridTemplateColumns: "minmax(0, 1fr)" }}`。
- `ViewerPane.stories.tsx`: `PaneDemo` に `width`（既定 560）を足す。新規: `HeaderWide`（960px、`champSelectComplete` の 5 体の敵、そのうち 1 体を `setOpponent` で相手に、Runes ready）、`HeaderMedium`（600px）、`HeaderNarrow`（300px）、`HeaderNarrowRunesReasons`（300px、`MultipleReasons` の状態、吹き出しを開く）、`HeaderNoChampSelect`（Lobby: 敵のアイコンなし）、`HeaderAram`（敵のアイコンは押せない）。今の `RunesRow*` の story は残す。
- `e2e/storybook.spec.ts`:
  - **重ならない**: 3 つの幅の story で、`.ph-ident`・`.enemy-picks`・`.nav-group`・`.ph-close`・`.ph-page`・`.runes-row` の箱が 2 つずつ重ならず（交わりの面積 0）、全部 `.pane-head` の中。段の数（上端の y の種類）が 2 / 3 / 4。
  - **敵のアイコン**: `HeaderWide` で `Enemy picks` の中にボタン 5 つがピックの順、今の相手だけ `aria-pressed="true"`。別のアイコンを押す → slot の URL が `/vs/<その敵>/` になり、`aria-pressed` が移る。`HeaderNarrow` で、見えるアイコンはどれも `.enemy-picks` の箱の中に丸ごと入っている（はみ出したものは見えない）。`HeaderNoChampSelect` で `Enemy picks` の group が無い。
  - Runes: `Rescan` story → ボタン `Rescan the page for runes`、文字 `Runes · Rescan`、`aria-disabled="false"`、⚠ あり。押す → `Runes · Rescanning…` → `Runes · Rescan` に戻る。`Reading` → `aria-disabled="true"`、`.runes-detail` が `Reading the page…`、`.runes-status` が無い。`Loading` を参照するテストを消す。
  - 「吹き出しはページの範囲に重ならない」のテストを、`t.y + t.height <= .pane-head の下端`（理由が 1 つの story では `<= 行の上端`）に直す。`HeaderNarrowRunesReasons` でも確かめる。
  - 今の `Set Zed as opponent` のテスト（`screens-app--champ-select-complete`）はそのまま通る。
- スクショ（`e2e/screenshots/storybook/`）を自分で開いて確かめる（300px で読めるか、アイコンが切れていないか、吹き出しの位置）。PR に変更前後を貼る。

**Electron の E2E**
- `e2e/electron-runes.spec.ts`:
  - fixture: Aatrox のページは `withAdFrame(winHtml)`。https の処理で `/ad-frame.html` には `AD_FRAME_HTML` を返し、返した回数を main の `globalThis.__adHits` に数える（テストの中だけ。アプリは変えない。外部ビューのページの中の iframe は fixture の一部で、アプリが iframe を使うわけではない）。
  1. 設定 OFF: 今と同じ（`scans` は 0、`apply` は `disabled`）。
  2. 設定 ON → `data-mode="ready"`、`Runes · Highest Win`。`scans` はちょうど 1。
  3. **広告では何も起きない**: renderer で `.runes-row` の属性の変化を記録する MutationObserver を入れ（`page.evaluate`）、5 秒待つ → `__adHits` は 3 以上増えた、`scans` は増えない、記録は空（`data-mode` は ready のまま一度も変わらない）。
  4. **Reopen（⟳）**: `Reopen page` を押す → 3 秒以内に `scans` がちょうど +1（`dom-ready`）、記録は空（同じ URL なので最後の結果を出し続ける）。
  5. 押す → 今と同じ 3 つの書き込み。`scans` は +1（`afterApply`）。もう一度 → `Already set`。
  6. **タブのクリック（遅れて描き直す）**: テストが入れる click の listener は `PICK_TABS_SCRIPT` をすぐ、`PICK_SUMMARY_SCRIPT` を `setTimeout` 600ms で実行する。`sendInputEvent` で mouseDown → mouseUp → 5 秒以内に `Runes · Most Common`、詳細 `Conqueror + Resolve · Flash + Teleport`。`scans` は**ちょうど +1**（1 回の読み取りが描き直しを待った。途中の `tab-ambiguous` を拾っていれば Rescan のまま止まるので、このテストが落ちる）。その後 3 秒増えない。押す → Most Common の書き込み（今と同じ）。
  7. **壊れたページ**（Darius、`advanceTo(5000)`）: `data-mode="rescan"`、ボタン `Rescan the page for runes`（`aria-disabled="false"`、文字 `Runes · Rescan`）、⚠、詳細 `Rune summary not found · summary-not-found`。吹き出し・Copy diagnostics・Aatrox の `wrong-champion`・`champion-mismatch` は今と同じ。Rescan を押す → `scans` +1、`Runes · Rescan` のまま。テストが `restoreSummaryScript(summaryBlockHtml(winHtml))` を Darius のページで実行 → 1.5 秒待っても `scans` は増えず Rescan のまま（ページの変化だけでは読まない）→ Rescan を押す → `data-mode="ready"`、`Runes · Highest Win`（Darius の行）。ここでは適用しない。
  8. 試合中: 両方の行が `data-blocked="in-game"`。Darius の吹き出しは `In game` の 1 行だけ（ページは直したので）。書き込みが増えないことは今と同じ。
  9. 読み取りの時間の注記は残す（300ms の待ちを含む）。`settled` と `waitedMs` も注記に残す。
- `e2e/electron.spec.ts`: 見えている各ビューの `bounds.y` が、そのペインの `.pane-head` の下端（丸め）と同じ。並んだペインの `.pane-head` の高さがすべて同じ。幅 1500 の窓でペインを 1 / 2 / 3 つにしたとき、段の数が幅のとおり（2 / 3 / 4 段のどれか）。
- ほかの Electron の spec は Runes を使わないので変わらない。

### 17.12 文書の更新（実装者）
- この設計書: §10.1 の先頭に「M-045 で §17.5 に置き換え」と書き、表と上限を §17.5 に合わせて直す。§10.3 の #5 を `page-failed` に。§10.4 の行の置き場所を §17.9 に。§13.1 / §13.3 / §13.4 の該当行を §17.11 に。§14 に §17.14 を足す。実装メモに差異を足す。
- `new-app-spec.md`: §2.2 の Runes の行（`Runes · Rescan`、`Reading the page…`、ヘッダーの 2 段と敵のピック）、§3.9 の事前の検出（`dom-ready`・ページ内の移動・クリックだけ、DOM が落ち着くのを待つ、読み込みの出来事は使わない）と IPC（`runes:rescan`）。§9.1 の未確認に §17.14 を足す。
- `new-app-design.md` の §187 付近（「出来事があったときだけ読み直す」）に「読み込みの出来事は使わない」を足す。
- `progress.md`: Rune import の行に M-045 を足す。ヘッダーの作り直しを書く。
- `next/CLAUDE.md`: 「外部ビューで実行してよいのは core の `LOLALYTICS_SCAN_SCRIPT`（読み取りだけ、isolated world）だけ」の後に「DOM が落ち着くのを待つが、DOM は変えない」を足す。
- decisions.md の M-044 の「事前の検出」の文の後に「（M-045 で改訂）」を足す。

### 17.13 採らなかった案
- **きっかけから固定の 2 秒後に読む**: 根拠の無い待ち時間。本物のページでは短すぎることも長すぎることもある。DOM が落ち着いたことをページの中で確かめるほうが確か。
- **アクションの後の最初の `did-stop-loading` で読む**: `did-stop-loading` は全 frame（広告）の集計なので、「最初の 1 回」が関係の無い広告の更新のことがあり、広告の多いページではとても遅れることもある。しかもタブのクリックや Qwik のページ内の移動では読み込みが起きないので、クリックの後の「最初の 1 回」は何の意味も持たない。（なお、最初の読み込みのときだけは Electron 自身が `executeJavaScriptInIsolatedWorld` をそこまで待たせる。§17.3。私たちはそれに頼らず、聞きもしない。）
- **`did-finish-load`**: main frame の load の出来事は広告の iframe の読み込みを待つ。
- **`did-navigate`（commit）で読む**: その時点では DOM がまだ無い（`dom-ready` を待つ）。
- **`keyUp` もきっかけにする**: 検索欄の入力で読み取りが続く。キーの名前の値（`keyCode`）で絞るのは本物の Electron で確かめられていない。
- **Rescan を押したら読み直して、読めたらそのまま適用**: 何を書くか見えない状態で書くことになる。書き込みは使える状態のボタンを押したときだけ。
- **`webFrameMain.executeJavaScript`**（Electron の待ちが無い）: main world で走るので規則に反する。
- **ヘッダーの段の組み替えを React（幅を測って別の行に描く）で行う**: Runes の行が作り直され、適用中の状態や吹き出しが消える。CSS の grid とコンテナクエリなら要素はそのまま。

### 17.14 未確認（本物の Windows と LoLalytics でだけ確かめられる）
- Electron の `executeJavaScriptInIsolatedWorld` の待ち（§17.3）が、最初の読み込みの後の広告の iframe の更新でも起きるか。起きる場合、クリックの読み取りが広告の更新の終わりまで遅れる（結果は正しい。15 秒で打ち切り）。
- 本物のページで、`rootOf()` が選ぶ枠の中に広告の枠が入っていないか（入っていれば毎回 3 秒の上限まで待つ。`waitedMs` がログと Copy diagnostics に出るので分かる）。
- Highest Win ↔ Most Common の切り替えで Qwik が描き直すまでの時間が 3 秒以内か、印のコメントが切り替えで変わるか（§14 の既存の項目）。
- `dom-ready` の時点で要約の枠が DOM にあるか（SSR のはず。無ければ 3 秒まで待つ）。
- 敵のピックの表示: ドラフトで敵の決定がいつ `theirTeam` に出るか、ブラインドピックでは出ないこと。

### 17.15 実装メモ（M-045 の途中、2026-11-29）
- 実測（Electron 45.2.2、Linux、`executeJavaScriptInIsolatedWorld`）: 待たされるのは**最初の読み込み（main frame の load。sub-frame の読み込みを含む）が終わるまで**だけ。広告 iframe を 3 秒かけて読み込む fixture では、`dom-ready` で呼んだ最初の呼び出しが `did-finish-load`（約 3.0 秒）まで返らなかった。読み込みが終わった後は、広告 iframe が 1 秒ごとに読み込み直していて `isLoading() === true` の間でも、呼び出しは約 1ms で返った（遅い広告 0 / 0.8 / 3 秒のどれでも）。つまり待ちは `isLoadingMainFrame` ではなく「ページの最初の読み込み」にだけ結びつき、広告の更新はクリック後の読み取りを遅らせない。
- 実装済み: §17.8（ViewStatus は main frame だけ、`loading` の理由を廃止して `page-failed` と中立の `Reading the page…`）、§17.9（ヘッダーの作り直し、`enemyPicks`、吹き出しの置き場所）。きっかけの作り直し・DOM が落ち着くのを待つ読み取り・Rescan は、読み取りの方法の見直し（保留）のため入れていない。
- 差異: 敵のアイコンは 300px・QR あり・5 体で 3 体が見える（設計は 4 体）。`did-stop-loading` は ViewStatus には使わないが、monitor の `loaded` のきっかけとして一時的に残している。
