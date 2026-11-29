import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { renderPage } from "./page.ts";
import { readSummary } from "./summary.ts";

/** createViewerApp の決まり。テストでは、どれも差し替えられる。 */
export type ViewerOptions = {
  /** 記録係の DB を開く口。ファイルがまだ無ければ null を返す。開いた DB は読むだけで、書き換えない */
  openDb: () => DatabaseSync | null;
  /** 今の時刻。「今日」の境目と、最終更新に使う */
  now?: () => Date;
  /** 数えない送り元の IP アドレス（自分たちの試しの分）。どの数字・一覧からも除く */
  excludeSources?: readonly string[];
};

/**
 * どの応答にも付ける見出し。
 * 万一エスケープが漏れても、スクリプトや外の読み込みが動かないようにする（CSS はページの中に書いたものだけ）。
 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

/**
 * 来客名簿を眺めるページの HTTP の口を組み立てる。
 * @param options DB を開く口・今の時刻・除ける送り元
 * @returns Hono のアプリ
 */
export function createViewerApp({
  openDb,
  now = () => new Date(),
  excludeSources = [],
}: ViewerOptions): Hono {
  const app = new Hono();

  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/", (c) => {
    const at = now();
    const db = openDb();
    const summary = db === null ? null : readSummary(db, { now: at, excludeSources });
    return c.html(renderPage(summary, at));
  });

  return app;
}
