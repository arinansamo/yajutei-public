<script lang="ts">
/** 右に出す、今日（日本時間）一番長く捕まった客。見出しは「今日の最長滞在記録」 */
import { clip, countryName, formatHeld, formatJst, trapName } from "../lib/format";
import type { Visit } from "../lib/types";

let { visit }: { visit: Visit | null } = $props();
</script>

<section class="panel" aria-labelledby="longest-hold">
  <h2 id="longest-hold">今日の最長滞在記録</h2>
  {#if visit === null}
    <p class="sub">今日はまだ誰も捕まっていません</p>
  {:else}
    <p class="held">{formatHeld(visit.heldMs)}</p>
    <p class="who">
      <span class="mono">{visit.source}</span>
      {visit.country === null ? "" : countryName(visit.country)}
      {visit.asOrg === null ? "" : `（${clip(visit.asOrg, 30)}）`}
    </p>
    <p class="sub">{formatJst(visit.startedAt)} から、{trapName(visit.trap)}で</p>
  {/if}
</section>

<style>
p {
  margin: 2px 0;
}
.held {
  font-family: var(--mono);
  font-size: 24px;
  color: var(--amber);
  text-shadow: 0 0 8px rgba(255, 200, 87, 0.6);
}
.mono {
  /* IPv6 の長いアドレスでも、枠からはみ出さないよう折り返す */
  overflow-wrap: anywhere;
  font-family: var(--mono);
  color: var(--cyan);
}
</style>
