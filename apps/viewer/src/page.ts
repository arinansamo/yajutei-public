/**
 * 来客名簿のページの HTML。管理者だけが見る画面なので、見出しには淫夢の冗談を少しだけ入れる。
 *
 * 名簿には攻撃者が送ってきた文字（叩いたページ・名前・合言葉・道具の名前）がそのまま入っている。
 * hono/html の html`...` は、埋め込んだ値を必ずエスケープするので、ここではそれだけを使って組み立てる。
 * raw() や、文字列をつないだ HTML は、攻撃者が送った文字には絶対に使わない（raw() はこのファイルで書いた CSS だけに使う）。
 */
import { html, raw } from "hono/html";
import { type BucketUsageState, formatFinePercent, type TierUsage } from "./bucket.ts";
import type { Label } from "./label.ts";
import { JST_OFFSET_MS, type Summary, type Visit } from "./summary.ts";
import { type DbUsage, formatBytes, formatPercent, type UsageLevel, usageLevel } from "./usage.ts";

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

/** 満杯メーターの段階ごとの、見た目の名前（CSS のクラス）と、見出しに添える言葉。 */
const USAGE_LOOKS: Readonly<Record<UsageLevel, { className: string; note: string }>> = {
  ok: { className: "usage-ok", note: "" },
  warn: { className: "usage-warn", note: "（7 割を超えました）" },
  full: { className: "usage-full", note: "（9 割を超えました。もうすぐ満杯）" },
};

/** 控えの置き場の層。 */
type Tier = "standard" | "archive";

/** 控えの置き場の層ごとの、見出しと、止める線に近づいたときに見出しに添える言葉。 */
const TIER_LOOKS: Readonly<Record<Tier, { title: string; notes: Record<UsageLevel, string> }>> = {
  standard: {
    title: "控えの置き場（Standard）",
    notes: {
      ok: "",
      warn: "（7 割を超えました。残せる控えが減ります）",
      full: "（9 割を超えました。古い控えから消して入れ替えます）",
    },
  },
  archive: {
    title: "古い記録の置き場（Archive）",
    notes: {
      ok: "",
      warn: "（7 割を超えました）",
      full: "（9 割を超えました。もうすぐ引っ越せなくなります）",
    },
  },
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
.card .of{display:block;color:var(--dim);font-size:12px}
.card .num.none{color:var(--dim);text-shadow:none;font-size:20px}
.bar{display:block;height:6px;margin:6px 0 4px;background:var(--line);border-radius:3px;overflow:hidden}
.bar span{display:block;height:100%;background:var(--green)}
.card.usage-warn{border-color:var(--amber)}
.card.usage-warn .num{color:var(--amber);text-shadow:0 0 10px rgba(255,200,87,.6)}
.card.usage-warn .bar span{background:var(--amber)}
.card.usage-full{border-color:var(--red)}
.card.usage-full .num{color:var(--red);text-shadow:0 0 10px rgba(255,92,122,.7)}
.card.usage-full .bar span{background:var(--red)}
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
.repeat{color:var(--cyan);white-space:nowrap}
.sub.stale{color:var(--amber)}
.empty{margin-top:32px;padding:24px;text-align:center;color:var(--dim);border:1px dashed var(--line);border-radius:6px}
footer{margin-top:32px;color:var(--dim);font-size:12px}
@media (max-width:480px){.cols{grid-template-columns:1fr}.card .num{font-size:24px}}
`;

/**
 * 来客名簿のページを組み立てる。
 * @param summary DB から読んだ中身。DB や表がまだ無ければ null
 * @param now 今の時刻（最終更新として出す）
 * @param usage DB の使い具合（満杯メーター）。DB のファイルがまだ無いか、測らないなら null
 * @param bucket 控えの置き場（Object Storage のバケット）に置いた量を読んだ結果。出さないなら null
 * @returns HTML
 */
export function renderPage(
  summary: Summary | null,
  now: Date,
  usage: DbUsage | null = null,
  bucket: BucketUsageState | null = null,
): Html {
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
${summary === null || summary.total === 0 ? emptyBody(summary, usage, bucket) : filledBody(summary, usage, bucket)}
<footer>最終更新 <span class="mono">${formatJst(now.toISOString())}</span>（日本時間）</footer>
</main>
</body>
</html>`;
}

/**
 * 来客がまだいないときの中身。上限を超えて数だけ数えた分と、満杯メーターと、控えの置き場のメーターは、あれば出す。
 * @param summary DB から読んだ中身。DB や表がまだ無ければ null
 * @param usage DB の使い具合。測れなければ null
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 */
function emptyBody(
  summary: Summary | null,
  usage: DbUsage | null,
  bucket: BucketUsageState | null,
): Html {
  const overflow = summary?.overflowCounted ?? 0;
  return html`<div class="empty">まだ来客なし。アイスティーを冷やして待ちましょう</div>
${
  overflow > 0 || usage !== null || bucket !== null
    ? html`<div class="cards">${overflow > 0 ? overflowCard(overflow) : ""}${usage === null ? "" : usageCard(usage)}${bucketCards(bucket)}</div>
${bucketNote(bucket)}`
    : ""
}`;
}

/**
 * 上限を超えて数だけ数えた件数の札。
 * @param count 件数
 */
function overflowCard(count: number): Html {
  return html`<div class="card cyan"><span class="k">上限を超えて数だけ数えた分（やりますねぇ）</span><span class="num">${formatCount(count)}</span></div>`;
}

/**
 * 満杯メーターの札。使っている割合と、使っている大きさ・上限を出す。
 * 7 割を超えたら黄色、9 割を超えたら赤にし、見出しにもそう添える。
 * @param usage DB の使い具合
 */
function usageCard(usage: DbUsage): Html {
  const look = USAGE_LOOKS[usageLevel(usage)];
  const percent = formatPercent(usage);
  // 棒の長さは 100% で止める（WAL の一時ファイルの分で、上限を少し超えて見えることがある）
  const width = Math.min(100, Math.max(0, (usage.usedBytes / usage.maxBytes) * 100)).toFixed(1);
  return html`<div class="card ${look.className}"><span class="k">記録の置き場${look.note}</span><span class="num">${percent}</span><span class="bar"><span style="width:${width}%"></span></span><span class="of">${formatBytes(usage.usedBytes)} / ${formatBytes(usage.maxBytes)}</span></div>`;
}

/**
 * 控えの置き場（Object Storage のバケット）のメーターの札。層ごとに 1 枚ずつ出す。
 * 大きな数字は止める線に対する割合、その下に置いた量と止める線、無料の枠に対する割合を出す。
 * 止める線の 7 割を超えたら黄色、9 割を超えたら赤にする（満杯メーターと同じ）。
 * まだ数えていない・読めないときは、そう書いた札を 1 枚だけ出す。
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 */
function bucketCards(bucket: BucketUsageState | null): Html | string {
  if (bucket === null) return "";
  if (bucket.state !== "counted") {
    const message =
      bucket.state === "missing"
        ? "まだ数えていません。毎晩の控え（日本時間 3 時半ごろ）が動くと出ます"
        : "数えた結果（bucket-usage.json）を読めませんでした";
    return html`<div class="card"><span class="k">控えの置き場</span><span class="num none">—</span><span class="of">${message}</span></div>`;
  }
  return html`${tierCard("standard", bucket.usage.standard)}${tierCard("archive", bucket.usage.archive)}`;
}

/**
 * 控えの置き場の層ひとつ分の札。
 * @param kind 層
 * @param tier 層に置いた量と、止める線・無料の枠
 */
function tierCard(kind: Tier, tier: TierUsage): Html {
  const look = TIER_LOOKS[kind];
  const level = usageLevel({ usedBytes: tier.bytes, maxBytes: tier.limitBytes });
  const width = Math.min(100, (tier.bytes / tier.limitBytes) * 100).toFixed(1);
  return html`<div class="card ${USAGE_LOOKS[level].className}"><span class="k">${look.title}${look.notes[level]}</span><span class="num">${formatFinePercent(tier.bytes, tier.limitBytes)}</span><span class="bar"><span style="width:${width}%"></span></span><span class="of">${formatBytes(tier.bytes)} / 止める線 ${formatBytes(tier.limitBytes)}（${formatCount(tier.objects)} 個）</span><span class="of">無料の枠 ${formatBytes(tier.freeBytes)} の ${formatFinePercent(tier.bytes, tier.freeBytes)}</span></div>`;
}

/**
 * 控えの置き場のメーターの下に添える、数えた時刻の断り書き。
 * 数えてから時間がたちすぎていたら、毎晩の控えが止まっているかもしれないと目立たせる。
 * ほかの層（野獣邸は置かない）に置いたものがあれば、それも書く。
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 */
function bucketNote(bucket: BucketUsageState | null): Html | string {
  if (bucket === null || bucket.state !== "counted") return "";
  const { usage, stale } = bucket;
  return html`<p class="sub bucket-counted${stale ? " stale" : ""}">控えの置き場（バケット <span class="mono">${usage.bucket}</span>）は <span class="mono">${formatJst(usage.countedAt)}</span>（日本時間）に数えたもの${stale ? "。1 日半より前なので、毎晩の控えが止まっていないか確かめてください" : "。毎晩の控えと、古い記録を引っ越した回に数え直します"}</p>
${
  usage.other.objects === 0
    ? ""
    : html`<p class="sub stale bucket-other">ほかの層にも ${formatBytes(usage.other.bytes)}（${formatCount(usage.other.objects)} 個）置いてあります。野獣邸は置かないものなので、コンソールで確かめてください</p>`
}`;
}

/**
 * 集計表が行の数の上限に達して、新しい値として入れられなかった分があるときの断り書き。無ければ何も出さない。
 * @param count 入れられなかった記録の件数
 * @param table 上限に達した表の見せ名
 * @param missing その分が入っていない数字の見せ名
 */
function spillNote(count: number, table: string, missing: string): Html | string {
  if (count === 0) return "";
  return html`<p class="sub spill">その他（上限を超えた分）: ${formatCount(count)} 件。${table}が上限の行数に達したあとに来た新しい値は、${missing}に入っていません</p>`;
}

/**
 * 上限を超えて数だけ数えた分があるときの断り書き。どの数字にその分が入っているかと、
 * 1 日の総数の上限に届いた日と、DB が満杯に近かったので数だけ数えた件数を出す。数だけ数えた分が無ければ何も出さない。
 * @param summary DB から読んだ中身
 */
function overflowNote(summary: Summary): Html | string {
  const { usageStopped } = summary;
  if (
    summary.overflowCounted === 0 &&
    summary.cappedDays.length === 0 &&
    usageStopped.counted === 0
  ) {
    return "";
  }
  return html`<p class="sub overflow">上限を超えて数だけ数えた分も、これまでの来客・今日の来客・奪った時間・罠ごとの内訳・国ごとの件数には入っています（送り元の数・番付・新しい来客には入っていません）</p>
${
  summary.cappedDays.length === 0
    ? ""
    : html`<p class="sub capped">1 日にためる記録の総数の上限に届いた日（UTC）: ${summary.cappedDays.map(
        (row, i) =>
          html`${i === 0 ? "" : "、"}<span class="mono">${row.day}</span>（数だけ数えた分 ${formatCount(row.counted)} 件）`,
      )}。総数の上限は DB を守るためのものなので、自分たちの試し（除ける送り元）の分も数えています。このため、上の「上限を超えて数だけ数えた分」（自分たちの試しを除いた数）と合わないことがあります</p>`
}
${
  usageStopped.counted === 0
    ? ""
    : html`<p class="sub usage-stopped">記録の置き場が満杯に近かった（記録係の RAW_STOP_RATIO の線を超えていた）ので、中身をためずに数だけ数えた分: ${formatCount(usageStopped.counted)} 件（最後は <span class="mono">${usageStopped.lastDay}</span>（UTC））。これも自分たちの試しの分を含みます</p>`
}`;
}

/**
 * 来客がいるときの中身。大きな数字・罠ごとの内訳・番付・新しい来客の一覧。
 * @param summary DB から読んだ中身
 * @param usage DB の使い具合。測れなければ null
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 */
function filledBody(
  summary: Summary,
  usage: DbUsage | null,
  bucket: BucketUsageState | null,
): Html {
  return html`<div class="cards">
<div class="card"><span class="k">これまでの来客</span><span class="num">${formatCount(summary.total)}</span></div>
<div class="card"><span class="k">今日の来客（日本時間）</span><span class="num">${formatCount(summary.today)}</span></div>
<div class="card"><span class="k">送り元の数</span><span class="num">${formatCount(summary.sources)}</span></div>
<div class="card"><span class="k">奪った時間（迫真）</span><span class="num">${formatHeldTotal(summary.heldMs)}</span></div>
${overflowCard(summary.overflowCounted)}
${usage === null ? "" : usageCard(usage)}
${bucketCards(bucket)}
</div>
${bucketNote(bucket)}
${overflowNote(summary)}
${spillNote(summary.spilled.sources, "送り元の表", "送り元の数")}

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
${spillNote(summary.spilled.logins, "ログインの表", "番付")}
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
${spillNote(summary.spilled.paths, "ページの表", "番付")}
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
 * 同じ攻撃の繰り返しを 1 行にまとめた行は、札の横に「×回数」を出し、最後の回の時刻を title に入れる。
 * 時刻は最初の回のもの、捕まえていた長さは全部の回の合計。
 * @param visit 来客 1 件
 */
function visitRow(visit: Visit): Html {
  const page = visit.path === null ? null : `${visit.method ?? ""} ${visit.path}`.trim();
  const repeat =
    visit.repeatCount > 1
      ? html` <span class="repeat mono" title="最後は ${formatJst(visit.lastEndedAt ?? visit.startedAt)}（日本時間）">×${formatCount(visit.repeatCount)}</span>`
      : "";
  return html`<tr>
<td class="mono">${formatJst(visit.startedAt)}</td>
<td>${trapName(visit.trap)}</td>
<td class="mono">${visit.sourceIp}</td>
<td title="${visit.country ?? ""}">${visit.country === null ? "—" : countryName(visit.country)}</td>
<td title="${visit.asOrg ?? ""}">${visit.asOrg === null ? "—" : clip(visit.asOrg, AS_ORG_MAX)}</td>
<td class="mono" title="${page ?? ""}">${page === null ? "—" : clip(page, PATH_MAX)}</td>
<td class="mono" title="${visit.userAgent ?? ""}">${visit.userAgent === null ? "—" : clip(visit.userAgent, USER_AGENT_MAX)}</td>
<td class="n">${formatHeld(visit.heldMs)}</td>
<td><span class="tag ${LABEL_CLASSES[visit.label]}">${visit.label}</span>${repeat}</td>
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
