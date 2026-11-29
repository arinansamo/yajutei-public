import { type AttackRecord, AttackRecordSchema } from "@yajutei/shared";
import { describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";
import { leakedListHead, leakedListRow } from "./leaked-list.ts";

/** 名簿を速く流す罠と、送られた記録をためる場所を作る。 */
function setup(leakedList: Parameters<typeof createWordpressTrap>[0]["leakedList"] = {}) {
  const records: AttackRecord[] = [];
  const app = createWordpressTrap({
    report: (record) => records.push(record),
    source: () => ({ ip: "198.51.100.7", port: 40000 }),
    leakedList: { intervalsMs: [5], random: () => 0, ...leakedList },
  });
  return { app, records };
}

/** 条件が満たされるまで少しずつ待つ。 */
async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("待ちきれなかった");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** 本文を、行が count 行そろうまで読んで、読むのをやめる（相手が切ったことにする）。 */
async function readLines(res: Response, count: number): Promise<string[]> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.split("\n").length <= count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text.split("\n").slice(0, count);
}

describe("漏れた名簿のふりをするファイル", () => {
  it("CSV の名簿を、見出しの次から偽の個人情報で流す", async () => {
    const { app } = setup();
    const res = await app.request("/wp-content/uploads/customers.csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-length")).toBeNull();
    const lines = await readLines(res, 4);
    expect(lines[0]).toMatch(/^id,name,name_kana,/);
    expect(lines[1]).toBe(leakedListRow("csv", 1).trimEnd());
    expect(lines[2]).toBe(leakedListRow("csv", 2).trimEnd());
  });

  it("SQL の名簿は、ダンプの形で流す", async () => {
    const { app } = setup();
    const res = await app.request("/backup.sql");
    const head = leakedListHead("sql");
    // head は改行で終わるので、split の数がちょうど「見出しの行数 + 最初の 1 行」になる
    const lines = await readLines(res, head.split("\n").length);
    expect(lines.join("\n")).toContain("CREATE TABLE `wp_customers`");
    expect(lines.at(-1)).toMatch(/^INSERT INTO `wp_customers` VALUES \(1,'/);
  });

  it("相手が切ったら流すのをやめ、件数と時間を記録する", async () => {
    const { app, records } = setup();
    const res = await app.request("/db.sql");
    expect(records).toHaveLength(0);
    // ダンプの見出しは 30 行ほどあるので、それより先まで読む
    await readLines(res, 60);
    await waitFor(() => records.length === 1);
    const record = records[0] as AttackRecord;
    expect(AttackRecordSchema.safeParse(record).success).toBe(true);
    expect(record).toMatchObject({ trap: "wordpress", path: "/db.sql", status: 200 });
    expect(record.trap === "wordpress" && record.fakeRecords).toBeGreaterThan(0);
    expect(Date.parse(record.endedAt)).toBeGreaterThanOrEqual(Date.parse(record.startedAt));
  });

  it("流す長さの上限を過ぎたら、自分で流し終えて記録する", async () => {
    const { app, records } = setup({ maxDurationMs: 50 });
    const res = await app.request("/customers.csv");
    const text = await res.text();
    expect(text.split("\n").length).toBeGreaterThan(2);
    await waitFor(() => records.length === 1);
  });

  it("止める合図が来たら、流し終えて記録を送る", async () => {
    const stop = new AbortController();
    const records: AttackRecord[] = [];
    const app = createWordpressTrap({
      report: (record) => records.push(record),
      source: () => ({ ip: "198.51.100.7", port: 40000 }),
      leakedList: { intervalsMs: [5], random: () => 0 },
      stopSignal: stop.signal,
    });
    const res = await app.request("/customers.csv");
    stop.abort();
    expect((await res.text()).length).toBeGreaterThan(0);
    await waitFor(() => records.length === 1);
  });

  it("待ち時間に空の一覧を渡されても、待たずに書き続けない", async () => {
    const { app } = setup({ intervalsMs: [], maxDurationMs: 100 });
    const text = await (await app.request("/customers.csv")).text();
    // 既定の待ち時間（1919 ミリ秒）に戻るので、100 ミリ秒では 1 件しか流れない
    expect(text.trimEnd().split("\n")).toHaveLength(2);
  });

  it("同時に流す数の上限を超えたら、ふつうの 404 を返す", async () => {
    const { app } = setup({ maxStreams: 1 });
    const first = await app.request("/customers.csv");
    expect(first.status).toBe(200);
    const second = await app.request("/customers.csv");
    expect(second.status).toBe(404);
    await (first.body as ReadableStream).cancel();
  });

  it("切れたあとは、また流せるようになる", async () => {
    const { app, records } = setup({ maxStreams: 1 });
    await readLines(await app.request("/customers.csv"), 3);
    await waitFor(() => records.length === 1);
    expect((await app.request("/customers.csv")).status).toBe(200);
  });
});
