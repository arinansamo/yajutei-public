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
  <div class="card">
    <span class="k">これまでの来客</span>
    <span class="num">{formatCount(stats.total)}</span>
  </div>
  <div class="card">
    <span class="k">今日の来客（日本時間）</span>
    <span class="num">{formatCount(stats.today)}</span>
  </div>
  <div class="card">
    <span class="k">来た国</span>
    <span class="num">{formatCount(stats.countries)}</span>
  </div>
  <div class="card">
    <span class="k">奪った時間</span>
    <span class="num small">{formatHeldTotal(stats.heldMs)}</span>
  </div>
  <div class="card">
    <span class="k">試されたログイン</span>
    <span class="num">{formatCount(stats.logins)}</span>
  </div>
  <div class="card">
    <span class="k">渡した淫夢語録</span>
    <span class="num">約 {formatCount(stats.memeLines)}</span>
    <span class="of">SSH の時間稼ぎで。つないでいた時間からの見積もり</span>
  </div>
  <div class="card meter {level}">
    <span class="k">
      記録の置き場{level === "full"
        ? "（9 割を超えました）"
        : level === "warn"
          ? "（7 割を超えました）"
          : ""}
    </span>
    {#if stats.usage === null || ratio === null}
      <span class="num">—</span>
    {:else}
      <span class="num">{formatPercent(ratio)}</span>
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
        <div class="card meter {tierLevel}">
          <span class="k">{tier.title}{tier.notes[tierLevel]}</span>
          <span class="num">{formatFinePercent(used.bytes, used.limitBytes)}</span>
          <span class="bar" aria-hidden="true">
            <span style:width="{Math.min(100, tierRatio(used) * 100).toFixed(1)}%"></span>
          </span>
          <span class="of"
            >{formatBytes(used.bytes)} / 止める線 {formatBytes(used.limitBytes)}（{formatCount(
              used.objects,
            )}
            個）</span
          >
          <span class="of"
            >無料の枠 {formatBytes(used.freeBytes)} の
            {formatFinePercent(used.bytes, used.freeBytes)}</span
          >
          <span class="of" class:stale={counted.stale}
            >{formatJst(counted.usage.countedAt, true)}（日本時間）に数えた{counted.stale
              ? "。1 日半より前なので、毎晩の控えが止まっていないか確かめてください"
              : ""}</span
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
    {:else}
      <div class="card">
        <span class="k">控えの置き場</span>
        <span class="num">—</span>
        <span class="of"
          >{stats.bucket.state === "missing"
            ? "まだ数えていません。毎晩の控え（日本時間 3 時半ごろ）が動くと出ます"
            : "数えた結果（bucket-usage.json）を読めませんでした"}</span
        >
      </div>
    {/if}
  {/if}
</section>

<style>
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px 14px;
  min-width: 0;
}
.k {
  display: block;
  color: var(--dim);
  font-size: 12px;
}
.num {
  display: block;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 26px;
  color: var(--green);
  text-shadow: 0 0 10px rgba(61, 255, 160, 0.55);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.num.small {
  font-size: 20px;
  line-height: 39px;
}
.bar {
  display: block;
  height: 6px;
  margin: 4px 0;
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
.meter.warn {
  border-color: var(--amber);
}
.meter.warn .num {
  color: var(--amber);
  text-shadow: 0 0 10px rgba(255, 200, 87, 0.6);
}
.meter.warn .bar span {
  background: var(--amber);
}
.meter.full {
  border-color: var(--red);
}
.meter.full .num {
  color: var(--red);
  text-shadow: 0 0 10px rgba(255, 92, 122, 0.7);
}
.meter.full .bar span {
  background: var(--red);
}
</style>
