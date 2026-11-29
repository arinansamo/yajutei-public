/**
 * 偽の管理画面。合言葉でログインしたふりをした人だけが入れる。
 *
 * どのページも中身の無い見かけだけで、何も書き換えず、ファイルも受け取らず、コードも動かさない。
 * 一覧は次のページへのリンクが終わらずに続く（迷路）。
 */
import { fakePerson } from "../fake-data.ts";
import { escapeHtml, SITE_NAME } from "./pages.ts";

/** ログインしたふりをさせる合言葉のユーザー名。 */
const MAGIC_USERNAMES: ReadonlySet<string> = new Set(["田所", "tadokoro", "yaju"]);
/** ログインしたふりをさせる合言葉のパスワード。 */
const MAGIC_PASSWORDS: ReadonlySet<string> = new Set(["114514", "1919810", "810"]);

/**
 * 合言葉かどうか。合言葉のときだけ、ログインしたふりをする。
 * @param username 入力されたユーザー名
 * @param password 入力されたパスワード
 * @returns 合言葉なら true
 */
export function isMagicLogin(username: string, password: string): boolean {
  return MAGIC_USERNAMES.has(username) && MAGIC_PASSWORDS.has(password);
}

/** ログインしたふりの Cookie の名前（本物の WordPress と同じく、後ろにサイトごとの文字が付く形）。 */
export const AUTH_COOKIE = "wordpress_logged_in_8d1919e810c114514a364364b1e2b3c4";

/**
 * ログインしたふりの Cookie を持っているか。
 * @param cookieHeader Cookie の見出し
 * @returns 持っていれば true
 */
export function hasAuthCookie(cookieHeader: string | undefined): boolean {
  if (cookieHeader === undefined) return false;
  // 名前の一部だけが一致する別の Cookie を通さないよう、; で分けて名前を完全一致で比べる
  return cookieHeader.split(";").some((pair) => pair.trim().split("=")[0] === AUTH_COOKIE);
}

/** 一覧の 1 ページの件数。 */
const PER_PAGE = 20;

/** 管理画面の見た目。本物の管理画面（左の黒い帯、灰色の背景）に似せる。 */
const ADMIN_CSS = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13px;background:#f0f0f1;color:#3c434a}
#adminmenu{position:fixed;top:32px;bottom:0;left:0;width:160px;background:#1d2327;margin:0;padding:0;list-style:none}
#adminmenu a{display:block;color:#f0f0f1;padding:8px 12px;text-decoration:none}#adminmenu a:hover{background:#2271b1}
#wpadminbar{position:fixed;top:0;left:0;right:0;height:32px;background:#1d2327;color:#f0f0f1;line-height:32px;padding:0 12px}
#wpcontent{margin-left:160px;padding:52px 20px 20px}
h1{font-size:23px;font-weight:400}.card{background:#fff;border:1px solid #c3c4c7;padding:12px 16px;margin:12px 0;max-width:520px}
table.widefat{background:#fff;border:1px solid #c3c4c7;border-collapse:collapse;width:100%}
.widefat td,.widefat th{padding:8px 10px;border-bottom:1px solid #f0f0f1;text-align:left}
.tablenav{margin:8px 0}.tablenav a{margin-left:8px}
.notice-success{background:#fff;border-left:4px solid #00a32a;padding:8px 12px;margin:12px 0}`;

/** 管理画面の枠。 */
function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<!-- 野獣邸へようこそ。アイスティーしかなかったけどいいかな？ -->
<title>${escapeHtml(title)} ‹ ${escapeHtml(SITE_NAME)} — WordPress</title>
<style>${ADMIN_CSS}</style>
</head>
<body class="wp-admin wp-core-ui locale-ja">
<div id="wpadminbar">${escapeHtml(SITE_NAME)}　こんにちは、田所さん（24歳、学生です）</div>
<ul id="adminmenu">
<li><a href="/wp-admin/">ダッシュボード</a></li>
<li><a href="/wp-admin/edit.php">投稿</a></li>
<li><a href="/wp-admin/users.php">会員</a></li>
<li><a href="/wp-admin/plugins.php">プラグイン</a></li>
<li><a href="/wp-admin/options-general.php">設定</a></li>
</ul>
<div id="wpcontent">
${body}
</div>
</body>
</html>`;
}

/** ページ送り。いつでも「次のページ」があり、全部のページ数は今のページより 1 つ多い。 */
function pagination(path: string, paged: number): string {
  const prev = paged > 1 ? `<a href="${path}?paged=${paged - 1}">‹ 前のページ</a>` : "";
  return `<div class="tablenav">${(114514).toLocaleString("ja-JP")} 件の項目　${paged} / ${paged + 1} ページ ${prev}<a href="${path}?paged=${paged + 1}">次のページ ›</a></div>`;
}

/** ダッシュボード。 */
export function dashboardPage(): string {
  return layout(
    "ダッシュボード",
    `<h1>ダッシュボード</h1>
<div class="card"><h2>概要</h2>
<p>登録会員数: ${(114514).toLocaleString("ja-JP")}人</p>
<p>本日の売上: ¥${(1919810).toLocaleString("ja-JP")}</p>
<p>未承認のコメント: 810 件</p></div>
<div class="card"><h2>アクティビティ</h2><p>最近の公開: 「まあ、多少はね？」</p><p>屋上の天気: 快晴（焼いてかない？）</p></div>`,
  );
}

/** 投稿の一覧。 */
export function postsPage(paged: number): string {
  const rows = Array.from({ length: PER_PAGE }, (_, i) => {
    const n = (paged - 1) * PER_PAGE + i + 1;
    return `<tr><td><a href="/wp-admin/post.php?post=${n}&action=edit">下書き #${n}（中身はまだないです）</a></td><td>田所</td><td>下書き</td></tr>`;
  }).join("");
  return layout(
    "投稿一覧",
    `<h1>投稿</h1>${pagination("/wp-admin/edit.php", paged)}
<table class="widefat"><thead><tr><th>タイトル</th><th>投稿者</th><th>状態</th></tr></thead><tbody>${rows}</tbody></table>
${pagination("/wp-admin/edit.php", paged)}`,
  );
}

/** 会員の一覧。中身は偽の個人情報の生成器だけで作る。 */
export function usersPage(paged: number): string {
  const rows = Array.from({ length: PER_PAGE }, (_, i) => {
    const person = fakePerson((paged - 1) * PER_PAGE + i + 1);
    return `<tr><td>${person.id}</td><td>${escapeHtml(person.name)}</td><td>${escapeHtml(person.email)}</td><td>${escapeHtml(person.prefecture)}</td><td>${person.registeredAt.slice(0, 10)}</td></tr>`;
  }).join("");
  return layout(
    "会員",
    `<h1>会員</h1>${pagination("/wp-admin/users.php", paged)}
<table class="widefat"><thead><tr><th>ID</th><th>名前</th><th>メールアドレス</th><th>都道府県</th><th>登録日</th></tr></thead><tbody>${rows}</tbody></table>
${pagination("/wp-admin/users.php", paged)}`,
  );
}

/** そのほかの管理画面のページ。どれも準備中で、ダッシュボードへ戻る道だけがある。 */
export function otherAdminPage(): string {
  return layout(
    "準備中",
    `<h1>このページは準備中でございます</h1><p>ただいま屋上で作業しております。しばらくお待ちくださいませ（お待たせするとは申しておりません）。</p><p><a href="/wp-admin/">ダッシュボードへお戻りください</a></p>`,
  );
}

/** 保存などの操作のあと。何もしていないが、うまくいったように見せる。 */
export function savedPage(): string {
  return layout(
    "設定",
    `<div class="notice-success"><p>設定を保存いたしました。（保存するとは申しておりません）</p></div><p><a href="/wp-admin/">ダッシュボードへお戻りください</a></p>`,
  );
}

/**
 * ページの番号を読む。おかしな値なら 1 にする。
 * @param value クエリの値
 * @returns 1 以上の番号
 */
export function parsePaged(value: string | undefined): number {
  // 数字だけの値に限り、大きすぎる番号は上限で止める（会員の番号が生成器の範囲を超えないように）
  if (value === undefined || !/^\d{1,9}$/.test(value)) return 1;
  return Math.min(Math.max(1, Number(value)), 100_000_000);
}

/** プラグインやテーマのアップロードのあと。ファイルは受け取らず、うまくいったふりだけをする。 */
export function uploadedPage(): string {
  return layout(
    "プラグインのインストール",
    `<h1>プラグインのインストール</h1><div class="notice-success"><p>アップロードいただいたファイルを、確かに承りました。屋上でじっくり焼いてから有効化いたします（有効化するとは申しておりません）。</p></div><p><a href="/wp-admin/plugins.php">プラグインの一覧へお戻りください</a></p>`,
  );
}
