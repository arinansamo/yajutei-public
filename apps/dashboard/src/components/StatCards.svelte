<script lang="ts">
/** 上に並べる基本の数字と、記録の置き場（満杯メーター）と、控えの置き場（バケット）のメーター。LIVE で動く。 */
import {
  formatBytes,
  formatCount,
  formatFinePercent,
  formatHeldTotal,
  formatJst,
  formatPercent,
} from "../lib/format";
import type { Stats, TierUsage } from "../lib/types";

let { stats }: { stats: Stats } = $props();

/** 目立たせ始める割合と、赤くする割合。 */
const WARN = 0.7;
const FULL = 0.9;

const ratio = $derived(stats.usage === null ? null : stats.usage.usedBytes / stats.usage.maxBytes);
const level = $derived(levelOf(ratio));

/**
 * 使い具合の段階。
 * @param value 割合。測れなければ null
 */
function levelOf(value: number | null): "ok" | "warn" | "full" {
  return value === null ? "ok" : value >= FULL ? "full" : value >= WARN ? "warn" : "ok";
}

/** 控えの置き場の層ごとの、見出しと、止める線に近づいたときに見出しに添える言葉。 */
const TIERS = [
  {
    key: "standard",
    title: "控えの置き場（Standard）",
    notes: {
      ok: "",
      warn: "（7 割を超えました。残せる控えが減ります）",
      full: "（9 割を超えました。古い控えから消して入れ替えます）",
    },
  },
  {
    key: "archive",
    title: "古い記録の置き場（Archive）",
    notes: {
      ok: "",
      warn: "（7 割を超えました）",
      full: "（9 割を超えました。もうすぐ引っ越せなくなります）",
    },
  },
] as const;

/**
 * 層ひとつ分の、止める線に対する割合。
 * @param tier 層に置いた量
 */
function tierRatio(tier: TierUsage): number {
  return tier.bytes / tier.limitBytes;
}
</script>

<section class="cards" aria-label="基本の数字">
  <!-- 左: 累計などの数字。右の箱と同じく、見出しを左・値を右に、1 行ずつ並べる -->
  <div class="panel">
    <dl class="rows">
      <div class="row">
        <dt>これまでの来客</dt>
        <dd>{formatCount(stats.total)}</dd>
      </div>
      <div class="row">
        <dt>今日の来客<span class="note">（日本時間）</span></dt>
        <dd>{formatCount(stats.today)}</dd>
      </div>
      <div class="row">
        <dt>来た国</dt>
        <dd>{formatCount(stats.countries)}</dd>
      </div>
      <div class="row">
        <dt>奪った時間</dt>
        <dd>{formatHeldTotal(stats.heldMs)}</dd>
      </div>
      <div class="row">
        <dt>試されたログイン</dt>
        <dd>{formatCount(stats.logins)}</dd>
      </div>
    </dl>
  </div>
  <!-- 右: バーのあるものを 1 つの箱に -->
  <div class="panel meters">
    <div class="meter {level}">
      <div class="head">
        <span class="k">
          記録の置き場{level === "full"
            ? "（9 割を超えました）"
            : level === "warn"
              ? "（7 割を超えました）"
              : ""}
        </span>
        <span class="pct"
          >{stats.usage === null || ratio === null ? "—" : formatPercent(ratio)}</span
        >
      </div>
      {#if stats.usage !== null && ratio !== null}
        <!-- 割合はすぐ上に文字で出しているので、棒は飾りとして読み上げない -->
        <span class="bar" aria-hidden="true">
          <span style:width="{Math.min(100, ratio * 100).toFixed(1)}%"></span>
        </span>
        <span class="of"
          >{formatBytes(stats.usage.usedBytes)} / {formatBytes(stats.usage.maxBytes)}</span
        >
      {/if}
    </div>
    {#if stats.bucket !== null}
      {#if stats.bucket.state === "counted"}
        {@const counted = stats.bucket}
        {#each TIERS as tier (tier.key)}
          {@const used = counted.usage[tier.key]}
          {@const tierLevel = levelOf(tierRatio(used))}
          <div class="meter {tierLevel}">
            <div class="head">
              <span class="k">{tier.title}{tier.notes[tierLevel]}</span>
              <span class="pct">{formatFinePercent(used.bytes, used.limitBytes)}</span>
            </div>
            <span class="bar" aria-hidden="true">
              <span style:width="{Math.min(100, tierRatio(used) * 100).toFixed(1)}%"></span>
            </span>
            <span class="of"
              >{formatBytes(used.bytes)} / 止める線 {formatBytes(used.limitBytes)}（{formatCount(
                used.objects,
              )}
              個）・無料の枠 {formatBytes(used.freeBytes)} の
              {formatFinePercent(used.bytes, used.freeBytes)}</span
            >
            {#if tier.key === "standard" && counted.usage.other.objects > 0}
              <span class="of stale"
                >ほかの層にも {formatBytes(counted.usage.other.bytes)}（{formatCount(
                  counted.usage.other.objects,
                )}
                個）。野獣邸は置かないので、コンソールで確かめてください</span
              >
            {/if}
          </div>
        {/each}
        <span class="of" class:stale={counted.stale}
          >控えの置き場は
          {formatJst(counted.usage.countedAt, true)}（日本時間）に数えた{counted.stale
            ? "。1 日半より前なので、毎晩の控えが止まっていないか確かめてください"
            : ""}</span
        >
      {:else}
        <div class="meter">
          <div class="head">
            <span class="k">控えの置き場</span>
            <span class="pct">—</span>
          </div>
          <span class="of"
            >{stats.bucket.state === "missing"
              ? "まだ数えていません。毎晩の控え（日本時間 3 時半ごろ）が動くと出ます"
              : "数えた結果（bucket-usage.json）を読めませんでした"}</span
          >
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
/* 左に累計などの数字、右にバーのあるもの。幅が狭いときは縦に積む */
.cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
@media (max-width: 720px) {
  .cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
.panel {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px 14px;
  min-width: 0;
}
/* 左の箱: 見出しを左・値を右に 1 行ずつ。行のあいだに細い線 */
.rows {
  margin: 0;
}
.row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding: 7px 0;
  border-bottom: 1px solid var(--line);
}
.row:first-child {
  padding-top: 0;
}
.row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.row dt {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.row .note {
  color: var(--dim);
  font-weight: 400;
}
.row dd {
  margin: 0;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 20px;
  color: var(--green);
  text-shadow: 0 0 8px rgba(61, 255, 160, 0.5);
  white-space: nowrap;
}
.k {
  display: block;
  color: var(--dim);
  font-size: 12px;
}
/* 右の箱の見出し（記録の置き場など）は、中の細かい字より目立たせる */
.meter .k {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.meters {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.pct {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 18px;
  color: var(--green);
  text-shadow: 0 0 8px rgba(61, 255, 160, 0.5);
  white-space: nowrap;
}
.bar {
  display: block;
  height: 6px;
  margin: 3px 0;
  background: var(--line);
  border-radius: 3px;
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--green);
  transition: width 0.6s;
}
.of {
  display: block;
  color: var(--dim);
  font-size: 12px;
}
.of.stale {
  color: var(--amber);
}
.meter.warn .k,
.meter.warn .pct {
  color: var(--amber);
}
.meter.warn .pct {
  text-shadow: 0 0 8px rgba(255, 200, 87, 0.6);
}
.meter.warn .bar span {
  background: var(--amber);
}
.meter.full .k,
.meter.full .pct {
  color: var(--red);
}
.meter.full .pct {
  text-shadow: 0 0 8px rgba(255, 92, 122, 0.7);
}
.meter.full .bar span {
  background: var(--red);
}
</style>
