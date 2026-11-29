/**
 * 来客 1 件ごとに付ける「攻撃らしさ」の札。単純な決まりで、ひと目で見分けるための目安にする。
 */

/** 攻撃らしさの札。 */
export type Label = "攻撃" | "下見" | "その他";

/** 札を決めるのに使う、来客 1 件の中身。 */
export type LabelInput = {
  /** HTTP のメソッド。HTTP でない罠なら null */
  method: string | null;
  /** 叩いたページ（クエリを含む）。HTTP でない罠なら null */
  path: string | null;
  /** ログインの試みがあったか */
  triedLogin: boolean;
};

/** 中身を見に来ただけの、ふつうの下見の住所。 */
const LOOKAROUND_PATHS: ReadonlySet<string> = new Set(["/", "/robots.txt", "/favicon.ico"]);

/** 罠がふつうに見せている .php の住所。ここを開くだけなら、知らない .php を探る攻撃とは数えない。 */
const KNOWN_PHP_PATHS: ReadonlySet<string> = new Set(["/index.php", "/wp-login.php"]);

/** 罠のログイン画面が読み込ませる見た目のファイル。管理画面の下にあるが、ブラウザが付いてくるだけなので攻撃とみなさない。 */
const KNOWN_ASSET_PATHS: ReadonlySet<string> = new Set(["/wp-admin/css/login.min.css"]);

/**
 * 管理画面・設定ファイル・よく狙われる住所。どれかを含めば攻撃とみなす（小文字にそろえてから比べる）。
 */
const ATTACK_PATTERNS: readonly RegExp[] = [
  /^\/xmlrpc\.php/,
  /\/\.env/,
  /\/\.git(\/|$)/,
  /wp-config/,
  /\/(wp-)?admin/,
  /phpmyadmin/,
  /\/cgi-bin\//,
  // 上の階層へさかのぼる道筋（/ と \ のどちらでも）
  /\.\.[/\\]/,
];

/**
 * 来客 1 件に札を付ける。
 * ログインの試みがある、または管理画面・設定ファイル・よく狙われる住所を叩いていたら「攻撃」。
 * GET（か HEAD）で / や /robots.txt、/favicon.ico を見ただけなら「下見」。それ以外は「その他」。
 * @param input メソッド・叩いたページ・ログインの試みの有無
 * @returns 攻撃らしさの札
 */
export function labelOf({ method, path, triedLogin }: LabelInput): Label {
  if (triedLogin) return "攻撃";
  if (path === null) return "その他";
  const pathname = decodeLoosely(path.split(/[?#]/)[0] ?? "").toLowerCase();
  const upperMethod = method?.toUpperCase() ?? "";
  if (pathname === "/wp-login.php" && upperMethod === "POST") return "攻撃";
  if (KNOWN_ASSET_PATHS.has(pathname)) return "その他";
  if (ATTACK_PATTERNS.some((pattern) => pattern.test(pathname))) return "攻撃";
  if (pathname.endsWith(".php") && !KNOWN_PHP_PATHS.has(pathname)) return "攻撃";
  if (LOOKAROUND_PATHS.has(pathname) && (upperMethod === "GET" || upperMethod === "HEAD")) {
    return "下見";
  }
  return "その他";
}

/**
 * %2e%2e%2f のように符号にして隠した道筋を、ふつうの文字に戻す。戻せない書き方なら、そのまま返す。
 * 二重に符号にしたもの（%252e）も見抜けるよう、変わらなくなるまで 3 回まで戻す。
 * @param path 叩いたページの道筋
 * @returns 戻した道筋
 */
function decodeLoosely(path: string): string {
  let current = path;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return current;
    }
    if (next === current) return current;
    current = next;
  }
  return current;
}
