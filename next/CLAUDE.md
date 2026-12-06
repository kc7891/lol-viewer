# next/ — AI Agent 向けルール

`next/` は LoL Viewer Next（Electron + TypeScript）。以下を守る。

## AI 開発の原則

- このプロジェクトのコード、ドキュメント、テスト、設定は AI アシスタントが生成・保守する。
- AI が自分でできること（実装の確認、テストの実行、動作確認、GitHub Actions とそのログの確認）は、なるべく自分で実行する。
- 実際に動かして確かめるだけでなく、コードやドキュメントを注意深く作り、確認する。事前の設計と実装の正確さで、デバッグの往復を減らす。
- Windows ユーザーを想定する。モダンでシンプルな構成で、最小限で効果の大きい実装にする。できる限りテストを書く。

仕様は `../docs/spec/`（README から読む）。新しく決めたことは `docs/spec/decisions.md` に追記し、移植の進み具合は `docs/spec/progress.md` を更新する。

## ゾーン

- 🟢 自由に変更してよい: `apps/web/`, `packages/core/`, `scenarios/`, `e2e/`, stories, tests
- 🟡 理由を PR に書く: `packages/protocol/`（スキーマを変えたら全層のテストを通す）, `packages/hub/`, `tools/fake-lcu/`
- 🔴 注意深くレビューすべき箇所（セキュリティと権限に関わる。変更の影響を丁寧に確認し、PR に理由と影響を書く）: `apps/desktop/`（main / preload / 権限 / パッケージング）, `packages/lcu/`, `.github/workflows/next-ci.yml`
  - `packages/lcu` の書き込みは `WRITE_ROUTES` の 3 つ（ルーンページの作成・アプリのページの削除・サモナースペルの変更。M-044）だけ。汎用の `request()` は作らない。書き込みを足す・広げるときは decisions.md に決定を書き、持ち主の承認を得る
  - LCU への書き込みは、ユーザーがボタンを押したときだけ。**試合中は書き込まない**: `packages/lcu` が書き込みの直前に毎回 gameflow-phase を GET し直し、許可リスト（ルーン: None / Lobby / Matchmaking / ReadyCheck / ChampSelect、スペル: ChampSelect）のフェーズでだけ送る。それ以外と不明なフェーズ、ゲームの Live Client Data API のポートが開いているときは送らない。この確認を外す・緩める変更は 🔴 扱い
  - 外部ビューに preload や Node 権限を渡さない。iframe は使わない。**外部ビューではスクリプトを一切実行しない。** Rune import（設定 ON）の間だけ、LoLalytics のビューに `webContents.debugger` を付け、CDP の **Fetch ドメインだけ**を、ビルドページの文書と `q-data.json` のパターン・応答の段階で使い、ビューが受け取った本文を読み取る（応答は変えずに `Fetch.continueRequest` で流す。送ってよい命令は `Target.getTargetInfo` / `Fetch.enable` / `Fetch.disable` / `Fetch.getResponseBody` / `Fetch.continueRequest` だけ）。覗けなかったときだけ、main が今の URL のビルドページを 1 回 `session.fetch` してよい。この範囲を広げる変更は 🔴 扱い。
  - **Counter picks（設定 `counterPicks`、既定 ON、M-048）の間だけ**、main はウィンドウに付けない**裏のビュー 1 つ**（`counters-bg`。同じ partition、preload なし・Node なし・sandbox、音は消す）で、固定の形の LoLalytics の敵のビルドページ（`https://lolalytics.com/lol/{slug}/build/?lane=..`（期間 7d のときだけ `&patch=7` が付く。ほかの `patch=` は無い）。敵 1 体 = 1 ページで全レーン分）を 1 件ずつ開き、同じ `LolalyticsInterceptor`（CDP の Fetch ドメインだけ。`ALLOWED_COMMANDS` は増やさない）で、そのビューが受け取ったビルドページの main frame の**文書だけ**を読み、counters の解析にだけ回す（ルーンの解析には回さない。counters ページ・`q-data.json` は使わない）。パターンはビューごとに渡し（裏のビューにはビルドページの Document だけ）、人が開いたビューは今までどおりルーン用の scope。**JSON や HTML を main が直接取りに行かない**（`session.fetch` / `net.fetch` / `q-data.json` の要求は、この機能では作らない）。人が開いた Counter のビューアは覗かない。キャッシュは main のメモリに 12 時間・100 件まで（失敗は残さない。M-051）、待ち行列は 1 件ずつ・上限 10、定期的な取得はしない。設定 OFF の間は裏のビューも debugger も無い。この範囲を広げる変更は 🔴 扱い。

## データ

- `scenarios/*.jsonl` に入れてよいのは、記録ツールで伏せたデータか合成データだけ。`pnpm test` の個人情報検査（packages/recorder の committed scenarios テスト）が通らないファイルはコミットしない。記録ツールの伏せ方（`packages/recorder/src/mask.ts`）を緩める変更は 🔴 扱い。
- `packages/core/data/champions.json` は生成物。手で編集せず `pnpm champion-data` で作り直す（週次ワークフローも同じコマンドを使う）。

## 完了の定義

```bash
cd next
pnpm typecheck && pnpm test && pnpm storybook:build && pnpm e2e:storybook
pnpm desktop:build && xvfb-run -a pnpm e2e:electron
```

- UI を変えたら、該当する story を追加・更新し、`e2e/screenshots/` の画像を **自分で開いて確認する**。PR には変更前後のスクショを貼る。
- 新しい UI 状態は「シナリオ or fixture → story → 実装」の順で作る。fixture は `apps/web/src/fixtures.ts` のように、本物の reducer を通して作る。

## 配布（インストーラを人に渡す前に必ず）

- 渡すインストーラは、**そのコミットの `next-ci.yml` の windows ジョブ（中身は `next-windows.yml`）が全部成功したもの**に限る。windows ジョブでは次を確認している:
  インストール → 起動して E2E → 起動中の上書きインストール → アンインストール、および一般ユーザー（管理者でない・日本語ユーザー名）でのインストール → 起動 → アンインストール。
- 「exe がビルドできた」「win-unpacked が起動した」だけでは配布可としない。
- CI で確かめられないもの（実際の League Client への接続、SmartScreen の表示、既存の失敗したインストールが残っている環境）は、未確認であることを明記して渡す。
- インストーラの設定（`apps/desktop/electron-builder.yml`）を変えたら、上の windows ジョブが通るまで配らない。

## コミット

- テストを実行して通ってからコミットし、変更内容を確認してから push する。
- 作業ブランチを push したら、PR の作成と CI の結果の確認までは持ち主に聞かずに行ってよい（持ち主の指示、2026-11-28）。マージはしない。
- コミットメッセージは Conventional Commits（`.githooks/commit-msg` が検査する。`setup-hooks.sh` / `setup-hooks.bat` で有効にする）。
- `next-release.yml` は、最新の `app-v*` タグ以降の `next/` のコミットメッセージからバージョンを決める: `BREAKING CHANGE` / `!:` なら major、`feat:` なら minor、それ以外は patch。利用者に見える機能追加だけを `feat:` にする。
