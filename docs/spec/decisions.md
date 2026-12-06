# 移植方針の決定事項

旧版（PyQt6 版 `v0.33.1`）から新版へ移植するときの判断を記録する。
旧機能インベントリ（git のタグ v0.34.0 の `docs/spec/legacy-inventory/`） で「要判断」としていた項目のうち、決まったものをここに書く。
新しく決めたことは末尾に追記する。決定を覆すときは、元の項目を消さずに「改訂」を追記する。

| ID | 決定 | 区分 | 関連する旧インベントリの項目 |
|---|---|---|---|
| M-001 | 新しい試合が始まったら、手動で開いたものも含めて全ビューアを閉じる | 旧仕様を維持 | README §5.2 B12 / 01 §7.4 |
| M-002 | 自分のピックやレーンが変わるたびに「picked」ビューアを追加する（重複を排除しない） | 旧仕様を維持 | README §5.2 B11 / 01 §7.2 / 03 §4.2 |
| M-003 | 旧版のユーザーデータや環境は引き継がない | 新版の方針 | README §4 / 04 §4.4 |
| M-004 | Wukong の内部表現は `wukong` に統一する。`MonkeyKing` は Riot 公式 API とのやり取りでだけ使う | 新版の方針（旧版の意図を明文化） | README §5.2 B2/B3 / 03 §9-11 |
| M-005 | 対面表の ↑↓ 並べ替えボタンは移植しない（ドラッグ&ドロップだけ） | 旧仕様を維持（事実確認済み） | README §5.1 D4 |
| M-006 | サイドバーの行には、非表示状態や対面（`vs X`）を表示しない（旧版の見た目どおり、チャンピオン名と種別だけ） | 旧仕様を維持 | README §5.2 B1 / 02 §0-4 |
| M-007 | 新版は `next/`（Electron + TypeScript + React の PoC）を土台にして作る | 新版の方針 | README §1 |
| M-008 | 見た目と操作方法は旧版を再現しない。機能（挙動）は移植し、UI は [new-app-design.md](./new-app-design.md) §4 で新しく設計する | 新版の方針 | 01 / 02 の見た目の指定すべて |
| M-009 | QR は常時重ねて表示せず、ペインの「QR」ボタンで外部ビューと入れ替えて表示する。設定「QR」はボタンの表示/非表示にする | 新版の方針 | 02 §3 |
| M-010 | LCU はポーリングではなく WAMP の購読で受け取る。ポーリング間隔、ウォッチモード、10 体そろった後の一時停止は移植しない。Refresh は全パスの GET し直しで代える | 新版の方針 | 03 §1, §7 |
| M-011 | 対面表・ビューア一覧・保留中の敵ピックは renderer の Workspace（core の純粋 reducer）で持つ。hub の MatchState は LCU の事実だけを持つ | 新版の方針 | 01 §6-7 |
| M-012 | UI サイズの変更はすぐに反映する（再起動を求めない） | 改善 | 02 §1.6 |
| M-013 | ページ内の移動を現在の URL として扱う（QR、既定ブラウザで開く）。戻る/進む/再読み込みをペインに出す | 改善（B15） | 02 §7.3 |
| M-014 | 設定はアプリの `localStorage` に保存する（形式は自由。M-003） | 新版の方針 | 01 §10 |
| M-015 | レーン適性データ（`champion_lane.csv`）は `next/tools/champion-data/` に移し、新版のチャンピオンデータ生成処理（1 つ）でマージする | 新版の方針（M-004 の生成処理の一本化） | 03 §11 |
| M-016 | 旧版の不具合 B4・B5・B13・B19 は再現しない（保存に失敗したら値を変えない、URL を保存したら Live Game を開き直す、UI サイズはどこにも同じに効かせる、Feature Flag の掃除で保存値を消さない） | 改善 | README §5.2 |
| M-017 | チャンピオンアイコンの独自のディスクキャッシュは移植しない。Data Dragon の URL を `<img>` で読み、Chromium の HTTP キャッシュに任せる | 新版の方針 | 03 §10.4 |
| M-018 | 新版のリリースは `app-vX.Y.Z` のタグで、旧版と同じリポジトリの GitHub Releases に出す。旧版の `release.yml` は `v[0-9]*` のタグだけを見るようにする | 新版の方針 | 04 §1, §5 |
| M-019 | 新版の Release は旧版から乗り換えるまで prerelease にする（旧版の更新確認 `/releases/latest` に出さない） | 新版の方針 | 04 §1.2 |
| M-020 | 新版の自動更新は electron-updater の generic provider で、固定の Release `app-latest` の `latest.yml` を見る。起動時は確認だけ、ダウンロードと適用はユーザーの操作で行う | 新版の方針（旧版の UX を維持） | 04 §1 |
| M-021 | URL テンプレートを保存したら、開いているビューアも新しいテンプレートで開き直す（旧版は「開く時点」の値で、開いているものは変わらない） | 改善 | 01 §5 |
| M-022 | インストーラはワンクリック・ユーザー単位（`%LOCALAPPDATA%\Programs`）にし、言語選択、全ユーザーへの昇格、インストール先の選択は出さない（PoC で、保護されたフォルダを選べてしまい書き込みに失敗した問題への対処） | 新版の方針 | 04 §4 |
| M-023 | Settings の URL テンプレートは、空欄と「https 以外」を保存させない。ホストは制限しない（2026-11-23 に改訂。当初は lolalytics.com / u.gg のみ。op.gg など他のサイトも使いたいため。外部ビューはサンドボックスで preload も Node もなく、危険は低いと判断） | 改善 | 01 §8.1 |
| M-024 | Wukong のレーン適性はジャングル（`champion_lane.csv` の `wukong,0,5,0,0,0`）。M-004 の「レーン適性が top=5」を改訂する | 改訂（M-004） | 03 §11 |
| M-025 | 試合中（`InProgress`）だけ、Live Client Data API（`127.0.0.1:2999/liveclientdata/playerlist`）を 2 秒ごとに GET する（M-010 の例外）。Feature Flag `liveClientData` の後ろに置き、既定は OFF。OFF なら 2999 に問い合わせない（記録機能は従来どおり別）。切り替えは再起動なしで効く | 新版の方針（M-010 の例外） | 03 §2.1, §12（Live Client Data API は旧版では設計書だけ） |
| M-026 | 推定ゴールドは「アイテムの Data Dragon `gold.total` × 個数の合計」。消費して無くなるアイテム（`consumed: true`。ポーション、コントロールワード、エリクサーなど）は 0、トリンケットは元から 0。表に無い ID だけ Live Client の `price × count`（`consumable` なら 0）で代える | 新版の方針 | — |
| M-027 | 試合中の位置（`position`、空なら Smite ⇒ jungle）で対面表を直す。直すのは「その側の割り当てが前回直したときと変わったとき」だけ（ふつうは試合ごとに 1 回）。その後のユーザーの入れ替えは保つ。表から消すことはしない | 新版の方針（§3.4 の規則の追加） | 01 §7 |
| M-028 | Cooldowns の既定の対象は、`YOU` の行の敵 → 自分のレーンの行の敵 → 対面表の最初の敵、の順 | 改善（§2.2 の改訂） | — |
| M-029 | Live Client のデータから「自分のチーム」を決めるのに名前（Riot ID）を使わない。自分のチャンピオン、次に MatchState の味方・敵との一致で決める。決まらなければ試合中のデータを使わない | 新版の方針（個人情報） | — |
| M-030 | 旧版の更新チャンネルで、旧版のユーザーを新版へ移行する。旧版の最後のリリースは、新版のインストーラを同梱した移行用ブートストラッパー（`migrate-to-next.iss`）を `lol-viewer-setup.exe` として配る。設定は引き継がない（M-003） | 新版の方針 | 04 §1 |
| M-031 | 試合中のデータ（ゴールド差・レベル差）は試合が終わっても残す。消すのは、次の試合（ChampSelect に入る）、ChampSelect を経ずに次のゲームが始まったとき（`Reconnect` からの復帰は除く）、Feature Flag を OFF にしたとき。M-025 の「`InProgress` 以外になると消える」を改訂する | 改訂（M-025） | — |
| M-032 | 旧版のアプリ、CI、ドキュメントを削除する。`release.yml` は月次のブートストラッパー更新だけにし、タグもリリースも作らない。旧版のソースは git のタグ `v0.34.0` に残す | 新版の方針 | 04 §1 |

---

## M-001 新しい試合で全ビューアを閉じる
- 旧版の挙動（`main_window.py:1504-1508`）をそのまま仕様にする。
- 新しい ChampSelect が始まると、全ビューア（ユーザーが手で開いたものを含む）、CURRENT MATCHUP、保留中の敵ピックをクリアする。

## M-002 ピックやレーンが変わるたびに picked ビューアを追加する
- 旧版の挙動（`main_window.py:2299-2355`、`lcu_detector.py:1088-1099`）をそのまま仕様にする。
- チャンピオンセレクト中に（ホバーを含む）チャンピオンやレーンが変わるたびに、左端へ新しい picked ビューアを作る。前のビューアは残す。
- 試合中にはピックが変わらないので、これで問題はない。ホバーとロックの区別も不要。

## M-003 旧版のデータを引き継がない
旧版のユーザーデータ、インストール環境との互換は考えない。そのため次の作業は**不要**になる。
- QSettings（`HKCU\Software\LoLViewer\LoLViewer`）の設定値（カスタム URL、UI サイズ、QR 設定、サイドバー幅など）の読み込みや変換。
- アイコンキャッシュ（`%LOCALAPPDATA%\LoLViewer\cache\champion_icons`）の保存先や形式との互換。
- WebEngine のプロファイル（Cookie など）の引き継ぎ。旧版で `setApplicationName` を呼ばずに保存先を固定していた配慮（03 §10.4）も、移植の要件にしない。
- Inno Setup の AppId（`{8F7A2B3C-...}`）の引き継ぎ。旧版の上から入れるアップグレードや、旧版のアンインストール連携も考えない。
- 旧版の自動更新（nightly.link / GitHub Releases）から新版へ乗り換える経路。

一方、**機能としての挙動**は引き続き移植の対象になる。設定項目と既定値、キャッシュの仕組み、アンインストール時の挙動などがこれに当たる。保存場所や形式は新版で自由に決めてよい。

## M-004 Wukong の扱い
### 方針
- アプリ内部のキー、表示サイト（lolalytics / u.gg）の URL、レーン適性データ（`champion_lane.csv`）では `wukong` を使う。
- `MonkeyKing` を使うのは Riot 公式 API との境界だけにする。境界で**一度だけ** `wukong` と相互に変換する。
  - Data Dragon: `champion.json` のキーと `id` が `MonkeyKing`（数値 key は `62`）。アイコンの URL も `.../img/champion/MonkeyKing.png` でなければならない。
  - LCU: `championId` は数値の `62`。旧版は Data Dragon の対応表で ID を `MonkeyKing` に変換し、そのあと `Wukong` に読み替えている（`lcu_detector.py:283-289`）。

### 旧版の実際の挙動（2026-11-22 に、旧コードをヘッドレスで実行して確認）
旧版の意図は上の方針と同じで、**リリースビルドでは、通常の経路は正しく `wukong` で lolalytics を開いている**。確認に使った手順は次のとおり。
- リリースビルドと同じ手順で `scripts/fetch_champions.py` を実行して `champions.json` を作った。キーは `wukong`、`id` は `MonkeyKing`、lanes は top=5 になった。
- 旧版の `MainWindow` をヘッドレスで起動し、各経路で実際に開かれる URL を記録した。

| 経路 | リリースビルド（json を作り直したもの） | リポジトリにコミットされた json（開発時に `python main.py` で起動した場合） |
|---|---|---|
| LCU で自分のピックを検知 | `/lol/wukong/build/?lane=top`（正しい） | 正しい |
| セレクターでチャンピオンを選ぶ | `/lol/wukong/build/`（正しい） | `/lol/monkeyking/build/`（404） |
| セレクターで Opponent を選ぶ | `/lol/ahri/vs/wukong/build/`（正しい） | `monkeyking`（404） |
| **クイックピックで Opponent を選ぶ** | **`/lol/ahri/vs/monkeyking/build/`（404）** | `monkeyking`（404） |
| アイコン | `MonkeyKing.png`（正しい） | 正しい |
| レーン適性 | top=5（正しい） | 全部 0（CSV のキー `wukong` と一致しない） |

lolalytics を実際のブラウザ（Playwright）で開いた結果: `/lol/ahri/vs/wukong/build/` は 200 で正しく表示された。`monkeyking` を使った URL は「404 Resource Not Found」になった。

### 注意点（新版で同じ問題を作り込まないために）
1. **旧版の通常の経路は正しい**: リリースビルドでは、LCU で検知した場合もセレクターで選んだ場合も `wukong` になる。
2. **旧版に残っていたバグ（PR #162 で修正済み）**: CURRENT MATCHUP のクイックピックで Wukong を Opponent に設定すると、URL が `monkeyking` になり 404 になっていた（リリースビルドでも発生）。
   - 原因: `_resolve_champion_id()`（`widgets/viewer_widget.py:472-477`）が、`champions.json` のキーではなく `id` フィールド（Data Dragon の ID の `MonkeyKing`）を小文字にして返している。
   - キーと `id` を小文字にしたものが異なるのは Wukong だけなので、他のチャンピオンでは表面化しない。
   - 修正: `ChampionData.get_champion_key()` を追加し、`_resolve_champion_id()` が champions.json のキーを返すようにした。テスト `test_wukong_quick_pick_opens_wukong_matchup_url` と `test_quick_pick_id_matches_selector_key_for_every_champion` を追加した。
3. **json が 2 種類あった（PR #162 で修正済み）**: リポジトリの `champions.json`（週次の workflow が作る）はキーが `monkeyking` のままだった。正しくなっていたのは、リリースビルドの直前に `fetch_champions.py` が作り直していたからにすぎず、開発時に起動するとセレクターとレーン適性も壊れていた。
   - 修正: `update-champions.yml` の生成処理にも `monkeyking` → `wukong` の改名を入れ、コミット済みの `champions.json` のキーを `wukong`（lanes は CSV どおり top=5）に直した。データの形を固定するテスト `test_wukong_uses_wukong_key_and_monkeyking_only_for_data_dragon` を追加した。
   - 修正後、旧コードをヘッドレスで再実行し、上の表のすべての経路が `wukong` になることを確認した。
   - 生成処理が 2 つある状態（B3）自体は残っている。新版では 1 つにする。
4. **テストが誤った値を固定していた**: `tests/test_viewer_quick_opponent.py` は `"Wukong"` → `"monkeyking"` を正としていた。PR #162 で、リリースビルドと同じ形（キー `wukong`）の json を使って `wukong` を期待するテストに直した。
5. 移植のときは「`id`（Data Dragon の ID）」と「内部キー」を取り違えないこと。URL には必ず内部キー（`wukong`）を使う。

### 新版での要件
- チャンピオンデータを生成する処理は 1 つにする。キーは `wukong` に変え、Data Dragon の ID（`MonkeyKing`）は境界の変換用の別フィールドとして持つ。アイコン URL は Data Dragon の ID で組み立てる。
- 名前解決（LCU の ID、英語名、日本語名、キー）は、どの経路でも内部キー `wukong` を返す。
- 回帰テスト: セレクター、クイックピック、LCU 検知のどの経路でも URL に `wukong` が入ること。レーン適性が top=5 になること。

## M-005 ↑↓ 並べ替えボタンを移植しない
- PR #114 で ↑↓ ボタン（`_matchup_move_ally` / `_matchup_move_enemy`）とそのテストを意図的に削除し、ドラッグ&ドロップ（#112）に置き換えている。
- 旧版の設計書 `docs/design/matchup-list.md` と `docs/features.md`（どちらも削除済み。git のタグ v0.34.0 にある）に残っていた ↑↓ の記述は古い。
- 使われずに残っている `_matchup_swap_enemies` も移植しない。

---

## M-006 サイドバーの行に非表示状態や対面を表示しない（旧 Q-001）
- 旧版では `ChampionViewerWidget.get_display_name()` が `"Ahri | build | picked | vs Zed"` のような文字列を作る。非表示のビューアには、さらに `main_window` が `"[Hidden] "` を前に付けて、サイドバーの行ウィジェットに渡している（`main_window.py:2209-2211`）。
- しかし行ウィジェット（`ViewerListItemWidget`）はこの文字列を**使わず**、`current_champion.title()`（例 `Ahri`）と種別（`BUILD` など）の 2 行だけを表示している（`widgets/viewer_list_item.py:29-80`）。
- PR #114（2026-03-01）は `get_display_name()` に `vs <対面>` を追加した。ところが、行ウィジェットはその前のサイドバー再デザイン（#72 系）の時点で既にこの文字列を無視していた（#116 の差分に、無視したままのコードが前後の文脈として写っている）。そのため `vs X` は**画面に出たことがない可能性が高い**。
- その結果、旧版では次のことがサイドバーから分からない。
  - ビューアが非表示になっていること。ホバーしたときに出る −/+ のグリフでしか判別できない。
  - Build ビューアの対面が誰か。
- **決定（2026-11-22）: 表示しない。** 旧版の画面どおり、チャンピオン名と種別（BUILD/COUNTER/ARAM）の 2 行にする。`get_display_name()` 相当の文字列（`picked`、`vs X`、`[Hidden]`）は移植しない。

---

## M-007〜M-016 新版の方針（2026-11-22）
- 理由と詳細は [new-app-design.md](./new-app-design.md) に書いた。要点だけここに残す。
- **M-009（QR）**: Electron の外部ビュー（WebContentsView）はネイティブで最前面に描かれるので、HTML の QR を上に重ねられない。旧版のように常に見せるには外部ビューを縮めるしかなく、ページが狭くなる。そこでボタンで切り替える形にした。
- **M-010（WAMP）**: イベントが来たときだけ処理するので、ポーリング間隔やウォッチモード（10 体そろった後に間隔を延ばす仕組み）は目的ごと不要になる。検知の規則（新しい試合、自分のピック、敵ピック、試合中のチーム）は MatchState の reducer で旧版どおりに再現する。
- **M-011（Workspace）**: 「一度置いたら自動で消さない」「ドラッグで入れ替えたら保持する」といった対面表の規則は、ユーザー操作の履歴に依存する。LCU の事実（MatchState）と分けて renderer 側の純粋 reducer に置くと、どちらも単体でテストできる。

## M-024 Wukong のレーン適性をジャングルにする（M-004 の改訂、2026-11-23）
- 持ち主が main の `champions.json` で Wukong を top=5 から jg=5 に直した（コミット `1637743`）。元データの `champion_lane.csv` とテストが top=5 のままだったため、旧版のテスト `test_wukong_uses_wukong_key_and_monkeyking_only_for_data_dragon` が main で失敗していた。週次の自動更新でも top=5 に戻ってしまう状態だった。
- **決定: ジャングルに揃える。** 旧版と新版の `champion_lane.csv` を `wukong,0,5,0,0,0` にし、旧版のテスト、新版の生成データ（`next/packages/core/data/champions.json`）とテストを合わせた。
- M-004 の「回帰テスト: レーン適性が top=5 になること」は「jungle=5 になること」と読み替える。キーを `wukong` にする方針（M-004 の本体）は変わらない。

## M-025〜M-029 試合中のゴールド差と対面表の補正（2026-11-23）
- 設計と理由は [live-matchup-design.md](./live-matchup-design.md)。要点だけここに残す。
- **M-025（ポーリング）**: LCU（WAMP）には試合中のアイテムやレベルが流れてこない。試合中のゲームが自分で出している Live Client Data API（ローカル、認証なし、GET だけ）を読むしかなく、イベントの購読も無いのでポーリングにする。M-010 の「ポーリングしない」は LCU についての決定で、これはその例外。
  - 読むのは `/liveclientdata/playerlist` の 1 つだけ。間隔は 2 秒。フェーズが `InProgress` で、かつ Feature Flag `liveClientData` が ON の間だけ動かす。ロード画面の間の 404 や接続失敗は「まだ無い」として黙って次を待つ。
  - Feature Flag は renderer の設定（`localStorage`）にあり、IPC（`live:set-enabled`）で main に伝える。main の既定は OFF なので、renderer が ON と言うまで 1 回も問い合わせない。
  - 記録機能（Settings > Record session）の Live Client の読み取りは、ユーザーが明示的に始める別の操作なので、このフラグに関係なく従来どおり動く。
- **M-026（ゴールド）**: Live Client の `items[].price` は、意味（単体の値段か、合成の差額か）が文書化されておらず実機で確かめていない。Data Dragon の `gold.total` は合成元を含む総額で、どの版でも意味が同じ。`pnpm champion-data`（M-015 の 1 本化した生成処理）で `packages/core/data/items.json` を作る。
- **M-027（補正）**: 位置は試合が始まってから変わらないので、「割り当てが変わったときだけ」直せば実質 1 回になり、そのあとユーザーがドラッグで直した並びを次のポーリングで壊さない。同じレーンを 2 人が名乗ったら、そのレーンは直さない。Refresh（⟳）は事実から置き直すので、補正もやり直す。
- **M-028（Cooldowns）**: ブラインドや ARAM では自分のレーンが null なので、これまでは最初の敵（たいてい TOP）になっていた。`YOU` の行を見れば、補正やユーザーの入れ替えにも従う。
- **M-029（名前を使わない）**: `activeplayername` は名前の文字列そのものを返し、記録機能の伏せ方（キー名で伏せる）では伏せられない。チャンピオンで決めれば名前は要らない。playerlist の名前は core の `toLcuEvent` で捨て、MatchState には入れない。

---

## M-030 旧版のユーザーを更新チャンネルで新版へ移行する（2026-11-23）
- 旧版は GitHub の `/releases/latest` の `tag_name` を見て、nightly.link の `lol-viewer-setup.zip`（`release.yml` の成果物 `lol-viewer-setup`）をダウンロードし、中の最初の `.exe` を `/NORESTART /DIR=<旧インストール先>` で実行する。インストール済みの旧版の更新処理は変えられない。
- **決定: 同じファイル名・同じ起動方法の「ブートストラッパー」を配る。** `migrate-to-next.iss` が `lol-viewer-setup.exe` を作り、`app-latest` から取った最新の新版インストーラ（`lol-viewer-next-setup-*.exe`）を同梱する。実行すると新版をインストールし、成功したときだけ旧版を静かにアンインストールする（HKCU、HKLM の順で `{8F7A2B3C-…}_is1` を探す）。新版のインストールに失敗したら旧版は残す。`/DIR` は `CreateAppDir=no` で無視する。ユーザー単位（`PrivilegesRequired=lowest`）のまま動かし、新版が本人のユーザーにインストールされるようにする。
- リリース本文の先頭に移行の案内（日本語と英語）を置く。旧版は本文の先頭 200 文字しか表示しないため、短い一文から始める。
- nightly.link の成果物は保持期間が 90 日なので、`release.yml` に月次の `schedule` を足し、期限が切れず、常に最新の新版を同梱するようにする。スケジュール実行ではタグもリリースも作らない。
- 設定は移行しない（M-003）。PR では `windows-build.yml` が、旧版の最新リリースを入れた上でブートストラッパーを実行し、新版が入って旧版が消えることを確かめる。
- 旧版のソース（`lol-viewer.iss`、spec、Python コード）はこの変更では消さない（M-032 で削除した）。

---

## M-031 試合が終わってもゴールド差を残す（M-025 の改訂、2026-11-23）
- 持ち主の要望: 試合の結果を振り返れるよう、ゴールド差は試合後も見えていてほしい。次の試合のピックが始まったら消えればよい。
- **決定:** reducer は `InProgress` を出ても `live` を最後の値のまま凍らせる（作り直さない。ロビーで自分の情報が消えても、チームの判定は変わらない）。ポーリングは従来どおり `InProgress` の間だけ。
  - 消すのは次の 3 つ: 新しい試合（`startNewMatch`。ChampSelect に入る、ドッジして次のロビー）、ChampSelect を経ずに `InProgress` に入ったとき（アプリを試合中に起動した、など。直前のフェーズが `Reconnect` なら同じ試合の再開なので消さない）、`live-players: null`（Feature Flag を OFF にした）。
  - 切断（`disconnected`）では消さない（味方・敵の一覧と同じく、直前の表示を保つ）。
  - Live Client API が無くなったこと（記録やシナリオの `Delete`）は無視する。実際のポーラーも 404 を報告しないので、両者の動きをそろえた。

---

## M-032 旧版のアプリ、CI、ドキュメントを削除する（2026-11-23）
- M-030 の移行（旧版の最後のリリース v0.34.0）が済んだので、旧版の Python コード、PyInstaller と Inno Setup の設定、依存関係の固定ファイル、旧版のテストとスクリプト、旧版専用のワークフロー（`python-tests.yml`、`update-champions.yml`、`lock-refresh.yml`）、旧版のドキュメント（`docs/architecture.md`、`docs/features.md`、旧版の設計書、`legacy-inventory/`）、リポジトリ直下の Python 向けルール（`claude.md`）を削除した。
- **`release.yml` は、ブートストラッパーの月次更新だけにする。** 旧版に埋め込まれた nightly.link の URL（`workflows/release/main/lol-viewer-setup.zip`）が指すので、ファイル名は変えない。タグもリリースもバージョン更新もしない。`push`（`migrate-to-next.iss` と `release.yml` の変更時）、`workflow_dispatch`、月次の `schedule` で `lol-viewer-setup` の成果物を作り直す。
- `windows-build.yml` は、旧版 v0.33.6 を入れた上でブートストラッパーを実行する移行の確認だけを残し、`migrate-to-next.iss` と関連ワークフローの変更時にだけ動かす。
- 旧版のソースは git のタグ `v0.34.0` に残してある。旧インベントリ（01〜04）もそこで読める。

---

## M-033 チーム合計のゴールド差を出す（2026-11-23）
- 持ち主の要望: レーンごとの差だけでなく、チーム全体でどれぐらい差があるかも見たい。
- **決定:** Matchup の 5 行の下に `TEAM` 行を足し、両チームのアイテムゴールドの合計とその差（味方 − 敵）を出す（`teamLiveDiff`）。
  - 合計は `MatchState.live` の全員で数える。表に置けなかった人（チャンピオンが表に無い、など）も含める。行の差の合計とは一致しないことがある。
  - 合計は `21.1k` のように常に小数 1 桁（`formatGold`）。差の書式（`formatGoldDiff`）だと 20k を超えると整数の k になり、両チームが同じ数字に見えるため。
  - 出す条件は行の差と同じ Feature Flag（`liveClientData`）。どちらかのチームが 0 人なら出さない。

---

## M-034 ゲーム内オーバーレイ（Tab で表示、Feature Flag、2026-11-23）
- 透明・最前面・クリック透過・フォーカスを取らない Electron のウィンドウをゲームの上に重ねる。ゲームのプロセスには触れない。ボーダーレス / ウィンドウモードでだけ見える（フルスクリーンは対象外。持ち主が受け入れた）。
- Tab の検知は `GetAsyncKeyState(VK_TAB)` を 50ms ごとに読む（`koffi`）。`globalShortcut` は Tab を横取りしてゲームのスコアボードを壊すので使わない。読むのは Tab だけで、試合中・フラグ ON・LoL のゲームが前面の間だけ。
- データは `MatchState.live` だけ（`liveClientData` が前提）。表の並びはメインウィンドウの対面表と同じ。
- Feature Flag `inGameOverlay`、既定オフ。Windows 以外では何もしない。
- 位置はゲームのウィンドウの上端中央、上から 8%。ネイティブの依存として `koffi` を足すことを持ち主が承認した。

---

## M-035 オーバーレイを左下に出す（M-034 の改訂、2026-11-24）
- 持ち主の要望: オーバーレイは左下のほうに、端から少しだけ離して出したい。
- **決定:** ゲームのウィンドウの左下に置き、左端と下端から 20px（DIP）離す。Windows の `GetWindowRect` は見えない枠（数 px）を含むので、見た目の間隔はこれより少し狭い。ウィンドウが表より低いときは、表の上端をウィンドウの上端に合わせる。
- LoL のチャット欄（左下）と重なるが、表は Tab を押している間だけ出るので許容する。
- M-034 の「上端中央、上から 8%」はこれで置き換える。

---

## M-036 オーバーレイの位置を設定で選べるようにする（M-035 の改訂、2026-11-24）
- 持ち主の要望: オーバーレイを出す位置を自分で選びたい。
- **決定:** 横は左 / 中央 / 右、縦は上 / 下の 6 か所から選ぶ。既定は M-035 のまま**左下**。端からの間隔は 20px（DIP）。中央は横の真ん中。ウィンドウが表より小さいときは、表がウィンドウの左端・上端より外に出ないように寄せる（`x = max(x, 左端)`、`y = max(y, 上端)`）。
- 置き場所: Settings の Feature flags カード、「In-game overlay (hold Tab)」の行のすぐ下に「Overlay position」（16:9 の小さな画面の図に 3×2 のラジオボタン）。オーバーレイが実質オフ（フラグがオフ、または Live game data がオフ）の間は無効。選んだ瞬間に保存する。
- 保存は renderer（localStorage、`overlayPosition`、M-014 と同じ）。renderer がオーバーレイ有効のとき（有効になった時と、選び直すたび）に IPC `overlay:set-position` で main に送る。main は送信元とスキーマを検査し、不正なら無視する。オーバーレイが表示中なら、その場で置き直す（直近のゲームのウィンドウの位置、無ければ主モニタの作業領域。`showInactive` は呼び直さない）。
- 注意: 上・中央は LoL の試合時間・スコアの表示と重なり、左下はチャット欄と重なる。どこに出すかは使う人が選ぶ。
- M-035 の「左下に固定」はこれで置き換える（既定は左下のまま）。

---

## M-037 オーバーレイに各プレイヤーのアイテム金額を出す（2026-11-24）
- 持ち主の要望: 各プレイヤーがいくら持っているかをオーバーレイで見たい。**オーバーレイだけ**。サイドバーの Matchup は今のまま（差とツールチップ）。
- **決定:** レーンの行は `[レーン] [味方アイコン] [味方の金額とレベル] [差] [敵の金額とレベル] [敵アイコン]` にする。金額は上段（`formatGold`、13px、太さ 600、`--text-1`）、`Lv 11` は下段（10px、`--text-3`）。味方は左寄せ、敵は右寄せで、数字をアイコンの隣に置く。ライブの一覧にいる側は、反対側が空の行でも金額とレベルを出す（真ん中は `vs` のまま）。`TEAM` 行は変えない。
- 金額は**アイテムの価値（`itemGold`）**であり、持っている（未使用の）ゴールドではない。敵の未使用ゴールドは Live Client Data API から読めないので、出さない。
- 大きさ: 360 × 204 から **400 × 204**（CSS px）に広げた。`OVERLAY_SIZE`（`OverlayTable.tsx` と `overlay-core.ts`）は同じ数字のまま。高さは変えない。
- M-034 の表の列（レベルだけ）と、設計メモの 360px はこれで置き換える。

---

## M-039 LCU の確認（Settings → LCU check、2026-11-27）
- チーム分けの実装の前に、使う予定の LCU の API が本物のクライアントで読めるかを調べる確認用のカードを Settings に置く。押したときだけ、決まった手順で GET を順番に投げ、ステータス・時間・JSON の形をレポートにする。
- `packages/lcu` に確認用の GET だけのルートの一覧（`PROBE_ROUTES`）を足す。購読と resync の `READ_ONLY_PATHS` は変えない。書き込み系は足さない。パスはテンプレートとパラメータの検査からしか作れない。
- レポートには個人を特定する値（名前、PUUID、ID）を出さない。値を出すのは許可リストのキー（キュー、ランク、レーンなど）だけ。
- レート制限の測定（40 回の追加の要求）は、ユーザーがチェックしたときだけ行う。
- 設計: [lcu-probe-design.md](./lcu-probe-design.md)。

## M-038 カスタムマッチのチーム分け（Teams タブ、Feature Flag `teamBalancer`、2026-11-27）
- Teams タブを足す（Feature Flag `teamBalancer`、既定オフ。オフのときは取得もファイルの読み書きもしない）。カスタムロビーのチームの枠と観戦枠の人を候補にし、ユーザーが参加 / 控えを選ぶ（既定: チームの枠 = 参加、観戦枠 = 控え。ボットは除く）。
- ランク（ソロ → フレックス → 推定 → 前シーズン。手動の上書きが最優先）、得意レーン（取れた戦績を端末内に貯め、直近 60 日の `400 / 420 / 430 / 440 / 480 / 490` を数える）、手動の設定（レーン固定・得意・NG・ランクの上書き）から、ランク重視・レーン重視の 2 つの見方で提案を出す。6・8・10 人に対応する。手動のレーン固定は必ず守り、NG は全員を満たせないときだけ破って ⚠ を付ける。Discord 用のコードブロックをコピーできる。
- 未ランクの人の推定ランクは、直近 60 日以内のノーマル最大 10 試合で一緒にいた 9 人（味方 4 + 敵 5）の今のランクの中央値（ランクのある人を 40 人数えたら打ち切り、15 人未満なら「データ少」）。1 段だけで再帰しない。
- 実機の結果（企画書 §3.12）を反映: 戦績は直近 21 試合ほどまで、ランクは 1 人ずつ（まとめ取りの API は無い）、フレンドのグループは `friends` の `groupId` で絞る、Riot ID は `summoners?name=` で引く。
- カスタムの前にフレンドのグループ・最近一緒に遊んだ人・Riot ID の入力などを指定して事前に取り、端末内の `team-cache.json` にキャッシュできる（3 日以内は新しい、14 日以内は「古い」印つき、14〜30 日は表示だけ、30 日超は捨てる。試合は 60 日）。要求は 1 秒 5 回から始め、速さを自動で上げ下げし、429 / 503 は待って 3 回まで再試行、3 回続けて断られたら 60 秒止める。
- データは LCU の GET だけ（M-039 の `probe` と `buildProbePath` を使い、購読は `/lol-lobby/v2/lobby` を足す）。LCU への書き込み（チームの移動を含む）、外部サイトの読み取り、外部への送信はしない。PUUID・名前・ランクはログに書かず、MatchState（Hub の WebSocket）にも載せない。
- 設計: [team-balancer-design.md](./team-balancer-design.md)（企画）、[teams-implementation.md](./teams-implementation.md)（実装）。

## M-040 Teams の UI の見直しと、好みのファイル（2026-11-27）
- Teams タブを `Match`（チーム分け）と `People`（人の管理）に分ける。Prefetch のパネルと Saved は People に作り直す。ロビーのタブは無くす。
- 手動の設定は ⚙ のパネルをやめ、行の中のレーンのチップ（クリックで ★ 得意 → 🔒 固定 → ✕ NG → なし）とランクの札のポップオーバーで直接入れる。
- 参加 / 控えは 1 つの一覧のチェックボックスにする。提案は `Priority: Rank / Lanes` と `◀ n / N ▶` の 1 案ずつにする。Discord の文字列はプレビューを開いたときだけ出す。
- 人ごとの好みを JSON ファイルに書き出し / 読み込みできる（puuid → Riot ID の順で照合。ファイルにいる人だけ置き換える）。
- M-038 の取得・推定・提案の計算と、持ち主の判断（ロビーの人は自動で取る、フレンド・最近の人は操作したときだけ、フラグ OFF は何もしない）は変えない。デスクトップの変更は IPC `teams:export-prefs`（`fromApp`、zod、1MB、保存ダイアログ。E2E だけ `LOL_VIEWER_E2E=1` の環境変数で保存先を指定）だけ。
- 設計: [teams-ui-v2-design.md](./teams-ui-v2-design.md)。

## M-041 Match の `+ Add people` をモーダルにする（M-040 の改訂、2026-11-28）
- Match の `+ Add people` の一覧は、プレイヤーの一覧の下に開いて一覧を押し下げていたため、使いにくかった（持ち主の声）。People の `+ Add` と同じく、ページの上に重ねるモーダル（暗い背景、`role="dialog"`）にする。
- 開いている間に何人でも足せる（足した人は一覧から消える）。閉じ方: `Done`、`×`、Esc、背景のクリック。閉じたらフォーカスは `Add people` のボタンに戻り、検索欄は次に開いたとき空。
- ダイアログは Match の画面の中（Players の枠の外）に置く。ページや People に切り替えると一緒に隠れる。Tab はダイアログの中だけを回る。

## M-042 Teams のメンバーの組とチーム分けの保存（2026-11-28）
- Match で、参加にチェックした人の組（Roster）に名前を付けて保存し、`Rosters ▾` から読み込める。保存するのは人の一覧だけ。Roster は複製できる（`Manage rosters…` の `Duplicate`。`<名前> (copy)`、`(copy 2)` … の名前で作り、すぐ名前の変更に入る）。
- Match の提案を `☆ Save` で名前を付けて保存できる（手で入れ替えた案も）。保存したチーム分けは新しいサブタブ **Matchups** に一覧で出し、`Copy for Discord`、`Open in Match`、名前の変更、削除ができる。表示用に保存時の名前とランクの札を控えておく。
- 保存先は renderer の settings（localStorage）。Roster は最大 50、Matchup は最大 100。デスクトップ（main）と LCU の変更は無い。
- 設計: [teams-saved-design.md](./teams-saved-design.md)。

## M-043 Feature Flag をやめる: Live game data と Teams は標準機能、オーバーレイは設定（2026-11-28）
- `liveClientData`（Live game data）と `teamBalancer`（Teams）は標準機能にする。Settings のスイッチも、Feature flags カードも、`FEATURE_FLAGS` / `featureFlags` の仕組みも無くす。renderer は起動時に `live.setEnabled(true)` と `teams.setEnabled(true)` を送る（main の IPC とゲートは変えない）。Teams タブは常に出る。
- ゲーム内オーバーレイ（M-034）と Overlay position（M-036）は、Settings の新しいカード **In-game overlay**（Display の次）に移す。スイッチ `Show the overlay while holding Tab`（`settings.inGameOverlay`、既定オフ）の直下に Overlay position。「Requires Live game data」の注記は不要になったので無くす。「Windows only」の注記は残す。
- 保存済みの設定: `featureFlags.inGameOverlay` は `inGameOverlay` に引き継ぐ。`featureFlags` のほかのキーは捨てる。これまでスイッチをオフにしていた人も、Live game data と Teams は今後オンになる。
- 以前の決定（M-025、M-034、M-036、M-038 ほか）にある「Feature Flag」「既定オフ」の記述は、この決定で置き換わる。

## M-044 ルーンとサモナースペルの自動セット（Rune import、設定 `runeImport`、2026-11-28）
- **状態: 実装済み（2026-11-28）。実機は未確認。** 設計書 §15.1 の判断を反映した。差異は設計書末尾の実装メモ。
- 外部ビューで開いている LoLalytics のビルドページ（開いているタブ: Highest Win Build / Most Common Build）のルーンページとサモナースペルを、ペインの Runes の行のボタンで League Client に設定する。押したときだけ行い、自動では行わない。設定 `runeImport`（Settings の Rune import、既定 OFF）（OFF なら main は読みも書きもしない）。
- 読み取りは、main がそのビューに固定の読み取りスクリプト（core の `LOLALYTICS_SCAN_SCRIPT`）を isolated world で実行し、要約の枠のアイコンの選択を JSON で受け取る。外部ビューには引き続き preload も Node も渡さない。結果は zod と構造の検査を通ったときだけ使う。タブが決まらない・形が合わないときは何も書かない。**（M-045 で置き換え: スクリプトは実行せず、ビューが受け取ったページのデータを覗いて読む。）**
- **押せるか・押せないならなぜかを常に見せる。** 設定 ON の間、main は見えている LoLalytics のビルドページを出来事があったときだけ読み直し（読み込みの完了、ページ内の移動、そのビューの中のクリック / キー（`input-event`）の 250ms 後と、変わらなければ 1 秒後にもう 1 回、ビューが見えたとき。**定期的なポーリングはしない**。読むだけ）**（M-045 で改訂: きっかけは URL の変化だけ）**、準備 OK か理由のコード（`tab-not-found`、`summary-not-found`、`validation-failed` など）を renderer に送る。行には短いボタン（`Runes` / `Runes · Highest Win`）、一番大事な理由、⚠（止める理由）/ ⓘ（注意）を出し、ホバー / フォーカスで今の理由を全部、決まった順で一覧にする（外部ビューに重ならないよう上向き）。ログには理由が変わったときだけ 1 行（コードと件数だけ）。押したときは必ず読み直す。
- **「packages/lcu に書き込み系を足さない」を改訂する**: 書き込みは `WRITE_ROUTES` の 3 つ（`POST /lol-perks/v1/pages`（名前は `LoL Viewer` 固定）、`DELETE /lol-perks/v1/pages/{id}`（名前が `LoL Viewer` で始まる消せるページだけ。lcu が GET し直して確かめる）、`PATCH /lol-champ-select/v1/session/my-selection`）だけ。汎用の `request()` は作らない。本文は zod で検査する。
- **試合中は書き込まない**: `packages/lcu` が各書き込みの直前に gameflow-phase を GET し直し、ルーンは None / Lobby / Matchmaking / ReadyCheck / ChampSelect、スペルは ChampSelect でだけ送る（それ以外・不明は拒否）。ゲームの Live Client Data API のポート（127.0.0.1:2999）が開いているときも送らない。途中でフェーズが変わったら、その後の書き込みは送らない。
- ルーンページは `LoL Viewer` の 1 つだけを常に使い回す（DELETE → POST。複数あれば id の最も小さいもの、残りは触らない）。無ければ空きに作り、空きが無ければ何も上書きせず 1 つ空けてもらう。ユーザーのページとプリセットには触れない。スペルは今 Flash を置いている側を保つ。チャンピオンセレクトで自分のチャンピオンとページが違えば常に止める。セレクトの外ではルーンだけ設定する。
- ルーンの系統とスペルの表は Data Dragon から生成して同梱する（`pnpm champion-data`、`runes.json` / `spells.json`）。
- 持ち主の回答（2026-11-28）: (1) 実機で PUT が使えると分かったら DELETE → POST を PUT 1 回に置き換えてよい（承認済み。未確認のため今は DELETE → POST のまま。やるときは別の決定として書く）。(2) Riot Developer Portal には登録しない。(3) アイテムセットは範囲外で予定なし。
- **オン・オフは設定にする（持ち主の決定、2026-11-28）**: Feature Flag の仕組みは M-043 でやめたので、`runeImport` はゲーム内オーバーレイ（M-034）と同じ Settings の設定（`settings.runeImport`、既定オフ、Settings の **Rune import** カード）にする。説明は「ボタンを押したときだけ League Client に書き込み、試合中は書き込まない」。切り替えは再起動なしで効き、OFF の間の保証（Runes の行なし、`runes:apply` は断る、`input-event` の listener もタイマーも走査も無し）は変わらない。旧 `featureFlags.runeImport` は公開前だったので引き継がない。
- 設計: [rune-import-design.md](./rune-import-design.md)。

## M-045 Rune import はページのデータを覗いて両方のビルドを読み、2 つのボタンにする。ペインのヘッダーを 2 段に（M-044 の改訂、2026-11-29）
- **状態: 実装済み（2026-11-29）。実機（本物の League Client と LoLalytics）は未確認。** 差異は設計書 §17.15。
- 不具合: LoLalytics が落ち着いているのに、Runes のボタンがときどき `Loading…` になって押せなかった。広告の iframe の読み込みで出る `did-start-loading` を ViewStatus の `loading` にし、止める理由にしていたため。ViewStatus は main frame だけから作り、`loading` の理由は消して、中立の `Reading the page…` と、main frame の読み込みの失敗の理由 `page-failed` にした（実装済み）。
- **読み取りの方法を替える**: LoLalytics のビルドページの SSR の HTML（`<script type="qwik/json">`）と、サイトの中の移動で読む `q-data.json` には、Highest Win と Most Common の**両方のビルド**が入っている（36 進の参照の `objs` / `_objs`）。DOM からタブを推測するのをやめ、このデータを core の純粋な関数で解析する（ビルドは形で探し、`header.cid` / `header.lane` を URL と照らし合わせ、win / pick を別々に zod と構造で検査する）。
- **ビューの通信を覗く（要求を増やさない）**: 設定 ON の間だけ、LoLalytics のビューに `webContents.debugger` を付け、CDP の **Fetch ドメインだけ**を、ビルドページの文書（main frame）と `q-data.json` の狭いパターン・応答の段階で使い、本文を読んで**応答は変えずに流す**（`Fetch.continueRequest`）。送ってよい命令は `Target.getTargetInfo` / `Fetch.enable` / `Fetch.disable` / `Fetch.getResponseBody` / `Fetch.continueRequest` だけ。Network・Runtime・DOM は使わない。**外部ビューではスクリプトを一切実行しない**（`LOLALYTICS_SCAN_SCRIPT` と isolated world の実行を消す）。覗けなかったとき（設定を ON にしたときに開いていたページ、debugger が付けられない・外れた、キャッシュから戻ったページ、古いデータ）だけ、main がそのビューの session で今の URL のページを 1 回 `session.fetch` する（理由のコードをログに書く）。
- **きっかけは URL の変化だけ**（main frame の文書の移動と、正規化した URL が変わるページ内の移動）。クリック、`input-event`、読み込みの出来事、待ち時間、ポーリングは使わない。結果は正規化 URL ごとに小さなキャッシュ（16 件、10 分）に入れ、Qwik の先読みの q-data も後で使う。同じ正規化 URL の間は最後の結果を出し続ける。
- **ボタンは `Highest Win` と `Most Common` の 2 つ**。押した方を適用する。片方だけ壊れていればその方だけ押せず、自分の理由を出す。共通の理由（試合中、チャンピオン違い、ページが満杯など）は両方を止める。読めないときは `Reload`（ビューを読み込み直し、覗き見で読む。覗けなければ 1 回取りに行く）。理由は `fetch-failed`・`state-not-found`・`url-mismatch`・`build-not-found`・`validation-failed` などに替え、DOM の理由（`tab-not-found` など）は消す。IPC は `runes:apply`（`{ viewId, build }`）と `runes:reload`。
- **適用**: そのビューが表示しているページから覗いたデータ（画面に出ているもの = 書くもの）を、もう一度検査してから書く。無ければ 1 回取りに行ってから。書き込みの安全の規則（`WRITE_ROUTES` の 3 つ、各書き込みの直前のフェーズとポートの確認、試合中は書かない、チャンピオン違いは止める、設定 OFF なら何もしない）とログの規則（コードと件数だけ）は変えない。
- `next/CLAUDE.md` の外部ビューの規則を、上の範囲（スクリプトは実行しない、Fetch ドメインの読み取りだけ、予備の 1 回の取得）に書き換える。
- ペインのヘッダー（持ち主の要望、実装済み）: ペインの幅 760px 以上で 2 段、480〜759px で 3 段、480px 未満で 4 段（CSS の grid とコンテナクエリ、各段の高さは固定）。相手の選択の横に、チャンピオンセレクト・試合中の敵の決定したピック（`MatchState.enemies`、ピックの順、最大 5）を 20px のアイコンで出し、押すと相手に設定、今の相手を強調する。Runes の段（grid area `runes`）に上の 2 つのボタンを置く。理由の吹き出しは外部ビューの上端より下に出さない。
- 採らなかった案: DOM のタブを読む（この決定の前の案を含む）、固定の待ち時間・`did-stop-loading`・`did-finish-load`、今の DOM の中の qwik/json を読む、毎回 main が取りに行く、`protocol.handle` での中継、`webRequest`、CDP の Network ドメイン。
- 設計: [rune-import-design.md](./rune-import-design.md) §17。

## M-046 敵のフラッシュの手動タイマーは作らない（2026-11-30）
- **要望:** Tab のオーバーレイの右の中段に、敵 5 人分のフラッシュのタイマーを出す。ボタンを押すと 295 秒（300 秒より 5 秒短く）のカウントダウンを始める（手動。自動の追跡ではない）。
- **調べたこと:** Riot の LoL の開発者ポリシー（Game Integrity）は、ゲームが見せない情報で有利にすることを禁じ、敵のアルティメットのクールダウンの追跡を**自動でも手動でも**だめな例に挙げている（私たちの解釈）。敵のサモナースペルのクールダウンもゲームは見せないので同じ種類。25.17（2025-08）の Riot Developer Relations の告知と Overwolf の Riot 向けガイドでも、敵のサモナースペルのクールダウンの追跡（タイマーで手助けするものを含む）は禁止の例に挙がっている。解釈のまとめは [riot-developer-policies.md](./riot-developer-policies.md)。
- **決定:** 持ち主の方針（「規約を読んで本当に無理ならやらない」）により、**作らない**。既定オフの設定やカスタム戦だけにする案も、ポリシーの文言（手動も不可）に当たるので採らない。
- オーバーレイに出してよいのは、これまでどおりゲームの中で誰でも見られる情報から計算した値だけ（M-034 §7）。敵のクールダウン、ジャングルのキャンプのタイマーなど、ゲームが見せない時間の情報は出さない。

## M-047 `next/` の依存は週次の PR で更新する（旧版の `lock-refresh.yml` の代わり、2026-11-30）
- **背景:** 旧版は `lock-refresh.yml` が毎週ロックを作り直して PR を出していたが、Python アプリの削除（`fb623c8`）で一緒に消え、`next/` の npm は Dependabot のセキュリティ更新だけになっていた（通常の更新は手動）。持ち主の依頼で、同じ仕組みを pnpm 向けに作る。
- **決定:** `.github/workflows/next-deps-refresh.yml`（毎週月曜 06:17 UTC と手動）が `pnpm deps-refresh`（`next/tools/deps-refresh`）を実行し、変化があればブランチ `automated/next-deps-refresh` で PR を 1 つ出す。
  - 直接依存（全部固定のバージョン）は、**同じメジャー（0.x は同じマイナー、0.0.x は動かさない）**の中で、`latest` の dist-tag を超えない安定版のうち、**公開から 3 日以上たった最新版**に上げる。`package.json` の書き方とキーの順は変えない（`pnpm update` はキーを並べ替えるため、固定の値だけを書き換えて `pnpm install` する）。
  - 間接依存は `pnpm update -r` でロックを更新する。pnpm の `minimumReleaseAge` を同じ 3 日にする（公開直後の悪意ある版を取り込みにくくするため）。
  - **メジャーの更新はしない。** PR 本文に「上げなかったもの」として挙げ、手動で（`next/` の全チェックを通して）行う。3 日未満のため見送った版も挙げる。
  - `GITHUB_TOKEN` で作った PR では CI が起動しないので、PR を作る前に `pnpm install --frozen-lockfile`・`pnpm typecheck`・`pnpm test` を通し、作った後に `next-ci.yml` を PR のブランチで workflow_dispatch から起動する（Storybook と Electron の E2E、Windows のインストール確認。結果は PR の checks に出る）。マージは人が行う。
- Dependabot の npm は今までどおりセキュリティ更新だけ（バージョン更新の PR を併用すると同じ更新の PR が競合するため）。
- 採らなかった案: Dependabot のバージョン更新（パッケージごと・グループごとの PR になり、間接依存のロックの更新ができない）、`pnpm update -r --latest`（メジャーも上がり、1 つの破壊的な更新で他の更新も止まる）。

## M-048 Counter picks: 得意ピックの登録と、敵へのカウンター候補の表示（2026-11-30）
- **要望:** 得意ピックを事前に登録し、敵のピック（最大 5 体）へのカウンターを 10〜15 体のアイコンで出す。得意ピックの枠は目立たせる。判定は LoLalytics。予想している自分のレーンで出し、レーンが変わったら取り直す。
- **決定:** 設計は [counter-picks-design.md](./counter-picks-design.md)。JSON を直接取りに行くのはマナーが悪いので使わない（持ち主）。main がウィンドウに付けない裏のビュー 1 つで `https://lolalytics.com/lol/{slug}/counters/?lane={敵のレーン}&vslane={自分のレーン}` を普通に開き、Rune import（M-045）と同じ CDP の Fetch ドメインだけで counters の文書の本文を覗き、core の純粋な関数で検査・解析する。1 件ずつ、間隔 1.5 秒、キャッシュ 30 分、ポーリングなし。送る CDP の命令は増やさない。`session.fetch` の代わりの手段は作らない。
- 得意ピックはレーンごとの設定 `favoritePicks`（各 10 体まで）。設定 `counterPicks`（既定 ON）で表示と取得を止められる。
- 点数は敵ごとの勝率を試合数で 50% に寄せ（K=150）、自分の対面を 2 倍の重みで平均したもの。上位 15 件。得意ピックは順位を変えずに枠で目立たせ、上位に入らない得意ピックは別の行に出す。
- 試合中と ARAM では出さない。
- **改訂（2026-11-30、持ち主）:** 味方に教えられるよう、**敵ごとに 1 行**（横スクロール）で出す。取得は今までどおり予想レーンだけ（敵の数、最大 5 ページ）。手でレーンを変えたら、そのレーンの分を取り直す。全レーン分（最大 25 ページ）は取らない。設計書 §10。

- **改訂 2（2026-11-30、持ち主）:** 敵のビルドページ（`/lol/{slug}/build/?lane={敵のレーン}`）の最初の HTML に全レーン分の対面のデータ（`enemy`、Weak Against のタブの元）がある。取得をこれに替え（敵 1 体 = 1 ページ、最大 5、レーンを変えても取り直さない）、表示を**レーンごとに 1 行**（各行は全部の敵から、その行の対面は 2 倍）にする。counters ページは使わない。設計書 §11（§10 を置き換える）。
- **改訂 3（2026-11-30、持ち主）:** パッチ直後（試合数が少ない）対策として、データの期間を「今のパッチ」（既定）と「直近 7 日」（`&patch=7`）から選べるようにする（設定 `counterPeriod`）。今のパッチで試合数が少ないときは `Use 7 days` の案内を出す。端末に結果を保存する案はやめた。見出しの下の VS の段は消し、見出しは `Counter`。設計書 §12。

## M-049 サイドバーの整理: Tabs、相手の自動設定、Runes の吹き出し、言い回し（2026-12-01）
- **要望（持ち主）:** (1) Highest Win / Most Common の右の Info は要らない。ボタンのホバーで出る説明は長すぎるので消し、ホバーを外したらすぐ消えてほしい。(2) Matchup 用の相手が未選択のとき、推定の敵が決まったら当てはめたい。(3) Counter が良いので、Enemy picks（保留の Counter 導線）は消し、Counter の敵アイコンを押したら LoLalytics の counters ページが開くとよい。(4) `Viewers` を `Tabs` に。(5) `Opponent` / `Enemy` を自然な LoL の英語に。
- **決定:**
  - Runes の行: ⓘ（メモだけのときの印）はやめた。Spells skipped のメモは出さない（`spells-skipped` は readiness の理由には残るが、画面には出ない）。ボタンの `title` と、準備完了のときの吹き出し（2 つのビルドの要約）もやめた（要約はボタンの横の 1 行にもうある）。⚠ の吹き出しは、ボタンの上にポインタがある間だけ出て、**ポインタを受けず**（`pointer-events: none`）、外すと待たずに消える。クリックで固定（Copy diagnostics が押せる）とキーボードのフォーカスのときだけ操作できる。ボタンをクリックして残るフォーカスでは開いたままにしない（`:focus-visible` のときだけ）。
  - 相手の自動設定: ビューアの `opponentAuto`（既定 true）。Build で `opponentAuto` のビューアは、対面表の**自分のレーンの敵**（`estimatedOpponent`: ビューアのレーン、無ければチャンピオンが味方として入っている行）を Enemy laner にし、表の変化に追従する。手で選ぶ（`None` を含む）と `opponentAuto` は false で、それ以後は変えない。Counter の行から開く `openCounterPick` は敵を明示するので手動扱い。「MID」に限らず自分のレーンで決める（Mid なら敵の Mid）。
  - Enemy picks（保留）の一覧と、`pending` / `seenEnemies` / `openPending` / `removePending` は削除。Counter の行の敵アイコン（失敗以外）を押すと、`openCounter { championId, lane }` で、その敵の Counter ビューア（`/counters/?lane=行のレーン`）を picked の右に開く。失敗した敵のアイコンは今までどおり、押すとその敵だけ取り直す。
  - 言い回し: サイドバーの `Viewers` → `Tabs`（`Add tab`、`Close all tabs`、`No tabs`、`New tab`、`Tab limit reached`、ペインの `Close tab`）。上のナビの `Viewers` は変えない。`Opponent` → `Enemy laner`（LoL でよく使う言い方）、ペイン上部の敵アイコンの group `Enemy picks` → `Enemy team`、`Set X as enemy laner`。Counter の行の説明は `enemy team` / `enemy laner`。
- 採らなかった案: 失敗した敵のアイコンでも counters ページを開く（取り直しの操作が無くなる）。

## M-050 Counter picks: 試合の後は取り直さない（M-048 の改訂、2026-12-06）
- **要望（持ち主）:** 試合が終わると取り直すのは無駄なのでやめる。
- **原因:** セクションは `IN_GAME_PHASES` の間だけ消え、`ws.rows`（終わった試合の敵）は次の ChampSelect（新しい `matchSeq`）まで残る。試合は 30 分を超えるので、renderer の 30 分も main の 30 分も切れていて、ロビーに戻ると最大 5 ページを開き直していた。失敗した敵と、30 分ごとの tick も同じ。
- **決定:** 自動の取り直し（期限切れ・失敗）は ChampSelect の間（`ws.last` が無いときを含む）だけ。それ以外のフェーズ（試合の後のロビー、ドッジの後など）では、持っている表を期限切れでもそのまま出し、一度も持っていないキーだけを取る。⟳・敵の取り直し・期間の切り替えは今までどおり。core の `counterAutoRefresh`。main（🔴）は変えない。設計書 §13。
- 採らなかった案: 試合の後にセクションを消す（頼まれていない UI の変更）。キャッシュを延ばすだけ（試合が延びれば、それでも取る。延ばすこと自体は M-051 で別に決めた）。

## M-051 Counter picks: 表のキャッシュを 12 時間にする（M-048 の改訂、2026-12-06）
- **要望（持ち主）:** 30 分は短い。データはそんなにすぐ埋まらないので、普通に 12 時間にする。
- **決定:** main のキャッシュ（`COUNTER_CACHE_MS`）と renderer の表（`RESULT_TTL_MS`）を、どちらも 30 分 → 12 時間にする。キャッシュが長く残るので、main のキャッシュに上限 100 件（`COUNTER_CACHE_MAX`、古いものから捨てる）を付ける。renderer は今までどおり 60 件まで。失敗はキャッシュしない、定期的な取得はしない、⟳ は force で取り直す、は変えない。
- **影響（🔴 `apps/desktop/src/counters-core.ts`）:** 変えたのは定数 2 つと、キャッシュに入れるときの上限の処理だけ。開く URL、ビュー、debugger、CDP の命令、待ち行列と間隔は変えない。LoLalytics へのアクセスは減る方向にだけ変わる。CLAUDE.md の Counter picks の項も 12 時間・100 件に直した。

---

## 未決事項

現在なし。
