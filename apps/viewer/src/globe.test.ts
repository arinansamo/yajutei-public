import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backfillRollups, createRollupWriter, DB_SCHEMA_SQL } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createViewerApp, parseEventId, VIEWER_CSP } from "./app.ts";
import { readAsset } from "./assets.ts";
import { type BucketUsage, type BucketUsageState, parseBucketUsage } from "./bucket.ts";
import { createGlobeFeed, type GlobeEvent } from "./feed.ts";
import {
  estimateMemeLines,
  type GlobeSummary,
  jstDayRange,
  MEME_LINES_SINCE_HOUR,
  readGlobePlace,
  readGlobeSummary,
} from "./globe.ts";

/** 今の時刻。日本時間で 2026-11-29 12:00（UTC の 03 時）。 */
const NOW = new Date("2026-11-29T03:00:00.000Z");

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダ。 */
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-globe-"));
  dirs.push(dir);
  return dir;
}

/** 記録 1 件。 */
type Row = {
  trap: string;
  startedAt: string;
  heldMs: number;
  sourceIp: string;
  detail?: Record<string, unknown>;
  geo?: { country: string; city: string; latitude: number; longitude: number; asOrg?: string };
  repeat?: number;
};

/**
 * 記録係と同じ表を作り、記録を入れて集計表を数え直した DB を、書き手と読むだけの口の両方で返す。
 * @param rows 記録
 * @param excludeSources 記録係が集計表に入れない送り元
 */
function setupDb(rows: Row[], excludeSources: readonly string[] = []) {
  const file = path.join(tempDir(), "attacks.sqlite");
  const writer = new DatabaseSync(file);
  dbs.push(writer);
  writer.exec("PRAGMA journal_mode = WAL");
  writer.exec(DB_SCHEMA_SQL);
  writer.exec("BEGIN");
  for (const row of rows) insertRow(writer, row);
  backfillRollups(writer, { excludeSources });
  writer.exec("COMMIT");
  const reader = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  dbs.push(reader);
  return { file, writer, reader };
}

/** 生の記録を 1 行入れる（集計表には足さない）。 */
function insertRow(db: DatabaseSync, row: Row): void {
  const endedAt = new Date(Date.parse(row.startedAt) + row.heldMs).toISOString();
  db.prepare(
    `INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail,
      country, city, latitude, longitude, as_org, repeat_count, repeat_held_ms)
    VALUES (?, ?, ?, ?, 40000, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.trap,
    row.startedAt,
    endedAt,
    row.sourceIp,
    JSON.stringify(row.detail ?? {}),
    row.geo?.country ?? null,
    row.geo?.city ?? null,
    row.geo?.latitude ?? null,
    row.geo?.longitude ?? null,
    row.geo?.asOrg ?? null,
    row.repeat ?? 1,
    // 繰り返しをまとめた行は、どの回も同じ長さだったことにする
    ((row.repeat ?? 1) - 1) * row.heldMs,
  );
}

const SEATTLE = { country: "US", city: "シアトル", latitude: 47.6, longitude: -122.3 };
const TOKYO = { country: "JP", city: "東京", latitude: 35.7, longitude: 139.7, asOrg: "NTT" };

/** 偽 WordPress の detail。 */
function wp(pathname: string, login: { username: string; password: string } | null = null) {
  return {
    method: login ? "POST" : "GET",
    path: pathname,
    userAgent: "<script>alert(1)</script>",
    status: 200,
    fakeRecords: 0,
    login,
  };
}

const ROWS: Row[] = [
  // 日本時間 11/29 09:30
  {
    trap: "wordpress",
    startedAt: "2026-11-29T00:30:00.000Z",
    heldMs: 1500,
    sourceIp: "203.0.113.1",
    detail: wp("/wp-login.php", { username: "admin", password: "123456" }),
    geo: SEATTLE,
  },
  // 日本時間 11/29 10:00。同じ攻撃を 3 回（1 行にまとめてある）
  {
    trap: "wordpress",
    startedAt: "2026-11-29T01:00:00.000Z",
    heldMs: 200,
    sourceIp: "203.0.113.1",
    detail: wp("/"),
    geo: SEATTLE,
    repeat: 3,
  },
  // 日本時間 11/28 23:00（昨日）
  {
    trap: "ssh-tarpit",
    startedAt: "2026-11-28T14:00:00.000Z",
    heldMs: 600_000,
    sourceIp: "198.51.100.2",
    geo: TOKYO,
  },
  // 日本時間 11/29 11:00。今日いちばん長い
  {
    trap: "ssh-tarpit",
    startedAt: "2026-11-29T02:00:00.000Z",
    heldMs: 300_000,
    sourceIp: "2001:db8:0:1::5",
    geo: TOKYO,
  },
  // 場所の分からない記録
  { trap: "ssh-tarpit", startedAt: "2026-11-29T02:10:00.000Z", heldMs: 10, sourceIp: "192.0.2.4" },
];

describe("来客の地球儀の、初めに読む分", () => {
  it("基本の数字・国と都市ごとの件数と緯度経度・番付・新しい来客・今日一番長く捕まった客を、送り元を伏せずに渡す", async () => {
    const { reader } = setupDb(ROWS);
    const usage = { usedBytes: 1024, maxBytes: 4096 };
    const res = await createViewerApp({
      openDb: () => reader,
      now: () => NOW,
      usage: () => usage,
      bucketUsage: () => ({ state: "missing" }),
    }).request("/api/summary");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(VIEWER_CSP);
    const summary = (await res.json()) as GlobeSummary;
    expect(summary.stats).toEqual({
      total: 7,
      // 昨日（日本時間）の 1 件を除く
      today: 6,
      countries: 2,
      heldMs: 1500 + 3 * 200 + 600_000 + 300_000 + 10,
      logins: 1,
      // SSH の時間稼ぎが淫夢語録を送り始める前の記録だけなので 0
      memeLines: 0,
      usage,
      bucket: { state: "missing" },
    });
    expect(summary.byTrap).toEqual([
      { trap: "wordpress", count: 4, heldMs: 2100 },
      { trap: "ssh-tarpit", count: 3, heldMs: 900_010 },
    ]);
    expect(summary.countries).toEqual([
      { country: "US", count: 4, sources: 1, heldMs: 2100, byTrap: { wordpress: 4 } },
      { country: "JP", count: 2, sources: 2, heldMs: 900_000, byTrap: { "ssh-tarpit": 2 } },
    ]);
    expect(summary.cities).toEqual([
      { ...SEATTLE, count: 4, heldMs: 2100, byTrap: { wordpress: 4 } },
      {
        country: "JP",
        city: "東京",
        latitude: 35.7,
        longitude: 139.7,
        count: 2,
        heldMs: 900_000,
        byTrap: { "ssh-tarpit": 2 },
      },
    ]);
    expect(summary.logins).toEqual([{ username: "admin", password: "123456", count: 1 }]);
    expect(summary.recent.map((visit) => visit.startedAt)).toEqual([
      "2026-11-29T02:10:00.000Z",
      "2026-11-29T02:00:00.000Z",
      "2026-11-29T01:00:00.000Z",
      "2026-11-29T00:30:00.000Z",
      "2026-11-28T14:00:00.000Z",
    ]);
    expect(summary.recent[2]).toMatchObject({
      id: 2,
      source: "203.0.113.1",
      country: "US",
      city: "シアトル",
      method: "GET",
      path: "/",
      // 攻撃者が送った文字はそのまま渡す（画面の側で文字として出す）
      userAgent: "<script>alert(1)</script>",
      label: "下見",
      repeatCount: 3,
    });
    expect(summary.todaysLongest).toMatchObject({
      startedAt: "2026-11-29T02:00:00.000Z",
      source: "2001:db8:0:1::5",
      heldMs: 300_000,
    });
    expect(summary.lastId).toBe(5);
  });

  it("除ける送り元は、新しい来客にも今日一番長く捕まった客にも出さない", () => {
    const { reader } = setupDb(ROWS, ["2001:db8:0:1::5"]);
    const summary = readGlobeSummary(
      reader,
      { now: NOW, excludeSources: ["2001:db8:0:1::5"] },
      null,
    );
    expect(summary?.recent).toHaveLength(4);
    expect(summary?.todaysLongest).toMatchObject({ startedAt: "2026-11-29T00:30:00.000Z" });
    expect(summary?.stats.usage).toBeNull();
    // 送り元は伏せずに渡すので、除ける送り元の IP アドレスがどこにも出ていないことも確かめる
    expect(JSON.stringify(summary)).not.toContain("2001:db8:0:1::5");
  });

  it("今日まだ来客がいなければ、今日一番長く捕まった客は null", () => {
    const { reader } = setupDb([ROWS[2] as Row]);
    expect(
      readGlobeSummary(reader, { now: NOW, excludeSources: [] }, null)?.todaysLongest,
    ).toBeNull();
  });

  it("DB や表がまだ無ければ null を返す", async () => {
    expect(
      await (await createViewerApp({ openDb: () => null }).request("/api/summary")).json(),
    ).toBeNull();
    const empty = new DatabaseSync(":memory:");
    dbs.push(empty);
    expect(readGlobeSummary(empty, { now: NOW, excludeSources: [] }, null)).toBeNull();
    expect(empty.isTransaction).toBe(false);
  });

  it("表が無い以外のエラーは握りつぶさない", () => {
    const { reader } = setupDb(ROWS);
    reader.close();
    expect(() => readGlobeSummary(reader, { now: NOW, excludeSources: [] }, null)).toThrow();
  });
});

describe("渡した淫夢語録の数", () => {
  it("接続の数と長さの合計から、切り捨ての偏りを打ち消して見積もる。どの接続にも少なくとも 1 行は届く", () => {
    expect(estimateMemeLines(0, 0)).toBe(0);
    // 1 本 21.5 秒なら、0・10・20 秒の 3 行（0.5 + 2.15 = 2.65 → 3）
    expect(estimateMemeLines(1, 21_500)).toBe(3);
    // すぐ切った 4 本でも、4 行は届いている
    expect(estimateMemeLines(4, 400)).toBe(4);
    // 25 秒ずつ 10 本なら、本当は 3 行ずつの 30 行（5 + 25 = 30）
    expect(estimateMemeLines(10, 250_000)).toBe(30);
  });

  it("SSH の時間稼ぎが淫夢語録を送り始めた時間からの分だけを数え、偽 WordPress は数えない", async () => {
    const after = new Date("2026-11-30T14:00:00.000Z");
    const rows: Row[] = [
      // 送り始める前（数えない）
      {
        trap: "ssh-tarpit",
        startedAt: "2026-11-30T12:30:00.000Z",
        heldMs: 60_000,
        sourceIp: "192.0.2.1",
      },
      // 送り始めたあと。21.5 秒と 9 秒（同じ送り元が 2 回）
      {
        trap: "ssh-tarpit",
        startedAt: `${MEME_LINES_SINCE_HOUR}:05:00.000Z`,
        heldMs: 21_500,
        sourceIp: "192.0.2.2",
      },
      {
        trap: "ssh-tarpit",
        startedAt: `${MEME_LINES_SINCE_HOUR}:10:00.000Z`,
        heldMs: 9_000,
        sourceIp: "192.0.2.3",
        repeat: 2,
      },
      {
        trap: "wordpress",
        startedAt: `${MEME_LINES_SINCE_HOUR}:20:00.000Z`,
        heldMs: 5_000,
        sourceIp: "192.0.2.4",
        detail: wp("/"),
      },
    ];
    const { reader } = setupDb(rows);
    const summary = readGlobeSummary(reader, { now: after, excludeSources: [] }, null);
    // 3 本・合計 39.5 秒 → 1.5 + 3.95 = 5.45 → 5（本当は 3 + 1 + 1 = 5 行）
    expect(summary?.stats.memeLines).toBe(5);
  });
});

describe("都市の点の場所", () => {
  it("都市の場所は、束の緯度経度を来客の数で重みを付けて平均し、罠や読む順によらない", () => {
    /** 同じ都市に、場所の少しずつ違う束を入れた DB の、都市の点。 */
    const cityOf = (rows: Row[]) =>
      readGlobeSummary(setupDb(rows).reader, { now: NOW, excludeSources: [] }, null)?.cities;
    const at = (latitude: number, longitude: number) => ({ ...SEATTLE, latitude, longitude });
    const rows: Row[] = [
      // 罠も時間も違う束: 場所 (40, -120) に 3 件、(50, -100) に 1 件
      {
        trap: "wordpress",
        startedAt: "2026-11-29T00:00:00.000Z",
        heldMs: 1,
        sourceIp: "192.0.2.1",
        geo: at(40, -120),
      },
      {
        trap: "wordpress",
        startedAt: "2026-11-29T00:10:00.000Z",
        heldMs: 1,
        sourceIp: "192.0.2.1",
        geo: at(40, -120),
      },
      {
        trap: "ssh-tarpit",
        startedAt: "2026-11-29T00:20:00.000Z",
        heldMs: 1,
        sourceIp: "192.0.2.1",
        geo: at(40, -120),
      },
      {
        trap: "ssh-tarpit",
        startedAt: "2026-11-29T01:00:00.000Z",
        heldMs: 1,
        sourceIp: "192.0.2.2",
        geo: at(50, -100),
      },
    ];
    const expected = [
      {
        ...SEATTLE,
        latitude: 42.5,
        longitude: -115,
        count: 4,
        heldMs: 4,
        byTrap: { wordpress: 2, "ssh-tarpit": 2 },
      },
    ];
    expect(cityOf(rows)).toEqual(expected);
    expect(cityOf([...rows].reverse())).toEqual(expected);
  });
});

describe("国や都市の詳しい中身", () => {
  it("国全体は集計表から、送り元を伏せずに渡す（IPv6 は /64 ごと）", async () => {
    const { reader } = setupDb(ROWS);
    const res = await createViewerApp({ openDb: () => reader }).request("/api/place?country=JP");
    expect(await res.json()).toEqual({
      country: "JP",
      city: null,
      count: 2,
      heldMs: 900_000,
      byTrap: { "ssh-tarpit": 2 },
      sources: 2,
      longestHeldMs: 600_000,
      topSources: [
        { source: "198.51.100.2", count: 1 },
        { source: "2001:db8:0:1::/64", count: 1 },
      ],
    });
  });

  it("都市は、送り元を生の記録に残っている分から数える", () => {
    const { reader } = setupDb([
      ...ROWS,
      {
        trap: "wordpress",
        startedAt: "2026-11-29T02:30:00.000Z",
        heldMs: 5,
        sourceIp: "203.0.113.9",
        geo: SEATTLE,
      },
    ]);
    expect(readGlobePlace(reader, { country: "US", city: "シアトル" }, [])).toEqual({
      country: "US",
      city: "シアトル",
      count: 5,
      heldMs: 2105,
      byTrap: { wordpress: 5 },
      sources: 2,
      longestHeldMs: 1500,
      topSources: [
        { source: "203.0.113.1", count: 4 },
        { source: "203.0.113.9", count: 1 },
      ],
    });
    // 除ける送り元は、生の記録から読む分に出さない
    expect(
      readGlobePlace(reader, { country: "US", city: "シアトル" }, ["203.0.113.1"]),
    ).toMatchObject({
      sources: 1,
      longestHeldMs: 5,
    });
  });

  it("国の書き方がおかしければ 400、DB が無ければ null", async () => {
    const app = createViewerApp({ openDb: () => null });
    for (const query of [
      "",
      "?country=jp",
      "?country=JPN",
      `?country=JP&city=${"x".repeat(201)}`,
      "?country=JP&city=",
    ]) {
      expect((await app.request(`/api/place${query}`)).status).toBe(400);
    }
    expect(await (await app.request("/api/place?country=JP")).json()).toBeNull();
    const empty = new DatabaseSync(":memory:");
    dbs.push(empty);
    expect(readGlobePlace(empty, { country: "JP", city: null }, [])).toBeNull();
  });
});

describe("LIVE の出来事", () => {
  /** 出来事を受け取って、ためておく。 */
  function collect() {
    const events: GlobeEvent[] = [];
    return { events, listener: (event: GlobeEvent) => events.push(event) };
  }

  it("初めに見たときの分は送らず、そのあとの新しい来客と、基本の数字の変化を送る", () => {
    const { writer, reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const { events, listener } = collect();
    const unsubscribe = feed.subscribe(listener);
    // つないだときに 1 回見る。今ある来客は送らず、基本の数字だけ送る
    expect(events.map((e) => e.type)).toEqual(["stats"]);
    events.length = 0;
    feed.poll();
    expect(events).toEqual([]);

    // 新しい来客が来て、記録係が集計表にも足したとき
    const row: Row = {
      trap: "wordpress",
      startedAt: "2026-11-29T02:59:00.000Z",
      heldMs: 7,
      sourceIp: "203.0.113.50",
      detail: wp("/.env"),
      geo: SEATTLE,
    };
    insertRow(writer, row);
    createRollupWriter(writer).add({
      trap: row.trap,
      startedAt: row.startedAt,
      endedAt: "2026-11-29T02:59:00.007Z",
      sourceIp: row.sourceIp,
      ...SEATTLE,
      asOrg: null,
      detail: row.detail ?? {},
    });
    feed.poll();
    expect(events).toMatchObject([
      {
        type: "visit",
        added: 1,
        visit: { id: 6, source: "203.0.113.50", path: "/.env", label: "攻撃" },
      },
      { type: "stats", stats: { total: 8 } },
    ]);
    unsubscribe();
    expect(feed.size()).toBe(0);
  });

  it("控えの置き場のメーターも基本の数字と一緒に送り、数え直して変わったら送り直す", () => {
    const { reader } = setupDb(ROWS);
    let bucket: BucketUsageState = { state: "missing" };
    const feed = createGlobeFeed({
      openDb: () => reader,
      now: () => NOW,
      bucketUsage: () => bucket,
      intervalMs: 60_000,
    });
    const { events, listener } = collect();
    feed.subscribe(listener);
    expect(events).toMatchObject([{ type: "stats", stats: { bucket: { state: "missing" } } }]);
    events.length = 0;
    feed.poll();
    expect(events).toEqual([]);

    const usage = parseBucketUsage(
      JSON.stringify({
        version: 1,
        countedAt: "2026-11-29T02:30:00Z",
        bucket: "yajutei-backup",
        standard: {
          bytes: 91_534,
          objects: 9,
          limitBytes: 8 * 1024 ** 3,
          freeBytes: 10 * 1024 ** 3,
        },
        archive: { bytes: 0, objects: 0, limitBytes: 9 * 1024 ** 3, freeBytes: 10 * 1024 ** 3 },
        other: { bytes: 0, objects: 0 },
      }),
    );
    expect(usage).not.toBeNull();
    bucket = { state: "counted", stale: false, usage: usage as BucketUsage };
    feed.poll();
    expect(events).toMatchObject([
      {
        type: "stats",
        stats: { total: 7, bucket: { state: "counted", usage: { standard: { bytes: 91_534 } } } },
      },
    ]);

    // 中身は同じまま、数えてから 1 日半を過ぎて古くなったときも、送り直す
    events.length = 0;
    bucket = { state: "counted", stale: true, usage: usage as BucketUsage };
    feed.poll();
    expect(events).toMatchObject([{ type: "stats", stats: { bucket: { stale: true } } }]);
    events.length = 0;
    feed.poll();
    expect(events).toEqual([]);
    feed.close();
  });

  it("今の時間の行の回数が増えたら、その行を増えた回数と一緒にもう一度送る", () => {
    const { writer, reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const { events, listener } = collect();
    feed.subscribe(listener);
    // 今の時間（UTC の 03 時）に始まった行
    insertRow(writer, {
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T03:00:00.000Z",
      heldMs: 1,
      sourceIp: "192.0.2.77",
    });
    feed.poll();
    events.length = 0;
    writer.exec("UPDATE attacks SET repeat_count = 4 WHERE id = 6");
    feed.poll();
    expect(events).toMatchObject([{ type: "visit", added: 3, visit: { id: 6, repeatCount: 4 } }]);
    events.length = 0;
    feed.poll();
    expect(events).toEqual([]);
    feed.close();
  });

  it("除ける送り元の来客は送らない。つなぐときに番号を渡すと、その先の分をまず送る", () => {
    const { reader } = setupDb(ROWS);
    const feed = createGlobeFeed({
      openDb: () => reader,
      now: () => NOW,
      excludeSources: ["192.0.2.4"],
      intervalMs: 60_000,
    });
    const { events, listener } = collect();
    feed.subscribe(listener, 3);
    expect(
      events.filter((e) => e.type === "visit").map((e) => e.type === "visit" && e.visit.id),
    ).toEqual([4]);
    feed.close();
  });

  it("DB がまだ無いときや表が無いときは、何も送らずに待つ", () => {
    const { events, listener } = collect();
    const none = createGlobeFeed({ openDb: () => null, intervalMs: 60_000 });
    none.subscribe(listener, 0);
    none.poll();
    none.close();
    const empty = new DatabaseSync(":memory:");
    dbs.push(empty);
    const noTables = createGlobeFeed({ openDb: () => empty, intervalMs: 60_000 });
    noTables.subscribe(listener, 0);
    noTables.poll();
    noTables.close();
    expect(events).toEqual([]);
  });

  /** SSE の応答を、ある文字が出てくるまで読む。 */
  async function readUntil(res: Response, needle: string): Promise<string> {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes(needle)) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    await reader.cancel();
    return text;
  }

  it("LIVE の口は、SSE で新しい来客を送り、つないでいる人が多すぎれば断る", async () => {
    const { writer, reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 10 });
    const app = createViewerApp({
      openDb: () => reader,
      now: () => NOW,
      feed,
      maxLiveClients: 1,
      heartbeatMs: 5,
    });
    const res = await app.request("/api/events?after=5");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("content-security-policy")).toBe(VIEWER_CSP);
    // 1 人目がつないでいるあいだは、2 人目を断る
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await app.request("/api/events")).status).toBe(503);
    insertRow(writer, {
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T02:58:00.000Z",
      heldMs: 3,
      sourceIp: "198.51.100.200",
    });
    const text = await readUntil(res, "event: visit");
    expect(text).toContain("retry: 5000");
    expect(text).toContain("event: stats");
    expect(text).toMatch(/event: visit\ndata: \{"visit":\{"id":6,.*"source":"198\.51\.100\.200"/);
    expect(text).toContain("id: 6");
    // 切ったら、受け取る人から外れる
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(feed.size()).toBe(0);
  });

  it("何も無くても、まだつながっていると送る", async () => {
    const { reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const app = createViewerApp({ openDb: () => reader, feed, heartbeatMs: 5 });
    expect(await readUntil(await app.request("/api/events"), ": ping")).toContain(": ping");
    feed.close();
  });

  it("つなぎ直しでは、URL の after より Last-Event-ID を先に見る", async () => {
    const { reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const app = createViewerApp({ openDb: () => reader, feed });
    const res = await app.request("/api/events?after=0", {
      headers: { "Last-Event-ID": "4" },
    });
    const text = await readUntil(res, "event: stats");
    // 番号 4 より先の 5 だけを送り、after=0 から全部を送り直さない
    expect(text.match(/^id: \d+$/gm)).toEqual(["id: 5"]);
    feed.close();
  });

  it("after が空や数でなければ、取りこぼしの分は送らない", async () => {
    const { reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const app = createViewerApp({ openDb: () => reader, feed });
    for (const query of [
      "?after=",
      "?after=abc",
      "?after=-1",
      "?after=-5",
      "?after=1e3",
      "?after=1.5",
    ]) {
      const text = await readUntil(await app.request(`/api/events${query}`), "event: stats");
      expect(text, query).not.toContain("event: visit");
    }
    // Last-Event-ID も、0 以上の整数でなければ読まない（空や負の数で、初めから送り直さない）
    for (const header of ["", "-5", "x"]) {
      const res = await app.request("/api/events", { headers: { "Last-Event-ID": header } });
      expect(await readUntil(res, "event: stats"), header).not.toContain("event: visit");
    }
    expect(parseEventId(undefined)).toBeUndefined();
    expect(parseEventId("")).toBeUndefined();
    expect(parseEventId("-5")).toBeUndefined();
    expect(parseEventId(" 5")).toBeUndefined();
    expect(parseEventId("9".repeat(16))).toBeUndefined();
    expect(parseEventId("0")).toBe(0);
    expect(parseEventId("12")).toBe(12);
    feed.close();
  });

  it("取りこぼしの分として送った行は、みんなに配る分でもう一度送らない", () => {
    const { writer, reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const first = collect();
    const second = collect();
    // 1 人目がつないだときに DB を見る（番号 5 まで見た）
    feed.subscribe(first.listener);
    // DB を次に見る前に 2 行増え、2 人目が番号 5 から先を取りこぼしとして受け取る
    insertRow(writer, {
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T02:50:00.000Z",
      heldMs: 1,
      sourceIp: "198.51.100.10",
    });
    insertRow(writer, {
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T02:51:00.000Z",
      heldMs: 1,
      sourceIp: "198.51.100.11",
    });
    feed.subscribe(second.listener, 5);
    const ids = (events: GlobeEvent[]) =>
      events.flatMap((e) => (e.type === "visit" ? [e.visit.id] : []));
    expect(ids(second.events)).toEqual([6, 7]);
    // 次に DB を見て配るとき、1 人目には送り、2 人目には送り直さない
    feed.poll();
    expect(ids(first.events)).toEqual([6, 7]);
    expect(ids(second.events)).toEqual([6, 7]);
    feed.close();
  });

  it("取りこぼしの分は一度に見る数を超えても全部送り、多すぎれば読み直してもらう", () => {
    const { reader } = setupDb(ROWS);
    const all = collect();
    const feed = createGlobeFeed({
      openDb: () => reader,
      now: () => NOW,
      intervalMs: 60_000,
      batchSize: 2,
      maxReplay: 10,
    });
    feed.subscribe(all.listener, 0);
    expect(all.events.flatMap((e) => (e.type === "visit" ? [e.visit.id] : []))).toEqual([
      1, 2, 3, 4, 5,
    ]);
    feed.close();

    const tooMany = collect();
    const small = createGlobeFeed({
      openDb: () => reader,
      now: () => NOW,
      intervalMs: 60_000,
      maxReplay: 3,
    });
    small.subscribe(tooMany.listener, 0);
    expect(tooMany.events.filter((e) => e.type !== "stats")).toEqual([{ type: "reload" }]);
    small.close();
  });

  it("読み直してほしい知らせも、SSE で送る", async () => {
    const { reader } = setupDb(ROWS);
    const feed = createGlobeFeed({
      openDb: () => reader,
      now: () => NOW,
      intervalMs: 60_000,
      maxReplay: 1,
    });
    const app = createViewerApp({ openDb: () => reader, feed });
    const text = await readUntil(await app.request("/api/events?after=0"), "event: reload");
    expect(text).toContain("event: reload\ndata: {}");
    expect(text).not.toContain("event: visit");
    feed.close();
  });

  it("繰り返しの知らせには番号を付けない（ブラウザの覚える最後の番号が戻らないように）", async () => {
    const { writer, reader } = setupDb(ROWS);
    const feed = createGlobeFeed({ openDb: () => reader, now: () => NOW, intervalMs: 60_000 });
    const app = createViewerApp({ openDb: () => reader, feed });
    insertRow(writer, {
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T03:00:00.000Z",
      heldMs: 1,
      sourceIp: "192.0.2.77",
    });
    const res = await app.request("/api/events");
    writer.exec("UPDATE attacks SET repeat_count = 2 WHERE id = 6");
    feed.poll();
    const text = await readUntil(res, "event: visit");
    expect(text).toMatch(
      /event: visit\ndata: \{"visit":\{"id":6,[^\n]*"repeatCount":2[^\n]*\},"added":1\}\n\n/,
    );
    expect(text).not.toContain("id: 6");
    feed.close();
  });
});

describe("来客の地球儀のページと、組み立て済みのファイル", () => {
  /** 組み立て済みのファイルのフォルダをまねて作る。 */
  function dist(): string {
    const dir = tempDir();
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>来客の地球儀</title>");
    writeFileSync(path.join(dir, "assets", "index-abc123.js"), "console.log(1)");
    writeFileSync(path.join(dir, "assets", "secret.sqlite"), "x");
    writeFileSync(path.join(dir, ".env"), "SECRET=1");
    return dir;
  }

  it("ページは取っておかせず、名前にハッシュの入ったファイルは長く取っておかせる。どちらも自分のスクリプトだけを許す CSP を付ける", async () => {
    const app = createViewerApp({ openDb: () => null, dashboardDir: dist() });
    const page = await app.request("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toBe(VIEWER_CSP);
    expect(await page.text()).toContain("来客の地球儀");

    const script = await app.request("/assets/index-abc123.js");
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("CSP は、自分のサーバーのものだけを許し、外の読み込みを許さない。読むだけの口や 404 にも付ける", async () => {
    expect(VIEWER_CSP).toContain("default-src 'none'");
    expect(VIEWER_CSP).toContain("script-src 'self'");
    expect(VIEWER_CSP).toContain("connect-src 'self'");
    expect(VIEWER_CSP).not.toMatch(/https?:|\*|'unsafe-eval'/);
    expect(VIEWER_CSP).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    const app = createViewerApp({ openDb: () => null });
    for (const url of ["/", "/api/summary", "/health", "/missing"]) {
      expect((await app.request(url)).headers.get("content-security-policy"), url).toBe(VIEWER_CSP);
    }
  });

  it("前の道（/globe/…）は、しおりが切れないよう、/ の下の同じ道へ 301 で転送する。よその場所へは飛ばさない", async () => {
    const app = createViewerApp({ openDb: () => null, dashboardDir: dist() });
    const location = async (url: string) => {
      const res = await app.request(url);
      expect(res.status, url).toBe(301);
      return res.headers.get("location");
    };
    expect(await location("/globe")).toBe("/");
    expect(await location("/globe/")).toBe("/");
    expect(await location("/globe/assets/index-abc123.js")).toBe("/assets/index-abc123.js");
    expect(await location("/globe/api/place?country=JP&city=Tokyo")).toBe(
      "/api/place?country=JP&city=Tokyo",
    );
    expect(await location("/globe//example.com/")).toBe("/");
    expect(await location("/globe/\\example.com/")).toBe("/");
    // 符号にした「/」は道の中の文字のまま渡るので、このサーバーの中にとどまる
    expect(await location("/globe/%2F%2Fexample.com/")).toBe("/%2F%2Fexample.com/");
  });

  it("フォルダの外や、隠しファイル・種類の分からないファイルは配らない。組み立てていなければ 404", async () => {
    const dir = dist();
    const app = createViewerApp({ openDb: () => null, dashboardDir: dir });
    for (const url of [
      "/../package.json",
      "/%2e%2e/package.json",
      "/assets/%2e%2e%2f%2e%2e%2fpackage.json",
      "/.env",
      "/assets/secret.sqlite",
      "/missing.js",
      "/assets",
      "/api",
      "/api/missing",
    ]) {
      expect((await app.request(url)).status, url).toBe(404);
    }
    for (const bad of ["", "a\\b.js", "a\0.js", "./index.html", "assets//x.js", "../index.html"]) {
      expect(readAsset(dir, bad), bad).toBeNull();
    }
    expect((await createViewerApp({ openDb: () => null }).request("/")).status).toBe(404);
  });
});

describe("日本時間の今日の境目", () => {
  it("日本時間の 0 時から、次の 0 時の手前までを今日とする", () => {
    const today = { start: "2026-11-28T15:00:00.000Z", end: "2026-11-29T15:00:00.000Z" };
    expect(jstDayRange(new Date("2026-11-28T15:00:00.000Z"))).toEqual(today);
    expect(jstDayRange(new Date("2026-11-29T14:59:59.999Z"))).toEqual(today);
    expect(jstDayRange(new Date("2026-11-28T14:59:59.999Z")).start).toBe(
      "2026-11-27T15:00:00.000Z",
    );
  });
});
