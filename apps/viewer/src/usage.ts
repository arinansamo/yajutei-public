/**
 * 記録の DB の使い具合（満杯メーター）。DB の中で使っているページと、記録係に決めた上限（DB_MAX_BYTES）から出す。
 *
 * 記録係は上限に達すると、それ以上は記録をためられない（落ちずに断る）。
 * 来客の地球儀は、満杯が近づいたことにすぐ気づけるよう、7 割を超えたら目立たせ、9 割を超えたら赤くする（apps/dashboard の StatCards）。
 */
import type { DatabaseSync } from "node:sqlite";
import { measureUsage, walBytesOf } from "@yajutei/shared";

/** DB の使い具合。 */
export type DbUsage = {
  /** 使っている大きさ（バイト）。DB の中で使っているページと、WAL の一時ファイル（-wal）の合計 */
  usedBytes: number;
  /** 上限（バイト） */
  maxBytes: number;
};

/**
 * DB の使い具合を測る。
 *
 * SQLite は記録を消してもファイルが縮まず、消した分のページは空き（freelist）として、次に書くときに使い回す。
 * ファイルの大きさで数えると、古い記録を消しても下がらないので、全部のページの数から空きのページの数を引いて数える。
 * 記録係の上限（max_page_count）が押さえるのも、このページの数。
 * 書いたばかりの分は WAL の一時ファイル（-wal）にもあり、ディスクもそのぶん使うので、その大きさも足す。
 * WAL のときは、page_count が WAL に書いたばかりのページも数えるので、-wal の大きさと二重に数えることがある。
 * ずれは多めに出る向きで、-wal は記録係が 64 MiB までに切り詰めるので、上限に近い日でも高々その分にとどまる。
 * @param db 記録係の SQLite（読むだけの口でよい）
 * @param dbPath 記録係の SQLite のファイルの場所（-wal の大きさを測るため）
 * @param maxBytes 上限（バイト）
 * @returns 使い具合
 */
export function readDbUsage(db: DatabaseSync, dbPath: string, maxBytes: number): DbUsage {
  // 記録係の見張りや引っ越しと同じ測り方を使う
  const { usedBytes } = measureUsage(db, maxBytes, walBytesOf(dbPath));
  return { usedBytes, maxBytes };
}
