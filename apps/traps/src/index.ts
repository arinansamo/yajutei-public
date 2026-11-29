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

const app = createWordpressTrap({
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
serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`偽 WordPress の罠が ${info.address}:${info.port} で待ち受けています`);
});
