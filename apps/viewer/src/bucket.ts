/**
 * 控えの置き場（Object Storage のバケット）に置いた量。
 *
 * 来客名簿の箱には、クラウドの身分証も外への通信も持たせない。
 * バケットを数えるのはサーバーの上の毎晩の控えと引っ越しの仕組みで、数えた結果を記録の置き場の下の小さな JSON
 * （bucket-usage.json）に書く。ここでは、それを読むだけにする（server/BACKUP.md の「控えの置き場のメーター」）。
 */
import { readFileSync, statSync } from "node:fs";

/** 層ひとつ分の、置いた量。 */
export type TierUsage = {
  /** 置いた大きさの合計（バイト） */
  bytes: number;
  /** 置いた数 */
  objects: number;
  /** 野獣邸が自分で止める線（バイト）。これを超えないよう、控えは古いものを消し、引っ越しは置かずにやめる */
  limitBytes: number;
  /** Always Free の枠（バイト）。超えると料金がかかる側になる */
  freeBytes: number;
};

/** バケットに置いた量。 */
export type BucketUsage = {
  /** 数えた時刻（UTC の ISO 8601） */
  countedAt: string;
  /** バケットの名前 */
  bucket: string;
  /** Standard の層（毎晩の控え） */
  standard: TierUsage;
  /** Archive の層（古い記録の引っ越し先） */
  archive: TierUsage;
  /** ほかの層（InfrequentAccess など）。野獣邸は置かないので、ふつうは 0 */
  other: { bytes: number; objects: number };
};

/**
 * 読んだ結果。
 * - missing: まだ数えていない（ファイルが無い）
 * - broken: ファイルはあるが、読めない・形が違う
 * - counted: 読めた。stale は、数えてから時間がたちすぎている（毎晩の控えが止まっているかもしれない）
 */
export type BucketUsageState =
  | { state: "missing" }
  | { state: "broken" }
  | { state: "counted"; usage: BucketUsage; stale: boolean };

/** 数えてからこれより時間がたっていたら、古いとみなす。毎晩 1 回数えるので、1 日半。 */
export const STALE_MS = 36 * 60 * 60 * 1000;

/** 読むファイルの大きさの上限（バイト）。ふつうは 400 バイトほど。おかしな大きさのものは読まない */
const MAX_FILE_BYTES = 64 * 1024;

/**
 * バケットに置いた量の JSON を読む。
 * @param path JSON の場所
 * @param now 今の時刻（古いかどうかを決める）
 * @returns 読んだ結果。無い・壊れているときも投げずに返す
 */
export function readBucketUsage(path: string, now: Date): BucketUsageState {
  let text: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return { state: "broken" };
    text = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { state: "missing" }
      : { state: "broken" };
  }
  const usage = parseBucketUsage(text);
  if (usage === null) return { state: "broken" };
  return { state: "counted", usage, stale: now.getTime() - Date.parse(usage.countedAt) > STALE_MS };
}

/**
 * JSON の中身を確かめて読む。形が違えば null。
 * @param text JSON の文字
 */
export function parseBucketUsage(text: string): BucketUsage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 1) return null;
  const { countedAt, bucket } = value;
  if (typeof countedAt !== "string" || Number.isNaN(Date.parse(countedAt))) return null;
  if (typeof bucket !== "string" || bucket.length > 256) return null;
  const standard = parseTier(value.standard);
  const archive = parseTier(value.archive);
  const other = isRecord(value.other) ? value.other : null;
  if (standard === null || archive === null || other === null) return null;
  if (!isCount(other.bytes) || !isCount(other.objects)) return null;
  return {
    countedAt,
    bucket,
    standard,
    archive,
    other: { bytes: other.bytes, objects: other.objects },
  };
}

/**
 * 層ひとつ分を確かめて読む。形が違えば null。止める線と無料の枠は 0 より大きくなければならない（割り算の分母にする）。
 * @param value JSON の中の層の値
 */
function parseTier(value: unknown): TierUsage | null {
  if (!isRecord(value)) return null;
  const { bytes, objects, limitBytes, freeBytes } = value;
  if (!isCount(bytes) || !isCount(objects) || !isCount(limitBytes) || !isCount(freeBytes)) {
    return null;
  }
  if (limitBytes === 0 || freeBytes === 0) return null;
  return { bytes, objects, limitBytes, freeBytes };
}

/**
 * 0 以上の整数かどうか。
 * @param value 値
 */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * ふつうのオブジェクト（配列や null でない）かどうか。
 * @param value 値
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 割合を百分率にする。実際より大きくは出さないよう、切り捨てる。
 * 1% 以上は小数 1 桁、それより小さいものは、0 に丸めてしまわないよう、0 でない桁を 2 つまで出す。
 * @param part 分子（バイト）
 * @param whole 分母（バイト）。0 より大きいこと
 * @returns 「12.3%」「0.00055%」「0%」のような書き方
 */
export function formatFinePercent(part: number, whole: number): string {
  // 小数の計算のずれ（9 / 1000 * 100 が 0.8999… になる）で一桁下に切り捨てないよう、先に 12 桁に丸める
  const percent = Number(((Math.max(0, part) / whole) * 100).toPrecision(12));
  if (percent === 0) return "0%";
  if (percent >= 1) return `${(Math.floor(percent * 10) / 10).toFixed(1)}%`;
  // 小数点の後ろで、初めて 0 でない桁が出る位置から、2 桁まで出す
  const digits = Math.min(20, 1 - Math.floor(Math.log10(percent)));
  const scale = 10 ** digits;
  return `${(Math.floor(percent * scale) / scale).toFixed(digits)}%`;
}
