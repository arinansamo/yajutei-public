/**
 * 記録の DB の使い具合を測る。記録係（9 割を超えたら生の記録をためない見張り）・引っ越し・来客名簿の満杯メーターが、
 * 同じ測り方を使う。
 */
import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** 使い具合（DB の上限に対する割合）。 */
export type Usage = {
  /** 使っている大きさ（バイト）。空きページを除いた本体と、-wal の大きさの合計 */
  usedBytes: number;
  /** DB の上限（バイト） */
  maxBytes: number;
  /** usedBytes ÷ maxBytes */
  ratio: number;
};

/**
 * 今の使い具合を測る。SQLite は記録を消してもファイルが縮まない（消した分は空きページとして再利用される）ので、
 * ファイルの大きさではなく、空きページを除いたページの数で数える。記録係の上限（max_page_count）が押さえるのも、このページの数。
 * 書いたばかりの分は WAL の一時ファイル（-wal）にもあり、ディスクもそのぶん使うので、その大きさも足す。
 * PRAGMA で数を読むだけなので、表を数えるより安い。
 * @param db 記録の DB（読むだけの口でもよい）
 * @param maxBytes DB の上限（バイト）
 * @param walBytes -wal の大きさ（バイト）
 */
export function measureUsage(db: DatabaseSync, maxBytes: number, walBytes: number): Usage {
  const pragma = (name: string) =>
    (db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[name] as number;
  const usedBytes =
    (pragma("page_count") - pragma("freelist_count")) * pragma("page_size") + walBytes;
  return { usedBytes, maxBytes, ratio: usedBytes / maxBytes };
}

/**
 * -wal の大きさを測る。
 * @param dbPath DB のファイルの場所
 * @returns -wal の大きさ（バイト）。無ければ 0
 */
export function walBytesOf(dbPath: string): number {
  return statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
}
