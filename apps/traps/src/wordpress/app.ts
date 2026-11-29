import { LIMITS, type WordpressAttack } from "@yajutei/shared";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Reporter } from "../recorder-client.ts";
import {
  homePage,
  loginError,
  loginPage,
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

/** リクエストごとに、記録に足す中身を置いておく場所。 */
type Variables = { login: WordpressAttack["login"] };

/**
 * 偽 WordPress の罠を組み立てる。どのリクエストにも WordPress らしい応答を返し、1件ずつ記録係へ送る。
 * ログインは決して成功しない。
 * @param options 組み立てに要るもの
 * @returns Hono のアプリ
 */
export function createWordpressTrap(options: WordpressTrapOptions): Hono<{ Variables: Variables }> {
  const { report, source, now = () => new Date() } = options;
  const app = new Hono<{ Variables: Variables }>();

  // すべてのリクエストを記録し、本物らしい見出しを付ける
  app.use(async (c, next) => {
    const startedAt = now();
    c.set("login", null);
    await next();
    c.header("Server", SERVER_HEADER);
    c.header("X-Powered-By", POWERED_BY_HEADER);
    // 送り元が分からないものは、記録すると集計が歪むので送らない
    const from = source(c);
    if (from === null) return;
    const { ip, port } = from;
    const url = new URL(c.req.url);
    report({
      trap: "wordpress",
      startedAt: startedAt.toISOString(),
      endedAt: now().toISOString(),
      sourceIp: ip,
      sourcePort: port,
      method: clip(c.req.method, 16),
      path: clip(`${url.pathname}${url.search}`, LIMITS.path),
      userAgent: (() => {
        const ua = c.req.header("user-agent");
        return ua === undefined ? null : clip(ua, LIMITS.userAgent);
      })(),
      status: c.res.status,
      fakeRecords: 0,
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

  app.get("/wp-login.php", (c) => c.html(loginPage()));
  app.post("/wp-login.php", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const username = typeof form.log === "string" ? form.log : "";
    const password = typeof form.pwd === "string" ? form.pwd : "";
    c.set("login", {
      username: clip(username, LIMITS.short),
      password: clip(password, LIMITS.short),
    });
    // 本物の WordPress と同じく、失敗しても 200 でログイン画面を返す
    return c.html(loginPage({ error: loginError(username), username }));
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
    c.json({ name: SITE_NAME, description: "", url: "", namespaces: ["oembed/1.0", "wp/v2"] }),
  );
  app.get("/wp-json/wp/v2/users", (c) =>
    c.json([
      { id: 1, name: "admin", slug: "admin", description: "", link: "/author/admin/" },
      {
        id: 2,
        name: "田所",
        slug: "tadokoro",
        description: "24歳、学生です",
        link: "/author/tadokoro/",
      },
      { id: 3, name: "淫夢くん", slug: "inmukun", description: "", link: "/author/inmukun/" },
      { id: 4, name: "MUR", slug: "mur", description: "", link: "/author/mur/" },
      { id: 5, name: "KMR", slug: "kmr", description: "", link: "/author/kmr/" },
      { id: 6, name: "遠野", slug: "tono", description: "", link: "/author/tono/" },
    ]),
  );

  app.notFound((c) => c.html(notFoundPage(), 404));
  app.onError((_error, c) => c.html(serverErrorPage(), 500));

  return app;
}
