import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { parseExcludeSources } from "@yajutei/shared";
import { createApp } from "./app.ts";
import { parseRatio } from "./archive.ts";
import { createGeoLookup } from "./geo.ts";
import { DEFAULT_RAW_STOP_RATIO, openStore } from "./store.ts";

// 既定の置き場所は、起動した場所によらず apps/recorder/data/ にする
const dbPath =
  process.env.DB_PATH || fileURLToPath(new URL("../data/attacks.sqlite", import.meta.url));
// DB の大きさの上限（バイト）。既定は 1 GiB
const maxBytes = Number(process.env.DB_MAX_BYTES) || undefined;
// 同じ送り元の記録を、1 日に中身ごとためる件数。既定は 10,000 件
const perSourceDailyLimit = Number(process.env.PER_SOURCE_DAILY_LIMIT) || undefined;
// IPv6 の同じ /48 の記録を、1 日に中身ごとためる件数。既定は 50,000 件
const perNetworkDailyLimit = Number(process.env.PER_NETWORK_DAILY_LIMIT) || undefined;
// すべての送り元を合わせて、1 日に中身ごとためる件数。既定は 300,000 件
const dailyStoredLimit = Number(process.env.DAILY_STORED_LIMIT) || undefined;
// 自分たちの試しの分など、集計表に入れない送り元（カンマ区切りの IP アドレス）。書き間違いがあれば起動しない
const excludeSources = parseExcludeSources(process.env.EXCLUDE_SOURCES);
// DB の使い具合がこの割合以上なら、生の記録はためずに数えるだけにする。既定は 0.9。
// 数でないか、0 より大きく 1 より小さくなければ起動しない（openStore が確かめる）
const rawStopRatio = parseRatio(
  process.env.RAW_STOP_RATIO,
  DEFAULT_RAW_STOP_RATIO,
  "RAW_STOP_RATIO",
);
const store = openStore(dbPath, {
  maxBytes,
  perSourceDailyLimit,
  perNetworkDailyLimit,
  dailyStoredLimit,
  excludeSources,
  rawStopRatio,
});

// 攻撃元の場所を割り出す住所録（GeoLite2）のフォルダ。渡されなければ割り出さない
const geoDir = process.env.GEOIP_DIR;
const geo = geoDir
  ? createGeoLookup({
      dir: geoDir,
      onLoad: (file) => console.log(`住所録を読み込みました: ${file}`),
      onError: (file, error) => console.error(`住所録を読めませんでした: ${file}`, error),
    })
  : null;
await geo?.refresh();
const app = createApp(store, geo ? (ip) => geo.lookup(ip) : undefined);

// 既定は手元だけで待ち受ける。記録係は世界に開かない
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`記録係が ${info.address}:${info.port} で待ち受けています`);
});

// 止めるときは、受け付けを閉じてから SQLite のファイルを閉じる。
// 閉じ終わらないうちにもう一度合図が来たら、待たずに終わる
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    server.close(() => {
      geo?.close();
      store.close();
      process.exit(0);
    });
  });
}
