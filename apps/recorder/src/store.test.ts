import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AttackRecordSchema, sourceKey } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Geo, NO_GEO } from "./geo.ts";
import { openStore, repeatKeyOf, type Store, type StoreOptions } from "./store.ts";

const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダに置く DB のファイルの場所（中身を外から読んで確かめるため）。 */
function tempDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-store-"));
  dirs.push(dir);
  return path.join(dir, "attacks.sqlite");
}

/** 記録係を開く。テストの終わりに閉じる。 */
function open(file: string, options?: StoreOptions): Store {
  const store = openStore(file, options);
  stores.push(store);
  return store;
}

/** 記録係を閉じる（開き直しを確かめるため）。 */
function close(store: Store): void {
  store.close();
  stores.splice(stores.indexOf(store), 1);
}

/** DB を別の口で開いて、SQL の答えを読む。 */
function query(file: string, sql: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** 罠から届く記録 1 件。 */
function record(raw: Record<string, unknown>) {
  return AttackRecordSchema.parse({ sourcePort: 40000, ...raw });
}

/** 東京の場所。 */
const TOKYO: Geo = {
  country: "JP",
  city: "東京",
  latitude: 35.6893,
  longitude: 139.6899,
  asn: 2914,
  asOrg: "NTT",
};

/** いろいろな罠・送り元・時刻・場所の記録。 */
const RECORDS: [ReturnType<typeof record>, Geo][] = [
  [
    record({
      trap: "wordpress",
      startedAt: "2026-11-28T14:59:59.999Z",
      endedAt: "2026-11-28T15:00:01.234Z",
      sourceIp: "203.0.113.1",
      method: "POST",
      path: "/wp-login.php",
      userAgent: null,
      status: 200,
      fakeRecords: 0,
      login: { username: "admin", password: "123456" },
    }),
    TOKYO,
  ],
  [
    record({
      trap: "wordpress",
      startedAt: "2026-11-28T15:00:00.000Z",
      endedAt: "2026-11-28T15:00:00.333Z",
      sourceIp: "203.0.113.1",
      method: "GET",
      path: "/",
      userAgent: "curl/8",
      status: 200,
      fakeRecords: 3,
      login: null,
    }),
    TOKYO,
  ],
  [
    record({
      trap: "wordpress",
      startedAt: "2026-11-29T02:10:00.000Z",
      endedAt: "2026-11-29T02:10:00.100Z",
      sourceIp: "2001:db8::5",
      method: "POST",
      path: "/wp-login.php",
      userAgent: null,
      status: 200,
      fakeRecords: 0,
      login: { username: "admin", password: "123456" },
    }),
    { ...NO_GEO, country: "US", asOrg: "Google LLC" },
  ],
  [
    record({
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T02:00:00.000Z",
      endedAt: "2026-11-29T03:00:00.000Z",
      sourceIp: "192.0.2.4",
    }),
    NO_GEO,
  ],
  [
    record({
      trap: "ssh-tarpit",
      startedAt: "2026-11-29T02:30:00.000Z",
      endedAt: "2026-11-29T02:30:07.777Z",
      sourceIp: "192.0.2.4",
    }),
    { ...NO_GEO, country: "CN" },
  ],
];

/** 生の記録を数え直した数（集計表を入れる前に、来客名簿がページを開くたびに数えていたのと同じ数え方）。 */
const SCAN = {
  hours: `SELECT substr(started_at, 1, 13) AS hour, trap, coalesce(country, '') AS country,
      coalesce(city, '') AS city, count(*) AS count,
      sum(CAST(round((julianday(ended_at) - julianday(started_at)) * 86400000) AS INTEGER)) AS held_ms
    FROM attacks GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`,
  // 送り元は IP ごとに数え、sourceKey（IPv6 は /64）にまとめるのは JS の側でする（この記録では /64 ごとに IP は 1 つ）
  sources: `SELECT source_ip AS source_key, min(started_at) AS first_at, max(ended_at) AS last_at,
      count(*) AS count
    FROM attacks GROUP BY source_ip`,
  logins: `SELECT json_extract(detail, '$.login.username') AS username,
      json_extract(detail, '$.login.password') AS password, count(*) AS count
    FROM attacks WHERE json_type(detail, '$.login') = 'object'
    GROUP BY 1, 2 ORDER BY 1, 2`,
  paths: `SELECT json_extract(detail, '$.method') AS method, json_extract(detail, '$.path') AS path,
      count(*) AS count
    FROM attacks WHERE json_type(detail, '$.path') = 'text' GROUP BY 1, 2 ORDER BY 1, 2`,
};
/** 集計表の中身を、SCAN と同じ並びと列で読む SQL。 */
const ROLLUP = {
  hours: "SELECT hour, trap, country, city, count, held_ms FROM rollup_hours ORDER BY 1, 2, 3, 4",
  sources: "SELECT source_key, first_at, last_at, count FROM rollup_sources ORDER BY source_key",
  logins: "SELECT username, password, count FROM rollup_logins ORDER BY 1, 2",
  paths: "SELECT method, path, count FROM rollup_paths ORDER BY 1, 2",
};

/** 集計表が、生の記録を数え直した数と一致することを確かめる。 */
function expectRollupsMatchScan(file: string): void {
  for (const key of Object.keys(SCAN) as (keyof typeof SCAN)[]) {
    let scanned = query(file, SCAN[key]);
    if (key === "sources") {
      scanned = scanned
        .map((row) => ({ ...row, source_key: sourceKey(String(row.source_key)) }))
        .sort((a, b) => (a.source_key < b.source_key ? -1 : 1));
    }
    expect(query(file, ROLLUP[key])).toEqual(scanned);
  }
}

describe("消さない集計表", () => {
  it("ためるたびに足した集計表は、生の記録を数え直した数と一致する", () => {
    const file = tempDb();
    const store = open(file);
    for (const [r, geo] of RECORDS) expect(store.insert(r, geo)).toBe("stored");
    expectRollupsMatchScan(file);
    // 送り元の国と回線は、最初に分かったもの
    expect(
      query(file, "SELECT source_key, country, as_org FROM rollup_sources ORDER BY source_key"),
    ).toEqual([
      { source_key: "192.0.2.4", country: "CN", as_org: null },
      { source_key: "2001:db8:0:0::/64", country: "US", as_org: "Google LLC" },
      { source_key: "203.0.113.1", country: "JP", as_org: "NTT" },
    ]);
    expect(
      query(file, "SELECT latitude, longitude FROM rollup_hours WHERE country = 'JP'"),
    ).toEqual([
      { latitude: 35.6893, longitude: 139.6899 },
      { latitude: 35.6893, longitude: 139.6899 },
    ]);
  });

  it("同じ送り元の上限を超えて件数だけ数えた記録は、rollup_hours には足し、中身の要る集計表には足さない", () => {
    const file = tempDb();
    const store = open(file, { perSourceDailyLimit: 1 });
    const [r, geo] = RECORDS[0] as [ReturnType<typeof record>, Geo];
    expect(store.insert(r, geo)).toBe("stored");
    expect(store.insert(r, geo)).toBe("counted");
    expect(store.count()).toBe(1);
    expect(query(file, ROLLUP.hours)).toEqual([
      {
        hour: "2026-11-28T14",
        trap: "wordpress",
        country: "JP",
        city: "東京",
        count: 2,
        held_ms: 2 * 1235,
      },
    ]);
    expect(query(file, ROLLUP.sources)).toMatchObject([{ count: 1 }]);
    expect(query(file, ROLLUP.logins)).toMatchObject([{ count: 1 }]);
    expect(query(file, ROLLUP.paths)).toMatchObject([{ count: 1 }]);
    expect(query(file, "SELECT * FROM daily_totals")).toEqual([
      { day: "2026-11-28", stored: 1, over_source: 1, over_total: 0, over_usage: 0 },
    ]);
  });

  it("除ける送り元の記録は、生の記録にはためるが、集計表には入れない", () => {
    const file = tempDb();
    const store = open(file, { excludeSources: ["203.0.113.1", "2001:db8::5"] });
    for (const [r, geo] of RECORDS) expect(store.insert(r, geo)).toBe("stored");
    expect(store.count()).toBe(5);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 2 }]);
    expect(query(file, "SELECT source_key FROM rollup_sources")).toEqual([
      { source_key: "192.0.2.4" },
    ]);
    expect(query(file, "SELECT * FROM rollup_logins")).toEqual([]);
    expect(query(file, "SELECT * FROM rollup_paths")).toEqual([]);
  });

  it("書くのに失敗したら、記録も集計表も書かない", () => {
    const file = tempDb();
    const store = open(file);
    const [r] = RECORDS[0] as [ReturnType<typeof record>, Geo];
    // 集計表への書き込みだけが失敗するようにする
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON rollup_paths BEGIN SELECT RAISE(ABORT, 'わざと失敗'); END",
    );
    db.close();
    expect(() => store.insert(r)).toThrow(/わざと失敗/);
    expect(query(file, "SELECT count(*) AS n FROM attacks")).toEqual([{ n: 0 }]);
    expect(query(file, "SELECT count(*) AS n FROM rollup_hours")).toEqual([{ n: 0 }]);
    expect(store.sourceDay(r.sourceIp, "2026-11-28")).toEqual({ stored: 0, counted: 0 });
  });
});

describe("前からある DB の集計表", () => {
  /** 集計表を入れる前の DB を作り、記録を入れる（場所の列も無い、いちばん古い形）。 */
  function oldDb(file: string): void {
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE attacks (
        id INTEGER PRIMARY KEY, trap TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
        source_ip TEXT NOT NULL, source_port INTEGER NOT NULL, detail TEXT NOT NULL
      ) STRICT;
    `);
    const insert = db.prepare(
      "INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const [{ trap, startedAt, endedAt, sourceIp, sourcePort, ...detail }] of RECORDS) {
      insert.run(trap, startedAt, endedAt, sourceIp, sourcePort, JSON.stringify(detail));
    }
    db.close();
  }

  it("開いたときに、今ある記録から一度だけ数え直して入れる。開き直しても二重に数えない", () => {
    const file = tempDb();
    oldDb(file);
    const first = open(file);
    expectRollupsMatchScan(file);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 5 }]);
    close(first);

    const again = open(file);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 5 }]);
    // 開き直したあとにためた分は、ふつうに足す
    const [r, geo] = RECORDS[0] as [ReturnType<typeof record>, Geo];
    again.insert(r, geo);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 6 }]);
  });

  it("数え直すときも、除ける送り元の記録は入れない", () => {
    const file = tempDb();
    oldDb(file);
    open(file, { excludeSources: ["192.0.2.4"] });
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 3 }]);
    expect(
      query(file, "SELECT count(*) AS n FROM rollup_sources WHERE source_key = '192.0.2.4'"),
    ).toEqual([{ n: 0 }]);
  });

  it("無かった集計表だけを数え直し、前からあった集計表はそのままにする", () => {
    const file = tempDb();
    oldDb(file);
    close(open(file));
    // 古い生の記録を消したあとに、集計表が 1 つだけ無くなったとき
    const db = new DatabaseSync(file);
    db.exec("DELETE FROM attacks WHERE trap = 'ssh-tarpit'; DROP TABLE rollup_paths;");
    db.close();
    open(file);
    // 前からあった表は、消した記録の分も残っている
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 5 }]);
    expect(query(file, ROLLUP.paths)).toEqual(query(file, SCAN.paths));
  });

  it("中身（detail）が読めない記録は飛ばして数え直し、飛ばした件数といちばん古い番号を一度だけ知らせる", () => {
    const file = tempDb();
    oldDb(file);
    const db = new DatabaseSync(file);
    db.exec(`
      UPDATE attacks SET detail = 'これは JSON ではない' WHERE id = 2;
      UPDATE attacks SET detail = 'null' WHERE id = 4;
    `);
    db.close();
    const warnings: string[] = [];
    open(file, { warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([
      "集計表の数え直しで、中身（detail）が読めない記録を 2 件飛ばしました（いちばん古いものは id 2）",
    ]);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 3 }]);
  });

  it("数え直しの途中で失敗したら、集計表ごと作らなかったことにし、次に開いたときに一から数え直す", () => {
    const file = tempDb();
    oldDb(file);
    // 置き場の上限を今のファイルの大きさにして、集計表を作る途中で「いっぱい」になるようにする
    expect(() => openStore(file, { maxBytes: statSync(file).size })).toThrow(/full/);
    expect(query(file, "SELECT name FROM sqlite_schema WHERE name LIKE 'rollup_%'")).toEqual([]);

    open(file);
    expectRollupsMatchScan(file);
  });
});

describe("集計表の行の数の上限", () => {
  /** 叩いたページだけを変えた、偽 WordPress の記録。 */
  function hit(path: string, sourceIp = "203.0.113.1") {
    return record({
      trap: "wordpress",
      startedAt: "2026-11-29T00:00:00.000Z",
      endedAt: "2026-11-29T00:00:01.000Z",
      sourceIp,
      method: "GET",
      path,
      userAgent: null,
      status: 404,
      fakeRecords: 0,
      login: { username: path, password: "pw" },
    });
  }
  const limits = { rollup_sources: 2, rollup_logins: 3, rollup_paths: 3 };

  it("上限に達したら新しい値は行を作らずにまとめて数え、前からある値は今までどおり足す", () => {
    const file = tempDb();
    const store = open(file, { rollupRowLimits: limits });
    for (const path of ["/a", "/b", "/c", "/d", "/e", "/a", "/d"]) store.insert(hit(path));
    expect(query(file, ROLLUP.paths)).toEqual([
      { method: "GET", path: "/a", count: 2 },
      { method: "GET", path: "/b", count: 1 },
      { method: "GET", path: "/c", count: 1 },
    ]);
    expect(query(file, "SELECT name, count FROM rollup_spill ORDER BY name")).toEqual([
      { name: "rollup_logins", count: 3 },
      { name: "rollup_paths", count: 3 },
    ]);
    // 表の行と、入れられなかった分を合わせると、ためた記録の件数になる
    expect(
      query(
        file,
        `SELECT (SELECT sum(count) FROM rollup_paths)
          + (SELECT count FROM rollup_spill WHERE name = 'rollup_paths') AS n`,
      ),
    ).toEqual([{ n: 7 }]);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 7 }]);
  });

  it("開き直しても、上限に達したことを覚えている", () => {
    const file = tempDb();
    const first = open(file, { rollupRowLimits: limits });
    for (const ip of ["192.0.2.1", "192.0.2.2"]) first.insert(hit("/", ip));
    close(first);
    const again = open(file, { rollupRowLimits: limits });
    again.insert(hit("/", "192.0.2.3"));
    again.insert(hit("/", "192.0.2.1"));
    expect(query(file, ROLLUP.sources)).toMatchObject([
      { source_key: "192.0.2.1", count: 2 },
      { source_key: "192.0.2.2", count: 1 },
    ]);
    expect(query(file, "SELECT count FROM rollup_spill WHERE name = 'rollup_sources'")).toEqual([
      { count: 1 },
    ]);
  });

  it("数え直すときも上限を守り、数え直す表の入れられなかった分は一から数える", () => {
    const file = tempDb();
    const store = open(file, { rollupRowLimits: limits });
    for (const path of ["/a", "/b", "/c", "/d", "/e"]) store.insert(hit(path));
    close(store);
    const db = new DatabaseSync(file);
    db.exec("DROP TABLE rollup_paths");
    db.close();
    open(file, { rollupRowLimits: limits });
    expect(query(file, "SELECT count(*) AS n FROM rollup_paths")).toEqual([{ n: 3 }]);
    expect(query(file, "SELECT name, count FROM rollup_spill ORDER BY name")).toEqual([
      { name: "rollup_logins", count: 2 },
      { name: "rollup_paths", count: 2 },
    ]);
  });

  it("IPv6 は /64 ごとに 1 行にするので、/64 の中でアドレスを変え続けても行は増えない", () => {
    const file = tempDb();
    const store = open(file, { rollupRowLimits: limits });
    for (let i = 1; i <= 5; i++) store.insert(hit("/", `2001:db8:0:1::${i}`));
    expect(query(file, ROLLUP.sources)).toMatchObject([
      { source_key: "2001:db8:0:1::/64", count: 5 },
    ]);
    expect(query(file, "SELECT * FROM rollup_spill WHERE name = 'rollup_sources'")).toEqual([]);
  });
});

describe("1 日に中身ごとためる総数の上限", () => {
  /** 送り元と日を変えた、SSH の時間稼ぎの記録（3 秒つかまえた）。 */
  function from(sourceIp: string, day = "2026-11-29") {
    return record({
      trap: "ssh-tarpit",
      startedAt: `${day}T01:00:00.000Z`,
      endedAt: `${day}T01:00:03.000Z`,
      sourceIp,
    });
  }

  it("総数の上限を超えた記録は中身をためず、rollup_hours には数え、上限に届いた日が分かる", () => {
    const file = tempDb();
    const store = open(file, { dailyStoredLimit: 2 });
    const results = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"].map((ip) =>
      store.insert(from(ip), { ...NO_GEO, country: "US" }),
    );
    expect(results).toEqual(["stored", "stored", "counted", "counted"]);
    expect(query(file, "SELECT source_ip FROM attacks ORDER BY id")).toEqual([
      { source_ip: "192.0.2.1" },
      { source_ip: "192.0.2.2" },
    ]);
    // 件数と奪った時間は、中身を捨てた分も含めて数える
    expect(query(file, ROLLUP.hours)).toEqual([
      {
        hour: "2026-11-29T01",
        trap: "ssh-tarpit",
        country: "US",
        city: "",
        count: 4,
        held_ms: 12000,
      },
    ]);
    // 送り元の集計表は中身ごとためた分だけ
    expect(query(file, "SELECT count(*) AS n FROM rollup_sources")).toEqual([{ n: 2 }]);
    expect(query(file, "SELECT * FROM daily_totals")).toEqual([
      { day: "2026-11-29", stored: 2, over_source: 0, over_total: 2, over_usage: 0 },
    ]);
    // 送り元と日ごとの件数にも、数だけ数えた分が残る
    expect(store.sourceDay("192.0.2.3", "2026-11-29")).toEqual({ stored: 0, counted: 1 });
  });

  it("日（UTC）が変わると、またためる", () => {
    const file = tempDb();
    const store = open(file, { dailyStoredLimit: 1 });
    expect(store.insert(from("192.0.2.1", "2026-11-29"))).toBe("stored");
    expect(store.insert(from("192.0.2.2", "2026-11-29"))).toBe("counted");
    expect(store.insert(from("192.0.2.2", "2026-11-30"))).toBe("stored");
  });

  it("同じ送り元の上限にも届いていたら、送り元の上限で数えたことにする", () => {
    const file = tempDb();
    const store = open(file, { dailyStoredLimit: 1, perSourceDailyLimit: 1 });
    store.insert(from("192.0.2.1"));
    store.insert(from("192.0.2.1"));
    store.insert(from("192.0.2.2"));
    expect(query(file, "SELECT * FROM daily_totals")).toEqual([
      { day: "2026-11-29", stored: 1, over_source: 1, over_total: 1, over_usage: 0 },
    ]);
  });

  it("除ける送り元の記録は、中身を捨てた分も集計表に入れない", () => {
    const file = tempDb();
    const store = open(file, { dailyStoredLimit: 1, excludeSources: ["192.0.2.9"] });
    expect(store.insert(from("192.0.2.1"))).toBe("stored");
    expect(store.insert(from("192.0.2.9"))).toBe("counted");
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 1 }]);
    expect(query(file, "SELECT source_key FROM rollup_sources")).toEqual([
      { source_key: "192.0.2.1" },
    ]);
  });

  it("前からある DB には、送り元と日ごとの件数を足し合わせて日ごとの総数を入れ、その日の上限にも使う", () => {
    const file = tempDb();
    // 日ごとの総数の表を入れる前の DB
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE source_days (
        source_key TEXT NOT NULL, day TEXT NOT NULL, stored INTEGER NOT NULL, counted INTEGER NOT NULL,
        last_at TEXT NOT NULL, PRIMARY KEY (source_key, day)
      ) STRICT, WITHOUT ROWID;
      INSERT INTO source_days VALUES
        ('192.0.2.1', '2026-11-29', 2, 5, '2026-11-29T01:00:00.000Z'),
        ('192.0.2.2', '2026-11-29', 1, 0, '2026-11-29T01:00:00.000Z'),
        ('192.0.2.2', '2026-11-28', 1, 0, '2026-11-28T01:00:00.000Z');
    `);
    db.close();
    const store = open(file, { dailyStoredLimit: 3 });
    expect(query(file, "SELECT * FROM daily_totals ORDER BY day")).toEqual([
      { day: "2026-11-28", stored: 1, over_source: 0, over_total: 0, over_usage: 0 },
      { day: "2026-11-29", stored: 3, over_source: 5, over_total: 0, over_usage: 0 },
    ]);
    expect(store.insert(from("192.0.2.3"))).toBe("counted");
    close(store);
    // 開き直しても、入れ直さない
    open(file, { dailyStoredLimit: 3 });
    expect(query(file, "SELECT * FROM daily_totals WHERE day = '2026-11-29'")).toEqual([
      { day: "2026-11-29", stored: 3, over_source: 5, over_total: 1, over_usage: 0 },
    ]);
  });
});

describe("DB の使い具合が線を超えたら、生の記録をためずに数えるだけにする", () => {
  /** 道具の名前を長くして、生の記録 1 件を大きくした偽 WordPress の記録。hour は始まりの時刻をずらす時間の数。 */
  function bulky(i: number, hour = 0) {
    const startedAt = new Date(Date.parse("2026-11-01T00:00:00.000Z") + hour * 3_600_000 + i);
    return record({
      trap: "wordpress",
      startedAt: startedAt.toISOString(),
      endedAt: new Date(startedAt.getTime() + 1000).toISOString(),
      sourceIp: "203.0.113.1",
      method: "GET",
      path: "/",
      userAgent: `${"x".repeat(1000)}/${i}`,
      status: 404,
      fakeRecords: 0,
      login: null,
    });
  }

  it("線を超えたら生の記録はためず、上限の手前でも集計表と日ごとの件数には足し続ける", () => {
    const file = tempDb();
    const warnings: string[] = [];
    const store = open(file, {
      maxBytes: 512 * 1024,
      rawStopRatio: 0.8,
      usageCheckEvery: 1,
      perSourceDailyLimit: 1e9,
      warn: (message) => warnings.push(message),
    });
    // 線を超えるまでためる
    let stored = 0;
    while (store.insert(bulky(stored)) === "stored") stored++;
    expect(stored).toBeGreaterThan(50);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^記録の DB の使い具合が 8\d\.\d% になったので、生の記録はためずに数えるだけにします$/,
    );

    // 線を超えたあとは、時間をずらして集計表の行が増えても、書き込みは失敗しない
    const counted = 300;
    for (let i = 1; i <= counted; i++) expect(store.insert(bulky(i, i))).toBe("counted");
    // 線を超えたときの 1 件と、そのあとの分
    const raw = query(file, "SELECT count(*) AS n FROM attacks");
    expect(raw).toEqual([{ n: stored }]);
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([
      { n: stored + 1 + counted },
    ]);
    expect(query(file, "SELECT count(*) AS n FROM rollup_hours")).toEqual([{ n: counted + 1 }]);
    expect(
      query(file, "SELECT sum(stored) AS stored, sum(over_usage) AS over_usage FROM daily_totals"),
    ).toEqual([{ stored, over_usage: 1 + counted }]);
    // 時間をずらした記録で日が進み、11-01 の送り元ごとの行は '*' の 1 行に畳まれている（合計は変わらない）
    expect(
      query(file, "SELECT sum(stored) AS stored FROM source_days WHERE day = '2026-11-01'"),
    ).toEqual([{ stored }]);
  });

  it("線を超えなければ、上限に届いて書き込みが失敗する（見張りが無いと集計表まで止まる）", () => {
    const file = tempDb();
    const store = open(file, {
      maxBytes: 512 * 1024,
      rawStopRatio: 0.999,
      perSourceDailyLimit: 1e9,
    });
    expect(() => {
      for (let i = 0; i < 2000; i++) store.insert(bulky(i));
    }).toThrow(/full/);
  });

  it("引っ越しで古い記録が消えて線より下がれば、次に測ったときに、またためる", () => {
    const file = tempDb();
    const warnings: string[] = [];
    const store = open(file, {
      maxBytes: 512 * 1024,
      rawStopRatio: 0.8,
      usageCheckEvery: 1,
      perSourceDailyLimit: 1e9,
      warn: (message) => warnings.push(message),
    });
    let i = 0;
    while (store.insert(bulky(i)) === "stored") i++;
    // 引っ越しが古い記録を消したとき
    const db = new DatabaseSync(file);
    db.exec("DELETE FROM attacks");
    db.close();
    expect(store.insert(bulky(i + 1))).toBe("stored");
    expect(warnings[1]).toMatch(/に下がったので、生の記録をまたためます$/);
  });

  it("使い具合は、決めた件数ごとにだけ測り直す（そのぶん、線を超えてから多くてもその件数までためる）", () => {
    /** 線を超えて数えるだけになるまでに、ためた件数。 */
    const storedUntilStop = (usageCheckEvery: number) => {
      const store = open(tempDb(), {
        maxBytes: 512 * 1024,
        rawStopRatio: 0.8,
        usageCheckEvery,
        perSourceDailyLimit: 1e9,
      });
      let stored = 0;
      while (store.insert(bulky(stored)) === "stored") stored++;
      return stored;
    };
    const everyTime = storedUntilStop(1);
    const every50 = storedUntilStop(50);
    expect(every50).toBeGreaterThanOrEqual(everyTime);
    expect(every50 - everyTime).toBeLessThan(50);
    // 測るのは 1 件目と、そのあと 50 件ごと
    expect(every50 % 50).toBe(0);
  });

  it.each([0, 1, -0.1, 1.5, Number.NaN])("線が %s なら、開かずに止める", (rawStopRatio) => {
    expect(() => openStore(":memory:", { rawStopRatio })).toThrow(/rawStopRatio/);
  });

  it.each([0, 1.5])("測り直す間隔が %s なら、開かずに止める", (usageCheckEvery) => {
    expect(() => openStore(":memory:", { usageCheckEvery })).toThrow(/usageCheckEvery/);
  });

  it("前からある DB の日ごとの総数の表には、使い具合の線で数えた数の列を足す（前の日の分は 0）", () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE daily_totals (
        day TEXT NOT NULL PRIMARY KEY, stored INTEGER NOT NULL, over_source INTEGER NOT NULL,
        over_total INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
      INSERT INTO daily_totals VALUES ('2026-11-28', 5, 1, 0);
    `);
    db.close();
    close(open(file));
    expect(query(file, "SELECT * FROM daily_totals")).toEqual([
      { day: "2026-11-28", stored: 5, over_source: 1, over_total: 0, over_usage: 0 },
    ]);
  });
});

describe("同じ攻撃の繰り返しを、生の記録 1 行と回数にまとめる", () => {
  /** 今の時刻。UTC で 2026-11-29 01:30（記録は 01 時台に来る）。 */
  const NOW = new Date("2026-11-29T01:30:00.000Z");
  /** 偽 WordPress の記録。minute は 01 時の何分に来たか、heldMs は捕まえていた長さ。 */
  function wp(minute: number, heldMs: number, overrides: Record<string, unknown> = {}) {
    const startedAt = new Date(Date.UTC(2026, 10, 29, 1, minute));
    return record({
      trap: "wordpress",
      startedAt: startedAt.toISOString(),
      endedAt: new Date(startedAt.getTime() + heldMs).toISOString(),
      sourceIp: "203.0.113.1",
      sourcePort: 40000 + minute,
      method: "POST",
      path: "/wp-login.php",
      userAgent: "python-requests/2.32",
      status: 200,
      fakeRecords: 0,
      login: { username: "admin", password: "123456" },
      ...overrides,
    });
  }
  /** 生の記録の、まとめた回数などの列。 */
  const RAW =
    "SELECT source_port, started_at, ended_at, repeat_count, repeat_held_ms, last_ended_at FROM attacks ORDER BY id";

  it("同じ中身の繰り返しは 1 行にまとめ、回数・2 回目からの長さ・最後に離れた時刻を足す。集計表には 1 回ずつ数える", () => {
    const file = tempDb();
    const store = open(file, { now: () => NOW });
    expect([wp(0, 1000), wp(5, 200), wp(10, 30)].map((r) => store.insert(r, TOKYO))).toEqual([
      "stored",
      "stored",
      "stored",
    ]);
    // 最初の 1 回の時刻とポートが残る
    expect(query(file, RAW)).toEqual([
      {
        source_port: 40000,
        started_at: "2026-11-29T01:00:00.000Z",
        ended_at: "2026-11-29T01:00:01.000Z",
        repeat_count: 3,
        repeat_held_ms: 230,
        last_ended_at: "2026-11-29T01:10:00.030Z",
      },
    ]);
    expect(query(file, ROLLUP.hours)).toMatchObject([{ count: 3, held_ms: 1230 }]);
    expect(query(file, ROLLUP.sources)).toMatchObject([
      { first_at: "2026-11-29T01:00:00.000Z", last_at: "2026-11-29T01:10:00.030Z", count: 3 },
    ]);
    expect(query(file, ROLLUP.logins)).toEqual([
      { username: "admin", password: "123456", count: 3 },
    ]);
    expect(query(file, ROLLUP.paths)).toEqual([
      { method: "POST", path: "/wp-login.php", count: 3 },
    ]);
    expect(query(file, "SELECT stored FROM daily_totals")).toEqual([{ stored: 3 }]);
    expect(store.sourceDay("203.0.113.1", "2026-11-29")).toEqual({ stored: 3, counted: 0 });
  });

  it("中身が 1 か所でも違えば、まとめない", () => {
    const file = tempDb();
    const store = open(file, { now: () => NOW });
    const variants: Record<string, unknown>[] = [
      { method: "GET" },
      { path: "/xmlrpc.php" },
      { userAgent: "curl/8" },
      { userAgent: null },
      { status: 403 },
      { fakeRecords: 3 },
      { login: { username: "root", password: "123456" } },
      { login: { username: "admin", password: "admin" } },
      { login: null },
      { sourceIp: "203.0.113.2" },
      { sourceIp: "2001:db8::1" },
    ];
    store.insert(wp(0, 10));
    for (const [i, overrides] of variants.entries()) store.insert(wp(i + 1, 10, overrides));
    // 同じ中身の繰り返しだけがまとまる
    store.insert(wp(20, 10));
    expect(query(file, "SELECT repeat_count FROM attacks ORDER BY id")).toEqual([
      { repeat_count: 2 },
      ...variants.map(() => ({ repeat_count: 1 })),
    ]);
    // 罠が違っても、まとめない
    const tarpit = (minute: number) =>
      record({
        trap: "ssh-tarpit",
        startedAt: new Date(Date.UTC(2026, 10, 29, 1, minute)).toISOString(),
        endedAt: new Date(Date.UTC(2026, 10, 29, 1, minute, 30)).toISOString(),
        sourceIp: "203.0.113.1",
      });
    store.insert(tarpit(21));
    store.insert(tarpit(22));
    expect(query(file, "SELECT trap, repeat_count FROM attacks WHERE trap = 'ssh-tarpit'")).toEqual(
      [{ trap: "ssh-tarpit", repeat_count: 2 }],
    );
  });

  it("今の時間より前に始まった記録や、時間が変わったあとの記録は、前の行にまとめない", () => {
    const file = tempDb();
    let now = NOW;
    const store = open(file, { now: () => now });
    store.insert(wp(0, 10));
    // 00 時に始まった記録は、01 時の今は 1 行ずつためる
    const earlier = wp(0, 10, {
      startedAt: "2026-11-29T00:59:00.000Z",
      endedAt: "2026-11-29T00:59:01.000Z",
    });
    store.insert(earlier);
    store.insert(earlier);
    // 02 時になったら、01 時の行には足さない
    now = new Date("2026-11-29T02:10:00.000Z");
    store.insert(wp(59, 10));
    expect(query(file, "SELECT repeat_count FROM attacks ORDER BY id")).toEqual([
      { repeat_count: 1 },
      { repeat_count: 1 },
      { repeat_count: 1 },
      { repeat_count: 1 },
    ]);
  });

  it("上限は回数で数え、上限を超えた回はまとめずに数えるだけにする", () => {
    const file = tempDb();
    const store = open(file, { now: () => NOW, perSourceDailyLimit: 2 });
    expect([wp(0, 10), wp(1, 10), wp(2, 10)].map((r) => store.insert(r))).toEqual([
      "stored",
      "stored",
      "counted",
    ]);
    expect(query(file, "SELECT repeat_count FROM attacks")).toEqual([{ repeat_count: 2 }]);
    expect(store.sourceDay("203.0.113.1", "2026-11-29")).toEqual({ stored: 2, counted: 1 });
    expect(query(file, "SELECT stored, over_source FROM daily_totals")).toEqual([
      { stored: 2, over_source: 1 },
    ]);
    // 数えるだけにした回も、件数と奪った時間には入る
    expect(query(file, ROLLUP.hours)).toMatchObject([{ count: 3, held_ms: 30 }]);
  });

  it("まとめても、集計表は 1 回ずつ 1 行ためたときと同じになり、数え直しても変わらない", () => {
    /** 同じ記録の並びを、まとめる（今の時間）か、まとめない（別の時間）で入れる。 */
    const fill = (now: Date) => {
      const file = tempDb();
      const store = open(file, { now: () => now });
      for (let i = 0; i < 30; i++) {
        const overrides = i % 3 === 0 ? {} : { path: `/page-${i % 4}`, login: null };
        store.insert(wp(i, 100 + i, overrides), i % 2 === 0 ? TOKYO : NO_GEO);
      }
      close(store);
      return file;
    };
    const collapsed = fill(NOW);
    const separate = fill(new Date("2026-12-01T00:00:00.000Z"));
    const count = (file: string, sql: string) => Object.values(query(file, sql)[0] ?? {})[0];
    expect(count(collapsed, "SELECT count(*) FROM attacks")).toBeLessThan(10);
    expect(count(separate, "SELECT count(*) FROM attacks")).toBe(30);
    expect(count(collapsed, "SELECT sum(repeat_count) FROM attacks")).toBe(30);
    const tables = [
      ...Object.values(ROLLUP),
      "SELECT * FROM daily_totals",
      "SELECT * FROM source_days",
    ];
    for (const sql of tables) expect(query(collapsed, sql)).toEqual(query(separate, sql));

    // 集計表を作り直しても（まとめた行は回数ぶん数え直す）、同じになる
    const db = new DatabaseSync(collapsed);
    db.exec(
      "DROP TABLE rollup_hours; DROP TABLE rollup_sources; DROP TABLE rollup_logins; DROP TABLE rollup_paths;",
    );
    db.close();
    close(open(collapsed));
    for (const sql of Object.values(ROLLUP))
      expect(query(collapsed, sql)).toEqual(query(separate, sql));
  });

  it("目印は、中身のキーの並びが違っても同じになり、時間が違えば変わる", () => {
    const a = { method: "GET", path: "/", login: { username: "a", password: "b" } };
    const b = { login: { password: "b", username: "a" }, path: "/", method: "GET" };
    expect(repeatKeyOf("192.0.2.1", "wordpress", "2026-11-29T01", a)).toBe(
      repeatKeyOf("192.0.2.1", "wordpress", "2026-11-29T01", b),
    );
    expect(repeatKeyOf("192.0.2.1", "wordpress", "2026-11-29T01", a)).not.toBe(
      repeatKeyOf("192.0.2.1", "wordpress", "2026-11-29T02", a),
    );
    expect(repeatKeyOf("192.0.2.1", "wordpress", "2026-11-29T01", a)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("前からある DB の記録には、回数 1 として列を足す", () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE attacks (
        id INTEGER PRIMARY KEY, trap TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
        source_ip TEXT NOT NULL, source_port INTEGER NOT NULL, detail TEXT NOT NULL
      ) STRICT;
      INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail)
        VALUES ('ssh-tarpit', '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:01.000Z', '192.0.2.9', 1, '{}');
    `);
    db.close();
    close(open(file));
    expect(
      query(file, "SELECT repeat_key, repeat_count, repeat_held_ms, last_ended_at FROM attacks"),
    ).toEqual([{ repeat_key: null, repeat_count: 1, repeat_held_ms: 0, last_ended_at: null }]);
    expect(query(file, "SELECT name FROM sqlite_schema WHERE name = 'attacks_repeat_key'")).toEqual(
      [{ name: "attacks_repeat_key" }],
    );
    expect(query(file, "SELECT sum(count) AS n FROM rollup_hours")).toEqual([{ n: 1 }]);
  });
});

describe("IPv6 の /48 ごとの 1 日の上限", () => {
  /** 送り元と日を変えた、SSH の時間稼ぎの記録。 */
  function from(sourceIp: string, day = "2026-11-29") {
    return record({
      trap: "ssh-tarpit",
      startedAt: `${day}T01:00:00.000Z`,
      endedAt: `${day}T01:00:03.000Z`,
      sourceIp,
    });
  }

  it("/64 を次々に変えても、同じ /48 なら上限を超えた分は件数だけ数える", () => {
    const file = tempDb();
    const store = open(file, { perSourceDailyLimit: 2, perNetworkDailyLimit: 3 });
    const results = [1, 2, 3, 4, 5].map((n) => store.insert(from(`2001:db8:5:${n}::1`)));
    expect(results).toEqual(["stored", "stored", "stored", "counted", "counted"]);
    // 広いまとまりの上限を超えた分は、同じ送り元の上限を超えたのと同じく数える
    expect(query(file, "SELECT over_source FROM daily_totals")).toEqual([{ over_source: 2 }]);
    expect(store.sourceDay("2001:db8:5:5::1", "2026-11-29")).toEqual({ stored: 0, counted: 1 });
    // ほかの /48 と、次の日はためる
    expect(store.insert(from("2001:db8:6:1::1"))).toBe("stored");
    expect(store.insert(from("2001:db8:5:9::1", "2026-11-30"))).toBe("stored");
  });

  it("IPv4 には広いまとまりの上限をかけない", () => {
    const file = tempDb();
    const store = open(file, { perNetworkDailyLimit: 1 });
    expect(store.insert(from("192.0.2.1"))).toBe("stored");
    expect(store.insert(from("192.0.2.2"))).toBe("stored");
    expect(query(file, "SELECT count(*) AS n FROM network_days")).toEqual([{ n: 0 }]);
  });
});

describe("古い日の送り元ごとの件数を畳む", () => {
  /** 送り元と日を変えた、SSH の時間稼ぎの記録。 */
  function from(sourceIp: string, day: string) {
    return record({
      trap: "ssh-tarpit",
      startedAt: `${day}T01:00:00.000Z`,
      endedAt: `${day}T01:00:03.000Z`,
      sourceIp,
    });
  }
  const SOURCE_DAYS =
    "SELECT source_key, day, stored, counted FROM source_days ORDER BY day, source_key";

  it("前の日より前の行は、日ごとの '*' の 1 行に畳み、合計は変えない", () => {
    const file = tempDb();
    const store = open(file, { perSourceDailyLimit: 1, excludeSources: ["198.51.100.9"] });
    store.insert(from("192.0.2.1", "2026-11-27"));
    store.insert(from("192.0.2.1", "2026-11-27"));
    store.insert(from("192.0.2.2", "2026-11-27"));
    store.insert(from("198.51.100.9", "2026-11-27"));
    store.insert(from("2001:db8:5:1::1", "2026-11-27"));
    store.insert(from("192.0.2.3", "2026-11-28"));
    // 11-29 の記録が届くと、11-28 より前（11-27）が畳まれる。11-28 は残る
    store.insert(from("192.0.2.4", "2026-11-29"));
    expect(query(file, SOURCE_DAYS)).toEqual([
      { source_key: "*", day: "2026-11-27", stored: 3, counted: 1 },
      // 集計表に入れない送り元は、来客名簿が除いて数えられるよう残す
      { source_key: "198.51.100.9", day: "2026-11-27", stored: 1, counted: 0 },
      { source_key: "192.0.2.3", day: "2026-11-28", stored: 1, counted: 0 },
      { source_key: "192.0.2.4", day: "2026-11-29", stored: 1, counted: 0 },
    ]);
    // /48 の表の古い日の行は消す
    expect(query(file, "SELECT day FROM network_days")).toEqual([]);
  });

  it("書くのに失敗して取り消したときは、次の記録で畳み直す", () => {
    const file = tempDb();
    let fail = false;
    const store = open(file, {
      now: () => {
        if (fail) throw new Error("時計が壊れた");
        return new Date("2026-11-29T01:30:00.000Z");
      },
    });
    store.insert(from("192.0.2.1", "2026-11-27"));
    // 畳んだあと、同じまとまりの中で失敗させる（今の時刻は、畳んだあとに読む）
    fail = true;
    expect(() => store.insert(from("192.0.2.2", "2026-11-29"))).toThrow("時計が壊れた");
    expect(query(file, SOURCE_DAYS)).toEqual([
      { source_key: "192.0.2.1", day: "2026-11-27", stored: 1, counted: 0 },
    ]);
    fail = false;
    store.insert(from("192.0.2.3", "2026-11-29"));
    expect(query(file, SOURCE_DAYS)).toEqual([
      { source_key: "*", day: "2026-11-27", stored: 1, counted: 0 },
      { source_key: "192.0.2.3", day: "2026-11-29", stored: 1, counted: 0 },
    ]);
  });

  it("畳んだ日に遅れて届いた記録も、合計に足される。境は後ろへは戻らない", () => {
    const file = tempDb();
    const store = open(file);
    store.insert(from("192.0.2.1", "2026-11-27"));
    store.insert(from("192.0.2.2", "2026-11-29"));
    store.insert(from("192.0.2.5", "2026-11-27"));
    // 遅れて届いた 11-26 の日付の記録では、11-27 の行を畳み直さない
    store.insert(from("192.0.2.6", "2026-11-26"));
    expect(query(file, SOURCE_DAYS)).toEqual([
      { source_key: "192.0.2.6", day: "2026-11-26", stored: 1, counted: 0 },
      { source_key: "*", day: "2026-11-27", stored: 1, counted: 0 },
      { source_key: "192.0.2.5", day: "2026-11-27", stored: 1, counted: 0 },
      { source_key: "192.0.2.2", day: "2026-11-29", stored: 1, counted: 0 },
    ]);
    // 次に境が進んだときに、まとめて畳む
    store.insert(from("192.0.2.7", "2026-11-30"));
    expect(query(file, SOURCE_DAYS)).toEqual([
      { source_key: "*", day: "2026-11-26", stored: 1, counted: 0 },
      { source_key: "*", day: "2026-11-27", stored: 2, counted: 0 },
      { source_key: "192.0.2.2", day: "2026-11-29", stored: 1, counted: 0 },
      { source_key: "192.0.2.7", day: "2026-11-30", stored: 1, counted: 0 },
    ]);
  });
});
