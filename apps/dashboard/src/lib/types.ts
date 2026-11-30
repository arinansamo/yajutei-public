/**
 * 来客名簿の箱（apps/viewer）の、来客の地球儀のための読むだけの口が返す形。
 * 形の元は apps/viewer/src/globe.ts と feed.ts（あちらは SQLite を読むので、ここからは型だけを書き写す）。
 */

/** 罠ごとの件数。 */
export type ByTrap = Record<string, number>;

/** 記録の置き場の使い具合。 */
export type Usage = { usedBytes: number; maxBytes: number };

/** 控えの置き場（Object Storage のバケット）の、層ひとつ分の置いた量。 */
export type TierUsage = {
  bytes: number;
  objects: number;
  /** 野獣邸が自分で止める線（バイト） */
  limitBytes: number;
  /** Always Free の枠（バイト） */
  freeBytes: number;
};

/** 控えの置き場に置いた量。形の元は apps/viewer/src/bucket.ts。 */
export type BucketUsage = {
  /** 数えた時刻（UTC の ISO 8601） */
  countedAt: string;
  bucket: string;
  /** Standard の層（毎晩の控え） */
  standard: TierUsage;
  /** Archive の層（古い記録の引っ越し先） */
  archive: TierUsage;
  /** ほかの層。野獣邸は置かないので、ふつうは 0 */
  other: { bytes: number; objects: number };
};

/** 控えの置き場を読んだ結果。まだ数えていない（missing）・読めない（broken）・読めた（counted。stale は 1 日半より前に数えたもの）。 */
export type BucketUsageState =
  | { state: "missing" }
  | { state: "broken" }
  | { state: "counted"; usage: BucketUsage; stale: boolean };

/** 上に出す基本の数字と、満杯メーターと、控えの置き場のメーター。 */
export type Stats = {
  total: number;
  today: number;
  countries: number;
  heldMs: number;
  logins: number;
  /** SSH の時間稼ぎで渡した淫夢語録の、おおよその数 */
  memeLines: number;
  usage: Usage | null;
  bucket: BucketUsageState | null;
};

/** 来客 1 件。攻撃者が送った文字（path・userAgent など）は、必ず文字として出すこと。 */
export type Visit = {
  id: number;
  startedAt: string;
  trap: string;
  source: string;
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  asOrg: string | null;
  method: string | null;
  path: string | null;
  userAgent: string | null;
  heldMs: number;
  label: "攻撃" | "下見" | "その他";
  repeatCount: number;
};

export type CountryCount = {
  country: string;
  count: number;
  sources: number;
  heldMs: number;
  byTrap: ByTrap;
};

export type CityCount = {
  country: string;
  city: string;
  latitude: number;
  longitude: number;
  count: number;
  heldMs: number;
  byTrap: ByTrap;
};

export type LoginRank = { username: string; password: string; count: number };

export type TrapSummary = { trap: string; count: number; heldMs: number };

/** 開いたときに読む分。 */
export type Summary = {
  stats: Stats;
  byTrap: TrapSummary[];
  countries: CountryCount[];
  cities: CityCount[];
  logins: LoginRank[];
  todaysLongest: Visit | null;
  recent: Visit[];
  lastId: number;
};

/** 国や都市の詳しい中身。 */
export type Place = {
  country: string;
  city: string | null;
  count: number;
  heldMs: number;
  byTrap: ByTrap;
  sources: number;
  longestHeldMs: number | null;
  /** 来た回数の多い送り元。国全体は IPv4 はアドレス、IPv6 は /64 ごと（2001:db8:0:1::/64 の形）。都市は IP アドレス */
  topSources: { source: string; count: number }[];
};
