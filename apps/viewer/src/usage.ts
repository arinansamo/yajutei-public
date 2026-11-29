/**
 * 記録の DB の使い具合（満杯メーター）。DB のファイルの大きさと、記録係に決めた上限（DB_MAX_BYTES）から出す。
 *
 * 記録係は上限に達すると、それ以上は記録をためられない（落ちずに断る）。
 * 満杯が近づいたことにページですぐ気づけるよう、7 割を超えたら目立たせ、9 割を超えたら赤くする。
 */
import { statSync } from "node:fs";

/** DB の使い具合。 */
export type DbUsage = {
  /** 使っている大きさ（バイト）。本体のファイルと、WAL の一時ファイル（-wal）の合計 */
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
 * DB のファイルの大きさを測る。
 * 記録係の上限が押さえるのは本体のファイルだけだが、書いたばかりの分は WAL の一時ファイル（-wal）にあり、
 * ディスクもそのぶん使うので、合わせて数える。
 * @param dbPath 記録係の SQLite のファイルの場所
 * @param maxBytes 上限（バイト）
 * @returns 使い具合。本体のファイルがまだ無ければ null
 */
export function readDbUsage(dbPath: string, maxBytes: number): DbUsage | null {
  const main = statSync(dbPath, { throwIfNoEntry: false });
  if (main === undefined) return null;
  const wal = statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
  return { usedBytes: main.size + (wal?.size ?? 0), maxBytes };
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
