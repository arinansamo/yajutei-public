/**
 * 偽 WordPress の画面。本物の WordPress（日本語版）の見た目と文言に寄せた、中身の無い HTML を返す。
 * 攻撃者の入力を画面に戻すときは、必ず escapeHtml を通す。
 *
 * このサイトは、ネットミーム（「真夏の夜の淫夢」）好きの個人ブログ「野獣邸」という設定にする。
 * 冗談（ミームの言い回しや数字）は、その設定に合うところに入れてよい（トップページの投稿、404、robots.txt、
 * ユーザー名、名乗る nginx の版）。ボットのログインの手順にかかわるところ（ログイン画面の失敗の知らせ、
 * XML-RPC の応答）だけは、本物の文言のままにする。
 */

/** サイトの名前。 */
export const SITE_NAME = "野獣邸";

/** 名乗る WordPress の版。古い版に見せて、ボットを寄せる。 */
export const WORDPRESS_VERSION = "5.8.1";

/**
 * HTML に埋め込む文字を、タグとして読まれない形に直す。
 * @param text 埋め込む文字
 * @returns 直した文字
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/** ページのソースを開いた人だけが読む一言。 */
const SOURCE_COMMENT = "<!-- 野獣邸へようこそ。アイスティーしかなかったけどいいかな？ -->";

/** WordPress の画面の head。 */
function head(title: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
${SOURCE_COMMENT}
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
<meta name="viewport" content="width=device-width" />
<meta name="robots" content="max-image-preview:large, noindex, noarchive" />
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" id="login-css" href="/wp-admin/css/login.min.css?ver=${WORDPRESS_VERSION}" media="all" />
</head>`;
}

/**
 * ログイン画面。
 * @param options error に失敗の知らせ、username に入力されたユーザー名を渡す
 * @returns HTML
 */
export function loginPage(options: { error?: string; username?: string } = {}): string {
  const { error, username = "" } = options;
  const errorBox = error === undefined ? "" : `<div id="login_error">${error}<br /></div>`;
  return `${head(`ログイン ‹ ${SITE_NAME} — WordPress`)}
<body class="login no-js login-action-login wp-core-ui locale-ja">
<div id="login">
<h1><a href="https://ja.wordpress.org/">Powered by WordPress</a></h1>
${errorBox}
<form name="loginform" id="loginform" action="/wp-login.php" method="post">
<p>
<label for="user_login">ユーザー名またはメールアドレス</label>
<input type="text" name="log" id="user_login" class="input" value="${escapeHtml(username)}" size="20" autocapitalize="off" autocomplete="username" />
</p>
<div class="user-pass-wrap">
<label for="user_pass">パスワード</label>
<div class="wp-pwd">
<input type="password" name="pwd" id="user_pass" class="input password-input" value="" size="20" autocomplete="current-password" />
</div>
</div>
<!-- メモ: 管理画面は yaju / 114514（あとで変える） -->
<p class="forgetmenot"><input name="rememberme" type="checkbox" id="rememberme" value="forever" /> <label for="rememberme">ログイン状態を保存する（保存するとは言ってない）</label></p>
<p class="submit">
<input type="submit" name="wp-submit" id="wp-submit" class="button button-primary button-large" value="ログイン" />
<input type="hidden" name="redirect_to" value="/wp-admin/" />
<input type="hidden" name="testcookie" value="1" />
</p>
</form>
<p id="nav"><a href="/wp-login.php?action=lostpassword">パスっワードをお忘れですか？（知将）</a></p>
<p id="backtoblog"><a href="/">&larr; ${escapeHtml(SITE_NAME)} へ帰る（屋上あります）</a></p>
</div>
</body>
</html>`;
}

/**
 * ログインに失敗したときの知らせ。本物の WordPress と同じ言い回しにする。
 * @param username 入力されたユーザー名
 * @returns ログイン画面に出す知らせ（HTML）
 */
export function loginError(username: string): string {
  if (username === "") return "<strong>エラー</strong>: ユーザー名欄が空です。";
  return `<strong>エラー</strong>: ユーザー名 <strong>${escapeHtml(username)}</strong> のパスワードが間違っています。 <a href="/wp-login.php?action=lostpassword">パスワードをお忘れですか ?</a>`;
}

/** トップページの投稿。新しい順。 */
const POSTS: readonly {
  id: number;
  date: string;
  label: string;
  title: string;
  body: string;
  category: string;
}[] = [
  {
    id: 810,
    date: "2024-08-10T08:10:00+09:00",
    label: "2024年8月10日",
    title: "まあ、多少はね？",
    body: "サイトを少しだけ新しくしました。アイスティーは今年も冷えてます。",
    category: "お知らせ",
  },
  {
    id: 514,
    date: "2021-08-10T08:10:00+09:00",
    label: "2021年8月10日",
    title: "今年もこの日がやってきました",
    body: "8 月 10 日です。そうだよ（便乗）。",
    category: "日記",
  },
  {
    id: 364,
    date: "2020-05-14T11:45:14+09:00",
    label: "2020年5月14日",
    title: "ファッ！？",
    body: "アクセスが 114514 件を超えました。たまげたなぁ。",
    category: "お知らせ",
  },
  {
    id: 114,
    date: "2019-11-04T19:19:00+09:00",
    label: "2019年11月4日",
    title: "いいよ！こいよ！",
    body: "本日の屋上は快晴です。日焼け止めは各自でお願いします。",
    category: "屋上",
  },
  {
    id: 1,
    date: "2019-08-10T08:10:00+09:00",
    label: "2019年8月10日",
    title: "アイスティーしかなかったけどいいかな？",
    body: "まずうちさぁ、屋上あんだけど……焼いてかない？",
    category: "屋上",
  },
];

/** トップページの見た目。ありふれたブログのテーマに似せる。 */
const BLOG_CSS = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;color:#28303d;background:#d1e4dd;line-height:1.7}
.site{max-width:1040px;margin:0 auto;padding:40px 24px;display:grid;grid-template-columns:1fr 280px;gap:48px}
header.site-header{grid-column:1/-1;border-bottom:3px solid #28303d;padding-bottom:16px}
.site-title{margin:0;font-size:2rem}.site-title a{color:inherit;text-decoration:none}
.site-description{margin:4px 0 0;font-size:.95rem}
article.post{margin-bottom:56px}.entry-title{font-size:1.6rem;margin:0 0 4px}.entry-title a{color:inherit}
.entry-meta{font-size:.85rem;color:#39414d}
aside h2{font-size:1rem;border-bottom:1px solid #28303d}aside ul{padding-left:1.2em}
footer.site-footer{grid-column:1/-1;font-size:.85rem;border-top:1px solid #28303d;padding-top:16px}`;

/** コメントを投稿されたあとに、トップページの上に出すお礼（本物の WordPress の「承認待ち」の知らせの場所）。 */
const COMMENT_THANKS =
  "コメントをお寄せいただき、誠にありがとうございます。いいゾ〜これ。管理人が確認のうえ、公開いたします（公開するとは申しておりません）。";

/**
 * トップページ。
 * @param options commentPending が true なら、コメントの承認待ちの知らせを出す
 * @returns HTML
 */
export function homePage(options: { commentPending?: boolean } = {}): string {
  const notice = options.commentPending
    ? `<p class="comment-awaiting-moderation">${COMMENT_THANKS}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(SITE_NAME)} – 24歳、学生です</title>
${SOURCE_COMMENT}
<meta name="generator" content="WordPress ${WORDPRESS_VERSION}" />
<meta name="description" content="屋上のある家に住む学生の日記です。アイスティーが冷えてます。" />
<link rel="https://api.w.org/" href="/wp-json/" />
<style>${BLOG_CSS}</style>
</head>
<body class="home blog">
<div class="site">
<header class="site-header">
<h1 class="site-title"><a href="/">${escapeHtml(SITE_NAME)}</a></h1>
<p class="site-description">24歳、学生です。屋上あります。</p>
</header>
<main id="main">
${notice}
${POSTS.map(
  (post) => `<article class="post" id="post-${post.id}">
<h2 class="entry-title"><a href="/?p=${post.id}">${post.title}</a></h2>
<div class="entry-meta"><time class="entry-date published" datetime="${post.date}">${post.label}</time> 投稿者: 田所 カテゴリー: ${post.category}</div>
<div class="entry-content"><p>${post.body}</p></div>
</article>`,
).join("\n")}
</main>
<aside class="widget-area">
<section><h2>カテゴリー</h2><ul><li>屋上 (2)</li><li>お知らせ (2)</li><li>日記 (1)</li><li>迫真空手部 (0)</li></ul></section>
<section><h2>最近のコメント</h2><ul><li>MUR より「夜中腹減んないすか？」</li><li>KMR より「やりますねぇ！」</li><li>淫夢くん より「（ガッツポーズ）」</li></ul></section>
<section><h2>アーカイブ</h2><ul><li>2024年8月</li><li>2021年8月</li><li>2020年5月</li><li>2019年11月</li><li>2019年8月</li></ul></section>
</aside>
<footer class="site-footer"><p>&copy; 2019–2026 ${escapeHtml(SITE_NAME)}（来場者 114514 人）　Proudly powered by WordPress（迫真）</p></footer>
</div>
</body>
</html>`;
}

/** 見つからないページ。 */
export function notFoundPage(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<title>（そんなページは）ないです – ${escapeHtml(SITE_NAME)}</title>
${SOURCE_COMMENT}
<meta name="generator" content="WordPress ${WORDPRESS_VERSION}" />
<style>${BLOG_CSS}</style>
</head>
<body class="error404">
<div class="site">
<header class="site-header">
<p class="site-title"><a href="/">${escapeHtml(SITE_NAME)}</a></p>
<p class="site-description">24歳、学生です。屋上あります。</p>
</header>
<main id="main">
<h1 class="page-title">（そんなページは存在し）ないです</h1>
<p>お探しのページは、屋上に行ったまま戻ってきません。<a href="/">トップページ</a>へ戻って、どうぞ。</p>
</main>
<footer class="site-footer"><p>&copy; 2019–2026 ${escapeHtml(SITE_NAME)}　Proudly powered by WordPress（迫真）</p></footer>
</div>
</body>
</html>`;
}

/** 本文が大きすぎるときの画面（nginx が返すものに似せる）。 */
export function tooLargePage(): string {
  return `<html>
<head><title>413 Request Entity Too Large</title></head>
<body>
<center><h1>413 Request Entity Too Large</h1></center>
<hr><center>nginx</center>
<!-- 入りきらないです（半ギレ） -->
</body>
</html>`;
}

/** サーバーの中の誤りのときの画面（前段の nginx が返すものに似せる）。 */
export function serverErrorPage(): string {
  return `<html>
<head><title>500 Internal Server Error</title></head>
<body>
<center><h1>500 Internal Server Error</h1></center>
<hr><center>nginx</center>
<!-- ンアーッ！（サーバーの悲鳴） -->
</body>
</html>`;
}

/** readme.html。版を名乗る。 */
export function readmePage(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta name="viewport" content="width=device-width" />
<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
<title>WordPress &#8250; ReadMe</title>
${SOURCE_COMMENT}
</head>
<body>
<h1 id="logo"><img alt="WordPress" src="wp-admin/images/wordpress-logo.png" /><br /> バージョン ${WORDPRESS_VERSION}</h1>
<p style="text-align: center">セマンティックなパブリッシングプラットフォーム（迫真）</p>
<h2>はじめに</h2>
<p>野獣邸へようこそ。アイスティーしかなかったけどいいかな？</p>
</body>
</html>`;
}

/** robots.txt。 */
export const ROBOTS_TXT = `# 屋上には上がらないでください
# アイスティーは冷えてます
User-agent: *
Disallow: /wp-admin/
Disallow: /okujou/
Allow: /wp-admin/admin-ajax.php
`;

/**
 * XML-RPC の失敗の応答。
 * @param code 失敗の番号
 * @param message 失敗の知らせ
 * @returns XML
 */
export function xmlrpcFault(code: number, message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<methodResponse>
  <fault>
    <value>
      <struct>
        <member><name>faultCode</name><value><int>${code}</int></value></member>
        <member><name>faultString</name><value><string>${escapeHtml(message)}</string></value></member>
      </struct>
    </value>
  </fault>
</methodResponse>
`;
}

/**
 * パスワードの再設定の画面。決して通らない画像認証を挟む。
 * @param options error に失敗の知らせ、username に入力されたユーザー名、captcha に問題の部分の HTML を渡す
 * @returns HTML
 */
export function lostPasswordPage(options: {
  error?: string;
  username?: string;
  captcha: string;
}): string {
  const { error, username = "", captcha } = options;
  const errorBox =
    error === undefined
      ? ""
      : `<div id="login_error"><strong>エラー</strong>: ${escapeHtml(error)}<br /></div>`;
  return `${head(`パスワードを忘れた場合 ‹ ${SITE_NAME} — WordPress`)}
<body class="login no-js login-action-lostpassword wp-core-ui locale-ja">
<div id="login">
<h1><a href="https://ja.wordpress.org/">Powered by WordPress</a></h1>
<p class="message">ユーザー名またはメールアドレスを入力してください。新しいパスワードを作成するためのリンクを、メールでお送りいたします（お届けするとは申しておりません）。</p>
${errorBox}
<form name="lostpasswordform" id="lostpasswordform" action="/wp-login.php?action=lostpassword" method="post">
<p>
<label for="user_login">ユーザー名またはメールアドレス</label>
<input type="text" name="user_login" id="user_login" class="input" value="${escapeHtml(username)}" size="20" autocapitalize="off" autocomplete="username" />
</p>
${captcha}
<p class="submit"><input type="submit" name="wp-submit" id="wp-submit" class="button button-primary button-large" value="新しいパスワードをいただく" /></p>
</form>
<p id="nav"><a href="/wp-login.php">ログイン画面へお戻りください</a></p>
<p id="backtoblog"><a href="/">&larr; ${escapeHtml(SITE_NAME)} へ移動</a></p>
</div>
</body>
</html>`;
}
