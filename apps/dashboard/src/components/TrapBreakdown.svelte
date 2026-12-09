<script lang="ts">
/** 罠ごとの内訳。色は地球儀の弧と同じ。 */
import { formatCount, formatHeldTotal, trapColor, trapLink, trapName } from "../lib/format";
import type { TrapSummary } from "../lib/types";

let { byTrap }: { byTrap: TrapSummary[] } = $props();
const total = $derived(
  Math.max(
    1,
    byTrap.reduce((sum, row) => sum + row.count, 0),
  ),
);
</script>

<section class="panel" aria-labelledby="trap-breakdown">
  <h2 id="trap-breakdown">罠ごとの内訳</h2>
  {#if byTrap.length === 0}
    <p class="sub">まだ来客はいません</p>
  {:else}
    <ul>
      {#each byTrap as row (row.trap)}
        {@const link = trapLink(row.trap, location.hostname)}
        <li>
          <span class="swatch" style:background={trapColor(row.trap)} aria-hidden="true"></span>
          {#if link === null}
            <span class="name">{trapName(row.trap)}</span>
          {:else}
            <a
              class="name"
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              title="偽 WordPress を新しいタブで開く"
              >{trapName(row.trap)} ↗</a
            >
          {/if}
          <span class="count">{formatCount(row.count)}</span>
          <span class="held">{formatHeldTotal(row.heldMs)}</span>
          <span class="bar" aria-hidden="true">
            <span
              style:width="{((row.count / total) * 100).toFixed(1)}%"
              style:background={trapColor(row.trap)}
            ></span>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
li {
  display: grid;
  grid-template-columns: 12px 1fr auto;
  gap: 2px 8px;
  align-items: center;
}
.swatch {
  width: 12px;
  height: 12px;
  border-radius: 2px;
}
a.name {
  color: inherit;
  text-decoration: underline dotted;
  text-underline-offset: 3px;
  white-space: nowrap;
}
a.name:hover {
  color: var(--green);
}
.count {
  font-family: var(--mono);
  color: var(--green);
}
.held {
  grid-column: 2 / 4;
  color: var(--dim);
  font-size: 12px;
}
.bar {
  grid-column: 1 / 4;
  height: 4px;
  background: var(--line);
  border-radius: 2px;
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
}
</style>
