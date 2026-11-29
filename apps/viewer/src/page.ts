/**
 * 来客名簿のページの HTML。管理者だけが見る画面なので、見出しには淫夢の冗談を少しだけ入れる。
 *
 * 名簿には攻撃者が送ってきた文字（叩いたページ・名前・合言葉・道具の名前）がそのまま入っている。
 * hono/html の html`...` は、埋め込んだ値を必ずエスケープするので、ここではそれだけを使って組み立てる。
 * raw() や、文字列をつないだ HTML は、攻撃者が送った文字には絶対に使わない（raw() はこのファイルで書いた CSS だけに使う）。
 */
import { html, raw } from "hono/html";
import type { Label } from "./label.ts";
import { JST_OFFSET_MS, type Summary, type Visit } from "./summary.ts";

/** html`...` で組み立てた HTML。埋め込んだ値はエスケープ済み。 */
type Html = ReturnType<typeof html>;

/** ページを読み直す間隔（秒）。 */
export const REFRESH_SECONDS = 30;
/** 一覧で、叩いたページを切る長さ（文字）。 */
const PATH_MAX = 80;
/** 一覧で、道具の名前を切る長さ（文字）。 */
const USER_AGENT_MAX = 60;
/** 一覧で、回線の持ち主を切る長さ（文字）。 */
const AS_ORG_MAX = 30;
/** 国の 2 文字を、日本語の国の名前にする。 */
const REGION_NAMES = new Intl.DisplayNames(["ja"], { type: "region" });
/** 番付で、名前・合言葉・叩いたページを切る長さ（文字）。 */
const RANK_TEXT_MAX = 80;

/** 罠の見せ名。知らない罠は、記録の名前のまま出す。 */
const TRAP_NAMES: Readonly<Record<string, string>> = {
  wordpress: "偽 WordPress",
  "ssh-tarpit": "SSH の時間稼ぎ",
};

/** 札ごとの見た目の名前（CSS のクラス）。 */
const LABEL_CLASSES: Readonly<Record<Label, string>> = {
  攻撃: "tag-attack",
  下見: "tag-scout",
  その他: "tag-other",
};

/** ページの見た目。暗い背景に、緑と水色に光る文字。外のフォントや画像は読み込まない。 */
const CSS = `
:root{color-scheme:dark;--bg:#04070a;--panel:#0a1218;--line:#16323a;--green:#39ff88;--cyan:#3de0ff;--dim:#6f8f96;--text:#c8f5e0;--red:#ff5c7a;--amber:#ffc857}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px 48px;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI","Hiragino Sans","Yu Gothic UI",sans-serif;font-size:14px;line-height:1.5}
main{max-width:1200px;margin:0 auto}
h1{margin:0 0 4px;font-size:28px;color:var(--green);text-shadow:0 0 8px rgba(57,255,136,.6);letter-spacing:.08em}
h2{margin:32px 0 12px;font-size:16px;color:var(--cyan);text-shadow:0 0 6px rgba(61,224,255,.5);border-bottom:1px solid var(--line);padding-bottom:4px}
.sub{margin:0;color:var(--dim)}
.num,td.n,.mono{font-family:ui-monospace,"Cascadia Mono",Consolas,Menlo,monospace;font-variant-numeric:tabular-nums}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:20px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:12px 16px}
.card .k{color:var(--dim);font-size:12px}
.card .num{display:block;font-size:30px;color:var(--green);text-shadow:0 0 10px rgba(57,255,136,.55);white-space:nowrap}
.card.cyan .num{color:var(--cyan);text-shadow:0 0 10px rgba(61,224,255,.55)}
.wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line)}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--dim);font-weight:400;font-size:12px;white-space:nowrap}
td.n{text-align:right;color:var(--green);white-space:nowrap}
td.mono{color:var(--cyan);word-break:break-all}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:0 24px}
.tag{display:inline-block;padding:0 6px;border:1px solid;border-radius:3px;font-size:12px;white-space:nowrap}
.tag-attack{color:var(--red);text-shadow:0 0 6px rgba(255,92,122,.6)}
.tag-scout{color:var(--amber)}
.tag-other{color:var(--dim)}
.empty{margin-top:32px;padding:24px;text-align:center;color:var(--dim);border:1px dashed var(--line);border-radius:6px}
footer{margin-top:32px;color:var(--dim);font-size:12px}
@media (max-width:480px){.cols{grid-template-columns:1fr}.card .num{font-size:24px}}
`;

/**
 * 来客名簿のページを組み立てる。
 * @param summary DB から読んだ中身。DB や表がまだ無ければ null
 * @param now 今の時刻（最終更新として出す）
 * @returns HTML
 */
export function renderPage(summary: Summary | null, now: Date): Html {
  return html`<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<meta http-equiv="refresh" content="${REFRESH_SECONDS}" />
<title>野獣邸 来客名簿</title>
<style>${raw(CSS)}</style>
</head>
<body>
<main>
<h1>野獣邸 来客名簿</h1>
<p class="sub">罠に来た客の記帳。${REFRESH_SECONDS} 秒ごとにひとりでに読み直します</p>
${summary === null || summary.total === 0 ? emptyBody(summary) : filledBody(summary)}
<footer>最終更新 <span class="mono">${formatJst(now.toISOString())}</span>（日本時間）</footer>
</main>
</body>
</html>`;
}

/**
 * 来客がまだいないときの中身。上限を超えて数だけ数えた分があれば、それだけは出す。
 * @param summary DB から読んだ中身。DB や表がまだ無ければ null
 */
function emptyBody(summary: Summary | null): Html {
  return html`<div class="empty">まだ来客なし。アイスティーを冷やして待ちましょう</div>
${summary !== null && summary.overflowCounted > 0 ? overflowCard(summary.overflowCounted) : ""}`;
}

/**
 * 上限を超えて数だけ数えた件数の札。
 * @param count 件数
 */
function overflowCard(count: number): Html {
  return html`<div class="cards"><div class="card cyan"><span class="k">上限を超えて数だけ数えた分（やりますねぇ）</span><span class="num">${formatCount(count)}</span></div></div>`;
}

/**
 * 来客がいるときの中身。大きな数字・罠ごとの内訳・番付・新しい来客の一覧。
 * @param summary DB から読んだ中身
 */
function filledBody(summary: Summary): Html {
  return html`<div class="cards">
<div class="card"><span class="k">これまでの来客</span><span class="num">${formatCount(summary.total)}</span></div>
<div class="card"><span class="k">今日の来客（日本時間）</span><span class="num">${formatCount(summary.today)}</span></div>
<div class="card"><span class="k">送り元の数</span><span class="num">${formatCount(summary.sources)}</span></div>
<div class="card"><span class="k">奪った時間（迫真）</span><span class="num">${formatHeldTotal(summary.heldMs)}</span></div>
<div class="card cyan"><span class="k">上限を超えて数だけ数えた分（やりますねぇ）</span><span class="num">${formatCount(summary.overflowCounted)}</span></div>
</div>

<h2>罠ごとの内訳</h2>
<div class="wrap"><table>
<thead><tr><th>罠</th><th>件数</th><th>奪った時間</th></tr></thead>
<tbody>${summary.byTrap.map(
    (row) =>
      html`<tr><td>${trapName(row.trap)}</td><td class="n">${formatCount(row.count)}</td><td class="n">${formatHeldTotal(row.heldMs)}</td></tr>`,
  )}</tbody>
</table></div>

<h2>どこの国から来たか</h2>
${
  summary.countries.length === 0
    ? html`<p class="sub">まだ国の分かる来客はいません（住所録を入れる前の記録は、国が空のままです）</p>`
    : html`<div class="wrap"><table>
<thead><tr><th>#</th><th>国</th><th>件数</th><th>送り元の数</th></tr></thead>
<tbody>${summary.countries.map(
        (row, i) =>
          html`<tr><td class="n">${i + 1}</td><td title="${row.country}">${countryName(row.country)}</td><td class="n">${formatCount(row.count)}</td><td class="n">${formatCount(row.sources)}</td></tr>`,
      )}</tbody>
</table></div>`
}

<div class="cols">
<section>
<h2>試されたログインの番付（見ろよ見ろよ）</h2>
${
  summary.logins.length === 0
    ? html`<p class="sub">まだログインを試した客はいません</p>`
    : html`<div class="wrap"><table>
<thead><tr><th>#</th><th>名前</th><th>合言葉</th><th>回数</th></tr></thead>
<tbody>${summary.logins.map(
        (row, i) =>
          html`<tr><td class="n">${i + 1}</td><td class="mono">${clip(row.username, RANK_TEXT_MAX)}</td><td class="mono">${clip(row.password, RANK_TEXT_MAX)}</td><td class="n">${formatCount(row.count)}</td></tr>`,
      )}</tbody>
</table></div>`
}
</section>
<section>
<h2>よく叩かれたページの番付</h2>
${
  summary.paths.length === 0
    ? html`<p class="sub">まだページを叩いた客はいません</p>`
    : html`<div class="wrap"><table>
<thead><tr><th>#</th><th>メソッド</th><th>ページ</th><th>回数</th></tr></thead>
<tbody>${summary.paths.map(
        (row, i) =>
          html`<tr><td class="n">${i + 1}</td><td class="mono">${clip(row.method, 16)}</td><td class="mono">${clip(row.path, RANK_TEXT_MAX)}</td><td class="n">${formatCount(row.count)}</td></tr>`,
      )}</tbody>
</table></div>`
}
</section>
</div>

<h2>新しい来客（新しい順に ${summary.recent.length} 件）</h2>
<div class="wrap"><table>
<thead><tr><th>時刻（日本時間）</th><th>罠</th><th>送り元</th><th>国</th><th>回線</th><th>叩いたページ</th><th>道具の名前</th><th>捕まえていた長さ</th><th>札</th></tr></thead>
<tbody>${summary.recent.map(visitRow)}</tbody>
</table></div>`;
}

/**
 * 新しい来客の一覧の 1 行。切った文字の全体は、title に入れてマウスを乗せると見えるようにする。
 * @param visit 来客 1 件
 */
function visitRow(visit: Visit): Html {
  const page = visit.path === null ? null : `${visit.method ?? ""} ${visit.path}`.trim();
  return html`<tr>
<td class="mono">${formatJst(visit.startedAt)}</td>
<td>${trapName(visit.trap)}</td>
<td class="mono">${visit.sourceIp}</td>
<td title="${visit.country ?? ""}">${visit.country === null ? "—" : countryName(visit.country)}</td>
<td title="${visit.asOrg ?? ""}">${visit.asOrg === null ? "—" : clip(visit.asOrg, AS_ORG_MAX)}</td>
<td class="mono" title="${page ?? ""}">${page === null ? "—" : clip(page, PATH_MAX)}</td>
<td class="mono" title="${visit.userAgent ?? ""}">${visit.userAgent === null ? "—" : clip(visit.userAgent, USER_AGENT_MAX)}</td>
<td class="n">${formatHeld(visit.heldMs)}</td>
<td><span class="tag ${LABEL_CLASSES[visit.label]}">${visit.label}</span></td>
</tr>`;
}

/**
 * 罠の見せ名。
 * @param trap 記録の罠の名前
 */
function trapName(trap: string): string {
  return TRAP_NAMES[trap] ?? trap;
}

/**
 * 国の 2 文字（ISO 3166-1）を、日本語の国の名前にする（JP → 日本）。読めない書き方なら、そのまま返す。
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
 * 長い文字を切る。絵文字などを途中で割らないよう、文字（コードポイント）で数える。
 * @param text 切る文字
 * @param max 残す長さ（文字）
 * @returns max 文字以下ならそのまま、超えたら max 文字に切って最後を「…」にしたもの
 */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/**
 * 件数を 3 桁ごとに区切る。
 * @param count 件数
 */
export function formatCount(count: number): string {
  return count.toLocaleString("ja-JP");
}

/**
 * 記録の時刻（UTC の ISO 8601）を、日本時間の「YYYY-MM-DD HH:MM:SS」にする。
 * @param iso 時刻
 * @returns 日本時間の時刻。読めない時刻なら、そのまま返す
 */
export function formatJst(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * 奪った時間の合計を「H時間M分S秒」にする（秒より下は切り捨て）。
 * @param ms 長さ（ミリ秒）
 */
export function formatHeldTotal(ms: number): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours.toLocaleString("ja-JP")}時間${minutes}分${seconds}秒`;
}

/**
 * 来客 1 件の捕まえていた長さを、短く読みやすい形にする。
 * 1 秒より短ければミリ秒、1 分より短ければ秒（小数 1 桁）、それより長ければ時間・分・秒。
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
