import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { DEFAULT_DB_MAX_BYTES, parseExcludeSources } from "@yajutei/shared";
import { createViewerApp } from "./app.ts";
import { readBucketUsage } from "./bucket.ts";
import { readDbUsage } from "./usage.ts";

// 記録係がためている SQLite のファイル
const dbPath = process.env.DB_PATH || "/data/attacks.sqlite";
// 自分たちの試しの分など、一覧に出さない送り元（カンマ区切りの IP アドレス）。書き間違いがあれば起動しない
const excludeSources = parseExcludeSources(process.env.VIEWER_EXCLUDE_SOURCES);
// 記録係に決めた DB の大きさの上限（バイト）。満杯メーターの分母にする。記録係と同じく、既定は 1 GiB
const maxBytes = Number(process.env.DB_MAX_BYTES) || DEFAULT_DB_MAX_BYTES;
// 控えの置き場（Object Storage のバケット）に置いた量を、サーバーの上の毎晩の控えと引っ越しの仕組みが数えて書く JSON。
// 既定は DB と同じ置き場の bucket-usage.json（server/BACKUP.md）。読むだけで、この箱からバケットには触らない
const bucketUsagePath = process.env.BUCKET_USAGE_PATH || join(dirname(dbPath), "bucket-usage.json");
// 来客の地球儀の組み立て済みのファイル（apps/dashboard を vite build した dist）。
// 既定は、起動した場所によらず apps/dashboard/dist にする。無ければ、来客の地球儀のページは 404 になる（読むだけの口は動く）
const dashboardDir =
  process.env.DASHBOARD_DIR || fileURLToPath(new URL("../../dashboard/dist", import.meta.url));

// 記録係が書いている最中の WAL の DB を、読むだけの口で開く。
// 記録係がまだ動いておらずファイルが無いうちは開かず、読むだけの口は null を返す（ページは「まだ来客なし」と出す）。来たら次に開く
let db: DatabaseSync | null = null;
/** DB を開く。開けたら、閉じるまで同じものを使い回す。 */
function openDb(): DatabaseSync | null {
  if (db === null && existsSync(dbPath)) {
    // 記録係が書いているあいだは、待ってから読む（busy_timeout）
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  }
  return db;
}

const app = createViewerApp({
  openDb,
  excludeSources,
  dashboardDir,
  // DB のファイルがまだ無ければ測らない
  usage: () => {
    const opened = openDb();
    return opened === null ? null : readDbUsage(opened, dbPath, maxBytes);
  },
  bucketUsage: () => readBucketUsage(bucketUsagePath, new Date()),
});

// 既定は手元だけで待ち受ける。送り元の IP アドレスが並ぶので、名簿は世界に開かない
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`来客名簿が ${info.address}:${info.port} で待ち受けています`);
});

// 止めるときは、受け付けを閉じてから SQLite のファイルを閉じる。
// 閉じ終わらないうちにもう一度合図が来たら、待たずに終わる
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    server.close(() => {
      db?.close();
      process.exit(0);
    });
  });
}
