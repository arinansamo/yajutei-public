/**
 * 来客名簿の箱（apps/viewer）の、来客の地球儀のための読むだけの口が返す形。
 * 形の元は apps/viewer/src/globe.ts と feed.ts（あちらは SQLite を読むので、ここからは型だけを書き写す）。
 */

/** 罠ごとの件数。 */
export type ByTrap = Record<string, number>;

/** 記録の置き場の使い具合。 */
export type Usage = { usedBytes: number; maxBytes: number };

/** 上に出す基本の数字と、満杯メーター。 */
export type Stats = {
  total: number;
  today: number;
  countries: number;
  heldMs: number;
  logins: number;
  usage: Usage | null;
};

/** 来客 1 件。送り元は伏せてある。攻撃者が送った文字（path・userAgent など）は、必ず文字として出すこと。 */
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
  topSources: { source: string; count: number }[];
};
