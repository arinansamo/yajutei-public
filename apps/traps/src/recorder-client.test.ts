import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AttackRecord } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createRecorderClient } from "./recorder-client.ts";

const record: AttackRecord = {
  trap: "ssh-tarpit",
  startedAt: "2026-11-29T01:00:00.000Z",
  endedAt: "2026-11-29T01:00:01.000Z",
  sourceIp: "192.0.2.1",
  sourcePort: 40000,
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

/** 受け取った本文をためる、仮の記録係を立てる。delayMs だけ待ってから答える。 */
async function fakeRecorder(delayMs = 0) {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      bodies.push(body);
      setTimeout(() => res.writeHead(201).end(), delayMs);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/records`, bodies };
}

/** 条件が満たされるまで少しずつ待つ。 */
async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("待ちきれなかった");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("createRecorderClient", () => {
  it("記録を JSON で記録係へ送る", async () => {
    const recorder = await fakeRecorder();
    const report = createRecorderClient(recorder.url);
    report(record);
    await waitFor(() => recorder.bodies.length === 1);
    expect(JSON.parse(recorder.bodies[0] as string)).toEqual(record);
  });

  it("記録係が落ちていても、投げずに捨てたことを知らせる", async () => {
    const drops: string[] = [];
    const report = createRecorderClient("http://127.0.0.1:9/records", {
      onDrop: (reason) => drops.push(reason),
    });
    expect(() => report(record)).not.toThrow();
    await waitFor(() => drops.length === 1);
  });

  it("送っている途中の件数が上限を超えたら、それ以上は捨てる", async () => {
    const recorder = await fakeRecorder(300);
    const drops: string[] = [];
    const report = createRecorderClient(recorder.url, {
      maxInFlight: 2,
      onDrop: (reason) => drops.push(reason),
    });
    for (let i = 0; i < 5; i++) report(record);
    expect(drops).toHaveLength(3);
    await waitFor(() => recorder.bodies.length === 2);
  });
});
