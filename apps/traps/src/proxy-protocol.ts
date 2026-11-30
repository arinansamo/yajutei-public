import { isIP, type Socket } from "node:net";
import { sourceFromProxyHeaders } from "./proxy-source.ts";
import type { Source } from "./wordpress/app.ts";

/** PROXY protocol v1 の 1 行目の長さの上限（末尾の \r\n を含む）。決まりで 107 バイトまでと定められている。 */
export const PROXY_LINE_MAX_BYTES = 107;

/** PROXY protocol の 1 行目を待つ長さの既定（ミリ秒）。 */
const DEFAULT_TIMEOUT_MS = 5000;

/**
 * ポートの形（0〜65535 の整数）かどうか。
 * @param port 文字
 * @returns ポートの形なら true
 */
function isPort(port: string): boolean {
  return /^\d{1,5}$/.test(port) && Number(port) <= 65535;
}

/**
 * PROXY protocol v1 の 1 行目（末尾の \r\n を除いたもの）から、送り元を読む。
 *
 * 形は「PROXY TCP4 送り元 宛先 送り元のポート 宛先のポート」（IPv6 なら TCP6）。
 * nginx の stream が、受けた接続の本当の送り元を、後ろへ渡すときに先頭に付ける。
 * @param line 1 行目
 * @returns 送り元。形が崩れているか、IP アドレスの種類が TCP4 / TCP6 と合わないか、
 *   送り元のポートが 1〜65535 でないか、UNKNOWN（nginx にも送り元が分からない）なら null
 */
export function parseProxyLine(line: string): Source | null {
  const parts = line.split(" ");
  if (parts.length !== 6 || parts[0] !== "PROXY") return null;
  const [, family, sourceIp, destinationIp, sourcePort, destinationPort] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const version = family === "TCP4" ? 4 : family === "TCP6" ? 6 : 0;
  if (version === 0 || isIP(sourceIp) !== version || isIP(destinationIp) !== version) return null;
  if (!isPort(destinationPort)) return null;
  return sourceFromProxyHeaders(sourceIp, sourcePort);
}

/**
 * つながってきた接続の先頭から PROXY protocol v1 の 1 行目を読み、本当の送り元を返す。
 *
 * nginx の後ろでだけ使う。nginx を通らずに直接つながる場所でこれを使うと、攻撃者が 1 行目を書いて
 * 送り元を好きに偽れてしまう。
 *
 * 1 行目の後ろに続くデータは、読まずに接続へ戻す（Telnet の罠は、つないですぐ送られてくるユーザー名を読む）。
 * 1 行目が読めたときは接続を止めた（pause）まま返す。続きを読む罠も、読み捨てる罠も、resume してから使う。
 * @param socket つながってきた接続
 * @param timeoutMs 1 行目を待つ長さ（ミリ秒）
 * @returns 送り元。1 行目が待つ長さのうちに来ないか、壊れているか、長すぎるか、UNKNOWN か、
 *   その前に接続が切れたら null
 */
export function readProxySource(
  socket: Socket,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Source | null> {
  return new Promise((resolve) => {
    let received = Buffer.alloc(0);
    const finish = (source: Source | null) => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      resolve(source);
    };
    const onData = (chunk: Buffer) => {
      const all = Buffer.concat([received, chunk]);
      // 1 行目の終わりは、上限の長さの中だけで探す
      const end = all.subarray(0, PROXY_LINE_MAX_BYTES).indexOf("\r\n");
      if (end !== -1) {
        // 続くデータを接続へ戻してから返す。止めておかないと、戻したそばから誰も聞いていない data として流れて消える
        socket.pause();
        const rest = all.subarray(end + 2);
        finish(parseProxyLine(all.toString("latin1", 0, end)));
        if (rest.length > 0) socket.unshift(rest);
        return;
      }
      // 上限より後ろは見ないので、溜めるのも上限まで（長い行でメモリを食わせない）
      received = all.subarray(0, PROXY_LINE_MAX_BYTES);
      if (received.length >= PROXY_LINE_MAX_BYTES) finish(null);
    };
    const onClose = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("data", onData);
    socket.on("close", onClose);
  });
}
