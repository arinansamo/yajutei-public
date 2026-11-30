import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { readProxySource } from "./proxy-protocol.ts";
import { sourceFromProxyHeaders } from "./proxy-source.ts";
import { createRecorderClient } from "./recorder-client.ts";
import { createSshTarpit, sourceFromSocket } from "./ssh-tarpit/tarpit.ts";
import { createTelnetTarpit } from "./telnet/tarpit.ts";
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
  // 止めるときは、SSH と Telnet の時間稼ぎ（それぞれ最大 512 本）と漏れた名簿（最大 200 本）の記録が一度に出る。それを捨てない数にする
  maxInFlight: 1500,
  onDrop: (reason) => {
    dropped++;
    lastReason = reason;
  },
});

// BEHIND_PROXY=1 のときは、前に置いた nginx が付けるもの（偽 WordPress ではヘッダー、SSH の時間稼ぎでは
// PROXY protocol の 1 行目）から攻撃元を読む（Docker Compose で動かすとき）。
// 罠を直接世界に開くときは付けない。付けると、攻撃者が攻撃元を偽れる
const behindProxy = process.env.BEHIND_PROXY === "1";

// 止める合図を受けたら、流している名簿を流し終えさせ、SSH の時間稼ぎで待たせている相手をすべて切り、
// その記録を送り終えるのを待ってから終わる
const stop = new AbortController();

const app = createWordpressTrap({
  stopSignal: stop.signal,
  report,
  source: (c) => {
    if (behindProxy)
      return sourceFromProxyHeaders(c.req.header("x-real-ip"), c.req.header("x-real-port"));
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

// SSH の時間稼ぎは、偽 WordPress と同じ待ち受け先の、別の番号で待ち受ける
const tarpit = createSshTarpit({
  stopSignal: stop.signal,
  report,
  source: behindProxy ? (socket) => readProxySource(socket) : sourceFromSocket,
});
const tarpitPort = Number(process.env.TARPIT_PORT) || 2222;
tarpit.listen(tarpitPort, hostname, () => {
  const info = tarpit.address() as AddressInfo;
  console.log(`SSH の時間稼ぎが ${info.address}:${info.port} で待ち受けています`);
});

// Telnet の時間稼ぎも、同じ待ち受け先の、別の番号で待ち受ける
const telnet = createTelnetTarpit({
  stopSignal: stop.signal,
  report,
  source: behindProxy ? (socket) => readProxySource(socket) : sourceFromSocket,
});
const telnetPort = Number(process.env.TELNET_PORT) || 2323;
telnet.listen(telnetPort, hostname, () => {
  const info = telnet.address() as AddressInfo;
  console.log(`Telnet の時間稼ぎが ${info.address}:${info.port} で待ち受けています`);
});

/**
 * 流している名簿が止まり、記録を送り終えるまで待つ長さ（名簿の 1 行ごとの待ち時間と、送るのを諦める長さより長く）。
 * SSH の時間稼ぎは、止める合図で自分から待ち受けを閉じ、つないでいる相手をすぐに切る。
 */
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
