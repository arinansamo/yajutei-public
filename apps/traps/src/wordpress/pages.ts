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

/** WordPress の画面の head。 */
function head(title: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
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
<p class="forgetmenot"><input name="rememberme" type="checkbox" id="rememberme" value="forever" /> <label for="rememberme">ログイン状態を保存する</label></p>
<p class="submit">
<input type="submit" name="wp-submit" id="wp-submit" class="button button-primary button-large" value="ログイン" />
<input type="hidden" name="redirect_to" value="/wp-admin/" />
<input type="hidden" name="testcookie" value="1" />
</p>
</form>
<p id="nav"><a href="/wp-login.php?action=lostpassword">パスっワードをお忘れですか？（知将）</a></p>
<p id="backtoblog"><a href="/">&larr; ${escapeHtml(SITE_NAME)} へ移動</a></p>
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

/** トップページ。 */
export function homePage(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(SITE_NAME)}</title>
<meta name="generator" content="WordPress ${WORDPRESS_VERSION}" />
<link rel="https://api.w.org/" href="/wp-json/" />
</head>
<body class="home blog">
<header><h1 class="site-title"><a href="/">${escapeHtml(SITE_NAME)}</a></h1></header>
<main id="main">
<article class="post">
<h2 class="entry-title"><a href="/?p=1">アイスティーしかなかったけどいいかな？</a></h2>
<div class="entry-meta"><time class="entry-date published" datetime="2019-08-10T08:10:00+09:00">2019年8月10日</time> 投稿者: 田所</div>
<div class="entry-content"><p>まずうちさぁ、屋上あんだけど……焼いてかない？</p></div>
</article>
</main>
<footer><p>Proudly powered by WordPress</p></footer>
</body>
</html>`;
}

/** 見つからないページ。 */
export function notFoundPage(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<title>ページが見つかりませんでした – ${escapeHtml(SITE_NAME)}</title>
<meta name="generator" content="WordPress ${WORDPRESS_VERSION}" />
</head>
<body class="error404">
<main id="main">
<h1 class="page-title">（そんなページは存在し）ないです</h1>
</main>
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
</head>
<body>
<h1 id="logo"><img alt="WordPress" src="wp-admin/images/wordpress-logo.png" /><br /> バージョン ${WORDPRESS_VERSION}</h1>
<p style="text-align: center">セマンティックなパブリッシングプラットフォーム</p>
</body>
</html>`;
}

/** robots.txt。 */
export const ROBOTS_TXT = `# 屋上には上がらないでください
User-agent: *
Disallow: /wp-admin/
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
<p class="message">ユーザー名またはメールアドレスを入力してください。新しいパスワードを作成するためのリンクをメールで受け取ります。</p>
${errorBox}
<form name="lostpasswordform" id="lostpasswordform" action="/wp-login.php?action=lostpassword" method="post">
<p>
<label for="user_login">ユーザー名またはメールアドレス</label>
<input type="text" name="user_login" id="user_login" class="input" value="${escapeHtml(username)}" size="20" autocapitalize="off" autocomplete="username" />
</p>
${captcha}
<p class="submit"><input type="submit" name="wp-submit" id="wp-submit" class="button button-primary button-large" value="新しいパスワードを取得" /></p>
</form>
<p id="nav"><a href="/wp-login.php">ログイン</a></p>
<p id="backtoblog"><a href="/">&larr; ${escapeHtml(SITE_NAME)} へ移動</a></p>
</div>
</body>
</html>`;
}
