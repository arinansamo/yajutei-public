import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AttackRecord } from "@yajutei/shared";
import { sourceKey } from "./source-key.ts";

/** 記録をためた結果。stored は中身ごとためた、counted は 1 日の上限を超えたので件数だけ数えた。 */
export type InsertResult = "stored" | "counted";

/** 記録をためる口。 */
export type Store = {
  /** 記録を1件ためる。同じ送り元が 1 日の上限を超えていたら、中身は捨てて件数だけ数える。 */
  insert: (record: AttackRecord) => InsertResult;
  /** たまっている記録の件数の目安（表を数えずに、最後の番号で答える）。 */
  count: () => number;
  /** ある送り元のある日（UTC の YYYY-MM-DD）の件数。中身ごとためた数と、数だけ数えた数。来ていなければ両方 0 */
  sourceDay: (sourceIp: string, day: string) => { stored: number; counted: number };
  /** ファイルを閉じる。 */
  close: () => void;
};

/** openStore の決まり。 */
export type StoreOptions = {
  /**
   * 本体のファイルの大きさの上限（バイト）。超えると書き込みが失敗し、記録係は落ちずにエラーを返す。
   * WAL の一時ファイル（-wal）はこの上限の外なので、チェックポイントのたびに WAL_SIZE_LIMIT まで切り詰める。
   * 読み手（ダッシュボードなど）が長く読み続けるとチェックポイントが進まないので、読み取りは短く済ませること
   */
  maxBytes?: number;
  /** 同じ送り元の記録を、1 日（UTC）に中身ごとためる件数の上限。超えた分は件数だけ数える */
  perSourceDailyLimit?: number;
};

/** WAL の一時ファイル（-wal）を、チェックポイントのあとに切り詰める大きさ。 */
const WAL_SIZE_LIMIT = 64 * 1024 * 1024;

/**
 * SQLite のファイルを開き、なければ表を作る。
 * 罠の種類によらない項目は列に、罠ごとの項目は detail に JSON でまとめて入れる。
 * 時刻はミリ秒まで書いた UTC の ISO 8601 で入れるので、文字列の並びがそのまま時刻の並びになる。
 *
 * 1 つの送り元が大量に叩いて DB を埋め、ほかの攻撃が記録に残らなくなるのを防ぐため、
 * 送り元（sourceKey。IPv6 は /64）と日ごとに件数を数え、上限までだけ中身をためる。
 * 件数は source_days の表に残るので、上限を超えた分も「誰が何回来たか」は分かる。
 * @param file SQLite のファイルの場所。":memory:" ならメモリの上だけに置く
 * @param options 大きさの上限と、送り元ごとの 1 日の上限
 * @returns 記録をためる口
 */
export function openStore(
  file: string,
  { maxBytes = 1024 ** 3, perSourceDailyLimit = 10_000 }: StoreOptions = {},
): Store {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const { page_size: pageSize } = db.prepare("PRAGMA page_size").get() as { page_size: number };
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA wal_autocheckpoint = 1000;
    PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT};
    PRAGMA max_page_count = ${Math.max(1, Math.floor(maxBytes / pageSize))};
    CREATE TABLE IF NOT EXISTS attacks (
      id INTEGER PRIMARY KEY,
      trap TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      source_ip TEXT NOT NULL,
      source_port INTEGER NOT NULL,
      detail TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attacks_started_at ON attacks (started_at);
    CREATE INDEX IF NOT EXISTS attacks_trap_started_at ON attacks (trap, started_at);
    -- 送り元と日（UTC）ごとの件数。stored は中身ごとためた数、counted は上限を超えて数だけ数えた数
    CREATE TABLE IF NOT EXISTS source_days (
      source_key TEXT NOT NULL,
      day TEXT NOT NULL,
      stored INTEGER NOT NULL,
      counted INTEGER NOT NULL,
      last_at TEXT NOT NULL,
      PRIMARY KEY (source_key, day)
    ) STRICT, WITHOUT ROWID;
  `);

  const insertAttack = db.prepare(`
    INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const getDay = db.prepare(
    "SELECT stored, counted FROM source_days WHERE source_key = ? AND day = ?",
  );
  const addToDay = db.prepare(`
    INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (source_key, day) DO UPDATE SET
      stored = stored + excluded.stored,
      counted = counted + excluded.counted,
      last_at = max(last_at, excluded.last_at)
  `);
  // 記録は消さないので、最後の番号がそのまま件数になる。count(*) と違って表を端から数えない
  const count = db.prepare("SELECT coalesce(max(id), 0) AS n FROM attacks");

  return {
    insert(record) {
      const { trap, startedAt, endedAt, sourceIp, sourcePort, ...detail } = record;
      const key = sourceKey(sourceIp);
      // 日は記録の始まりの時刻（UTC の ISO 8601）の日付
      const day = startedAt.slice(0, 10);
      // 件数を確かめてから書くまでを、ひとまとまりにする（途中で失敗したら、どちらも書かない）
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = getDay.get(key, day) as { stored: number } | undefined;
        const result: InsertResult =
          (row?.stored ?? 0) < perSourceDailyLimit ? "stored" : "counted";
        if (result === "stored") {
          insertAttack.run(trap, startedAt, endedAt, sourceIp, sourcePort, JSON.stringify(detail));
          addToDay.run(key, day, 1, 0, endedAt);
        } else {
          addToDay.run(key, day, 0, 1, endedAt);
        }
        db.exec("COMMIT");
        return result;
      } catch (error) {
        // ディスクがいっぱいのときなどは、SQLite が自分でまとまりを取り消している。
        // そのときに取り消しを重ねると別のエラーになり、元のエラーが隠れてしまうので、残っているときだけ取り消す
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    sourceDay(sourceIp, day) {
      const row = getDay.get(sourceKey(sourceIp), day) as
        | { stored: number; counted: number }
        | undefined;
      return { stored: row?.stored ?? 0, counted: row?.counted ?? 0 };
    },
    count() {
      const row = count.get() as { n: number };
      return row.n;
    },
    close() {
      db.close();
    },
  };
}
