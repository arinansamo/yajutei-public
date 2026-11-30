import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { readAsset } from "./assets.ts";
import type { BucketUsageState } from "./bucket.ts";
import { createGlobeFeed, type GlobeEvent, type GlobeFeed } from "./feed.ts";
import { readGlobePlace, readGlobeSummary } from "./globe.ts";
import type { DbUsage } from "./usage.ts";

/** createViewerApp の決まり。テストでは、どれも差し替えられる。 */
export type ViewerOptions = {
  /** 記録係の DB を開く口。ファイルがまだ無ければ null を返す。開いた DB は読むだけで、書き換えない */
  openDb: () => DatabaseSync | null;
  /** 今の時刻。「今日」の境目に使う */
  now?: () => Date;
  /**
   * 出さない送り元の IP アドレス（自分たちの試しの分）。生の記録から読む「いま来た客」などから除く。
   * 数字は、記録係が集計表に入れる前に除いている（記録係の EXCLUDE_SOURCES に同じものを渡す）
   */
  excludeSources?: readonly string[];
  /** DB の使い具合（満杯メーター）を測る口。DB のファイルがまだ無ければ null を返す。既定は測らない */
  usage?: () => DbUsage | null;
  /**
   * 控えの置き場（Object Storage のバケット）に置いた量を読む口。既定は出さない（null）。
   * バケットを数えるのはサーバーの上の仕組みで、ここでは数えた結果のファイルを読むだけにする（箱から外へは出ない）
   */
  bucketUsage?: () => BucketUsageState | null;
  /** 来客の地球儀の組み立て済みのファイルのフォルダ（apps/dashboard の dist）。null なら、ページは配らない（読むだけの口は動く） */
  dashboardDir?: string | null;
  /** 来客の地球儀の LIVE の出来事を配る口。既定は、ここで作る（DB を 2 秒ごとに見る） */
  feed?: GlobeFeed;
  /** LIVE の口に同時につなげる数の上限。超えたら断る（つなぎっぱなしで箱のメモリを使い切らせない） */
  maxLiveClients?: number;
  /** LIVE の口で、何も無くても「まだつながっている」と送る間隔（ミリ秒） */
  heartbeatMs?: number;
};

/** 来客の地球儀を前に /globe/ の下で配っていたときの道筋。しおりが切れないよう、/ の下の同じ道へ転送する。 */
const OLD_GLOBE_BASE = "/globe";

/**
 * どの応答にも付ける CSP。自分のサーバーから配るスクリプト・CSS・画像と、自分のサーバーへの読み込みだけを許す。外の読み込みは許さない。
 * 地球儀（three.js）は、組み立てた模様を data: や blob: の画像として読み込むことがあるので、画像だけそれも許す。
 * Svelte は要素の style を書き換えるので、style は 'unsafe-inline' も許す（スクリプトは許さない）。
 */
export const VIEWER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** どの応答にも付ける見出し。 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": VIEWER_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/**
 * 来客名簿の箱の HTTP の口（来客の地球儀のページと、その読むだけの口）を組み立てる。
 * @param options DB を開く口・今の時刻・除ける送り元・DB の使い具合を測る口・来客の地球儀のファイルなど
 * @returns Hono のアプリ
 */
export function createViewerApp({
  openDb,
  now = () => new Date(),
  excludeSources = [],
  usage = () => null,
  bucketUsage = () => null,
  dashboardDir = null,
  feed = createGlobeFeed({ openDb, now, excludeSources, usage, bucketUsage }),
  maxLiveClients = 8,
  heartbeatMs = 15_000,
}: ViewerOptions): Hono {
  const app = new Hono();

  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
    // 取っておいてよいと決めたもの（名前にハッシュの入ったファイル）以外は、取っておかせない
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });

  app.get("/health", (c) => c.json({ ok: true }));

  // ---- 来客の地球儀の、読むだけの口 ----

  // 初めに読む分。DB や表がまだ無ければ null
  app.get("/api/summary", (c) => {
    const db = openDb();
    const summary =
      db === null
        ? null
        : readGlobeSummary(db, { now: now(), excludeSources }, usage(), bucketUsage());
    return c.json(summary);
  });

  // 国（と都市）を押したときの詳しい中身
  app.get("/api/place", (c) => {
    const country = c.req.query("country") ?? "";
    const city = c.req.query("city") ?? null;
    if (!/^[A-Z]{2}$/.test(country) || (city !== null && (city === "" || city.length > 200))) {
      return c.json({ error: "国は 2 文字の大文字、都市は 200 文字までで渡してください" }, 400);
    }
    const db = openDb();
    const place = db === null ? null : readGlobePlace(db, { country, city }, excludeSources);
    return c.json(place);
  });

  // LIVE の口（Server-Sent Events）。新しい来客・繰り返し・基本の数字と満杯メーターの変化を送る
  app.get("/api/events", (c) => {
    if (feed.size() >= maxLiveClients) {
      return c.json({ error: "LIVE の口につないでいる人が多すぎます" }, 503);
    }
    // つなぎ直したときにブラウザが送る最後の番号（Last-Event-ID）か、開いたときに読んだ分の番号（after）から先を送る。
    // ブラウザがひとりでにつなぎ直すときも URL の after は初めのままなので、Last-Event-ID を先に見る（古い分を送り直さないように）
    const after = parseEventId(c.req.header("Last-Event-ID")) ?? parseEventId(c.req.query("after"));
    return streamSSE(c, async (stream) => {
      // 送るのは 1 つずつ順に。読むのが遅すぎる相手は、ためこまずに切る
      let pending: Promise<unknown> = stream.write("retry: 5000\n\n");
      let queued = 0;
      const enqueue = (write: () => Promise<unknown>) => {
        if (queued >= 500) {
          stream.abort();
          return;
        }
        queued++;
        pending = pending.then(write).finally(() => queued--);
      };
      const send = (event: GlobeEvent) => enqueue(() => stream.writeSSE(toMessage(event)));
      const unsubscribe = feed.subscribe(send, after);
      const heartbeat = setInterval(() => enqueue(() => stream.write(": ping\n\n")), heartbeatMs);
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // ---- 前の道（/globe/…）。しおりが切れないよう、/ の下の同じ道へ転送する ----
  app.get(OLD_GLOBE_BASE, (c) => c.redirect("/", 301));
  app.get(`${OLD_GLOBE_BASE}/*`, (c) => {
    const url = new URL(c.req.url);
    const rest = url.pathname.slice(`${OLD_GLOBE_BASE}/`.length);
    // 「/globe//よそ」のような道で、よその場所（//よそ）へ飛ばさない。転送先は、いつもこのサーバーの / の下にする
    return c.redirect(/^[/\\]/.test(rest) ? "/" : `/${rest}${url.search}`, 301);
  });

  // ---- 来客の地球儀のページと、組み立て済みのファイル ----
  app.get("/*", (c) => {
    const rest = c.req.path.slice(1);
    const asset =
      dashboardDir === null ? null : readAsset(dashboardDir, rest === "" ? "index.html" : rest);
    if (asset === null) return c.text("見つかりません", 404);
    c.header("Content-Type", asset.contentType);
    c.header("Cache-Control", asset.immutable ? "public, max-age=31536000, immutable" : "no-store");
    return c.body(asset.body);
  });

  return app;
}

/**
 * LIVE の口の、取りこぼしの起点の番号を読む。0 以上の整数の書き方でなければ（空も）、取りこぼしは送らない。
 * @param value Last-Event-ID の見出しか、after の値
 * @returns 番号。読めなければ undefined
 */
export function parseEventId(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,15}$/.test(value)) return undefined;
  return Number(value);
}

/**
 * LIVE の出来事を、SSE の 1 通にする。
 * 番号（id）は新しい行にだけ付ける。繰り返しの知らせは古い行の番号なので、付けるとブラウザの覚える最後の番号が戻り、
 * つなぎ直したときに古い分を送り直すことになる（番号の無い知らせでは、ブラウザは覚えた番号を変えない）。
 * @param event 出来事
 */
function toMessage(event: GlobeEvent): { event: string; data: string; id?: string } {
  switch (event.type) {
    case "visit":
      return {
        event: "visit",
        data: JSON.stringify({ visit: event.visit, added: event.added }),
        ...(event.repeat ? {} : { id: String(event.visit.id) }),
      };
    case "stats":
      return { event: "stats", data: JSON.stringify(event.stats) };
    case "reload":
      return { event: "reload", data: "{}" };
  }
}
