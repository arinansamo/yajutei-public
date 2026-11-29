import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AttackRecord } from "@yajutei/shared";

/** 記録をためる口。 */
export type Store = {
  /** 記録を1件ためる。 */
  insert: (record: AttackRecord) => void;
  /** たまっている記録の件数の目安（表を数えずに、最後の番号で答える）。 */
  count: () => number;
  /** ファイルを閉じる。 */
  close: () => void;
};

/** WAL の一時ファイル（-wal）を、チェックポイントのあとに切り詰める大きさ。 */
const WAL_SIZE_LIMIT = 64 * 1024 * 1024;

/**
 * SQLite のファイルを開き、なければ表を作る。
 * 罠の種類によらない項目は列に、罠ごとの項目は detail に JSON でまとめて入れる。
 * 時刻はミリ秒まで書いた UTC の ISO 8601 で入れるので、文字列の並びがそのまま時刻の並びになる。
 * @param file SQLite のファイルの場所。":memory:" ならメモリの上だけに置く
 * @param maxBytes 本体のファイルの大きさの上限。超えると書き込みが失敗し、記録係は落ちずにエラーを返す。
 *   WAL の一時ファイル（-wal）はこの上限の外なので、チェックポイントのたびに WAL_SIZE_LIMIT まで切り詰める。
 *   読み手（ダッシュボードなど）が長く読み続けるとチェックポイントが進まないので、読み取りは短く済ませること
 * @returns 記録をためる口
 */
export function openStore(file: string, maxBytes = 1024 ** 3): Store {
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
  `);

  const insert = db.prepare(`
    INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  // 記録は消さないので、最後の番号がそのまま件数になる。count(*) と違って表を端から数えない
  const count = db.prepare("SELECT coalesce(max(id), 0) AS n FROM attacks");

  return {
    insert(record) {
      const { trap, startedAt, endedAt, sourceIp, sourcePort, ...detail } = record;
      insert.run(trap, startedAt, endedAt, sourceIp, sourcePort, JSON.stringify(detail));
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
