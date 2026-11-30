import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { openStore, type Store, type StoreOptions } from "./store.ts";

const record = {
  trap: "ssh-tarpit",
  startedAt: "2026-11-29T01:00:00Z",
  endedAt: "2026-11-29T01:05:00Z",
  sourceIp: "::ffff:198.51.100.7",
  sourcePort: 22022,
};

const stores: Store[] = [];
const dirs: string[] = [];
/** メモリの上だけの SQLite で記録係を作る。 */
function setup(options?: StoreOptions) {
  const store = openStore(":memory:", options);
  stores.push(store);
  return { store, app: createApp(store) };
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** JSON の記録を送る。 */
function post(
  app: ReturnType<typeof createApp>,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request("/records", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /records", () => {
  it("正しい記録は 201 でためる", async () => {
    const { store, app } = setup();
    const res = await post(app, record);
    expect(res.status).toBe(201);
    expect(store.count()).toBe(1);
  });

  it("形の合わない記録は 400 で、どの項目かを返し、ためない", async () => {
    const { store, app } = setup();
    const res = await post(app, { ...record, sourceIp: "not-an-ip" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string }[] };
    expect(body.issues.map((issue) => issue.path)).toContain("sourceIp");
    expect(store.count()).toBe(0);
  });

  it("JSON でない本文は 400", async () => {
    const { app } = setup();
    expect((await post(app, "this is not json")).status).toBe(400);
  });

  it("application/json 以外は 415", async () => {
    const { store, app } = setup();
    const res = await post(app, record, { "content-type": "text/plain" });
    expect(res.status).toBe(415);
    expect(store.count()).toBe(0);
  });

  it("1MiB を超える本文は 413", async () => {
    const { app } = setup();
    const res = await post(app, { ...record, pad: "y".repeat(2 * 1024 * 1024) });
    expect(res.status).toBe(413);
  });

  it("ファイルの大きさの上限に達したら、落ちずに 507 を返す", async () => {
    // 使い具合の見張り（線を超えたら数えるだけにする）が先に効かないよう、線を上限ぎりぎりにし、測り直さない
    const { app } = setup({ maxBytes: 80 * 1024, rawStopRatio: 0.999, usageCheckEvery: 1e6 });
    const statuses = new Set<number>();
    for (let i = 0; i < 400; i++) statuses.add((await post(app, record)).status);
    expect(statuses).toEqual(new Set([201, 507]));
    expect((await app.request("/health")).status).toBe(200);
  });
});

describe("同じ送り元の 1 日の上限", () => {
  /** 送り元と日を変えた記録。 */
  const from = (sourceIp: string, day = "2026-11-29") => ({
    ...record,
    sourceIp,
    startedAt: `${day}T01:00:00Z`,
    endedAt: `${day}T01:05:00Z`,
  });

  it("上限までは中身ごとため、超えた分は 202 で件数だけ数える", async () => {
    const { store, app } = setup({ perSourceDailyLimit: 3 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await post(app, from("198.51.100.7"))).status);
    expect(statuses).toEqual([201, 201, 201, 202, 202]);
    expect(store.count()).toBe(3);
    // 上限を超えた 2 件も、送り元と日ごとの件数には残る
    expect(store.sourceDay("198.51.100.7", "2026-11-29")).toEqual({ stored: 3, counted: 2 });
    expect(store.sourceDay("198.51.100.7", "2026-11-30")).toEqual({ stored: 0, counted: 0 });
  });

  it("ほかの送り元は、上限に達した送り元がいてもためる", async () => {
    const { store, app } = setup({ perSourceDailyLimit: 1 });
    await post(app, from("198.51.100.7"));
    expect((await post(app, from("198.51.100.7"))).status).toBe(202);
    expect((await post(app, from("203.0.113.9"))).status).toBe(201);
    expect(store.count()).toBe(2);
  });

  it("日が変わると、また上限までためる", async () => {
    const { app } = setup({ perSourceDailyLimit: 1 });
    await post(app, from("198.51.100.7", "2026-11-29"));
    expect((await post(app, from("198.51.100.7", "2026-11-29"))).status).toBe(202);
    expect((await post(app, from("198.51.100.7", "2026-11-30"))).status).toBe(201);
  });

  it("IPv6 は、同じ /64 の中ならアドレスを変えても同じ送り元として数える", async () => {
    const { store, app } = setup({ perSourceDailyLimit: 1 });
    await post(app, from("2001:db8:0:1::1"));
    expect((await post(app, from("2001:db8:0:1::2"))).status).toBe(202);
    expect((await post(app, from("2001:db8:0:2::1"))).status).toBe(201);
    expect(store.sourceDay("2001:db8:0:1::ffff", "2026-11-29")).toEqual({ stored: 1, counted: 1 });
  });
});

describe("GET /health", () => {
  it("罠の種類と、たまっている件数を返す", async () => {
    const { app } = setup();
    await post(app, record);
    await post(app, record);
    const body = await (await app.request("/health")).json();
    expect(body).toEqual({ ok: true, traps: ["wordpress", "ssh-tarpit", "telnet"], records: 2 });
  });
});

describe("攻撃元の場所", () => {
  /** 一時フォルダに DB のファイルを置く（中身を外から読んで確かめるため）。 */
  function tempDb(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "yajutei-recorder-"));
    dirs.push(dir);
    return path.join(dir, "attacks.sqlite");
  }

  /** DB の中の記録を、場所の列だけ読む。 */
  function geoRows(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db
        .prepare(
          "SELECT source_ip, country, city, latitude, longitude, asn, as_org FROM attacks ORDER BY id",
        )
        .all();
    } finally {
      db.close();
    }
  }

  it("割り出した場所を、記録と一緒にためる", async () => {
    const file = tempDb();
    const store = openStore(file);
    stores.push(store);
    const app = createApp(store, (ip) => ({
      country: "JP",
      city: "東京",
      latitude: 35.6893,
      longitude: 139.6899,
      asn: 15169,
      asOrg: `Google LLC (${ip})`,
    }));
    expect((await post(app, record)).status).toBe(201);
    expect(geoRows(file)).toEqual([
      {
        source_ip: "198.51.100.7",
        country: "JP",
        city: "東京",
        latitude: 35.6893,
        longitude: 139.6899,
        asn: 15169,
        as_org: "Google LLC (198.51.100.7)",
      },
    ]);
  });

  it("前からある DB には場所の列を足し、前の記録の場所は空のままにする", async () => {
    const file = tempDb();
    // 場所の列を足す前の表の形
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE attacks (
        id INTEGER PRIMARY KEY, trap TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
        source_ip TEXT NOT NULL, source_port INTEGER NOT NULL, detail TEXT NOT NULL
      ) STRICT;
      INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail)
        VALUES ('ssh-tarpit', '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:01.000Z', '192.0.2.9', 1, '{}');
    `);
    old.close();

    const store = openStore(file);
    stores.push(store);
    const app = createApp(store);
    expect((await post(app, record)).status).toBe(201);
    const empty = {
      country: null,
      city: null,
      latitude: null,
      longitude: null,
      asn: null,
      as_org: null,
    };
    expect(geoRows(file)).toEqual([
      { source_ip: "192.0.2.9", ...empty },
      { source_ip: "198.51.100.7", ...empty },
    ]);
    // 開き直しても、列を足し直そうとして失敗しない
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const again = openStore(file);
    stores.push(again);
    expect(again.count()).toBe(2);
  });
});
