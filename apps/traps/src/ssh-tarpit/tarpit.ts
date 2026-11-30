import { createServer, type Server, type Socket } from "node:net";
import { PRE_BANNER_INTERVAL_MS } from "@yajutei/shared";
import type { Reporter } from "../recorder-client.ts";
import type { Source } from "../wordpress/app.ts";
import { PRE_BANNER_LINES } from "./lines.ts";

/** SSH の時間稼ぎを組み立てるのに要るもの。 */
export type SshTarpitOptions = {
  /** 記録を記録係へ送る口 */
  report: Reporter;
  /**
   * 接続の送り元を調べる口（テストでは差し替える）。nginx の後ろでは、PROXY protocol の 1 行目を待って読む。
   * 分からないときは null を返し、その接続は記録せずに切る
   */
  source: (socket: Socket) => Source | null | Promise<Source | null>;
  /** 今の時刻（テストでは差し替える） */
  now?: () => Date;
  /** 1 行ごとの待ち時間（ミリ秒）。既定は PRE_BANNER_INTERVAL_MS（来客の地球儀の見積もりと同じ値） */
  intervalMs?: number;
  /** 同時に待たせる数の上限。超えた接続はすぐに切り、記録しない */
  maxConnections?: number;
  /** 1 本を待たせる長さの上限（ミリ秒）。過ぎたら切る */
  maxDurationMs?: number;
  /** 相手が読まずに溜まった送り待ちの上限（バイト）。超えたら切る（罠のメモリを食わせない） */
  maxBufferedBytes?: number;
  /** 送る行の中身を決める乱数（テストでは差し替える） */
  random?: () => number;
  /** 罠を止めるときの合図。合図が来たら、新しい接続を断り、今の接続をすべて切って記録を送る */
  stopSignal?: AbortSignal;
};

/**
 * 0 以上 count 未満の整数を、乱数から選ぶ。乱数が 1 を返しても範囲からはみ出さない。
 * @param random 乱数
 * @param count 選ぶ数の個数
 * @returns 選んだ数
 */
function pick(random: () => number, count: number): number {
  return Math.min(Math.floor(random() * count), count - 1);
}

/**
 * 名乗りの前に送る 1 行を、淫夢語録（PRE_BANNER_LINES）からランダムに選ぶ。
 *
 * SSH の決まり（RFC 4253 の 4.2）では、相手は「SSH-」で始まる名乗りの行が来るまで、ほかの行を読み飛ばす。
 * だから「SSH-」で始まらない行を送り続ければ、相手は名乗りを待ち続ける。名乗りの前の行は UTF-8 で書いてよい。
 * @param random 乱数
 * @returns 語録に \r\n を付けた行。「SSH-」では決して始まらない
 */
export function preBannerLine(random: () => number): string {
  const line = PRE_BANNER_LINES[pick(random, PRE_BANNER_LINES.length)] ?? "ないです";
  // 一覧に紛れ込んでも名乗りにならないよう、先頭を小文字にする
  return `${line.startsWith("SSH-") ? `s${line.slice(1)}` : line}\r\n`;
}

/**
 * 罠に直接つながってきた接続の送り元を読む。
 * @param socket つながってきた接続
 * @returns 送り元。もう切れていて分からなければ null
 */
export function sourceFromSocket(socket: Socket): Source | null {
  const { remoteAddress, remotePort } = socket;
  if (remoteAddress === undefined || remotePort === undefined) return null;
  return { ip: remoteAddress, port: remotePort };
}

/**
 * SSH の時間稼ぎを組み立てる。つながってきた相手に SSH の名乗りを決して返さず、淫夢語録の行を
 * ゆっくり送り続けて、相手を待たせる。接続が終わったら、つながっていた時間を 1 接続につき 1 件記録する。
 *
 * 返したサーバーの listen を呼んで待ち受ける。止める合図が来たら、サーバーは自分で閉じる。
 * @param options 組み立てに要るもの
 * @returns 待ち受ける前の TCP のサーバー
 */
export function createSshTarpit(options: SshTarpitOptions): Server {
  const {
    report,
    source,
    now = () => new Date(),
    intervalMs = PRE_BANNER_INTERVAL_MS,
    maxConnections = 512,
    maxDurationMs = 6 * 60 * 60 * 1000,
    maxBufferedBytes = 4096,
    random = Math.random,
    stopSignal,
  } = options;
  const sockets = new Set<Socket>();

  const server = createServer((socket) => {
    // 同時に待たせる数を超えたものは、待たせずに切る（数で罠のメモリと接続を使い切らせない）
    if (stopSignal?.aborted || sockets.size >= maxConnections) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    const startedAt = now();
    let from: Source | null = null;
    let ticker: NodeJS.Timeout | undefined;
    const deadline = setTimeout(() => socket.destroy(), maxDurationMs);
    // 相手が切った・こちらが切った・接続の誤りのどれでも、最後に close が 1 回だけ来る
    socket.on("error", () => {});
    socket.once("close", () => {
      sockets.delete(socket);
      clearTimeout(deadline);
      clearInterval(ticker);
      // 送り元が分からないものは、記録すると集計が歪むので送らない
      if (from === null) return;
      report({
        trap: "ssh-tarpit",
        startedAt: startedAt.toISOString(),
        endedAt: now().toISOString(),
        sourceIp: from.ip,
        sourcePort: from.port,
      });
    });

    Promise.resolve()
      .then(() => source(socket))
      .catch(() => null)
      .then((found) => {
        if (socket.destroyed) return;
        if (found === null) {
          socket.destroy();
          return;
        }
        from = found;
        // 相手が送ってくるものは読み捨てる（読まずにいると、相手が切ったことに気付けない）
        socket.resume();
        const send = () => {
          // 相手が読まずに溜まった分が多ければ切る。溜めたまま送り続けると、罠のメモリが減っていく
          if (socket.writableLength > maxBufferedBytes) {
            socket.destroy();
            return;
          }
          socket.write(preBannerLine(random));
        };
        // 1 行目はつながってすぐ送る。待ち時間のあとに送ると、それより前に切る道具には何も届かない
        send();
        ticker = setInterval(send, intervalMs);
      });
  });

  const onStop = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  stopSignal?.addEventListener("abort", onStop, { once: true });
  server.once("close", () => stopSignal?.removeEventListener("abort", onStop));
  return server;
}
