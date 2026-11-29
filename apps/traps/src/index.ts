import { serve } from "@hono/node-server";
import type { TrapKind } from "@yajutei/shared";
import { Hono } from "hono";

/** このパッケージが受け持つ罠。HTTP で来る攻撃はすべて偽 WordPress が受ける。 */
const kind: TrapKind = "wordpress";

const app = new Hono();
// 罠のルートはまだ無い。どのパスに来ても既定の 404 を返す

// 既定は手元だけで待ち受ける。世界に開くときは HOST=0.0.0.0 を渡す
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 8080;
serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`${kind} の罠が ${info.address}:${info.port} で待ち受けています`);
});
