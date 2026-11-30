/**
 * 地球儀に置くものの形。
 */

/** 野獣邸（東京）の場所。弧はここへ飛ぶ。 */
export const HOME = { lat: 35.6895, lng: 139.6917 };

/** 地球儀に飛ばす弧 1 本。 */
export type Arc = {
  /** 弧の通し番号（同じ来客の繰り返しでも、飛ばすたびに別の番号） */
  key: number;
  startLat: number;
  startLng: number;
  trap: string;
  /** 飛ばし始めた時刻（ミリ秒）。しばらくしたら消す */
  bornAt: number;
  /** 弧の高さの倍率（距離に対して）。同じ都市からの弧を少しずつずらして、束に見せる */
  lift: number;
};

/** 見ている場所と高さ（地球の半径を 1 とした高さ）。 */
export type View = { lat: number; lng: number; altitude: number };

/** 野獣邸のそばとみなす範囲（緯度・経度それぞれ、この度数より近い）。ここから飛ばす弧は短すぎて見えない。 */
const NEAR_HOME_DEGREES = 1.5;

/**
 * 野獣邸（東京）のそばか。そばから野獣邸へ飛ばす弧は長さがほぼ 0 で見えないので、弧の代わりに波紋で見せる。
 * @param lat 緯度
 * @param lng 経度
 */
export function isNearHome(lat: number, lng: number): boolean {
  return (
    Math.abs(lat - HOME.lat) < NEAR_HOME_DEGREES && Math.abs(lng - HOME.lng) < NEAR_HOME_DEGREES
  );
}

/**
 * 重みに比例した確からしさで、1 つ選ぶ。重みの合計が 0 なら選ばない。
 * @param items 選ぶもの
 * @param weight 1 つの重み（0 以上）
 * @param random 0 以上 1 未満の乱数
 */
export function pickWeighted<T>(
  items: readonly T[],
  weight: (item: T) => number,
  random: () => number = Math.random,
): T | undefined {
  const total = items.reduce((sum, item) => sum + Math.max(0, weight(item)), 0);
  if (total <= 0) return undefined;
  let left = random() * total;
  let last: T | undefined;
  for (const item of items) {
    const share = Math.max(0, weight(item));
    if (share === 0) continue;
    last = item;
    left -= share;
    if (left < 0) return item;
  }
  // 小数の丸めで最後まで残ったときは、重みのある最後の 1 つにする（重み 0 のものは選ばない）
  return last;
}

/** 都市ごとの弧の頻度（1 秒あたりの本数）の下限と上限。いちばん少ない都市でも 20 秒に 1 本、いちばん多い都市では 1 秒に 2 本。 */
export const ARC_RATE = { min: 1 / 20, max: 2 } as const;

/**
 * 都市ごとに、弧を出す頻度（1 秒あたりの本数）を決める。
 * 来客の数の平方根で ARC_RATE の下限から上限のあいだにならす（そのままだと、いちばん多い都市だけで埋まる）。
 * 都市が多く、頻度の合計が capacity を超えるときは、割合を保ったまま全体を縮める。
 * 縮めないと、同時に飛ぶ弧が上限を超えて古いものから押し出され、少ない都市の弧が見える前に消える。
 * @param counts 都市ごとの来客の数
 * @param capacity 全部の都市を合わせた頻度の上限（1 秒あたりの本数）
 * @returns counts と同じ並びの頻度
 */
export function arcRates(counts: readonly number[], capacity: number): number[] {
  const max = counts.reduce((most, count) => Math.max(most, count), 1);
  const rates = counts.map(
    (count) => ARC_RATE.min + (ARC_RATE.max - ARC_RATE.min) * Math.sqrt(Math.max(0, count) / max),
  );
  const total = rates.reduce((sum, rate) => sum + rate, 0);
  if (total <= capacity) return rates;
  const scale = capacity / total;
  return rates.map((rate) => rate * scale);
}
