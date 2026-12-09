import { LIMITS, type WordpressAttack } from "@yajutei/shared";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Reporter } from "../recorder-client.ts";
import {
  AUTH_COOKIE,
  dashboardPage,
  hasAuthCookie,
  isMagicLogin,
  otherAdminPage,
  parsePaged,
  postsPage,
  savedPage,
} from "./admin.ts";
import { captchaBlock, captchaFailure, nextStage, parseStage } from "./captcha.ts";
import { leakedFile } from "./leaked-config.ts";
import { LOGIN_CSS } from "./login-css.ts";
import {
  homePage,
  loginError,
  loginPage,
  lostPasswordPage,
  notFoundPage,
  ROBOTS_TXT,
  readmePage,
  SITE_NAME,
  serverErrorPage,
  tooLargePage,
  xmlrpcFault,
} from "./pages.ts";

/** 攻撃元の IP アドレスとポート。 */
export type Source = { ip: string; port: number };

/** 偽 WordPress を組み立てるのに要るもの。 */
export type WordpressTrapOptions = {
  /** 記録を記録係へ送る口 */
  report: Reporter;
  /** リクエストの送り元を調べる口（テストでは差し替える）。分からないときは null を返し、そのリクエストは記録しない */
  source: (c: Context) => Source | null;
  /** 今の時刻（テストでは差し替える） */
  now?: () => Date;
  /** 画像認証の画像を崩すための乱数（テストでは差し替える） */
  captchaRandom?: () => number;
  /** 偽の管理画面のページを開くたびの待ち時間（ミリ秒）。順に繰り返す（テストでは短くする） */
  adminDelaysMs?: readonly number[];
  /** 偽の管理画面で同時に待たせる数の上限。超えたら待たせずに返す */
  maxAdminWaiting?: number;
  /** 偽の秘密のファイルを返す前の待ち時間（ミリ秒）。順に繰り返す（テストでは短くする） */
  leakedFileDelaysMs?: readonly number[];
  /** 偽の秘密のファイルで同時に待たせる数の上限。超えたら待たせずに返す */
  maxLeakedFileWaiting?: number;
};

/**
 * 名乗るウェブサーバー。古い 1.14 系に見せて、ボットを寄せる。
 * 末尾の 514 は実在しない版で、サイトの設定に合わせたわざとの冗談（版を見るボットの多くは 1.14 までしか読まない）。
 */
const SERVER_HEADER = "nginx/1.14.514";
/** 名乗る PHP の版。 */
const POWERED_BY_HEADER = "PHP/7.4.3";

/** 受け取る本文の大きさの上限。ログインのフォームや XML-RPC には十分で、大きな本文でメモリを食わせない。 */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * 文字を、記録の上限の長さで切り詰める。
 * @param text 文字
 * @param max 上限の長さ
 * @returns 切り詰めた文字
 */
function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * 決めた並びの待ち時間を順に繰り返して待たせるものを作る。待たせる数が上限を超えたら待たせない。
 * @param delaysMs 待ち時間（ミリ秒）の並び。空なら待たせない
 * @param maxWaiting 同時に待たせる数の上限
 * @returns 呼ぶたびに待たせる関数
 */
function createDelay(delaysMs: readonly number[], maxWaiting: number): () => Promise<void> {
  let waiting = 0;
  let calls = 0;
  return async () => {
    if (waiting >= maxWaiting || delaysMs.length === 0) return;
    waiting++;
    const ms = delaysMs[calls++ % delaysMs.length] ?? 0;
    try {
      await new Promise((resolve) => setTimeout(resolve, ms));
    } finally {
      waiting--;
    }
  };
}

/** リクエストごとに、記録に足す中身を置いておく場所。 */
type Variables = {
  login: WordpressAttack["login"];
};

/**
 * 偽 WordPress の罠を組み立てる。どのリクエストにも WordPress らしい応答を返し、1件ずつ記録係へ送る。
 * ログインは決して成功しない。
 * @param options 組み立てに要るもの
 * @returns Hono のアプリ
 */
export function createWordpressTrap(options: WordpressTrapOptions): Hono<{ Variables: Variables }> {
  const { report, source, now = () => new Date() } = options;
  const {
    captchaRandom = Math.random,
    adminDelaysMs = [810, 1919],
    maxAdminWaiting = 500,
    leakedFileDelaysMs = [810, 1919],
    maxLeakedFileWaiting = 500,
  } = options;
  /** 偽の管理画面を開くたびに少し待たせる */
  const adminDelay = createDelay(adminDelaysMs, maxAdminWaiting);
  /** 偽の秘密のファイルを返す前に少し待たせる。相手の待ち時間の限度より短くして、最後まで受け取らせる */
  const leakedFileDelay = createDelay(leakedFileDelaysMs, maxLeakedFileWaiting);
  const app = new Hono<{ Variables: Variables }>();

  // すべてのリクエストを記録し、本物らしい見出しを付ける
  app.use(async (c, next) => {
    const startedAt = now();
    // 送り元が分からないものは、記録すると集計が歪むので送らない
    const from = source(c);
    const url = new URL(c.req.url);
    const ua = c.req.header("user-agent");
    c.set("login", null);
    await next();
    c.header("Server", SERVER_HEADER);
    c.header("X-Powered-By", POWERED_BY_HEADER);
    if (from === null) return;
    report({
      trap: "wordpress",
      startedAt: startedAt.toISOString(),
      endedAt: now().toISOString(),
      sourceIp: from.ip,
      sourcePort: from.port,
      method: clip(c.req.method, 16),
      path: clip(`${url.pathname}${url.search}`, LIMITS.path),
      userAgent: ua === undefined ? null : clip(ua, LIMITS.userAgent),
      status: c.res.status,
      login: c.get("login"),
    });
  });

  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.html(tooLargePage(), 413),
    }),
  );

  app.get("/", (c) => c.html(homePage()));
  app.get("/readme.html", (c) => c.html(readmePage()));
  app.get("/robots.txt", (c) => c.text(ROBOTS_TXT));
  // ボットがよく漁る設定ファイルや鍵のファイル。偽の鍵として、ログインしたふりの合言葉をわざと漏らす
  app.get("*", async (c, next) => {
    const file = leakedFile(new URL(c.req.url).pathname);
    if (file === null) return next();
    await leakedFileDelay();
    c.header("Content-Type", file.contentType);
    return c.body(file.body);
  });
  // ログイン画面の見た目。これが無いと、人がのぞいたときに飾りの無い HTML が出て怪しまれる
  app.get("/wp-admin/css/login.min.css", (c) => {
    c.header("Content-Type", "text/css; charset=UTF-8");
    return c.body(LOGIN_CSS);
  });

  // パスワードの再設定。決して通らない画像認証を挟み、答えるたびに問題を先へ進める
  app.get("/wp-login.php", (c, next) => {
    if (c.req.query("action") !== "lostpassword") return next();
    return c.html(lostPasswordPage({ captcha: captchaBlock(0, captchaRandom) }));
  });
  app.post("/wp-login.php", async (c, next) => {
    if (c.req.query("action") !== "lostpassword") return next();
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const stage = parseStage(form.captcha_stage);
    const username = typeof form.user_login === "string" ? form.user_login : "";
    return c.html(
      lostPasswordPage({
        error: captchaFailure(stage),
        username,
        captcha: captchaBlock(nextStage(stage), captchaRandom),
      }),
    );
  });

  app.get("/wp-login.php", (c) => c.html(loginPage()));
  app.post("/wp-login.php", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const username = typeof form.log === "string" ? form.log : "";
    const password = typeof form.pwd === "string" ? form.pwd : "";
    c.set("login", {
      username: clip(username, LIMITS.short),
      password: clip(password, LIMITS.short),
    });
    // 合言葉のときだけ、本物の WordPress と同じくログインの Cookie を渡して管理画面へ送る（ふりだけ）
    if (isMagicLogin(username, password)) {
      c.header(
        "Set-Cookie",
        `${AUTH_COOKIE}=${encodeURIComponent(username)}%7C1919810; path=/; HttpOnly`,
      );
      return c.redirect("/wp-admin/", 302);
    }
    // 本物の WordPress と同じく、失敗しても 200 でログイン画面を返す
    return c.html(loginPage({ error: loginError(username), username }));
  });

  // ログインしたふりの Cookie があれば、偽の管理画面を見せる。どのページも少し待たせる
  app.get("/wp-admin/*", async (c, next) => {
    if (!hasAuthCookie(c.req.header("cookie"))) return next();
    const path = new URL(c.req.url).pathname;
    // 本物と同じく、末尾のスラッシュが無い /wp-admin はダッシュボードへ送る
    if (path === "/wp-admin") return c.redirect("/wp-admin/", 301);
    await adminDelay();
    const paged = parsePaged(c.req.query("paged"));
    if (path === "/wp-admin/" || path === "/wp-admin/index.php") return c.html(dashboardPage());
    if (path === "/wp-admin/edit.php") return c.html(postsPage(paged));
    return c.html(otherAdminPage());
  });
  // 保存などの操作は、何もせずにうまくいったふりをする（ファイルも受け取らない）
  app.post("/wp-admin/*", async (c) => {
    // ログインしたふりの Cookie が無ければ、本物と同じくログイン画面へ送る
    if (!hasAuthCookie(c.req.header("cookie"))) {
      return c.redirect(
        `/wp-login.php?redirect_to=${encodeURIComponent(new URL(c.req.url).pathname)}&reauth=1`,
        302,
      );
    }
    await adminDelay();
    return c.html(savedPage());
  });

  // 管理画面は、ログインしていないのでログイン画面へ送る
  app.get("/wp-admin", (c) => c.redirect("/wp-login.php?redirect_to=%2Fwp-admin%2F&reauth=1", 302));
  app.get("/wp-admin/*", (c) =>
    c.redirect(
      `/wp-login.php?redirect_to=${encodeURIComponent(new URL(c.req.url).pathname)}&reauth=1`,
      302,
    ),
  );

  app.get("/xmlrpc.php", (c) => c.text("XML-RPC server accepts POST requests only.", 405));
  app.post("/xmlrpc.php", async (c) => {
    const body = await c.req.text().catch(() => "");
    // wp.getUsersBlogs などの最初の2つの文字列が、試されたユーザー名とパスワード
    const strings = [...body.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1] ?? "");
    if (strings.length >= 2) {
      c.set("login", {
        username: clip(strings[0] as string, LIMITS.short),
        password: clip(strings[1] as string, LIMITS.short),
      });
    }
    c.header("Content-Type", "text/xml; charset=UTF-8");
    return c.body(xmlrpcFault(403, "ユーザー名またはパスワードが間違っています。"));
  });

  app.get("/wp-json", (c) => c.redirect("/wp-json/", 301));
  app.get("/wp-json/", (c) =>
    c.json({
      name: SITE_NAME,
      description: "24歳、学生です。屋上あります。",
      url: "",
      namespaces: ["oembed/1.0", "wp/v2"],
    }),
  );
  app.get("/wp-json/wp/v2/users", (c) =>
    c.json([
      {
        id: 1,
        name: "admin",
        slug: "admin",
        description: "管理人（迫真）",
        link: "/author/admin/",
      },
      {
        id: 2,
        name: "田所",
        slug: "tadokoro",
        description: "24歳、学生です",
        link: "/author/tadokoro/",
      },
      {
        id: 3,
        name: "淫夢くん",
        slug: "inmukun",
        description: "ガッツポーズが得意です",
        link: "/author/inmukun/",
      },
      {
        id: 4,
        name: "MUR",
        slug: "mur",
        description: "夜中腹減んないすか？",
        link: "/author/mur/",
      },
      { id: 5, name: "KMR", slug: "kmr", description: "やりますねぇ！", link: "/author/kmr/" },
      { id: 6, name: "遠野", slug: "tono", description: "後輩です", link: "/author/tono/" },
    ]),
  );

  app.notFound((c) => c.html(notFoundPage(), 404));
  app.onError((_error, c) => c.html(serverErrorPage(), 500));

  return app;
}
