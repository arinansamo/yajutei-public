import { type AddressInfo, connect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { type AttackRecord, AttackRecordSchema, LIMITS } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { readProxySource } from "../proxy-protocol.ts";
import { PRE_BANNER_LINES } from "../ssh-tarpit/lines.ts";
import { sourceFromSocket } from "../ssh-tarpit/tarpit.ts";
import {
  createTelnetTarpit,
  LOGIN_PROMPT,
  PASSWORD_PROMPT,
  TelnetLineReader,
  type TelnetTarpitOptions,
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
async function setup(options: Partial<TelnetTarpitOptions> = {}) {
  const records: AttackRecord[] = [];
  const stop = new AbortController();
  stops.push(stop);
  const server = createTelnetTarpit({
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

/** つないだ相手。受け取った文字と、切られたかどうかと、こちら側のポートを持つ。 */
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

/** 受け取った文字のうち、ログインのあとに届いた語録の行。 */
function heldLines(text: string): string[] {
  const after = text.split(PASSWORD_PROMPT)[1] ?? "";
  return after.split("\r\n").filter((line, index, all) => line !== "" && index < all.length - 1);
}

/** 受け取ったものを書き取らない接続のふり。送り待ちが溜まり続ける。 */
function stuckSocket(): Socket {
  return new Duplex({ read() {}, write() {} }) as unknown as Socket;
}

describe("Telnet の命令を除いて行に分ける", () => {
  /** 塊を順に読ませ、そろった行を返す。 */
  function read(...chunks: (number[] | string)[]): string[] {
    const found: string[] = [];
    const reader = new TelnetLineReader((line) => found.push(line));
    for (const chunk of chunks)
      reader.push(typeof chunk === "string" ? Buffer.from(chunk) : Uint8Array.from(chunk));
    return found;
  }

  it("\\r\\n・\\r\\0・\\n・\\r のどれでも 1 行を終え、2 つ目は空の行にしない", () => {
    expect(read("root\r\nadmin\r\0guest\nuser\r")).toEqual(["root", "admin", "guest", "user"]);
  });

  it("空の行は空の文字として渡す", () => {
    expect(read("\r\n\n")).toEqual(["", ""]);
  });

  it("WILL・DO などの命令と、SB から SE までの命令を除き、IAC IAC は 255 の 1 バイトにする", () => {
    const iac = 255;
    expect(
      read([iac, 251, 1, iac, 253, 3], "ro", [iac, 250, 24, 0, 65, 66, iac, 240], "ot\r\n", [
        0x61,
        iac,
        iac,
        0x0d,
        0x0a,
      ]),
    ).toEqual(["root", Buffer.from([0x61, 0xff]).toString("utf8")]);
  });

  it("命令の途中で塊が切れても、続きから読む", () => {
    expect(read([255], [251], [1], "pi\r\n", [255, 250, 24], [255], [240], "x\n")).toEqual([
      "pi",
      "x",
    ]);
  });

  it("その他の 2 バイトの命令（NOP など）も除く", () => {
    expect(read([255, 241], "a\n")).toEqual(["a"]);
  });

  it("1 行は 1024 バイトまで溜め、それより後ろは捨てる", () => {
    const [line] = read(`${"a".repeat(5000)}\n`);
    expect(line).toHaveLength(1024);
  });

  it("UTF-8 の文字はそのまま読む", () => {
    expect(read("野獣\r\n")).toEqual(["野獣"]);
  });
});

describe("Telnet の時間稼ぎ", () => {
  it("つながってすぐ login: を出し、ユーザー名のあとに Password: を出す", async () => {
    const { port } = await setup();
    const client = await connectTo(port);
    await waitFor(() => client.received().endsWith(LOGIN_PROMPT));
    client.socket.write("root\r\n");
    await waitFor(() => client.received().endsWith(PASSWORD_PROMPT));
  });

  it("パスワードのあとは、淫夢語録の行を送り続ける", async () => {
    const { port } = await setup();
    const client = await connectTo(port);
    client.socket.write("root\r\nxc3511\r\n");
    await waitFor(() => heldLines(client.received()).length >= 3);
    for (const line of heldLines(client.received())) expect(PRE_BANNER_LINES).toContain(line);
  });

  it("ユーザー名とパスワードが 1 つの塊で届いても読み、組み合わせを記録する", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    const localPort = client.port;
    client.socket.write("root\r\nxc3511\r\nenable\r\nsystem\r\nshell\r\n");
    await waitFor(() => heldLines(client.received()).length >= 1);
    client.socket.end();
    await waitFor(() => records.length === 1);
    await sleep(100);
    expect(records).toHaveLength(1);
    const record = AttackRecordSchema.parse(records[0]);
    expect(record).toMatchObject({
      trap: "telnet",
      sourceIp: "127.0.0.1",
      sourcePort: localPort,
      login: { username: "root", password: "xc3511" },
    });
    expect(record.startedAt <= record.endedAt).toBe(true);
  });

  it("空のパスワードも、組み合わせとして記録する", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    client.socket.write("admin\r\n\r\n");
    await waitFor(() => heldLines(client.received()).length >= 1);
    client.socket.end();
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({ login: { username: "admin", password: "" } });
  });

  it("パスワードまで入れずに離れたら、組み合わせは null で記録する", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    client.socket.write("root\r\n");
    await waitFor(() => client.received().endsWith(PASSWORD_PROMPT));
    client.socket.end();
    await waitFor(() => records.length === 1);
    expect(AttackRecordSchema.parse(records[0])).toMatchObject({ trap: "telnet", login: null });
  });

  it.each([
    [
      "TLS の挨拶",
      Buffer.concat([
        Buffer.from([0x16, 0x03, 0x01, 0x00, 0xc0, 0x01, 0x00, 0x00, 0xbc, 0x03, 0x03]),
        Buffer.from("\x8f\x0d\x00\x2f\x00\x35\x0a\xc0\x13\x0d\x0a"),
      ]),
    ],
    ["HTTP のリクエスト", Buffer.from("GET / HTTP/1.1\r\nHost: 192.0.2.1:23\r\n\r\n")],
  ])(
    "%sは名前として受け取らず、何も返さずに、組み合わせは null で記録する",
    async (_label, bytes) => {
      const { port, records } = await setup();
      const client = await connectTo(port);
      client.socket.write(bytes);
      await sleep(100);
      expect(client.received()).toBe(`\r\n${LOGIN_PROMPT}`);
      client.socket.end();
      await waitFor(() => records.length === 1);
      expect(AttackRecordSchema.parse(records[0])).toMatchObject({ trap: "telnet", login: null });
    },
  );

  it("合言葉に読めないバイトが入っていたら、組み合わせは null で記録し、語録も送らない", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    client.socket.write(Buffer.concat([Buffer.from("root\r\n"), Buffer.from([0x01, 0xc3, 0x0d])]));
    await waitFor(() => client.received().endsWith(PASSWORD_PROMPT));
    await sleep(100);
    expect(heldLines(client.received())).toEqual([]);
    client.socket.end();
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({ login: null });
  });

  it("空の行には login: を出し直す。出し直すのは 20 回まで", async () => {
    const { port } = await setup();
    const client = await connectTo(port);
    client.socket.write("\r\n".repeat(30));
    await sleep(100);
    // つないだときの 1 回と、出し直した 20 回
    expect(client.received().split(LOGIN_PROMPT).length - 1).toBe(21);
  });

  it("長いユーザー名とパスワードは、記録できる長さに切り詰める", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    client.socket.write(`${"u".repeat(600)}\r\n${"p".repeat(600)}\r\n`);
    await waitFor(() => heldLines(client.received()).length >= 1);
    client.socket.end();
    await waitFor(() => records.length === 1);
    const record = AttackRecordSchema.parse(records[0]);
    if (record.trap !== "telnet") throw new Error("Telnet の記録ではない");
    expect(record.login?.username).toHaveLength(LIMITS.short);
    expect(record.login?.password).toHaveLength(LIMITS.short);
  });

  it("相手が乱暴に切っても、記録を 1 件だけ送る", async () => {
    const { port, records } = await setup();
    const client = await connectTo(port);
    await waitFor(() => client.received().endsWith(LOGIN_PROMPT));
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
    await waitFor(() => first.received().endsWith(LOGIN_PROMPT));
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
    await waitFor(() => records.length === 1);
    const record = records[0] as AttackRecord;
    expect(Date.parse(record.endedAt) - Date.parse(record.startedAt)).toBeGreaterThanOrEqual(90);
  });

  it("相手が読まずに送り待ちが溜まったら切り、記録を送る", async () => {
    const { server, records } = await setup({
      source: () => ({ ip: "198.51.100.7", port: 40000 }),
      maxBufferedBytes: 1,
    });
    const socket = stuckSocket();
    server.emit("connection", socket);
    // login: で溜まった分が上限を超えるので、空の行で出し直そうとしたところで切る
    await waitFor(() => !socket.destroyed && socket.writableLength > 0);
    socket.emit("data", Buffer.from("\r\n"));
    await waitFor(() => socket.destroyed);
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({ sourceIp: "198.51.100.7", sourcePort: 40000 });
  });

  it("送り元が分からない接続は、何も送らずに切り、記録しない", async () => {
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
    const connected = await Promise.all([connectTo(port), connectTo(port)]);
    await waitFor(() => connected.every((client) => client.received().endsWith(LOGIN_PROMPT)));
    const closed = new Promise((resolve) => server.once("close", resolve));
    stop.abort();
    await closed;
    await waitFor(() => connected.every((client) => client.closed()));
    expect(records).toHaveLength(2);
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

describe("nginx の後ろに置いた Telnet の時間稼ぎ", () => {
  /** PROXY protocol の 1 行目から送り元を読む時間稼ぎを立てる。1 行目を待つ長さは 100 ミリ秒に縮める。 */
  function setupBehindProxy() {
    return setup({ source: (socket) => readProxySource(socket, 100) });
  }

  it("1 行目と同じ塊で届いたユーザー名とパスワードも読み、本当の送り元で記録する", async () => {
    const { port, records } = await setupBehindProxy();
    const client = await connectTo(port);
    client.socket.write("PROXY TCP4 203.0.113.9 192.0.2.1 50000 23\r\nroot\r\nvizxv\r\n");
    await waitFor(() => heldLines(client.received()).length >= 1);
    client.socket.end();
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({
      trap: "telnet",
      sourceIp: "203.0.113.9",
      sourcePort: 50000,
      login: { username: "root", password: "vizxv" },
    });
  });

  it("1 行目が壊れている・来ないなら、何も送らずに切り、記録しない", async () => {
    for (const first of ["root\r\n", null]) {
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
