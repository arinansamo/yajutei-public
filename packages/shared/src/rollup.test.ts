import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DB_SCHEMA_SQL } from "./db-schema.ts";
import { backfillRollups, createRollupWriter, type RollupEntry } from "./rollup.ts";

const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

/** 表を作ったメモリの上だけの DB。 */
function freshDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  dbs.push(db);
  db.exec(DB_SCHEMA_SQL);
  return db;
}

/** 表の中身を、並びをそろえて全部読む。 */
function rows(db: DatabaseSync, table: string) {
  return db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
}

/** 場所の分からない記録 1 件。 */
const base: RollupEntry = {
  trap: "ssh-tarpit",
  startedAt: "2026-11-29T01:59:59.000Z",
  endedAt: "2026-11-29T02:00:00.500Z",
  sourceIp: "192.0.2.1",
  country: null,
  city: null,
  latitude: null,
  longitude: null,
  asOrg: null,
  detail: {},
};

describe("集計表に足す", () => {
  it("始まりの時刻の 1 時間（UTC）の束に、件数と奪った時間（ミリ秒）を足す。場所が分からなければ ''", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    expect(writer.add(base)).toBe(true);
    expect(writer.add({ ...base, endedAt: "2026-11-29T02:00:01.000Z" })).toBe(true);
    expect(rows(db, "rollup_hours")).toEqual([
      {
        hour: "2026-11-29T01",
        trap: "ssh-tarpit",
        country: "",
        city: "",
        latitude: null,
        longitude: null,
        count: 2,
        held_ms: 1500 + 2000,
      },
    ]);
  });

  it("緯度経度は、その束で最初に分かった場所にする", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    const tokyo = { ...base, country: "JP", city: "東京" };
    writer.add(tokyo);
    writer.add({ ...tokyo, latitude: 35.6, longitude: 139.7 });
    writer.add({ ...tokyo, latitude: 1, longitude: 2 });
    expect(rows(db, "rollup_hours")).toMatchObject([
      { country: "JP", city: "東京", latitude: 35.6, longitude: 139.7, count: 3 },
    ]);
  });

  it("送り元ごとに、件数・最初に来た時刻・最後に離れた時刻・最初に分かった国と回線を残す", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    writer.add({
      ...base,
      startedAt: "2026-11-29T05:00:00.000Z",
      endedAt: "2026-11-29T05:00:01.000Z",
    });
    writer.add({ ...base, country: "JP", asOrg: "NTT" });
    writer.add({
      ...base,
      country: "US",
      asOrg: "Google LLC",
      endedAt: "2026-11-29T09:00:00.000Z",
    });
    expect(rows(db, "rollup_sources")).toEqual([
      {
        source_key: "192.0.2.1",
        first_at: "2026-11-29T01:59:59.000Z",
        last_at: "2026-11-29T09:00:00.000Z",
        count: 3,
        country: "JP",
        as_org: "NTT",
      },
    ]);
  });

  it("ログインの組のある記録だけ、名前と合言葉ごとに数える", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    const login = { username: "admin", password: "123456" };
    writer.add({ ...base, detail: { login } });
    writer.add({ ...base, detail: { login } });
    // 名前や合言葉が欠けていれば ''、文字でなければ文字に直す
    writer.add({ ...base, detail: { login: { username: 42 } } });
    // ログインの組でないものは数えない
    for (const other of [null, "admin", ["admin", "123456"]]) {
      writer.add({ ...base, detail: { login: other } });
    }
    expect(rows(db, "rollup_logins")).toEqual([
      { username: "42", password: "", count: 1 },
      { username: "admin", password: "123456", count: 2 },
    ]);
  });

  it("Telnet の罠では、ログインのつもりで打たれた文字でないもの（TLS の挨拶・HTTP のリクエスト）を数えない", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    const telnet = { ...base, trap: "telnet" };
    writer.add({ ...telnet, detail: { login: { username: "\u0016\u0003\u0001", password: "x" } } });
    writer.add({
      ...telnet,
      detail: { login: { username: "GET / HTTP/1.1", password: "Host: 192.0.2.1:23" } },
    });
    writer.add({ ...telnet, detail: { login: { username: "root", password: "\u0000�" } } });
    writer.add({ ...telnet, detail: { login: { username: "root", password: "" } } });
    expect(rows(db, "rollup_logins")).toEqual([{ username: "root", password: "", count: 1 }]);
  });

  it("WordPress の罠のログインは、制御文字や HTTP のリクエストに似た名前でも、送られたとおりに数える", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    const wordpress = { ...base, trap: "wordpress" };
    writer.add({ ...wordpress, detail: { login: { username: "ad\u0000min", password: "a\nb" } } });
    writer.add({ ...wordpress, detail: { login: { username: "GET / HTTP/1.1", password: "x" } } });
    expect(rows(db, "rollup_logins")).toEqual([
      { username: "GET / HTTP/1.1", password: "x", count: 1 },
      { username: "ad\u0000min", password: "a\nb", count: 1 },
    ]);
  });

  it("叩いたページのある記録だけ、メソッドとページごとに数える", () => {
    const db = freshDb();
    const writer = createRollupWriter(db);
    writer.add({ ...base, trap: "wordpress", detail: { method: "GET", path: "/" } });
    writer.add({ ...base, trap: "wordpress", detail: { method: "GET", path: "/" } });
    writer.add({ ...base, trap: "wordpress", detail: { path: "/xmlrpc.php" } });
    writer.add({ ...base, detail: {} });
    writer.add({ ...base, detail: { path: 1 } });
    expect(rows(db, "rollup_paths")).toEqual([
      { method: "", path: "/xmlrpc.php", count: 1 },
      { method: "GET", path: "/", count: 2 },
    ]);
  });

  it("除ける送り元の記録は、どの集計表にも足さない", () => {
    const db = freshDb();
    const writer = createRollupWriter(db, { excludeSources: ["192.0.2.1"] });
    expect(
      writer.add({ ...base, detail: { method: "GET", path: "/", login: { username: "a" } } }),
    ).toBe(false);
    expect(writer.add({ ...base, sourceIp: "192.0.2.2" })).toBe(true);
    expect(rows(db, "rollup_sources")).toMatchObject([{ source_key: "192.0.2.2" }]);
    expect(rows(db, "rollup_hours")).toMatchObject([{ count: 1 }]);
    expect(rows(db, "rollup_logins")).toEqual([]);
    expect(rows(db, "rollup_paths")).toEqual([]);
  });

  it("除ける送り元は /64 にまとめる前の IP で比べ、同じ /64 のほかの IP は 1 つの送り元として数える", () => {
    const db = freshDb();
    const writer = createRollupWriter(db, { excludeSources: ["2001:db8:0:1::99"] });
    expect(writer.add({ ...base, sourceIp: "2001:db8:0:1::99" })).toBe(false);
    expect(writer.add({ ...base, sourceIp: "2001:db8:0:1::1" })).toBe(true);
    expect(writer.add({ ...base, sourceIp: "2001:db8:0:1::2" })).toBe(true);
    expect(rows(db, "rollup_sources")).toMatchObject([
      { source_key: "2001:db8:0:1::/64", count: 2 },
    ]);
  });

  it("行の数の上限は、前からある行の数から数え始め、上限の無い表には効かない", () => {
    const db = freshDb();
    const limits = { rollup_sources: 1, rollup_logins: 1, rollup_paths: 1 };
    createRollupWriter(db, { rowLimits: limits }).add(base);
    // 作り直した口でも、もう 1 行あることを分かっている
    const writer = createRollupWriter(db, { rowLimits: limits });
    writer.add({ ...base, sourceIp: "192.0.2.2", startedAt: "2026-11-29T05:00:00.000Z" });
    expect(rows(db, "rollup_sources")).toMatchObject([{ source_key: "192.0.2.1", count: 1 }]);
    expect(db.prepare("SELECT name, count FROM rollup_spill").all()).toEqual([
      { name: "rollup_sources", count: 1 },
    ]);
    expect(rows(db, "rollup_hours")).toHaveLength(2);
  });

  it("中身を捨てた記録は、rollup_hours にだけ足す。除ける送り元なら足さない", () => {
    const db = freshDb();
    const writer = createRollupWriter(db, { excludeSources: ["192.0.2.9"] });
    const detail = { method: "GET", path: "/", login: { username: "a", password: "b" } };
    expect(writer.addCountOnly({ ...base, detail })).toBe(true);
    expect(writer.addCountOnly({ ...base, sourceIp: "192.0.2.9", detail })).toBe(false);
    expect(rows(db, "rollup_hours")).toMatchObject([{ count: 1, held_ms: 1500 }]);
    for (const table of ["rollup_sources", "rollup_logins", "rollup_paths"]) {
      expect(rows(db, table)).toEqual([]);
    }
  });

  it("足す集計表を選べる", () => {
    const db = freshDb();
    createRollupWriter(db, { tables: ["rollup_paths"] }).add({
      ...base,
      detail: { method: "GET", path: "/" },
    });
    expect(rows(db, "rollup_hours")).toEqual([]);
    expect(rows(db, "rollup_paths")).toEqual([{ method: "GET", path: "/", count: 1 }]);
  });
});

describe("今ある記録から数え直す", () => {
  it("attacks の記録を全部、足すときと同じ数え方で集計表に入れ、足した件数を返す", () => {
    const db = freshDb();
    const insert = db.prepare(
      `INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail, country, city, latitude, longitude, as_org)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    );
    const detail = {
      method: "POST",
      path: "/wp-login.php",
      login: { username: "a", password: "b" },
    };
    insert.run(
      "wordpress",
      base.startedAt,
      base.endedAt,
      "192.0.2.1",
      JSON.stringify(detail),
      "JP",
      "東京",
      35.6,
      139.7,
      "NTT",
    );
    insert.run(
      "ssh-tarpit",
      base.startedAt,
      base.endedAt,
      "192.0.2.9",
      "{}",
      null,
      null,
      null,
      null,
      null,
    );

    expect(backfillRollups(db, { excludeSources: ["192.0.2.9"] })).toEqual({
      added: 1,
      skipped: 0,
      firstSkippedId: null,
    });

    const live = freshDb();
    createRollupWriter(live).add({
      ...base,
      trap: "wordpress",
      country: "JP",
      city: "東京",
      latitude: 35.6,
      longitude: 139.7,
      asOrg: "NTT",
      detail,
    });
    for (const table of ["rollup_hours", "rollup_sources", "rollup_logins", "rollup_paths"]) {
      expect(rows(db, table)).toEqual(rows(live, table));
    }
  });
});
