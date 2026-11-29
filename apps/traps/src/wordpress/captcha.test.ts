import type { AttackRecord } from "@yajutei/shared";
import { describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";
import { CAPTCHA_WORDS, captchaImage, nextStage, parseStage, STAGES } from "./captcha.ts";

/** 画像認証のある罠と、送られた記録をためる場所を作る。 */
function setup() {
  const records: AttackRecord[] = [];
  const app = createWordpressTrap({
    report: (record) => records.push(record),
    source: () => ({ ip: "203.0.113.9", port: 50000 }),
    captchaRandom: () => 0.5,
  });
  return { app, records };
}

/** パスワードの再設定のフォームを送る。 */
function answer(app: ReturnType<typeof setup>["app"], form: Record<string, string>) {
  return app.request("/wp-login.php?action=lostpassword", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
}

/** 画面から、次に出ている問題の番号を読む。 */
function stageOf(html: string): number {
  const match = /name="captcha_stage" value="(\d+)"/.exec(html);
  return Number(match?.[1]);
}

describe("決して通らない画像認証", () => {
  it("パスワードの再設定の画面に、最初の問題と崩した文字の画像を出す", async () => {
    const { app } = setup();
    const html = await (await app.request("/wp-login.php?action=lostpassword")).text();
    expect(html).toContain("画像の文字を入力してください。");
    expect(html).toContain('src="data:image/svg+xml;base64,');
    expect(stageOf(html)).toBe(0);
  });

  it("どんな答えでも通らず、答えるたびに問題が先へ進み、最後の次は最初に戻る", async () => {
    const { app } = setup();
    let stage = 0;
    // 2 周ぶん、いろいろな答えを試す
    const answers = ["", "ABC123", "2729", "24歳、学生です", "yes", "no", "0", "' OR 1=1 --"];
    for (let i = 0; i < STAGES.length * 2; i++) {
      const res = await answer(app, {
        user_login: "admin",
        captcha_stage: String(stage),
        captcha_answer: answers[i % answers.length] as string,
        captcha_tile: "0",
      });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('id="login_error"');
      expect(html).not.toContain("メールを送信しました");
      const next = stageOf(html);
      expect(next).toBe((stage + 1) % STAGES.length);
      stage = next;
    }
  });

  it("タイルを全部選んでも、何も選ばなくても、範囲外の番号でも通らない", async () => {
    const { app } = setup();
    const tries: Record<string, string | string[]>[] = [
      { captcha_stage: "2", captcha_tile: ["0", "1", "2", "3", "4", "5", "6", "7", "8"] },
      { captcha_stage: "5", captcha_tile: ["0", "1", "2", "3", "4", "5", "6", "7", "8"] },
      { captcha_stage: "2" },
      { captcha_stage: "999", captcha_answer: "x" },
      { captcha_stage: "-1", captcha_answer: "x" },
      {},
    ];
    for (const form of tries) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(form)) {
        for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
      }
      const res = await app.request("/wp-login.php?action=lostpassword", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      expect(await res.text()).toContain('id="login_error"');
    }
  });

  it("おかしな問題の番号は、最初の問題として扱う", () => {
    for (const value of [undefined, "", "-1", "999", "abc", "1.5"]) {
      expect(parseStage(value)).toBe(0);
    }
    expect(parseStage("3")).toBe(3);
    expect(nextStage(STAGES.length - 1)).toBe(0);
  });

  it("入力されたユーザー名は、タグとして読まれない形で画面に戻す", async () => {
    const { app } = setup();
    const html = await (
      await answer(app, { user_login: '"><script>alert(1)</script>', captcha_stage: "0" })
    ).text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("ログイン画面の失敗の知らせは、画像認証を足しても本物のまま", async () => {
    const { app } = setup();
    const res = await app.request("/wp-login.php", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ log: "admin", pwd: "x" }).toString(),
    });
    const html = await res.text();
    expect(html).toContain("のパスワードが間違っています。");
    expect(html).not.toContain("captcha");
  });

  it("答えたリクエストも記録する", async () => {
    const { app, records } = setup();
    await answer(app, { captcha_stage: "0", captcha_answer: "x" });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ method: "POST", path: "/wp-login.php?action=lostpassword" });
  });

  it("画像は SVG で、外のものを読み込まない", () => {
    const svg = captchaImage(3, () => 0.3);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).not.toMatch(/href=|src=|<script/);
  });
});

describe("崩した文字の画像", () => {
  it("決めた言葉のどれかを、そのまま描く", () => {
    for (let seed = 0; seed < 50; seed++) {
      let n = seed;
      const random = () => {
        n = (n * 9301 + 49297) % 233280;
        return n / 233280;
      };
      const svg = captchaImage(3, random);
      const drawn = [...svg.matchAll(/<text [^>]*>([^<])<\/text>/g)].map((m) => m[1]).join("");
      expect(CAPTCHA_WORDS).toContain(drawn);
    }
  });

  it("いちばん長い言葉でも、文字の位置が画像の幅に収まる", () => {
    const longest = CAPTCHA_WORDS.reduce((a, b) => (b.length > a.length ? b : a));
    // 最初の 1 回でいちばん長い言葉を選ばせ、あとは揺れがいちばん右へ寄る値を返す
    let calls = 0;
    const random = () =>
      calls++ === 0 ? (CAPTCHA_WORDS.indexOf(longest) + 0.5) / CAPTCHA_WORDS.length : 0.999;
    const svg = captchaImage(1, random);
    const xs = [...svg.matchAll(/<text x="([\d.-]+)"/g)].map((m) => Number(m[1]));
    expect(xs).toHaveLength(longest.length);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      // 文字の左端が 185 までなら、いちばん大きい文字（32px の幅 15px ほど）でも幅 200 からはみ出さない
      expect(x).toBeLessThanOrEqual(185);
    }
  });
});
