/**
 * 来客の地球儀の LIVE の口（SSE）に流す出来事を、記録係の DB を短い間隔で見て作る。読むだけで、記録係には手を入れない。
 *
 * 見る人が何人いても DB を読むのは 1 か所だけにし、読んだ出来事を全員に配る。見る人がいなくなったら見るのをやめる。
 * - 新しい来客: 前に見たときより番号（id）の大きい生の記録
 * - 繰り返し: 記録係は、同じ攻撃の繰り返しを今の時間の 1 行にまとめて回数を足すので、今の時間の行の回数が増えたら、その行をもう一度送る
 * - 基本の数字と満杯メーター: 前に送ったものから変わったら送る
 */
import type { DatabaseSync } from "node:sqlite";
import type { BucketUsageState } from "./bucket.ts";
import {
  type GlobeStats,
  type GlobeVisit,
  readGlobeStats,
  toVisit,
  VISIT_COLUMNS,
  type VisitRow,
} from "./globe.ts";
import type { DbUsage } from "./usage.ts";

/** LIVE の口に流す出来事。 */
export type GlobeEvent =
  | {
      type: "visit";
      visit: GlobeVisit;
      /** この出来事で増えた回数（新しい来客なら、その行の回数。繰り返しなら、前に送ってから増えた分） */
      added: number;
      /** 前に送った行の繰り返しが増えた知らせか（false なら、新しい行） */
      repeat: boolean;
    }
  | { type: "stats"; stats: GlobeStats }
  /** 取りこぼした分が多すぎて送りきれないので、初めに読む口から読み直してほしい */
  | { type: "reload" };

/** createGlobeFeed の決まり。 */
export type FeedOptions = {
  openDb: () => DatabaseSync | null;
  now?: () => Date;
  /** 送らない送り元（自分たちの試し） */
  excludeSources?: readonly string[];
  usage?: () => DbUsage | null;
  /** 控えの置き場に置いた量を読む口（数えた結果の小さな JSON を読むだけ）。既定は出さない */
  bucketUsage?: () => BucketUsageState | null;
  /** DB を見る間隔（ミリ秒）。既定は 2 秒 */
  intervalMs?: number;
  /** 一度に見る新しい記録の数の上限。押し寄せのときに、1 回の読み取りが長くならないようにする */
  batchSize?: number;
  /** つないだときに、取りこぼしの分として送る数の上限。超えるなら、送らずに読み直してもらう */
  maxReplay?: number;
};

/** 出来事を受け取る口。 */
export type FeedListener = (event: GlobeEvent) => void;

/** LIVE の出来事を配る口。 */
export type GlobeFeed = {
  /**
   * 出来事を受け取り始める。after を渡すと、その番号より新しい来客を、まずその人にだけ送る（開いてからつなぐまでの分の取りこぼしを防ぐ）。
   * @returns 受け取りをやめる口
   */
  subscribe: (listener: FeedListener, after?: number) => () => void;
  /** いま受け取っている人の数 */
  size: () => number;
  /** DB を一度見て、出来事を配る（ふだんは間隔ごとにひとりでに呼ばれる。テストで直接呼ぶ） */
  poll: () => void;
  /** 見るのをやめ、受け取っている人を全員外す */
  close: () => void;
};

/**
 * LIVE の出来事を配る口を作る。
 * @param options DB を開く口・今の時刻・送らない送り元・使い具合を測る口・見る間隔
 */
export function createGlobeFeed({
  openDb,
  now = () => new Date(),
  excludeSources = [],
  usage = () => null,
  bucketUsage = () => null,
  intervalMs = 2000,
  batchSize = 200,
  maxReplay = 1000,
}: FeedOptions): GlobeFeed {
  const excluded = new Set(excludeSources);
  const listeners = new Set<FeedListener>();
  let timer: ReturnType<typeof setInterval> | null = null;
  /** 前に見たときの、いちばん大きい番号。null なら、まだ一度も見ていない */
  let lastId: number | null = null;
  /** 今の時間に始まった行の、前に見たときの回数（繰り返しが増えたかを比べる） */
  let repeats = new Map<number, number>();
  /** repeats がどの時間の分か（'YYYY-MM-DDTHH'） */
  let repeatsHour = "";
  /** 前に送った基本の数字（変わったときだけ送る） */
  let lastStats = "";

  /** 生の記録を、番号で何行か読む。 */
  function rowsAfter(db: DatabaseSync, after: number, limit: number): VisitRow[] {
    return db
      .prepare(`SELECT ${VISIT_COLUMNS} FROM attacks WHERE id > ? ORDER BY id LIMIT ?`)
      .all(after, limit) as VisitRow[];
  }

  /** 出来事を全員に配る。受け取る口が失敗しても、ほかの人には配る。 */
  function broadcast(event: GlobeEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // 受け取る口は、送れなければ自分で外れる
      }
    }
  }

  function poll(): void {
    const db = openDb();
    if (db === null) return;
    const at = now();
    const hour = at.toISOString().slice(0, 13);
    const events: GlobeEvent[] = [];
    db.exec("BEGIN");
    try {
      if (repeatsHour !== hour) {
        // 時間が変わったら、前の時間の行はもう回数が増えないので、覚えなおす
        repeatsHour = hour;
        repeats = new Map();
      }
      const first = lastId === null;
      if (lastId === null) {
        // 初めて見るときは、今あるものは送らない（開いたときの分は、初めに読む口が渡している）
        lastId = (
          db.prepare("SELECT coalesce(max(id), 0) AS n FROM attacks").get() as { n: number }
        ).n;
      } else {
        const rows = rowsAfter(db, lastId, batchSize);
        for (const row of rows) {
          lastId = row.id;
          if (row.started_at.slice(0, 13) === hour) repeats.set(row.id, row.repeat_count);
          if (excluded.has(row.source_ip)) continue;
          events.push({
            type: "visit",
            visit: toVisit(row),
            added: row.repeat_count,
            repeat: false,
          });
        }
      }
      // 今の時間に始まった行のうち、回数が前に見たときより増えた行を送る
      const current = db
        .prepare(
          "SELECT id, repeat_count FROM attacks WHERE started_at >= ? AND id <= ? AND repeat_count > 1",
        )
        .all(`${hour}:00:00.000Z`, lastId) as { id: number; repeat_count: number }[];
      const grown: { id: number; added: number }[] = [];
      for (const { id, repeat_count: count } of current) {
        const before = repeats.get(id) ?? (first ? count : 1);
        if (count > before) grown.push({ id, added: count - before });
        repeats.set(id, count);
      }
      if (grown.length > 0) {
        const byId = new Map(grown.map((g) => [g.id, g.added]));
        const rows = db
          .prepare(
            `SELECT ${VISIT_COLUMNS} FROM attacks WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
          )
          .all(JSON.stringify(grown.map((g) => g.id))) as VisitRow[];
        for (const row of rows) {
          if (excluded.has(row.source_ip)) continue;
          events.push({
            type: "visit",
            visit: toVisit(row),
            added: byId.get(row.id) ?? 1,
            repeat: true,
          });
        }
      }
      const stats = readGlobeStats(db, at, usage(), bucketUsage());
      const text = JSON.stringify(stats);
      if (text !== lastStats) {
        lastStats = text;
        events.push({ type: "stats", stats });
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      // 表がまだ無いうち（記録係が動き出す前）は、次に見たときにまた試す
      if (error instanceof Error && /no such table/.test(error.message)) return;
      throw error;
    }
    for (const event of events) broadcast(event);
  }

  /** 間隔ごとに見る。読み取りが失敗しても、見るのは止めない（次の回にまた試す）。 */
  function tick(): void {
    try {
      poll();
    } catch (error) {
      console.error("来客の地球儀の LIVE のために DB を読めませんでした", error);
    }
  }

  /**
   * 見るのをやめ、覚えていたことを忘れる。次に誰かがつないだときは、そのときの DB から数え始める
   * （見ていなかったあいだの分を、あとからまとめて「いま来た客」として送らないように）。
   */
  function stop(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
    lastId = null;
    repeats = new Map();
    repeatsHour = "";
    lastStats = "";
  }

  /**
   * つないだ人に、取りこぼしの分（番号が after より大きい行）を送る。
   * 多すぎて maxReplay を超えるなら、送らずに読み直してもらう（ページを開き直すのと同じ）。
   * @returns 送った（読み直してもらうなら、読み直せば入っている）いちばん大きい番号
   */
  function replay(db: DatabaseSync, after: number, listener: FeedListener): number {
    const { n: last } = db.prepare("SELECT coalesce(max(id), 0) AS n FROM attacks").get() as {
      n: number;
    };
    const { n: missed } = db
      .prepare("SELECT count(*) AS n FROM attacks WHERE id > ? AND id <= ?")
      .get(after, last) as { n: number };
    if (missed > maxReplay) {
      listener({ type: "reload" });
      return last;
    }
    let cursor = after;
    while (cursor < last) {
      const rows = rowsAfter(db, cursor, batchSize).filter((row) => row.id <= last);
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = row.id;
        if (!excluded.has(row.source_ip)) {
          listener({ type: "visit", visit: toVisit(row), added: row.repeat_count, repeat: false });
        }
      }
    }
    return last;
  }

  return {
    subscribe(listener, after) {
      // 取りこぼしの分として送った、いちばん大きい番号。みんなに配る分のうち、これ以下の新しい行はこの人には送らない
      // （ほかの人のために DB を見ている口が、まだそこまで見ていないと、同じ行をもう一度配ってしまうため）
      let replayedUpTo = -1;
      const db = after === undefined ? null : openDb();
      if (db !== null && after !== undefined) {
        try {
          replayedUpTo = replay(db, after, listener);
        } catch (error) {
          if (!(error instanceof Error && /no such table/.test(error.message))) throw error;
        }
      }
      if (lastStats !== "") listener({ type: "stats", stats: JSON.parse(lastStats) });
      const filtered: FeedListener = (event) => {
        if (event.type === "visit" && !event.repeat && event.visit.id <= replayedUpTo) return;
        listener(event);
      };
      listeners.add(filtered);
      if (timer === null) {
        tick();
        timer = setInterval(tick, intervalMs);
      }
      return () => {
        listeners.delete(filtered);
        if (listeners.size === 0) stop();
      };
    },
    size: () => listeners.size,
    poll,
    close() {
      listeners.clear();
      stop();
    },
  };
}
