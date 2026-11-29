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
};

/** 見ている場所と高さ（地球の半径を 1 とした高さ）。 */
export type View = { lat: number; lng: number; altitude: number };
