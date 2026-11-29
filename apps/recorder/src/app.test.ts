import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { openStore, type Store } from "./store.ts";

const record = {
  trap: "ssh-shell",
  startedAt: "2026-11-29T01:00:00Z",
  endedAt: "2026-11-29T01:05:00Z",
  sourceIp: "::ffff:198.51.100.7",
  sourcePort: 22022,
  login: { username: "root", password: "root" },
  commands: ["uname -a", "cat /proc/cpuinfo"],
};

const stores: Store[] = [];
/** メモリの上だけの SQLite で記録係を作る。 */
function setup(maxBytes?: number) {
  const store = openStore(":memory:", maxBytes);
  stores.push(store);
  return { store, app: createApp(store) };
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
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
    const { app } = setup(64 * 1024);
    const statuses = new Set<number>();
    for (let i = 0; i < 400; i++) statuses.add((await post(app, record)).status);
    expect(statuses).toEqual(new Set([201, 507]));
    expect((await app.request("/health")).status).toBe(200);
  });
});

describe("GET /health", () => {
  it("罠の種類と、たまっている件数を返す", async () => {
    const { app } = setup();
    await post(app, record);
    await post(app, record);
    const body = await (await app.request("/health")).json();
    expect(body).toEqual({ ok: true, traps: ["wordpress", "ssh-tarpit", "ssh-shell"], records: 2 });
  });
});
