/**
 * 攻撃元の IP アドレスから、国・都市・緯度経度・回線（AS）を割り出す。
 *
 * 住所録は MaxMind の GeoLite2（City と ASN）。ネットには問い合わせず、手元のファイルを読む。
 * ファイルは別の箱（geoipupdate）が定期的に取り直すので、ときどき更新の時刻を見て読み直す。
 * ファイルが無い・読めないときは、割り出せなかったこと（すべて null）にする。記録そのものは止めない。
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { type AsnResponse, type CityResponse, Reader } from "maxmind";

/** 割り出した場所。割り出せなかった項目は null。 */
export type Geo = {
  /** 国（ISO 3166-1 の 2 文字。日本なら JP） */
  country: string | null;
  /** 都市の名前（日本語の名前があれば日本語） */
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  /** 回線の番号（AS 番号） */
  asn: number | null;
  /** 回線の持ち主（Google LLC など） */
  asOrg: string | null;
};

/** 何も割り出せなかったときの場所。 */
export const NO_GEO: Geo = {
  country: null,
  city: null,
  latitude: null,
  longitude: null,
  asn: null,
  asOrg: null,
};

/** 住所録のファイルの名前（geoipupdate が置く名前）。 */
export const CITY_FILE = "GeoLite2-City.mmdb";
export const ASN_FILE = "GeoLite2-ASN.mmdb";

/** 住所録を引く口。 */
type Lookup<T> = { get: (ip: string) => T | null };

/** createGeoLookup の決まり。 */
export type GeoOptions = {
  /** 住所録のファイルを置いたフォルダ */
  dir: string;
  /** ファイルの更新の時刻を見に行く間隔（ミリ秒）。既定は 10 分 */
  checkEveryMs?: number;
  /** ファイルの更新の時刻（ミリ秒）。ファイルが無ければ null。テストで差し替える */
  mtimeOf?: (file: string) => Promise<number | null>;
  /** 住所録のファイルを開く。テストで差し替える */
  openFile?: (file: string) => Promise<Lookup<unknown>>;
  /** 住所録を読み込めたとき */
  onLoad?: (file: string) => void;
  /** 住所録を読めなかったとき。前に読めていた分は使い続ける */
  onError?: (file: string, error: unknown) => void;
};

/** 場所を割り出す口。 */
export type GeoLookup = {
  /** IP アドレスの場所を割り出す。住所録が無いか、載っていなければ null の項目になる */
  lookup: (ip: string) => Geo;
  /** 住所録のファイルが変わっていたら読み直す */
  refresh: () => Promise<void>;
  /** 定期的に見に行くのをやめる */
  close: () => void;
};

/**
 * ファイルの更新の時刻を読む。
 * @param file ファイルの場所
 * @returns 更新の時刻（ミリ秒）。ファイルが無ければ null
 */
async function defaultMtimeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * 住所録のファイルを丸ごと読み込む（City で数十 MB）。
 * @param file ファイルの場所
 */
async function defaultOpenFile(file: string): Promise<Lookup<unknown>> {
  return new Reader(await readFile(file));
}

/**
 * 場所を割り出す口を作る。最初の読み込みは refresh() を待つこと。
 * @param options 住所録のフォルダなど
 * @returns 場所を割り出す口
 */
export function createGeoLookup({
  dir,
  checkEveryMs = 10 * 60 * 1000,
  mtimeOf = defaultMtimeOf,
  openFile = defaultOpenFile,
  onLoad = () => {},
  onError = () => {},
}: GeoOptions): GeoLookup {
  /** 読み込んだ住所録と、そのときのファイルの更新の時刻。 */
  const loaded = new Map<string, { mtime: number; db: Lookup<unknown> }>();
  const files = [CITY_FILE, ASN_FILE];

  async function refresh(): Promise<void> {
    for (const name of files) {
      const file = path.join(dir, name);
      const mtime = await mtimeOf(file);
      // ファイルが消えたときは、前に読めていた分を使い続ける
      if (mtime === null || loaded.get(name)?.mtime === mtime) continue;
      try {
        loaded.set(name, { mtime, db: await openFile(file) });
        onLoad(file);
      } catch (error) {
        onError(file, error);
      }
    }
  }

  /**
   * 住所録を引く。IP アドレスの書き方が読めないなどで失敗したら、載っていないことにする。
   * @param name 住所録のファイルの名前
   * @param ip IP アドレス
   */
  function get<T>(name: string, ip: string): T | null {
    try {
      return (loaded.get(name)?.db.get(ip) ?? null) as T | null;
    } catch {
      return null;
    }
  }

  const timer = setInterval(() => void refresh(), checkEveryMs);
  timer.unref();

  return {
    lookup(ip) {
      const city = get<CityResponse>(CITY_FILE, ip);
      const asn = get<AsnResponse>(ASN_FILE, ip);
      const cityNames = city?.city?.names;
      return {
        // 国が分からないときは、IP を割り当てられた国で代える
        country: city?.country?.iso_code ?? city?.registered_country?.iso_code ?? null,
        city: cityNames?.ja ?? cityNames?.en ?? null,
        latitude: city?.location?.latitude ?? null,
        longitude: city?.location?.longitude ?? null,
        asn: asn?.autonomous_system_number ?? null,
        asOrg: asn?.autonomous_system_organization ?? null,
      };
    },
    refresh,
    close() {
      clearInterval(timer);
    },
  };
}
