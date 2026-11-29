/**
 * 記録の DB の使い具合（満杯メーター）。DB の中で使っているページと、記録係に決めた上限（DB_MAX_BYTES）から出す。
 *
 * 記録係は上限に達すると、それ以上は記録をためられない（落ちずに断る）。
 * 満杯が近づいたことにページですぐ気づけるよう、7 割を超えたら目立たせ、9 割を超えたら赤くする。
 */
import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** DB の使い具合。 */
export type DbUsage = {
  /** 使っている大きさ（バイト）。DB の中で使っているページと、WAL の一時ファイル（-wal）の合計 */
  usedBytes: number;
  /** 上限（バイト） */
  maxBytes: number;
};

/** 使い具合の段階。ok はふつう、warn は 7 割以上、full は 9 割以上。 */
export type UsageLevel = "ok" | "warn" | "full";

/** 目立たせ始める割合。 */
export const WARN_RATIO = 0.7;
/** 赤くする割合。 */
export const FULL_RATIO = 0.9;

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
  const pragma = (name: string) =>
    Number((db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[name]);
  const usedPages = pragma("page_count") - pragma("freelist_count");
  const wal = statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
  return { usedBytes: usedPages * pragma("page_size") + (wal?.size ?? 0), maxBytes };
}

/**
 * 使い具合の段階を決める。
 * @param usage 使い具合
 */
export function usageLevel({ usedBytes, maxBytes }: DbUsage): UsageLevel {
  const ratio = usedBytes / maxBytes;
  if (ratio >= FULL_RATIO) return "full";
  if (ratio >= WARN_RATIO) return "warn";
  return "ok";
}

/**
 * 使っている割合を、小数 1 桁の百分率にする。7 割に届く前に「70.0%」と出ないよう、切り上げずに切り捨てる。
 * @param usage 使い具合
 * @returns 「12.3%」のような書き方
 */
export function formatPercent({ usedBytes, maxBytes }: DbUsage): string {
  return `${(Math.floor((usedBytes / maxBytes) * 1000) / 10).toFixed(1)}%`;
}

/** 大きさの単位。1024 倍ごとに上がる。 */
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/**
 * 大きさ（バイト）を、読みやすい単位にする（1024 倍ごと）。
 * 10 より小さければ小数 1 桁まで、それ以上は整数にする。どちらも切り捨てるので、実際より大きくは出さない。
 * @param bytes 大きさ（バイト）
 * @returns 「32 KiB」「1.5 GiB」「10 GiB」のような書き方
 */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = unit === 0 || value >= 10 ? Math.floor(value) : Math.floor(value * 10) / 10;
  return `${shown} ${UNITS[unit]}`;
}
