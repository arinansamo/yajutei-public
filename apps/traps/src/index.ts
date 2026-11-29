import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createRecorderClient } from "./recorder-client.ts";
import { createWordpressTrap } from "./wordpress/app.ts";

const recorderUrl = process.env.RECORDER_URL || "http://127.0.0.1:3000/records";
// 送れなかった記録は、1件ごとではなく 1 分に 1 回まとめて知らせる（攻撃が多いときにログでディスクを食わないように）
let dropped = 0;
let lastReason = "";
setInterval(() => {
  if (dropped === 0) return;
  console.warn(`この 1 分で ${dropped} 件の記録を送れなかった（最後の理由: ${lastReason}）`);
  dropped = 0;
}, 60_000).unref();
const report = createRecorderClient(recorderUrl, {
  onDrop: (reason) => {
    dropped++;
    lastReason = reason;
  },
});

// 止める合図を受けたら、流している名簿を流し終えさせ、その記録を送り終えるのを待ってから終わる
const stop = new AbortController();

const app = createWordpressTrap({
  stopSignal: stop.signal,
  report,
  source: (c) => {
    const { remote } = getConnInfo(c);
    if (remote.address === undefined || remote.port === undefined) return null;
    return { ip: remote.address, port: remote.port };
  },
});

// 既定は手元だけで待ち受ける。世界に開くときは HOST=0.0.0.0 を渡す
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 8080;
const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`偽 WordPress の罠が ${info.address}:${info.port} で待ち受けています`);
});

/** 流している名簿が止まり、記録を送り終えるまで待つ長さ（名簿の 1 行ごとの待ち時間と、送るのを諦める長さより長く）。 */
const STOP_GRACE_MS = 5000;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // 2 回目の合図では待たずに終わる
    if (stopping) process.exit(1);
    stopping = true;
    stop.abort();
    server.close();
    setTimeout(() => process.exit(0), STOP_GRACE_MS).unref();
  });
}
