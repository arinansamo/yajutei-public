<script lang="ts">
/** 左に出す、国の番付（横棒）。国を押すと、地球儀でその国を選ぶ。 */
import { countryName, formatCount } from "../lib/format";
import type { CountryCount } from "../lib/types";

type Props = {
  countries: CountryCount[];
  selected: string | null;
  onSelect: (country: string) => void;
};
let { countries, selected, onSelect }: Props = $props();

/** 番付に載せる数。 */
const SIZE = 12;
const top = $derived(countries.slice(0, SIZE));
const max = $derived(Math.max(1, ...top.map((c) => c.count)));
</script>

<section class="panel" aria-labelledby="country-ranking">
  <h2 id="country-ranking">どこの国から来たか</h2>
  {#if top.length === 0}
    <p class="sub">まだ国の分かる来客はいません</p>
  {:else}
    <ol>
      {#each top as row, i (row.country)}
        <li>
          <button
            type="button"
            class:selected={row.country === selected}
            aria-pressed={row.country === selected}
            onclick={() => onSelect(row.country)}
          >
            <span class="rank">{i + 1}</span>
            <span class="name" title={row.country}>{countryName(row.country)}</span>
            <span class="count">{formatCount(row.count)}</span>
            <span class="bar" aria-hidden="true"
              ><span style:width="{((row.count / max) * 100).toFixed(1)}%"></span></span
            >
          </button>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
button {
  display: grid;
  grid-template-columns: 1.6em 1fr auto;
  grid-template-rows: auto 4px;
  gap: 2px 6px;
  width: 100%;
  padding: 4px 6px;
  background: none;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
button:hover,
button:focus-visible {
  border-color: var(--line);
  outline: none;
}
button.selected {
  border-color: var(--green);
}
.rank {
  color: var(--dim);
  font-family: var(--mono);
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.count {
  font-family: var(--mono);
  color: var(--green);
}
.bar {
  grid-column: 2 / 4;
  background: var(--line);
  border-radius: 2px;
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--cyan), var(--green));
}
</style>
