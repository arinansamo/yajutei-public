import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backfillRollups, DB_SCHEMA_SQL } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createViewerApp } from "./app.ts";
import { readDbUsage } from "./usage.ts";

/** 今の時刻。日本時間で 2026-11-29 12:00。 */
const NOW = new Date("2026-11-29T03:00:00.000Z");

/** 片付けるもの。 */
const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダの中の、DB のファイルの場所。ファイルはまだ作らない。 */
function tempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-viewer-"));
  dirs.push(dir);
  return path.join(dir, "attacks.sqlite");
}

/** 記録 1 件。detail には罠ごとの項目を入れる。 */
type Row = {
  trap: string;
  startedAt: string;
  heldMs: number;
  sourceIp: string;
  detail: Record<string, unknown>;
  /** 記録係が割り出した場所（国と回線の持ち主）。無ければ割り出せなかった記録 */
  geo?: { country: string; asOrg: string };
};

/**
 * 記録係と同じ表を一時フォルダに作って記録を入れ、本番と同じく読むだけの口で開いた DB を返す。
 * 集計表は、記録係が前からある DB を開いたときと同じ数え直し（backfillRollups）で埋める。
 * 書き手は WAL のまま開きっぱなしにして、記録係が動いている最中に読むのと同じ形にする。
 * @param rows 記録
 * @param sourceDays 送り元と日ごとの件数（送り元・日・中身ごとためた数・数だけ数えた数）
 * @param excludeSources 記録係が集計表に入れない送り元（記録係の EXCLUDE_SOURCES）
 */
function setupDb(
  rows: Row[],
  sourceDays: [string, string, number, number][] = [],
  excludeSources: readonly string[] = [],
) {
  const file = tempDbPath();
  const writer = new DatabaseSync(file);
  dbs.push(writer);
  writer.exec("PRAGMA journal_mode = WAL");
  writer.exec(DB_SCHEMA_SQL);
  const insert = writer.prepare(
    "INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail, country, as_org) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  // 1 件ずつ書き終えると遅いので、まとめて 1 つのまとまりで書く（記録の多いテストが時間切れにならないように）
  writer.exec("BEGIN");
  for (const row of rows) {
    const endedAt = new Date(Date.parse(row.startedAt) + row.heldMs).toISOString();
    insert.run(
      row.trap,
      row.startedAt,
      endedAt,
      row.sourceIp,
      40000,
      JSON.stringify(row.detail),
      row.geo?.country ?? null,
      row.geo?.asOrg ?? null,
    );
  }
  const addDay = writer.prepare(
    "INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const [key, day, stored, counted] of sourceDays) {
    addDay.run(key, day, stored, counted, `${day}T00:00:00.000Z`);
  }
  backfillRollups(writer, { excludeSources });
  writer.exec("COMMIT");
  const reader = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  dbs.push(reader);
  return { file, writer, reader };
}

/** 偽 WordPress の記録の detail。 */
function wp(
  method: string,
  pathname: string,
  login: { username: string; password: string } | null = null,
  userAgent: string | null = "Mozilla/5.0",
) {
  return { method, path: pathname, userAgent, status: 200, fakeRecords: 0, login };
}

/** よくある来客の記録。 */
const ROWS: Row[] = [
  // 日本時間 11/29 09:30
  {
    trap: "wordpress",
    startedAt: "2026-11-29T00:30:00.000Z",
    heldMs: 1500,
    sourceIp: "203.0.113.1",
    detail: wp(
      "POST",
      "/wp-login.php",
      { username: "admin", password: "123456" },
      "python-requests/2.32",
    ),
    geo: { country: "US", asOrg: "Google LLC" },
  },
  // 日本時間 11/29 10:00
  {
    trap: "wordpress",
    startedAt: "2026-11-29T01:00:00.000Z",
    heldMs: 200,
    sourceIp: "203.0.113.1",
    detail: wp("GET", "/"),
    geo: { country: "US", asOrg: "Google LLC" },
  },
  // 日本時間 11/28 23:00（昨日）
  {
    trap: "wordpress",
    startedAt: "2026-11-28T14:00:00.000Z",
    heldMs: 1000,
    sourceIp: "198.51.100.2",
    detail: wp("POST", "/wp-login.php", { username: "admin", password: "123456" }),
    geo: { country: "JP", asOrg: "NTT Communications" },
  },
  // 日本時間 11/29 11:00。今はもう無い罠の記録（ページは名前のまま出す）。HTTP でなくても、ログインを試していれば数える
  {
    trap: "retired-trap",
    startedAt: "2026-11-29T02:00:00.000Z",
    heldMs: 5 * 60_000,
    sourceIp: "192.0.2.3",
    detail: { login: { username: "root", password: "root" } },
  },
  // 日本時間 11/29 00:00 ちょうど（今日の始まり）
  {
    trap: "ssh-tarpit",
    startedAt: "2026-11-28T15:00:00.000Z",
    heldMs: 60 * 60_000,
    sourceIp: "192.0.2.4",
    detail: {},
    geo: { country: "CN", asOrg: "Chinanet" },
  },
];

describe("GET /health", () => {
  it("{ ok: true } を返す", async () => {
    const res = await createViewerApp({ openDb: () => null }).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("満杯メーター", () => {
  it("DB の中で使っているページと WAL の一時ファイルの大きさを合わせて、上限と並べて読むだけの口で渡す", async () => {
    const { file, writer, reader } = setupDb(ROWS);
    const usage = readDbUsage(reader, file, 10 * 1024 ** 3);
    expect(usage.maxBytes).toBe(10 * 1024 ** 3);
    const get = (sql: string) => Object.values(writer.prepare(sql).get() ?? {})[0] as number;
    const pages = get("PRAGMA page_count") - get("PRAGMA freelist_count");
    // 書き手が開いたままなので、書いた分は WAL の一時ファイルにもある
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
    expect(usage.usedBytes).toBe(pages * get("PRAGMA page_size") + statSync(`${file}-wal`).size);

    const res = await createViewerApp({
      openDb: () => reader,
      now: () => NOW,
      usage: () => usage,
    }).request("/api/summary");
    expect(((await res.json()) as { stats: { usage: unknown } }).stats.usage).toEqual(usage);
  });

  it("古い記録を消すと、ファイルは縮まなくても使い具合は下がる", () => {
    const big: Row[] = Array.from({ length: 2000 }, (_, i) => ({
      trap: "wordpress",
      startedAt: new Date(Date.parse("2026-11-01T00:00:00.000Z") + i * 1000).toISOString(),
      heldMs: 10,
      sourceIp: "203.0.113.1",
      // 集計表に入らない道具の名前を長くして、生の記録だけを大きくする
      detail: wp("GET", "/", null, `${"x".repeat(1000)}/${i}`),
    }));
    const { file, writer, reader } = setupDb(big);
    // WAL の一時ファイルの分を本体に書き戻して空にし、本体の中の使い具合だけを比べる
    const checkpoint = () => writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    checkpoint();
    const before = readDbUsage(reader, file, 1024 ** 3).usedBytes;
    const fileBefore = statSync(file).size;

    writer.exec("DELETE FROM attacks");
    checkpoint();
    const after = readDbUsage(reader, file, 1024 ** 3).usedBytes;
    // 消した分のページは空きになるだけで、ファイルの大きさは変わらない
    expect(statSync(file).size).toBe(fileBefore);
    expect(after).toBeLessThan(before / 2);
  });
});
