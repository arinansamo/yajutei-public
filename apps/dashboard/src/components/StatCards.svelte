<script lang="ts">
/** 上に並べる基本の数字と、記録の置き場（満杯メーター）。LIVE で動く。 */
import { formatBytes, formatCount, formatHeldTotal, formatPercent } from "../lib/format";
import type { Stats } from "../lib/types";

let { stats }: { stats: Stats } = $props();

/** 目立たせ始める割合と、赤くする割合（来客名簿の満杯メーターと同じ）。 */
const WARN = 0.7;
const FULL = 0.9;

const ratio = $derived(stats.usage === null ? null : stats.usage.usedBytes / stats.usage.maxBytes);
const level = $derived(
  ratio === null ? "ok" : ratio >= FULL ? "full" : ratio >= WARN ? "warn" : "ok",
);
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
    <span class="k">奪った時間（迫真）</span>
    <span class="num small">{formatHeldTotal(stats.heldMs)}</span>
  </div>
  <div class="card">
    <span class="k">試されたログイン</span>
    <span class="num">{formatCount(stats.logins)}</span>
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
