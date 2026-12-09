/**
 * 数字・時刻・長さ・国の名前などの書き方。
 */

/** 日本時間と UTC の差（ミリ秒）。日本には夏時間が無いので、いつも 9 時間。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 国の 2 文字を、日本語の国の名前にする。 */
const REGION_NAMES = new Intl.DisplayNames(["ja"], { type: "region" });

/** 罠の見せ名と、地球儀の弧の色。偽 WordPress は青、SSH の時間稼ぎはピンク、Telnet の時間稼ぎは橙。 */
export const TRAPS: Readonly<Record<string, { name: string; color: string }>> = {
  wordpress: { name: "偽 WordPress", color: "#4aa8ff" },
  "ssh-tarpit": { name: "SSH の時間稼ぎ", color: "#ff5fae" },
  telnet: { name: "Telnet の時間稼ぎ", color: "#ffa646" },
};

/**
 * ブラウザーで開ける罠の、開く先。地球儀と同じサーバーの 80 番で待っている偽 WordPress だけが当たる。
 * SSH・Telnet の時間稼ぎはブラウザーで開くものではないので、null を返す。
 * @param trap 記録の罠の名前
 * @param hostname 地球儀を開いている住所の名前（location.hostname）
 */
export function trapLink(trap: string, hostname: string): string | null {
  if (trap !== "wordpress" || hostname === "") return null;
  return `http://${hostname}/`;
}

/** 知らない罠の色。 */
const OTHER_TRAP_COLOR = "#c8f5e0";

/**
 * 罠の見せ名。知らない罠は、記録の名前のまま出す。
 * @param trap 記録の罠の名前
 */
export function trapName(trap: string): string {
  return TRAPS[trap]?.name ?? trap;
}

/**
 * 罠の色。
 * @param trap 記録の罠の名前
 */
export function trapColor(trap: string): string {
  return TRAPS[trap]?.color ?? OTHER_TRAP_COLOR;
}

/**
 * 国の 2 文字を、日本語の国の名前にする（JP → 日本）。読めない書き方なら、そのまま返す。
 * @param code 国の 2 文字
 */
export function countryName(code: string): string {
  try {
    return REGION_NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * 件数を 3 桁ごとに区切る。
 * @param count 件数
 */
export function formatCount(count: number): string {
  return count.toLocaleString("ja-JP");
}

/**
 * 時刻（UTC の ISO 8601）を、日本時間の「HH:MM:SS」か「MM-DD HH:MM」にする。
 * @param iso 時刻
 * @param withDate 日付も出すか
 */
export function formatJst(iso: string, withDate = false): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const text = new Date(ms + JST_OFFSET_MS).toISOString();
  return withDate ? `${text.slice(5, 10)} ${text.slice(11, 16)}` : text.slice(11, 19);
}

/**
 * 奪った時間の合計を「H時間M分S秒」にする（秒より下は切り捨て）。
 * @param ms 長さ（ミリ秒）
 */
export function formatHeldTotal(ms: number): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours.toLocaleString("ja-JP")}時間${minutes}分${totalSeconds % 60}秒`;
}

/**
 * 来客 1 件の捕まえていた長さを、短く読みやすい形にする。
 * @param ms 長さ（ミリ秒）
 */
export function formatHeld(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 1000) return `${value}ミリ秒`;
  if (value < 60_000) return `${(Math.floor(value / 100) / 10).toFixed(1)}秒`;
  const totalSeconds = Math.floor(value / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? `${hours}時間${minutes}分${seconds}秒` : `${minutes}分${seconds}秒`;
}

/** 大きさの単位。1024 倍ごとに上がる。 */
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/**
 * 大きさ（バイト）を読みやすい単位にする（1024 倍ごと。実際より大きく見えないよう切り捨てる）。
 * @param bytes 大きさ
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

/**
 * 使い具合の割合（0〜1 より大きいこともある）を、小数 1 桁の百分率にする。切り上げない。
 * @param ratio 割合
 */
export function formatPercent(ratio: number): string {
  return `${(Math.floor(ratio * 1000) / 10).toFixed(1)}%`;
}

/**
 * 割合を百分率にする。実際より大きくは出さないよう、切り捨てる。
 * 1% 以上は小数 1 桁、それより小さいものは、0 に丸めてしまわないよう、0 でない桁を 2 つまで出す（0.00055% など）。
 * @param part 分子
 * @param whole 分母。0 より大きいこと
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

/**
 * 記録の始まりの時刻が、日本時間の今日かどうか。
 * @param iso 時刻
 * @param now 今の時刻
 */
export function isTodayJst(iso: string, now: Date): boolean {
  const day = (ms: number) => Math.floor((ms + JST_OFFSET_MS) / DAY_MS);
  return day(Date.parse(iso)) === day(now.getTime());
}

/**
 * 長い文字を切る。絵文字などを途中で割らないよう、文字（コードポイント）で数える。
 * @param text 切る文字
 * @param max 残す長さ
 */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
