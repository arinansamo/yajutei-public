import { type AddressInfo, connect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { type AttackRecord, AttackRecordSchema } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { readProxySource } from "../proxy-protocol.ts";
import { PRE_BANNER_LINES } from "./lines.ts";
import {
  createSshTarpit,
  preBannerLine,
  type SshTarpitOptions,
  sourceFromSocket,
} from "./tarpit.ts";

/** 条件が満たされるまで待つ。 */
async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("待ちきれなかった");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** 少し待つ。 */
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const stops: AbortController[] = [];
const clients: Socket[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  for (const stop of stops.splice(0)) stop.abort();
});

/**
 * 送られた記録をためておく偽の記録係と一緒に、時間稼ぎを 127.0.0.1 の空いている番号で立てる。
 * 1 行ごとの待ち時間は 20 ミリ秒に縮める。
 */
async function setup(options: Partial<SshTarpitOptions> = {}) {
  const records: AttackRecord[] = [];
  const stop = new AbortController();
  stops.push(stop);
  const server = createSshTarpit({
    report: (record) => records.push(record),
    source: sourceFromSocket,
    intervalMs: 20,
    stopSignal: stop.signal,
    ...options,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, port, records, stop };
}

/** つないだ相手。受け取った文字と、切られたかどうかと、こちら側のポート（切れると読めなくなるので先に覚える）を持つ。 */
type Client = { socket: Socket; port: number; received: () => string; closed: () => boolean };

/** 時間稼ぎにつなぐ。 */
async function connectTo(port: number): Promise<Client> {
  const socket = connect(port, "127.0.0.1");
  clients.push(socket);
  let received = "";
  let closed = false;
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    received += chunk;
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    closed = true;
  });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return {
    socket,
    port: socket.localPort as number,
    received: () => received,
    closed: () => closed,
  };
}

/** 受け取った文字を、そろった行に分ける（\r\n で終わっていない最後の切れ端は除く）。 */
function lines(text: string): string[] {
  return text.split("\r\n").slice(0, -1);
}

/** つながってきた接続のふりをするもの。書かれたものを受け取らないので、送り待ちが溜まり続ける。 */
function stuckSocket(): Socket {
  return new Duplex({ read() {}, write() {} }) as unknown as Socket;
}

describe("名乗りの前に送る行", () => {
  it("淫夢語録の一覧から選び、\\r\\n で終わる。乱数が 1 を返しても一覧からはみ出さない", () => {
    expect(preBannerLine(() => 0)).toBe(`${PRE_BANNER_LINES[0]}\r\n`);
    expect(preBannerLine(() => 1)).toBe(`${PRE_BANNER_LINES.at(-1)}\r\n`);
    for (let i = 0; i < 1000; i++) {
      expect(PRE_BANNER_LINES).toContain(preBannerLine(Math.random).slice(0, -2));
    }
  });

  it("一覧のどの行も、SSH の決まりを守る（SSH- で始まらない・改行を含まない・CR LF 込みで 255 バイト以内）", () => {
    expect(PRE_BANNER_LINES.length).toBeGreaterThan(200);
    expect(new Set(PRE_BANNER_LINES).size).toBe(PRE_BANNER_LINES.length);
    for (const line of PRE_BANNER_LINES) {
      expect(line.length, line).toBeGreaterThan(0);
      expect(line.startsWith("SSH-"), line).toBe(false);
      expect(line, line).not.toMatch(/[\r\n]/);
      expect(Buffer.byteLength(`${line}\r\n`), line).toBeLessThanOrEqual(255);
    }
  });
});

describe("接続の送り元", () => {
  it("もう切れていて分からなければ null を返す", () => {
    expect(sourceFromSocket(stuckSocket())).toBeNull();
  });
});

describe("SSH の時間稼ぎ", () => {
  it("名乗りを返さずに、淫夢語録の行を送り続ける", async () => {
    const { port } = await setup();
    const client = await connectTo(port);
    await waitFor(() => lines(client.received()).length >= 3);
    for (const line of lines(client.received())) {
      expect(PRE_BANNER_LINES).toContain(line);
      expect(line.startsWith("SSH-")).toBe(false);
    }
  });

  it("1 行目は、待ち時間を待たずに、つながってすぐ送る", async () => {
    const { port } = await setup({ intervalMs: 60_000 });
    const client = await connectTo(port);
    await waitFor(() => lines(client.received()).length >= 1, 500);
    expect(lines(client.received())).toHaveLength(1);
  });

  it("相手が切ったら、つながっていた時間の記録を 1 件だけ送る", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    const localPort = client.port;
    await waitFor(() => lines(client.received()).length >= 1);
    client.socket.end();
    await waitFor(() => records.length === 1);
    await sleep(100);
    expect(records).toHaveLength(1);
    const record = AttackRecordSchema.parse(records[0]);
    expect(record).toMatchObject({
      trap: "ssh-tarpit",
      sourceIp: "127.0.0.1",
      sourcePort: localPort,
    });
    expect(record.startedAt <= record.endedAt).toBe(true);
  });

  it("相手が乱暴に切っても（接続の誤りになっても）、記録を 1 件だけ送る", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    await waitFor(() => lines(client.received()).length >= 1);
    client.socket.resetAndDestroy();
    await waitFor(() => records.length === 1);
    await sleep(100);
    expect(records).toHaveLength(1);
  });

  it("同時に待たせる数を超えた接続は、すぐに切って記録しない", async () => {
    const { port, records } = await setup({ maxConnections: 1 });
    const first = await connectTo(port);
    const second = await connectTo(port);
    await waitFor(() => second.closed());
    expect(second.received()).toBe("");
    await waitFor(() => lines(first.received()).length >= 2);
    expect(first.closed()).toBe(false);
    first.socket.end();
    await waitFor(() => records.length === 1);
    await sleep(100);
    expect(records).toHaveLength(1);
    expect(records[0]?.sourcePort).toBe(first.port);
  });

  it("1 本を待たせる長さの上限を過ぎたら切り、記録を送る", async () => {
    const { port, records } = await setup({ maxDurationMs: 100 });
    const client = await connectTo(port);
    await waitFor(() => client.closed());
    expect(lines(client.received()).length).toBeGreaterThan(0);
    await waitFor(() => records.length === 1);
    const record = records[0] as AttackRecord;
    expect(Date.parse(record.endedAt) - Date.parse(record.startedAt)).toBeGreaterThanOrEqual(90);
  });

  it("相手が読まずに送り待ちが溜まったら切り、記録を送る", async () => {
    const { server, records } = await setup({
      source: () => ({ ip: "198.51.100.7", port: 40000 }),
      intervalMs: 1,
      // 1 行でも上限を超えるようにして、2 行目を送る前に切らせる
      maxBufferedBytes: 1,
    });
    const socket = stuckSocket();
    server.emit("connection", socket);
    await waitFor(() => socket.destroyed);
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({ sourceIp: "198.51.100.7", sourcePort: 40000 });
  });

  it("送り元が分からない接続は、行を送らずに切り、記録しない", async () => {
    for (const source of [() => null, () => Promise.resolve(null)]) {
      const { port, records } = await setup({ source });
      const client = await connectTo(port);
      await waitFor(() => client.closed());
      expect(client.received()).toBe("");
      await sleep(50);
      expect(records).toHaveLength(0);
    }
  });

  it("送り元を調べる口が失敗したら、記録せずに切る", async () => {
    const { port, records } = await setup({
      source: () => {
        throw new Error("調べられなかった");
      },
    });
    const client = await connectTo(port);
    await waitFor(() => client.closed());
    await sleep(50);
    expect(records).toHaveLength(0);
  });

  it("止める合図が来たら、つないでいる相手をすべて切って記録を送り、新しい接続を断る", async () => {
    const { server, port, records, stop } = await setup();
    const connected = await Promise.all([connectTo(port), connectTo(port), connectTo(port)]);
    await waitFor(() => connected.every((client) => lines(client.received()).length >= 1));
    const closed = new Promise((resolve) => server.once("close", resolve));
    stop.abort();
    await closed;
    await waitFor(() => connected.every((client) => client.closed()));
    expect(records).toHaveLength(3);
    expect(records.map((record) => record.sourcePort).sort()).toEqual(
      connected.map((client) => client.port).sort(),
    );
    await expect(connectTo(port)).rejects.toThrow();
  });

  it("止める合図が来たあとに届いた接続は、すぐに切って記録しない", async () => {
    const { server, records, stop } = await setup({
      source: () => ({ ip: "198.51.100.7", port: 40000 }),
    });
    stop.abort();
    const socket = stuckSocket();
    server.emit("connection", socket);
    expect(socket.destroyed).toBe(true);
    await sleep(50);
    expect(records).toHaveLength(0);
  });
});

describe("nginx の後ろに置いた SSH の時間稼ぎ", () => {
  /** PROXY protocol の 1 行目から送り元を読む時間稼ぎを立てる。1 行目を待つ長さは 100 ミリ秒に縮める。 */
  function setupBehindProxy() {
    return setup({ source: (socket) => readProxySource(socket, 100) });
  }

  it("PROXY protocol の 1 行目にある、本当の送り元を記録する", async () => {
    const { port, records } = await setupBehindProxy();
    const client = await connectTo(port);
    client.socket.write("PROXY TCP4 203.0.113.9 192.0.2.1 50000 2222\r\nSSH-2.0-Go\r\n");
    await waitFor(() => lines(client.received()).length >= 2);
    client.socket.end();
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({
      trap: "ssh-tarpit",
      sourceIp: "203.0.113.9",
      sourcePort: 50000,
    });
  });

  it("1 行目が壊れている・UNKNOWN・来ないなら、行を送らずに切り、記録しない", async () => {
    for (const first of ["SSH-2.0-Go\r\n", "PROXY UNKNOWN\r\n", null]) {
      const { port, records } = await setupBehindProxy();
      const client = await connectTo(port);
      if (first !== null) client.socket.write(first);
      await waitFor(() => client.closed());
      expect(client.received()).toBe("");
      await sleep(50);
      expect(records).toHaveLength(0);
    }
  });
});
