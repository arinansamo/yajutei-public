import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PROXY_LINE_MAX_BYTES, parseProxyLine, readProxySource } from "./proxy-protocol.ts";
import type { Source } from "./wordpress/app.ts";

describe("PROXY protocol の 1 行目を読む", () => {
  it("TCP4 と TCP6 の 1 行目から、送り元の IP とポートを返す", () => {
    expect(parseProxyLine("PROXY TCP4 203.0.113.9 192.0.2.1 50000 2222")).toEqual({
      ip: "203.0.113.9",
      port: 50000,
    });
    expect(parseProxyLine("PROXY TCP6 2001:db8::9 2001:db8::1 1 2222")).toEqual({
      ip: "2001:db8::9",
      port: 1,
    });
  });

  it("UNKNOWN（nginx にも送り元が分からない）なら null を返す", () => {
    expect(parseProxyLine("PROXY UNKNOWN")).toBeNull();
    expect(parseProxyLine("PROXY UNKNOWN 203.0.113.9 192.0.2.1 50000 2222")).toBeNull();
  });

  it.each([
    ["空", ""],
    ["PROXY で始まらない", "SSH-2.0-OpenSSH_9.6"],
    ["小文字", "proxy TCP4 203.0.113.9 192.0.2.1 50000 2222"],
    ["項目が足りない", "PROXY TCP4 203.0.113.9 192.0.2.1 50000"],
    ["項目が多い", "PROXY TCP4 203.0.113.9 192.0.2.1 50000 2222 x"],
    ["空白が二つ続く", "PROXY TCP4  203.0.113.9 192.0.2.1 50000 2222"],
    ["知らない種類", "PROXY UDP4 203.0.113.9 192.0.2.1 50000 2222"],
    ["TCP4 なのに IPv6", "PROXY TCP4 2001:db8::9 192.0.2.1 50000 2222"],
    ["TCP6 なのに IPv4", "PROXY TCP6 203.0.113.9 2001:db8::1 50000 2222"],
    ["宛先が IP アドレスでない", "PROXY TCP4 203.0.113.9 localhost 50000 2222"],
    ["送り元が IP アドレスでない", "PROXY TCP4 203.0.113.256 192.0.2.1 50000 2222"],
    ["送り元のポートが 0", "PROXY TCP4 203.0.113.9 192.0.2.1 0 2222"],
    ["送り元のポートが範囲外", "PROXY TCP4 203.0.113.9 192.0.2.1 65536 2222"],
    ["宛先のポートが範囲外", "PROXY TCP4 203.0.113.9 192.0.2.1 50000 99999"],
    ["宛先のポートが数でない", "PROXY TCP4 203.0.113.9 192.0.2.1 50000 ssh"],
  ])("%sの 1 行目は null を返す", (_label, line) => {
    expect(parseProxyLine(line)).toBeNull();
  });
});

const servers: Server[] = [];
const clients: Socket[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

/**
 * つながってきた接続の 1 行目を読む仮のサーバーを立て、そこへつなぐ。
 * @param timeoutMs 1 行目を待つ長さ（ミリ秒）
 * @returns つないだ接続と、読んだ送り元（読み終えたら決まる）
 */
async function setup(timeoutMs = 1000) {
  let resolveSource: (source: Source | null) => void = () => {};
  const source = new Promise<Source | null>((resolve) => {
    resolveSource = resolve;
  });
  const server = createServer((socket) => {
    socket.on("error", () => {});
    // 罠と同じく、読み終えたら resume して続きを読み捨てる（止めたままだと相手が切ったことに気付けない）
    readProxySource(socket, timeoutMs).then((found) => {
      socket.resume();
      resolveSource(found);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const client = connect(port, "127.0.0.1");
  client.on("error", () => {});
  clients.push(client);
  await new Promise((resolve) => client.once("connect", resolve));
  return { client, source };
}

describe("つながってきた接続から PROXY protocol の 1 行目を読む", () => {
  it("正しい 1 行目なら送り元を返す", async () => {
    const { client, source } = await setup();
    client.write("PROXY TCP4 203.0.113.9 192.0.2.1 50000 2222\r\nSSH-2.0-Go\r\n");
    expect(await source).toEqual({ ip: "203.0.113.9", port: 50000 });
  });

  it("1 行目と同じ塊で届いた続きは、止めた接続に戻してあり、resume すると読める", async () => {
    let accepted: Socket | undefined;
    const server = createServer((socket) => {
      socket.on("error", () => {});
      accepted = socket;
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const client = connect(port, "127.0.0.1");
    client.on("error", () => {});
    clients.push(client);
    await new Promise((resolve) => client.once("connect", resolve));
    const read = new Promise<Source | null>((resolve) => {
      const check = () =>
        accepted ? resolve(readProxySource(accepted, 1000)) : setTimeout(check, 5);
      check();
    });
    client.write("PROXY TCP4 203.0.113.9 192.0.2.1 50000 23\r\nroot\r\n");
    expect(await read).toEqual({ ip: "203.0.113.9", port: 50000 });
    const socket = accepted as Socket;
    expect(socket.isPaused()).toBe(true);
    const rest = await new Promise<string>((resolve) => {
      socket.once("data", (chunk: Buffer) => resolve(chunk.toString("latin1")));
      socket.resume();
    });
    expect(rest).toBe("root\r\n");
  });

  it("1 行目が何回かに分かれて届いても読める", async () => {
    const { client, source } = await setup();
    client.write("PROXY TCP6 2001:db8::9 ");
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.write("2001:db8::1 50000 2222\r");
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.write("\n");
    expect(await source).toEqual({ ip: "2001:db8::9", port: 50000 });
  });

  it("壊れた 1 行目や UNKNOWN なら null を返す", async () => {
    for (const line of ["SSH-2.0-OpenSSH_9.6\r\n", "PROXY UNKNOWN\r\n", "\r\n"]) {
      const { client, source } = await setup();
      client.write(line);
      expect(await source).toBeNull();
    }
  });

  it("改行が来ないまま上限の長さに届いたら、それ以上待たずに null を返す", async () => {
    const { client, source } = await setup(10_000);
    client.write("A".repeat(PROXY_LINE_MAX_BYTES));
    expect(await source).toBeNull();
  });

  it("末尾の \\n が上限の長さからはみ出す 1 行目は、それ以上待たずに null を返す", async () => {
    // 末尾の \r\n を含めて 108 バイト
    const tooLong = `${"A".repeat(PROXY_LINE_MAX_BYTES - 1)}\r\n`;
    const { client, source } = await setup(10_000);
    client.write(tooLong);
    expect(await source).toBeNull();
  });

  it("1 行目が待つ長さのうちに来なければ null を返す", async () => {
    const { source } = await setup(50);
    const startedAt = Date.now();
    expect(await source).toBeNull();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(40);
  });

  it("1 行目を送る前に相手が切ったら null を返す", async () => {
    const { client, source } = await setup(10_000);
    client.end("PROXY TCP4");
    expect(await source).toBeNull();
  });
});
