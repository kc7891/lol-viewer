# 新版への移植の進み具合

旧機能インベントリ（git のタグ v0.34.0 の `docs/spec/legacy-inventory/`） の各チェックリストが、新版（`next/`）でどうなったかをまとめる。
設計は [new-app-design.md](./new-app-design.md)、判断は [decisions.md](./decisions.md)。

凡例: ✅ 実装済み（テストあり） / 🔶 一部 / ⏳ 未着手 / ➖ 移植しない（理由の決定番号）

テスト: core / lcu / hub / desktop の単体テスト（Vitest）、Storybook の全 story のスクショと操作の E2E、Electron 本体を偽 LCU で動かす E2E（外部ビューの位置・表示、2 試合目のリセットなど）。

最終更新: 2026-12-01（Tabs・相手の自動設定・Runes の吹き出し。M-049）

## 1. 機能

| 領域 | 状態 | 新版での実装 | 備考 |
|---|---|---|---|
| ウィンドウ（タイトル、1600×900、アイコン） | ✅ | `apps/desktop/src/main.ts` | |
| ページ切り替え（Viewers 既定 / Live Game / Settings） | ✅ | Top bar | 旧版のサイドバーのタブを置き換え（M-008） |
| サイドバー幅の保存 | ✅ | Settings `sidebarWidth` | |
| LCU 接続状態の表示 | ✅ | Top bar | |
| Live Game（起動時に読み込む、Refresh、QR） | ✅ | Live Game ページ | 右クリックメニューではなくバーのボタン。Refresh は設定した URL を開き直す（旧版と同じ） |
| ビューアの追加 / 全部閉じる / 上限 20 / ID 単調増加 | ✅ | `core/workspace.ts` | |
| 追加時の幅の均等割り、幅の変更 | ✅ | ペイン列 | |
| ビューアの表示 / 非表示、閉じる | ✅ | Workspace `toggleHidden` | 行に状態は出さない（M-006） |
| サイドバーの行（アイコン・名前・種別、picked を上に） | ✅ | | |
| Lane / Champion / Enemy laner の選択、モード（Build/Counter/ARAM） | ✅ | Viewer pane | セレクターはアイコンのグリッドに変更 |
| チャンピオン検索（英語・日本語・キー） | ✅ | `core/search.ts` | 前方一致を優先し、部分一致も出す（改善） |
| Enemy laner 候補（対面表の敵 → 他のビューア）と None（未選択のときは自分のレーンの敵を自動で入れる。M-049） | ✅ | `opponentSuggestions` | |
| クイックピック（敵 最大 5） | ✅ | `enemyPicks`（ロックした敵、pick 順。M-045） | アイコンボタン（Enemy team）に変更 |
| URL の組み立て（Build / Matchup / Counter / ARAM、`?lane=`） | ✅ | `core/urls.ts` | Wukong は `wukong`（M-004） |
| CURRENT MATCHUP（5 行、配置規則、DnD、⧉、Refresh） | ✅ | Workspace | ↑↓ は移植しない（M-005） |
| Cooldowns（PoC で追加した機能） | ✅ | Sidebar | 旧版にはない。既定の対象は `YOU` の行の敵（M-028） |
| 試合中のゴールド差と対面表の補正（Live Client Data API、Feature Flag） | ✅ | `core/live.ts`、`core/workspace.ts`、`apps/desktop/src/live-core.ts` | M-025〜M-029。既定オフ。実機のゲームでは未確認。チーム合計の差（`TEAM` 行、M-033）も同じフラグで出る |
| ゲーム内オーバーレイ（Tab を押している間だけ、ゲームの上にゴールド差の表。設定 `inGameOverlay`、M-043） | 🔶 | `apps/desktop/src/overlay-core.ts`、`win-keys.ts`、`overlay-preload.ts`、`main.ts`、`apps/web/src/overlay/` | M-034。Settings の `In-game overlay` で入れる（既定オフ）、Windows だけ。ゲートの単体テスト、Storybook、偽のキーでの Electron E2E は済み。**実機（Windows + 本物の LoL）と Windows CI のパッケージ版では未確認**（設計書 §11） |
| Teams: カスタムロビーのチーム分け（ランクと推定、得意レーン、手動の設定、Discord へのコピー、事前取得とキャッシュ。標準機能、M-043） | 🔶 | `core/teams/`、`apps/desktop/src/teams-core.ts`、`teams.ts`、`apps/web/src/components/teams/`、`scenarios/teams-custom-lobby.jsonl` | M-038、UI は M-040 で Match / People に見直し、M-041 で Match の Add people をモーダルに、M-042 でメンバーの組（`Rosters ▾`、複製を含む）とチーム分けの保存（`☆ Save`、Matchups タブ、`Open in Match`）を追加（行の中のレーンのチップとランクの札、1 案ずつの提案、人の表、好みの JSON の書き出し / 読み込み）。ロビーの人はタブを開かなくても自動で取る。core と desktop の単体テスト、Storybook の操作 E2E、偽の LCU の Electron E2E（自動取得、キャッシュ、提案、コピー、People の追加、好みの書き出し → 消す → 読み込み）は済み。**実機（本物のカスタムロビー、観戦枠、LCU の速さの上限）では未確認**（spec §9.1） |
| Rune import: LoLalytics のビルドページの Highest Win / Most Common（2 つのボタン）のルーン 9 個とサモナースペル 2 個を League Client に設定（設定 `runeImport`（Settings の Rune import、既定 OFF）。ページのデータ（ビューの応答を覗く）から両方のビルドを読む。押せない理由の一覧、Reload、試合中は書き込まない）。ペインのヘッダーは 2 / 3 / 4 段のグリッドで、敵のピックのアイコンつき | 🔶 | `core/runes/`（`lolalytics-state.ts`、`intercept.ts`、`monitor.ts`、`readiness.ts`）、`packages/lcu`（書き込み 3 つとフェーズ・ポートの門）、`tools/fake-lcu`（`acceptWrites`）、`apps/desktop/src/runes.ts`、`apps/desktop/src/lolalytics-intercept.ts`、`apps/web/src/components/RunesRow.tsx`、`ViewerPane.tsx`、`scenarios/rune-import.jsonl`、`e2e/lolalytics-server.ts` | M-044、M-045。単体・統合・Storybook・偽 LCU とローカルの https サーバーの Electron E2E（フラグ、覗き見、予備の取得、広告、サイト内の移動、データの無いページと Reload、debugger が外れたとき、書き込み、試合中）は済み。**実機（本物の League Client と LoLalytics）では未確認**（spec §9.1、設計書 §14、§17.19） |
| Counter picks（見出しは Counter）: 得意ピックの登録（レーンごと 10 体、設定 `favoritePicks`）と、敵のピックへのカウンター候補の、レーンごとに 1 行（各 15 体）のサイドバー表示（期間 `Patch` / `7d`。薄いデータは自動で 7d、予想レーンの行を YOU で強調、得意ピックは金の枠、設定 `counterPicks` 既定 ON） | 🔶 | `core/counters/`、`apps/desktop/src/counters.ts`、`counters-core.ts`、`CounterPicksSection.tsx` | M-048。裏のビューで敵のビルドページ（1 体 1 ページで全レーン）を開いて読む（直接取得はしない）。試合の後は取り直さない（M-050）。キャッシュは 12 時間（M-051）。本物の LoLalytics での確認は未 |
| LCU 接続（プロセスのコマンドライン、lockfile、Basic 認証、TLS はループバックだけ緩める） | ✅ | `packages/lcu` | |
| 再接続とバックオフ（上限 60 秒）、手動 Reconnect | ✅ | `startLcuConnector` | |
| ポーリング間隔、ウォッチモード、10 体そろった後の一時停止 | ➖ | | WAMP 購読に置き換え（M-010） |
| 検知: 自分のピック、敵ピック、新しい試合、試合中のチーム、ARAM | ✅ | `core/reducer.ts` | |
| 自分のピック → picked ビューア（左端、変化のたびに追加） | ✅ | Workspace | M-002 |
| 敵ピック → 保留リスト → Counter ビューア | ✅ | Workspace | |
| 新しい試合で全ビューアを閉じる | ✅ | Workspace | M-001 |
| Settings: URL 5 つ（保存・検証・リセット） | ✅ | Settings ページ | 保存失敗で値を変えない（M-016）。https 以外は保存させない。ホストは自由（M-023）。保存すると開いているビューアも開き直す（M-021） |
| Settings: UI サイズ（すぐ反映）、QR | ✅ | | M-012、M-009 |
| Settings: In-game overlay カード（スイッチと位置） | ✅ | `core/settings.ts`、Settings の `In-game overlay` カード | M-043 で Feature Flag の仕組みをやめた（Live game data と Teams は標準機能）。即保存・即反映 |
| Settings: Debug（対面表へ手動追加） | ✅ | | |
| Settings: LCU check（LCU の API の確認用レポート） | ✅ | M-039。実際の League Client での確認は持ち主が行う | |
| QR | ✅ | ペインの QR ボタン | 常時表示はしない（M-009） |
| 外部ページ: 許可ホスト外は既定ブラウザ、ポップアップ、右クリックメニュー、戻る/進む | ✅ | `ExternalViewManager` | M-013 |
| チャンピオンデータの生成（1 本化、Wukong、レーン適性のマージ、週次更新） | ✅ | `tools/champion-data` | M-004、M-015 |
| アイコンのキャッシュ | ➖ | Data Dragon の CDN を `<img>` で読む（Chromium の HTTP キャッシュに任せる） | 独自のディスクキャッシュは作らない（M-017） |
| 試合データの記録（PoC で追加した機能） | ✅ | `packages/recorder` | |

## 2. 配布・運用

| 領域 | 状態 | 備考 |
|---|---|---|
| インストーラ（ユーザー単位、ワンクリック） | ✅ | PoC で Windows CI まで確認済み（`next-ci.yml`） |
| バージョン表示 | ✅ | `app.getVersion()`（Settings > Version） |
| 更新確認・自動更新 | ✅ | `apps/desktop/src/updater.ts`、`update-core.ts`、Settings > Version、Top bar の点。Windows CI で 0.0.1 → 0.0.2 の更新（確認 → ダウンロード → サイレントで入れ替え → 再起動）を確認済み |
| リリースの自動化（Conventional Commits → タグ → Release → インストーラ） | 🔶 | 実装済み（`next-release.yml`、`next-windows.yml`、`tools/release`。タグ `app-vX.Y.Z`、prerelease、固定の `app-latest`。旧版 `release.yml` は `v[0-9]*` だけを見る）。ビルドと検証は Windows CI で確認済み。公開ジョブ（タグ、Release、`app-latest`）は main で初回実行するまで未確認 |
| ログ（デバッグ時のファイル出力） | ✅ | `--debug` / `LOL_VIEWER_DEBUG=1` / 実行ファイル名に debug。起動ごとに 1 ファイル、最新 10 個を残す |
| 多重起動の防止 | ✅ | 2 つ目の起動は既存のウィンドウを前面に出して終了する |
| メニューバー | ✅ | 出さない（旧版と同じ。既定メニューの Reload で UI が再読み込みされるのを防ぐ） |
| commit-msg フック、Dependabot、Actions の SHA 固定 | ✅ | リポジトリ共通のものを使う。Dependabot は `next/` の npm もセキュリティ更新だけ対象。通常の更新は週次の PR（`next-deps-refresh.yml`、M-047。メジャーは手動）。`next/` 向けの定期的な脆弱性監査は無い |

## 3. 実機で確認が必要なこと

CI と Linux の Xvfb では確かめられないもの。Windows 実機で人間が確認する。

- 本物の League Client への接続（プロセスのコマンドラインからの接続情報の取得、https/wss、自己署名証明書）。
- 実際の試合での自動検知（ホバー、ロック、ドッジ、ARAM、試合中のチーム補完）。
- Rune import（M-044）: 本物の League Client への書き込み（ルーンページの表示、PUT、ページ数、スペルの PATCH）と、本物の LoLalytics（`q-data.json` と URL の変化の順番、service worker、bfcache、vs・ARAM ページのデータの形）（spec §9.1、設計書 §14）。
- Counter picks（M-048）: 本物の LoLalytics の敵のビルドページ（`enemy` / `enemy_h` の形は 2026-11-30 に Ekko で確認済み。裏のビューの読み込みが止められないか、広告やサービスワーカーとの相性、`?lane=` ごとの見出しの `lane`）（設計書 §2）。
- Teams（M-038）: 本物のカスタムロビー（観戦枠の要素の形、観戦枠の人の取得）、本物の LCU が断る速さと速さの調整、推定ランクにかかる時間、`recently-played-summoners` の日時の形、Windows でのキャッシュの書き込み（spec §9.1）。
- 試合中のゴールド差と対面表の補正（Live Client Data API、フラグ ON）: 本物のゲームの 2999（自己署名 https、Vanguard 環境）、`position` の中身（ブラインド / ARAM / カスタムで空か、ロール交換）、日本語クライアントの `championName`、ロード画面中の応答、Smite の内部名、ミラーでの自分のチーム判定（M-025〜M-029、spec §9.1）。
- u.gg の表示。検証環境（データセンターの IP）からは Cloudflare に「blocked」と表示されるため、Live Game と ARAM ページの見た目はまだ確認できていない。lolalytics は Electron の E2E で実ページの表示まで確認済み。
