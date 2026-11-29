# Test-only TLS certificate

`lolalytics-test.crt` / `lolalytics-test.key` are a self-signed certificate for `lolalytics.com` and `www.lolalytics.com`.
They are used only by the Electron E2E (`e2e/lolalytics-server.ts`), which serves the committed LoLalytics fixtures from a
local HTTPS server on 127.0.0.1 (the browser is pointed at it with `--host-resolver-rules`) and accepts exactly this
certificate for the external views' session. Nothing here protects anything: the key is public on purpose and the
certificate is trusted by nothing except that test. The app itself never uses them.
