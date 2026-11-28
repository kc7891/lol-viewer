# LoL Viewer Next

League of Legends のチャンピオン情報（ビルド・カウンター・対面）を、試合の進行に合わせて LoLAnalytics などで自動的に開いて見られる Windows 用デスクトップアプリです。League Client に接続し、チャンピオン選択と試合中の情報を読み取ります。設定（Feature flags）で Rune import を ON にしてボタンを押したときだけ、ルーンページとサモナースペルを書き込みます（試合中は書き込みません）。

## ダウンロード

[GitHub Releases](../../releases) の最新の `app-v*` リリースからインストーラ（`lol-viewer-next-setup-*.exe`）をダウンロードして実行してください。アプリは自動更新されます。

- Windows 10/11（64-bit）

## 旧版（Python 版）について

旧 Python 版の LoL Viewer は終了しました。旧版をお使いの場合は、旧版の更新機能で LoL Viewer Next へ自動的に移行します（設定は引き継がれません）。旧版のソースは git のタグ [`v0.34.0`](../../tree/v0.34.0) に残っています。

## 開発

[next/README.md](next/README.md) を参照してください。AI Agent 向けのルールは [next/CLAUDE.md](next/CLAUDE.md)、仕様は [docs/spec/](docs/spec/README.md) にあります。コミット前のセットアップは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## ライセンス

[GNU General Public License v3.0](LICENSE)
