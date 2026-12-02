/**
 * 部品の間で受け渡す値と型。罠・記録係・ダッシュボードが同じ定義を使う。
 */
import { z } from "zod";

export {
  ATTACK_ADDED_COLUMNS,
  ATTACK_ADDED_INDEXES_SQL,
  DAILY_TOTALS_ADDED_COLUMNS,
  DB_SCHEMA_SQL,
  DEFAULT_DB_MAX_BYTES,
  type LimitedRollupTable,
  ROLLUP_ROW_LIMITS,
  ROLLUP_TABLES,
  type RollupTable,
} from "./db-schema.ts";
export { measureUsage, type Usage, walBytesOf } from "./db-usage.ts";
export { isTypedPassword, isTypedUsername } from "./login-text.ts";
export {
  type BackfillResult,
  backfillRollups,
  createRollupWriter,
  type RollupEntry,
  type RollupOptions,
  type RollupWriter,
} from "./rollup.ts";
export { networkKey, sourceKey } from "./source-key.ts";

/** 罠の種類の一覧。 */
export const TRAP_KINDS = ["wordpress", "ssh-tarpit", "telnet"] as const;

/** SSH の時間稼ぎが、名乗りの前の行を 1 行送るごとの待ち時間（ミリ秒）。 */
export const PRE_BANNER_INTERVAL_MS = 10_000;

/** 罠の種類。攻撃がどの罠に来たかを表す。 */
export type TrapKind = (typeof TRAP_KINDS)[number];

/**
 * 攻撃者が送ってくる文字列の長さの上限。罠は送る前にこの長さで切り詰める。
 * 中身は攻撃者が好きに決められるので、記録1件が大きくなりすぎないように上限を置く。
 * 記録全体の大きさの上限は、記録係が SQLite のファイルの大きさで別に押さえる。
 */
export const LIMITS = {
  short: 256,
  path: 2048,
  userAgent: 1024,
} as const;

/** 時刻。受け取った書き方によらず、ミリ秒まで書いた UTC の ISO 8601 にそろえる（文字列の並びと時刻の並びを一致させる）。 */
const timestamp = z.iso.datetime().transform((value) => new Date(value).toISOString());

/**
 * IP アドレス。同じ相手が別々に数えられないよう、書き方をそろえる。
 * IPv6 は省略の仕方まで正規の短い形（小文字）にし、IPv4 を IPv6 の形で書いたもの
 * （::ffff:192.0.2.1 や ::ffff:c000:201）は IPv4 に戻す。
 */
export const IpAddressSchema = z.union([z.ipv4(), z.ipv6()]).transform((value) => {
  if (!value.includes(":")) return value;
  // URL の決まりは、IPv6 を正規の短い形で書き出す（::ffff:192.0.2.1 は ::ffff:c000:201 になる）
  const canonical = new URL(`http://[${value}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (mapped === null) return canonical;
  const high = Number.parseInt(mapped[1] as string, 16);
  const low = Number.parseInt(mapped[2] as string, 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
});

/**
 * 除ける送り元の指定（カンマ区切りの IP アドレス）を読み、記録と同じ書き方にそろえる。
 * 記録係（集計に入れない送り元）と来客名簿（一覧に出さない送り元）が、同じ読み方をする。
 * 書き間違いがあると自分たちの試しの分が数えられてしまうので、読めないものがあれば止める。
 * @param value 環境変数（EXCLUDE_SOURCES や VIEWER_EXCLUDE_SOURCES）の中身。無ければ undefined
 * @returns そろえた IP アドレスの一覧
 * @throws IP アドレスとして読めないものがあったとき
 */
export function parseExcludeSources(value: string | undefined): string[] {
  if (value === undefined) return [];
  const result: string[] = [];
  for (const item of value.split(",")) {
    const trimmed = item.trim();
    if (trimmed === "") continue;
    const parsed = IpAddressSchema.safeParse(trimmed);
    if (!parsed.success)
      throw new Error(`除ける送り元に、IP アドレスでないものがあります: ${trimmed}`);
    result.push(parsed.data);
  }
  return [...new Set(result)];
}

/** 罠の種類によらず、どの記録にもある項目。 */
const base = {
  /** 攻撃を受け始めた時刻（ISO 8601、UTC） */
  startedAt: timestamp,
  /** 相手が離れた時刻（ISO 8601、UTC）。startedAt との差が、相手から奪った時間になる */
  endedAt: timestamp,
  /** 攻撃元の IP アドレス */
  sourceIp: IpAddressSchema,
  /** 攻撃元のポート */
  sourcePort: z.int().min(0).max(65535),
};

/** 試されたユーザー名とパスワード。 */
const credentials = z.strictObject({
  username: z.string().max(LIMITS.short),
  password: z.string().max(LIMITS.short),
});

/** 偽 WordPress への HTTP リクエスト1件。 */
export const WordpressAttackSchema = z.strictObject({
  trap: z.literal("wordpress"),
  ...base,
  method: z.string().max(16),
  path: z.string().max(LIMITS.path),
  userAgent: z.string().max(LIMITS.userAgent).nullable(),
  /** 返したステータスコード */
  status: z.int().min(100).max(599),
  /** 持ち帰らせた偽の個人情報の件数 */
  fakeRecords: z.int().min(0),
  /** ログイン画面で試された組み合わせ。ログインの試行でなければ null */
  login: credentials.nullable(),
});

/** SSH の時間稼ぎにつかまった接続1件。 */
export const SshTarpitAttackSchema = z.strictObject({
  trap: z.literal("ssh-tarpit"),
  ...base,
});

/** Telnet の時間稼ぎにつかまった接続1件。 */
export const TelnetAttackSchema = z.strictObject({
  trap: z.literal("telnet"),
  ...base,
  /** login: と Password: に入れられた組み合わせ。パスワードまで入れずに離れたら null */
  login: credentials.nullable(),
});

/** 攻撃1件ぶんの記録。罠が作り、記録係が受け取ってためる。 */
export const AttackRecordSchema = z
  .discriminatedUnion("trap", [WordpressAttackSchema, SshTarpitAttackSchema, TelnetAttackSchema])
  .refine((record) => record.startedAt <= record.endedAt, {
    message: "endedAt が startedAt より前です",
    path: ["endedAt"],
    // ほかの項目に誤りがあるときは、この比べ方は意味をなさないので走らせない
    when: (payload) => payload.issues.length === 0,
  });

export type WordpressAttack = z.infer<typeof WordpressAttackSchema>;
export type SshTarpitAttack = z.infer<typeof SshTarpitAttackSchema>;
export type TelnetAttack = z.infer<typeof TelnetAttackSchema>;
export type AttackRecord = z.infer<typeof AttackRecordSchema>;

/** 2つの型が同じかどうか。 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** TRAP_KINDS と記録の罠の種類がずれたら、ここで型エラーになる。 */
const trapKindsMatch: Same<AttackRecord["trap"], TrapKind> = true;
void trapKindsMatch;
