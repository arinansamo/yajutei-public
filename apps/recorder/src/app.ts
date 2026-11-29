import { AttackRecordSchema, TRAP_KINDS } from "@yajutei/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type Geo, NO_GEO } from "./geo.ts";
import type { InsertResult, Store } from "./store.ts";

/** 記録1件の本文の大きさの上限。記録の項目の上限から見て、十分に余裕がある大きさ。 */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * 記録係の HTTP の口を組み立てる。
 * @param store 記録をためる口
 * @param locate 攻撃元の IP の場所を割り出す。既定は割り出さない（すべて null）
 * @returns Hono のアプリ
 */
export function createApp(store: Store, locate: (ip: string) => Geo = () => NO_GEO): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true, traps: TRAP_KINDS, records: store.count() }));

  // 罠から記録を受け取る。形の合わないものは 400 で突き返し、ためない
  app.post(
    "/records",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        c.json({ ok: false, issues: [{ path: "", message: "本文が大きすぎます" }] }, 413),
    }),
    async (c) => {
      // JSON 以外は断る。ブラウザからの事前確認なしの書き込みを、ここで止める
      if (!c.req.header("content-type")?.startsWith("application/json")) {
        return c.json(
          { ok: false, issues: [{ path: "", message: "application/json で送ってください" }] },
          415,
        );
      }
      const body = await c.req.json().catch(() => undefined);
      const parsed = AttackRecordSchema.safeParse(body);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        }));
        return c.json({ ok: false, issues }, 400);
      }
      let result: InsertResult;
      try {
        result = store.insert(parsed.data, locate(parsed.data.sourceIp));
      } catch (error) {
        // ファイルの大きさの上限に達したときは、記録係を落とさずに「いっぱい」と返す
        if (error instanceof Error && /SQLITE_FULL|database or disk is full/.test(error.message)) {
          return c.json(
            { ok: false, issues: [{ path: "", message: "記録の置き場所がいっぱいです" }] },
            507,
          );
        }
        throw error;
      }
      // 同じ送り元が 1 日の上限を超えていたら、中身はためずに件数だけ数えたことを 202 で知らせる
      return result === "stored"
        ? c.json({ ok: true }, 201)
        : c.json({ ok: true, stored: false }, 202);
    },
  );

  return app;
}
