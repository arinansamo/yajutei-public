import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AttackRecordSchema, sourceKey } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Geo, NO_GEO } from "./geo.ts";
import { openStore, type Store, type StoreOptions } from "./store.ts";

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
      { day: "2026-11-28", stored: 1, over_source: 1, over_total: 0 },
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
      { day: "2026-11-29", stored: 2, over_source: 0, over_total: 2 },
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
      { day: "2026-11-29", stored: 1, over_source: 1, over_total: 1 },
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
      { day: "2026-11-28", stored: 1, over_source: 0, over_total: 0 },
      { day: "2026-11-29", stored: 3, over_source: 5, over_total: 0 },
    ]);
    expect(store.insert(from("192.0.2.3"))).toBe("counted");
    close(store);
    // 開き直しても、入れ直さない
    open(file, { dailyStoredLimit: 3 });
    expect(query(file, "SELECT * FROM daily_totals WHERE day = '2026-11-29'")).toEqual([
      { day: "2026-11-29", stored: 3, over_source: 5, over_total: 1 },
    ]);
  });
});
