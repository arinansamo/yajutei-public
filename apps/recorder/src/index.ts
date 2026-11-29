import { serve } from "@hono/node-server";
import { TRAP_KINDS } from "@yajutei/shared";
import { Hono } from "hono";

const app = new Hono();

app.get("/health", (c) => c.json({ ok: true, traps: TRAP_KINDS }));

// 既定は手元だけで待ち受ける。記録係は世界に開かない
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`記録係が ${info.address}:${info.port} で待ち受けています`);
});
