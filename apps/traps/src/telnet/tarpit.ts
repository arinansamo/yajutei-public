import { createServer, type Server, type Socket } from "node:net";
import { isTypedPassword, isTypedUsername, LIMITS, PRE_BANNER_INTERVAL_MS } from "@yajutei/shared";
import type { Reporter } from "../recorder-client.ts";
import { preBannerLine } from "../ssh-tarpit/tarpit.ts";
import type { Source } from "../wordpress/app.ts";

/** Telnet の時間稼ぎを組み立てるのに要るもの。 */
export type TelnetTarpitOptions = {
  /** 記録を記録係へ送る口 */
  report: Reporter;
  /**
   * 接続の送り元を調べる口（テストでは差し替える）。nginx の後ろでは、PROXY protocol の 1 行目を待って読む。
   * 分からないときは null を返し、その接続は記録せずに切る
   */
  source: (socket: Socket) => Source | null | Promise<Source | null>;
  /** 今の時刻（テストでは差し替える） */
  now?: () => Date;
  /** ログインのあとに語録を 1 行送るごとの待ち時間（ミリ秒）。既定は SSH の時間稼ぎと同じ */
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

/** ユーザー名を聞く行と、パスワードを聞く行。ボットは「ogin」「assword」を目印に、組み合わせを送ってくる。 */
export const LOGIN_PROMPT = "login: ";
export const PASSWORD_PROMPT = "Password: ";

/** 1 行に溜める長さの上限（バイト）。これより後ろは捨てる（改行を送らずに流し込まれても、メモリを食わせない）。 */
const LINE_MAX_BYTES = 1024;
/** ユーザー名を聞き直す回数の上限。空の行を送り続けられても、聞き直しの返事で送り待ちを膨らませない。 */
const MAX_EMPTY_LINES = 20;

/** Telnet の決まり（RFC 854）の、命令の始まりと、その後ろに来る命令の番号。 */
const IAC = 255;
const SB = 250;
const SE = 240;
const WILL = 251;
const DONT = 254;

/**
 * 相手が送ってくるバイトから、Telnet の命令（IAC で始まるもの）を取り除き、行ごとに渡す。
 * 行の終わりは \r か \n（\r\n や \r\0 の 2 つ目は読み飛ばす）。命令の途中で塊が切れても続きから読む。
 */
export class TelnetLineReader {
  private state: "data" | "iac" | "option" | "sub" | "subIac" = "data";
  private line: number[] = [];
  private afterCr = false;
  private readonly onLine: (line: string) => void;

  /**
   * @param onLine 1 行そろうたびに呼ぶ。中身は UTF-8 として読んだ文字（読めないバイトは置き換え文字）
   */
  constructor(onLine: (line: string) => void) {
    // 引数に private を付けて持たせる書き方は、型を消すだけで動かす Node.js では読めないので、ここで入れる
    this.onLine = onLine;
  }

  /**
   * 届いたバイトを読む。
   * @param chunk 届いた塊
   */
  push(chunk: Uint8Array): void {
    for (const byte of chunk) {
      switch (this.state) {
        case "data":
          if (byte === IAC) this.state = "iac";
          else this.take(byte);
          break;
        case "iac":
          // IAC IAC は 255 という 1 バイトの文字。WILL・WONT・DO・DONT は後ろに 1 バイトの番号が付く。SB は SE まで続く
          if (byte === IAC) {
            this.state = "data";
            this.take(byte);
          } else if (byte >= WILL && byte <= DONT) this.state = "option";
          else if (byte === SB) this.state = "sub";
          else this.state = "data";
          break;
        case "option":
          this.state = "data";
          break;
        case "sub":
          if (byte === IAC) this.state = "subIac";
          break;
        case "subIac":
          this.state = byte === SE ? "data" : "sub";
          break;
      }
    }
  }

  /** 命令でない 1 バイトを、行に足すか、行を終える。 */
  private take(byte: number): void {
    const wasCr = this.afterCr;
    this.afterCr = byte === 0x0d;
    // \r のすぐ後ろの \n と \0 は、\r で終えた行の続きなので読み飛ばす
    if (wasCr && (byte === 0x0a || byte === 0x00)) return;
    if (byte === 0x0d || byte === 0x0a) {
      const text = Buffer.from(this.line).toString("utf8");
      this.line = [];
      this.onLine(text);
      return;
    }
    if (this.line.length < LINE_MAX_BYTES) this.line.push(byte);
  }
}

/**
 * Telnet の時間稼ぎを組み立てる。つながってきた相手に login: と Password: を出し、入れられた組み合わせを覚える。
 * そのあとは、ログインできたともできなかったとも言わず、淫夢語録の行をゆっくり送り続けて待たせる。
 * 相手が送ってくるものは読むだけで、何も実行しない。接続が終わったら、つながっていた時間と組み合わせを 1 件記録する。
 * TLS の挨拶や HTTP のリクエストなど、ログインのつもりで打たれた文字でないものが届いたら、組み合わせとして受け取らず、
 * 何も返さずに待たせる（ログインを試さなかった来客として記録する）。
 *
 * 返したサーバーの listen を呼んで待ち受ける。止める合図が来たら、サーバーは自分で閉じる。
 * @param options 組み立てに要るもの
 * @returns 待ち受ける前の TCP のサーバー
 */
export function createTelnetTarpit(options: TelnetTarpitOptions): Server {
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
    let username: string | null = null;
    let login: { username: string; password: string } | null = null;
    let emptyLines = 0;
    /** ログインのつもりで打たれた文字でないもの（TLS の挨拶や HTTP のリクエスト）が届いたか */
    let notLogin = false;
    let ticker: NodeJS.Timeout | undefined;
    const deadline = setTimeout(() => socket.destroy(), maxDurationMs);
    socket.on("error", () => {});
    socket.once("close", () => {
      sockets.delete(socket);
      clearTimeout(deadline);
      clearInterval(ticker);
      // 送り元が分からないものは、記録すると集計が歪むので送らない
      if (from === null) return;
      report({
        trap: "telnet",
        startedAt: startedAt.toISOString(),
        endedAt: now().toISOString(),
        sourceIp: from.ip,
        sourcePort: from.port,
        login,
      });
    });

    /** 相手が読まずに溜まった分が多ければ切る。溜めたまま送り続けると、罠のメモリが減っていく。 */
    const send = (text: string) => {
      if (socket.destroyed) return;
      if (socket.writableLength > maxBufferedBytes) {
        socket.destroy();
        return;
      }
      socket.write(text);
    };

    const reader = new TelnetLineReader((line) => {
      // 組み合わせを聞き終えたあとに送られてくるもの（コマンドなど）と、ログインでない客が送ってくるものは、読み捨てる
      if (login !== null || notLogin) return;
      const text = line.trim().slice(0, LIMITS.short);
      if (username === null) {
        if (text === "") {
          if (++emptyLines <= MAX_EMPTY_LINES) send(LOGIN_PROMPT);
          return;
        }
        // TLS の挨拶や HTTP のリクエストは、名前として受け取らない。その客には何も返さず、ログインを試さなかった来客として待たせる
        if (!isTypedUsername(text)) {
          notLogin = true;
          return;
        }
        username = text;
        send(PASSWORD_PROMPT);
        return;
      }
      if (!isTypedPassword(text)) {
        notLogin = true;
        return;
      }
      login = { username, password: text };
      // 1 行目はすぐ送る。そのあとは間を空けて送り続ける
      send(`\r\n${preBannerLine(random)}`);
      ticker = setInterval(() => send(preBannerLine(random)), intervalMs);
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
        socket.on("data", (chunk: Buffer) => reader.push(chunk));
        // PROXY protocol の 1 行目を読んだあとは止めてあるので、続きを読み始める（読まずにいると切られたことに気付けない）
        socket.resume();
        send(`\r\n${LOGIN_PROMPT}`);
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
