import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backfillRollups, DB_SCHEMA_SQL, parseExcludeSources } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createViewerApp } from "./app.ts";
import { readSummary } from "./summary.ts";
import { readDbUsage } from "./usage.ts";

/** 今の時刻。日本時間で 2026-11-29 12:00。 */
const NOW = new Date("2026-11-29T03:00:00.000Z");

/** 片付けるもの。 */
const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダの中の、DB のファイルの場所。ファイルはまだ作らない。 */
function tempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-viewer-"));
  dirs.push(dir);
  return path.join(dir, "attacks.sqlite");
}

/** 記録 1 件。detail には罠ごとの項目を入れる。 */
type Row = {
  trap: string;
  startedAt: string;
  heldMs: number;
  sourceIp: string;
  detail: Record<string, unknown>;
  /** 記録係が割り出した場所（国と回線の持ち主）。無ければ割り出せなかった記録 */
  geo?: { country: string; asOrg: string };
};

/**
 * 記録係と同じ表を一時フォルダに作って記録を入れ、本番と同じく読むだけの口で開いた DB を返す。
 * 集計表は、記録係が前からある DB を開いたときと同じ数え直し（backfillRollups）で埋める。
 * 書き手は WAL のまま開きっぱなしにして、記録係が動いている最中に読むのと同じ形にする。
 * @param rows 記録
 * @param sourceDays 送り元と日ごとの件数（送り元・日・中身ごとためた数・数だけ数えた数）
 * @param excludeSources 記録係が集計表に入れない送り元（記録係の EXCLUDE_SOURCES）
 */
function setupDb(
  rows: Row[],
  sourceDays: [string, string, number, number][] = [],
  excludeSources: readonly string[] = [],
) {
  const file = tempDbPath();
  const writer = new DatabaseSync(file);
  dbs.push(writer);
  writer.exec("PRAGMA journal_mode = WAL");
  writer.exec(DB_SCHEMA_SQL);
  const insert = writer.prepare(
    "INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail, country, as_org) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  // 1 件ずつ書き終えると遅いので、まとめて 1 つのまとまりで書く（記録の多いテストが時間切れにならないように）
  writer.exec("BEGIN");
  for (const row of rows) {
    const endedAt = new Date(Date.parse(row.startedAt) + row.heldMs).toISOString();
    insert.run(
      row.trap,
      row.startedAt,
      endedAt,
      row.sourceIp,
      40000,
      JSON.stringify(row.detail),
      row.geo?.country ?? null,
      row.geo?.asOrg ?? null,
    );
  }
  const addDay = writer.prepare(
    "INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const [key, day, stored, counted] of sourceDays) {
    addDay.run(key, day, stored, counted, `${day}T00:00:00.000Z`);
  }
  backfillRollups(writer, { excludeSources });
  writer.exec("COMMIT");
  const reader = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  dbs.push(reader);
  return { file, writer, reader };
}

/** 偽 WordPress の記録の detail。 */
function wp(
  method: string,
  pathname: string,
  login: { username: string; password: string } | null = null,
  userAgent: string | null = "Mozilla/5.0",
) {
  return { method, path: pathname, userAgent, status: 200, fakeRecords: 0, login };
}

/** よくある来客の記録。 */
const ROWS: Row[] = [
  // 日本時間 11/29 09:30
  {
    trap: "wordpress",
    startedAt: "2026-11-29T00:30:00.000Z",
    heldMs: 1500,
    sourceIp: "203.0.113.1",
    detail: wp(
      "POST",
      "/wp-login.php",
      { username: "admin", password: "123456" },
      "python-requests/2.32",
    ),
    geo: { country: "US", asOrg: "Google LLC" },
  },
  // 日本時間 11/29 10:00
  {
    trap: "wordpress",
    startedAt: "2026-11-29T01:00:00.000Z",
    heldMs: 200,
    sourceIp: "203.0.113.1",
    detail: wp("GET", "/"),
    geo: { country: "US", asOrg: "Google LLC" },
  },
  // 日本時間 11/28 23:00（昨日）
  {
    trap: "wordpress",
    startedAt: "2026-11-28T14:00:00.000Z",
    heldMs: 1000,
    sourceIp: "198.51.100.2",
    detail: wp("POST", "/wp-login.php", { username: "admin", password: "123456" }),
    geo: { country: "JP", asOrg: "NTT Communications" },
  },
  // 日本時間 11/29 11:00。今はもう無い罠の記録（ページは名前のまま出す）。HTTP でなくても、ログインを試していれば数える
  {
    trap: "retired-trap",
    startedAt: "2026-11-29T02:00:00.000Z",
    heldMs: 5 * 60_000,
    sourceIp: "192.0.2.3",
    detail: { login: { username: "root", password: "root" } },
  },
  // 日本時間 11/29 00:00 ちょうど（今日の始まり）
  {
    trap: "ssh-tarpit",
    startedAt: "2026-11-28T15:00:00.000Z",
    heldMs: 60 * 60_000,
    sourceIp: "192.0.2.4",
    detail: {},
    geo: { country: "CN", asOrg: "Chinanet" },
  },
];

/** ページを開いて HTML を返す。 */
async function page(app: ReturnType<typeof createViewerApp>): Promise<string> {
  const res = await app.request("/");
  expect(res.status).toBe(200);
  return res.text();
}

describe("来客名簿のページ", () => {
  it("大きな数字・罠ごとの内訳・上限を超えた件数を出す", async () => {
    const { reader } = setupDb(ROWS, [["203.0.113.1", "2026-11-29", 2, 7]]);
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary).toMatchObject({
      total: 5,
      // 昨日（日本時間）の 1 件を除く。日本時間の 0 時ちょうどは今日に入る
      today: 4,
      sources: 4,
      heldMs: 1500 + 200 + 1000 + 5 * 60_000 + 60 * 60_000,
      overflowCounted: 7,
      byTrap: [
        { trap: "wordpress", count: 3, heldMs: 2700 },
        { trap: "retired-trap", count: 1, heldMs: 5 * 60_000 },
        { trap: "ssh-tarpit", count: 1, heldMs: 60 * 60_000 },
      ],
    });

    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(html).toContain('<meta http-equiv="refresh" content="30" />');
    expect(html).toContain("<title>野獣邸 来客名簿</title>");
    expect(html).toContain('これまでの来客</span><span class="num">5</span>');
    expect(html).toContain('今日の来客（日本時間）</span><span class="num">4</span>');
    expect(html).toContain('送り元の数</span><span class="num">4</span>');
    expect(html).toContain('奪った時間（迫真）</span><span class="num">1時間5分2秒</span>');
    expect(html).toContain('（やりますねぇ）</span><span class="num">7</span>');
    expect(html).toContain(
      '<td>偽 WordPress</td><td class="n">3</td><td class="n">0時間0分2秒</td>',
    );
    expect(html).toContain('最終更新 <span class="mono">2026-11-29 12:00:00</span>');
  });

  it("ログインとページの番付を、多い順に出す", async () => {
    const { reader } = setupDb(ROWS);
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary?.logins).toEqual([
      { username: "admin", password: "123456", count: 2 },
      { username: "root", password: "root", count: 1 },
    ]);
    expect(summary?.paths).toEqual([
      { method: "POST", path: "/wp-login.php", count: 2 },
      { method: "GET", path: "/", count: 1 },
    ]);

    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(html).toContain(
      '<td class="n">1</td><td class="mono">admin</td><td class="mono">123456</td><td class="n">2</td>',
    );
    expect(html).toContain(
      '<td class="n">1</td><td class="mono">POST</td><td class="mono">/wp-login.php</td><td class="n">2</td>',
    );
  });

  it("来客の国と回線を出し、国の番付を件数の多い順に出す", async () => {
    const { reader } = setupDb(ROWS);
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary?.countries).toEqual([
      { country: "US", count: 2, sources: 1 },
      { country: "CN", count: 1, sources: 1 },
      { country: "JP", count: 1, sources: 1 },
    ]);
    // 割り出せなかった記録（住所録を入れる前の記録など）は、国も回線も空
    expect(summary?.recent[0]).toMatchObject({ trap: "retired-trap", country: null, asOrg: null });
    expect(summary?.recent[1]).toMatchObject({ country: "US", asOrg: "Google LLC" });

    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(html).toContain("<h2>どこの国から来たか</h2>");
    expect(html).toContain(
      '<td title="US">アメリカ合衆国</td><td class="n">2</td><td class="n">1</td>',
    );
    expect(html).toContain('<td title="CN">中国</td>');
    expect(html).toContain('<td title="Google LLC">Google LLC</td>');
    expect(html).toContain('<td title="">—</td>');
  });

  it("国の分かる来客がまだいなければ、国の番付の代わりにそう出す", async () => {
    const { reader } = setupDb([ROWS[3] as Row]);
    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(html).toContain("まだ国の分かる来客はいません");
  });

  it("番付は上位 20 までにする", async () => {
    const rows: Row[] = Array.from({ length: 25 }, (_, i) => ({
      trap: "wordpress",
      startedAt: "2026-11-29T00:00:00.000Z",
      heldMs: 10,
      sourceIp: "203.0.113.1",
      detail: wp("POST", `/page-${i}`, { username: `user-${i}`, password: "pw" }),
    }));
    const { reader } = setupDb(rows);
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary?.logins).toHaveLength(20);
    expect(summary?.paths).toHaveLength(20);
  });

  it("新しい来客を、新しい順に 100 件まで、日本時間で出す", async () => {
    const { reader } = setupDb(ROWS);
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary?.recent.map((visit) => visit.trap)).toEqual([
      "retired-trap",
      "wordpress",
      "wordpress",
      "ssh-tarpit",
      "wordpress",
    ]);
    expect(summary?.recent[0]).toMatchObject({
      sourceIp: "192.0.2.3",
      method: null,
      path: null,
      userAgent: null,
      heldMs: 5 * 60_000,
      label: "攻撃",
    });

    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    const times = [
      "2026-11-29 11:00:00",
      "2026-11-29 10:00:00",
      "2026-11-29 09:30:00",
      "2026-11-29 00:00:00",
      "2026-11-28 23:00:00",
    ].map((time) => html.indexOf(`<td class="mono">${time}</td>`));
    expect(times.every((index) => index >= 0)).toBe(true);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(html).toContain('<td class="mono" title="POST /wp-login.php">POST /wp-login.php</td>');
    expect(html).toContain('<td class="n">1.5秒</td>');
    expect(html).toContain('<span class="tag tag-attack">攻撃</span>');
    expect(html).toContain('<span class="tag tag-scout">下見</span>');

    const many: Row[] = Array.from({ length: 110 }, (_, i) => ({
      trap: "wordpress",
      startedAt: new Date(Date.parse("2026-11-29T00:00:00.000Z") + i * 1000).toISOString(),
      heldMs: 10,
      sourceIp: "203.0.113.1",
      detail: wp("GET", "/"),
    }));
    const { reader: manyReader } = setupDb(many);
    const recent = readSummary(manyReader, { now: NOW, excludeSources: [] })?.recent ?? [];
    expect(recent).toHaveLength(100);
    expect(recent[0]?.startedAt).toBe("2026-11-29T00:01:49.000Z");
    expect(recent[99]?.startedAt).toBe("2026-11-29T00:00:10.000Z");
  });

  it("繰り返しを 1 行にまとめた来客は「×回数」で出し、長さは全部の回の合計、最後の回の時刻は title に入れる", async () => {
    const { writer, reader } = setupDb(ROWS);
    const app = createViewerApp({ openDb: () => reader, now: () => NOW });
    // まとめていなければ、回数は出さない
    expect(await page(app)).not.toContain('class="repeat');

    // 日本時間 11/29 10:00 の GET / を、12 回の繰り返しにする（1 回目 200 ミリ秒、2 回目から合わせて 1,800 ミリ秒）
    writer.exec(`
      UPDATE attacks SET repeat_count = 12, repeat_held_ms = 1800, last_ended_at = '2026-11-29T01:40:00.000Z'
      WHERE started_at = '2026-11-29T01:00:00.000Z'
    `);
    const visit = readSummary(reader, { now: NOW, excludeSources: [] })?.recent[1];
    expect(visit).toMatchObject({
      startedAt: "2026-11-29T01:00:00.000Z",
      repeatCount: 12,
      heldMs: 2000,
      lastEndedAt: "2026-11-29T01:40:00.000Z",
    });
    const html = await page(app);
    expect(html).toContain(
      '<span class="tag tag-scout">下見</span> <span class="repeat mono" title="最後は 2026-11-29 10:40:00（日本時間）">×12</span>',
    );
    expect(html).toContain('<td class="n">2.0秒</td>');
  });

  it("長い道具の名前は切り、全体は title に入れる", async () => {
    const longAgent = `Mozilla/5.0 ${"x".repeat(200)}`;
    const { reader } = setupDb([
      {
        trap: "wordpress",
        startedAt: "2026-11-29T00:00:00.000Z",
        heldMs: 10,
        sourceIp: "203.0.113.1",
        detail: wp("GET", "/robots.txt", null, longAgent),
      },
    ]);
    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(html).toContain(`title="${longAgent}">${longAgent.slice(0, 59)}…</td>`);
  });

  it("攻撃者が送った文字は、エスケープしてから出す", async () => {
    const evil = {
      path: '/<script>alert("path")</script>?q=<img src=x onerror=alert(1)>',
      username: "<script>alert('user')</script>",
      password: '"><svg onload=alert(1)>',
      userAgent: "</td><script>alert('ua')</script>",
    };
    const { reader } = setupDb([
      {
        trap: "wordpress",
        startedAt: "2026-11-29T00:00:00.000Z",
        heldMs: 10,
        sourceIp: "203.0.113.1",
        detail: wp(
          "POST",
          evil.path,
          { username: evil.username, password: evil.password },
          evil.userAgent,
        ),
      },
    ]);
    const html = await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    // ページは自前のスクリプトを持たないので、<script> が 1 つでもあれば漏れている
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<svg/i);
    expect(html).toContain("&lt;script&gt;alert(&#39;user&#39;)&lt;/script&gt;");
    expect(html).toContain("&quot;&gt;&lt;svg onload=alert(1)&gt;");
    expect(html).toContain("&lt;/td&gt;&lt;script&gt;alert(&#39;ua&#39;)&lt;/script&gt;");
    expect(html).toContain("/&lt;script&gt;alert(&quot;path&quot;)&lt;/script&gt;");
  });

  it("万一漏れても動かないよう、スクリプトと外の読み込みを止める見出しを付ける", async () => {
    const res = await createViewerApp({ openDb: () => null }).request("/");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("script-src");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("除ける送り元は、どの数字・番付・一覧にも数えない", async () => {
    const mine = "2001:db8:0:1::99";
    // 書き方の違う IPv6 も、記録と同じ書き方にそろえて除ける
    const excludeSources = parseExcludeSources(" 192.0.2.99 , 2001:DB8:0:1:0:0:0:99,");
    // 数字と番付は、記録係が除ける送り元を集計表に入れないことで除く。一覧と上限を超えた件数は、名簿の側で除く
    const { reader } = setupDb(
      [
        ...ROWS,
        {
          trap: "wordpress",
          startedAt: "2026-11-29T02:30:00.000Z",
          heldMs: 99_000,
          sourceIp: "192.0.2.99",
          detail: wp(
            "POST",
            "/my-own-test",
            { username: "tester", password: "tester-pw" },
            "my-test-agent",
          ),
        },
        {
          trap: "retired-trap",
          startedAt: "2026-11-29T02:40:00.000Z",
          heldMs: 99_000,
          sourceIp: mine,
          detail: { login: { username: "tester6", password: "tester6-pw" } },
        },
      ],
      [
        ["203.0.113.1", "2026-11-29", 2, 7],
        ["192.0.2.99", "2026-11-29", 1, 1000],
        ["2001:db8:0:1::/64", "2026-11-29", 1, 2000],
      ],
      excludeSources,
    );
    const summary = readSummary(reader, { now: NOW, excludeSources });
    expect(summary).toMatchObject({
      total: 5,
      today: 4,
      sources: 4,
      heldMs: 1500 + 200 + 1000 + 5 * 60_000 + 60 * 60_000,
      overflowCounted: 7,
    });

    const html = await page(
      createViewerApp({ openDb: () => reader, now: () => NOW, excludeSources }),
    );
    for (const text of ["192.0.2.99", mine, "my-own-test", "tester", "my-test-agent"]) {
      expect(html).not.toContain(text);
    }
    expect(html).toContain('これまでの来客</span><span class="num">5</span>');
  });

  it("DB のファイルがまだ無いときは、落ちずに「まだ来客なし」と出す", async () => {
    const html = await page(createViewerApp({ openDb: () => null, now: () => NOW }));
    expect(html).toContain("まだ来客なし");
  });

  it("表がまだ無いときも、落ちずに「まだ来客なし」と出す", async () => {
    const file = tempDbPath();
    const empty = new DatabaseSync(file);
    dbs.push(empty);
    expect(readSummary(empty, { now: NOW, excludeSources: [] })).toBeNull();
    expect(empty.isTransaction).toBe(false);
    const html = await page(createViewerApp({ openDb: () => empty, now: () => NOW }));
    expect(html).toContain("まだ来客なし");
  });

  it("記録がまだ 1 件も無いときは「まだ来客なし」と出し、上限を超えた分があればそれだけ出す", async () => {
    const { reader } = setupDb([]);
    expect(await page(createViewerApp({ openDb: () => reader, now: () => NOW }))).toContain(
      "まだ来客なし",
    );
    expect(await page(createViewerApp({ openDb: () => reader, now: () => NOW }))).not.toContain(
      "やりますねぇ",
    );

    const { reader: overflowOnly } = setupDb([], [["203.0.113.1", "2026-11-29", 0, 3]]);
    const html = await page(createViewerApp({ openDb: () => overflowOnly, now: () => NOW }));
    expect(html).toContain("まだ来客なし");
    expect(html).toContain('（やりますねぇ）</span><span class="num">3</span>');
  });

  it("表が無い以外のエラーは握りつぶさない", async () => {
    const { reader } = setupDb(ROWS);
    reader.close();
    expect(() => readSummary(reader, { now: NOW, excludeSources: [] })).toThrow();
    const res = await createViewerApp({ openDb: () => reader, now: () => NOW }).request("/");
    expect(res.status).toBe(500);
  });

  it("DB を書き換えない", async () => {
    const { writer, reader } = setupDb(ROWS);
    const before = writer.prepare("SELECT count(*) AS n FROM attacks").get();
    await page(createViewerApp({ openDb: () => reader, now: () => NOW }));
    expect(writer.prepare("SELECT count(*) AS n FROM attacks").get()).toEqual(before);
    expect(() => reader.exec("DELETE FROM attacks")).toThrow(/readonly/);
  });
});

describe("GET /health", () => {
  it("{ ok: true } を返す", async () => {
    const res = await createViewerApp({ openDb: () => null }).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("集計表から読む数字", () => {
  /** 生の記録の多い・少ないにかかわらない、ページに出す数字と番付（新しい来客の一覧を除いたもの）。 */
  function numbers(reader: DatabaseSync) {
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary).not.toBeNull();
    const { recent: _recent, ...rest } = summary as NonNullable<typeof summary>;
    return rest;
  }

  it("古い生の記録を消しても、ページの数字と番付は変わらない", async () => {
    const { writer, reader } = setupDb(ROWS, [["203.0.113.1", "2026-11-29", 2, 7]]);
    const before = numbers(reader);
    const app = createViewerApp({ openDb: () => reader, now: () => NOW });
    const beforeHtml = await page(app);

    // 満杯が近づいて、古い生の記録を DB から消したとき（日本時間で今日より前のものと、今日の早い分）
    writer.exec("DELETE FROM attacks WHERE started_at < '2026-11-29T01:00:00.000Z'");
    expect(writer.prepare("SELECT count(*) AS n FROM attacks").get()).toEqual({ n: 2 });

    expect(numbers(reader)).toEqual(before);
    const afterHtml = await page(app);
    for (const text of [
      'これまでの来客</span><span class="num">5</span>',
      '今日の来客（日本時間）</span><span class="num">4</span>',
      '送り元の数</span><span class="num">4</span>',
      '奪った時間（迫真）</span><span class="num">1時間5分2秒</span>',
      '<td title="JP">日本</td><td class="n">1</td><td class="n">1</td>',
      '<td class="mono">admin</td><td class="mono">123456</td><td class="n">2</td>',
    ]) {
      expect(beforeHtml).toContain(text);
      expect(afterHtml).toContain(text);
    }
    // 新しい来客の一覧だけは生の記録を読むので、消した分は出なくなる
    expect(afterHtml).not.toContain('<td class="mono">2026-11-28 23:00:00</td>');
  });

  it("集計表が行の数の上限に達して入れられなかった分は、番付に混ぜずに断り書きで出す", async () => {
    const { writer, reader } = setupDb(ROWS);
    const app = createViewerApp({ openDb: () => reader, now: () => NOW });
    expect(await page(app)).not.toContain("その他（上限を超えた分）");

    writer.exec(
      "INSERT INTO rollup_spill (name, count) VALUES ('rollup_logins', 1234), ('rollup_sources', 5)",
    );
    const summary = readSummary(reader, { now: NOW, excludeSources: [] });
    expect(summary?.spilled).toEqual({ sources: 5, logins: 1234, paths: 0 });
    // 番付と送り元の数は、表にある分だけ
    expect(summary?.logins).toHaveLength(2);
    expect(summary?.sources).toBe(4);
    const html = await page(app);
    expect(html).toContain(
      "その他（上限を超えた分）: 1,234 件。ログインの表が上限の行数に達したあとに来た新しい値は、番付に入っていません",
    );
    expect(html).toContain(
      "その他（上限を超えた分）: 5 件。送り元の表が上限の行数に達したあとに来た新しい値は、送り元の数に入っていません",
    );
    expect(html).not.toContain("ページの表が上限");
  });

  it("1 日の総数の上限に届いた日を、新しい順に出す。届いた日が無ければ出さない", async () => {
    const { writer, reader } = setupDb(ROWS);
    const app = createViewerApp({ openDb: () => reader, now: () => NOW });
    const first = await page(app);
    expect(first).not.toContain("総数の上限に届いた日");
    expect(first).not.toContain("上限を超えて数だけ数えた分も");

    writer.exec(`
      INSERT INTO daily_totals (day, stored, over_source, over_total) VALUES
        ('2026-11-27', 300000, 0, 1234),
        ('2026-11-28', 120000, 5, 0),
        ('2026-11-29', 300000, 0, 56);
      INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES
        ('203.0.113.1', '2026-11-29', 2, 1295, '2026-11-29T00:00:00.000Z');
    `);
    expect(readSummary(reader, { now: NOW, excludeSources: [] })?.cappedDays).toEqual([
      { day: "2026-11-29", counted: 56 },
      { day: "2026-11-27", counted: 1234 },
    ]);
    const html = await page(app);
    expect(html).toContain(
      '1 日にためる記録の総数の上限に届いた日（UTC）: <span class="mono">2026-11-29</span>（数だけ数えた分 56 件）、<span class="mono">2026-11-27</span>（数だけ数えた分 1,234 件）',
    );
    expect(html).toContain("上限を超えて数だけ数えた分も、これまでの来客");
  });

  it("DB が満杯に近かったので数だけ数えた件数と、最後にそうなった日を出す。一度も無ければ出さない", async () => {
    const { writer, reader } = setupDb(ROWS);
    const app = createViewerApp({ openDb: () => reader, now: () => NOW });
    expect(readSummary(reader, { now: NOW, excludeSources: [] })?.usageStopped).toEqual({
      counted: 0,
      lastDay: null,
    });
    expect(await page(app)).not.toContain("満杯に近かった");

    writer.exec(`
      INSERT INTO daily_totals (day, stored, over_source, over_total, over_usage) VALUES
        ('2026-11-27', 10, 0, 0, 1500),
        ('2026-11-28', 10, 0, 0, 0),
        ('2026-11-29', 10, 0, 0, 34);
    `);
    expect(readSummary(reader, { now: NOW, excludeSources: [] })?.usageStopped).toEqual({
      counted: 1534,
      lastDay: "2026-11-29",
    });
    const html = await page(app);
    expect(html).toContain(
      '記録の置き場が満杯に近かった（記録係の RAW_STOP_RATIO の線を超えていた）ので、中身をためずに数だけ数えた分: 1,534 件（最後は <span class="mono">2026-11-29</span>（UTC））',
    );
    expect(html).toContain("上限を超えて数だけ数えた分も、これまでの来客");
  });

  it("総数の上限に届いた日の件数は、自分たちの試しの分も含むことを断る", async () => {
    const excludeSources = ["192.0.2.99"];
    const { writer, reader } = setupDb(ROWS, [], excludeSources);
    // 総数の上限を超えた 10 件のうち、3 件は自分たちの試し（除ける送り元）から
    writer.exec(`
      INSERT INTO daily_totals (day, stored, over_source, over_total) VALUES ('2026-11-29', 5, 0, 10);
      INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES
        ('203.0.113.1', '2026-11-29', 2, 7, '2026-11-29T00:00:00.000Z'),
        ('192.0.2.99', '2026-11-29', 0, 3, '2026-11-29T00:00:00.000Z');
    `);
    const summary = readSummary(reader, { now: NOW, excludeSources });
    // 札の数は自分たちの試しを除き、届いた日の数は除かない
    expect(summary?.overflowCounted).toBe(7);
    expect(summary?.cappedDays).toEqual([{ day: "2026-11-29", counted: 10 }]);
    const html = await page(
      createViewerApp({ openDb: () => reader, now: () => NOW, excludeSources }),
    );
    expect(html).toContain('（やりますねぇ）</span><span class="num">7</span>');
    expect(html).toContain("（数だけ数えた分 10 件）。");
    expect(html).toContain(
      "自分たちの試し（除ける送り元）の分も数えています。このため、上の「上限を超えて数だけ数えた分」（自分たちの試しを除いた数）と合わないことがあります",
    );
  });

  it("集計表をまだ作っていない古い DB では、落ちずに「まだ来客なし」と出す", async () => {
    const { writer, reader } = setupDb(ROWS);
    writer.exec("DROP TABLE rollup_hours");
    expect(readSummary(reader, { now: NOW, excludeSources: [] })).toBeNull();
    expect(await page(createViewerApp({ openDb: () => reader, now: () => NOW }))).toContain(
      "まだ来客なし",
    );
  });
});

describe("満杯メーター", () => {
  it("DB の中で使っているページと WAL の一時ファイルの大きさを合わせて、上限と並べて出す", async () => {
    const { file, writer, reader } = setupDb(ROWS);
    const usage = readDbUsage(reader, file, 10 * 1024 ** 3);
    expect(usage.maxBytes).toBe(10 * 1024 ** 3);
    const get = (sql: string) => Object.values(writer.prepare(sql).get() ?? {})[0] as number;
    const pages = get("PRAGMA page_count") - get("PRAGMA freelist_count");
    // 書き手が開いたままなので、書いた分は WAL の一時ファイルにもある
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
    expect(usage.usedBytes).toBe(pages * get("PRAGMA page_size") + statSync(`${file}-wal`).size);

    const html = await page(
      createViewerApp({
        openDb: () => reader,
        now: () => NOW,
        usage: () => ({ usedBytes: 32 * 1024, maxBytes: 10 * 1024 ** 3 }),
      }),
    );
    expect(html).toContain(
      '<div class="card usage-ok"><span class="k">記録の置き場</span><span class="num">0.0%</span>',
    );
    expect(html).toContain('<span class="of">32 KiB / 10 GiB</span>');
  });

  it("古い記録を消すと、ファイルは縮まなくても使い具合は下がる", () => {
    const big: Row[] = Array.from({ length: 2000 }, (_, i) => ({
      trap: "wordpress",
      startedAt: new Date(Date.parse("2026-11-01T00:00:00.000Z") + i * 1000).toISOString(),
      heldMs: 10,
      sourceIp: "203.0.113.1",
      // 集計表に入らない道具の名前を長くして、生の記録だけを大きくする
      detail: wp("GET", "/", null, `${"x".repeat(1000)}/${i}`),
    }));
    const { file, writer, reader } = setupDb(big);
    // WAL の一時ファイルの分を本体に書き戻して空にし、本体の中の使い具合だけを比べる
    const checkpoint = () => writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    checkpoint();
    const before = readDbUsage(reader, file, 1024 ** 3).usedBytes;
    const fileBefore = statSync(file).size;

    writer.exec("DELETE FROM attacks");
    checkpoint();
    const after = readDbUsage(reader, file, 1024 ** 3).usedBytes;
    // 消した分のページは空きになるだけで、ファイルの大きさは変わらない
    expect(statSync(file).size).toBe(fileBefore);
    expect(after).toBeLessThan(before / 2);
  });

  it("DB のファイルがまだ無ければ測らず、メーターを出さない", async () => {
    const html = await page(createViewerApp({ openDb: () => null, now: () => NOW }));
    expect(html).not.toContain("記録の置き場");
  });

  it("来客がまだいなくても、メーターは出す", async () => {
    const html = await page(
      createViewerApp({
        openDb: () => null,
        now: () => NOW,
        usage: () => ({ usedBytes: 950, maxBytes: 1000 }),
      }),
    );
    expect(html).toContain("まだ来客なし");
    expect(html).toContain(
      '<div class="card usage-full"><span class="k">記録の置き場（9 割を超えました。もうすぐ満杯）</span><span class="num">95.0%</span>',
    );
    expect(html).toContain('<span style="width:95.0%"></span>');
  });
});
