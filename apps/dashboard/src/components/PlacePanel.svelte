<script lang="ts">
/**
 * 国や都市を押したときに横に開く、詳しい中身。来客・送り元の数・奪った時間・罠ごと・一番長く捕まった時間・送り元。
 */
import {
  countryName,
  formatCount,
  formatHeld,
  formatHeldTotal,
  trapColor,
  trapName,
} from "../lib/format";
import type { Place } from "../lib/types";

type Props = {
  /** 読み込んだ中身。読み込み中なら null */
  place: Place | null;
  /** 見出しに出す場所（読み込み中も出す） */
  title: string;
  error: string | null;
  onClose: () => void;
};
let { place, title, error, onClose }: Props = $props();

let closeButton: HTMLButtonElement;
// 開いたら閉じるボタンに目印（フォーカス）を移し、キーボードでも閉じられるようにする
$effect(() => {
  closeButton?.focus();
});

/**
 * Esc で閉じる。
 * @param event キーの知らせ
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") onClose();
}
</script>

<svelte:window onkeydown={onKeydown} />

<aside class="panel detail" aria-labelledby="place-title">
  <header>
    <h2 id="place-title">{title}</h2>
    <button type="button" bind:this={closeButton} onclick={onClose} aria-label="詳しい中身を閉じる">
      ×
    </button>
  </header>
  {#if error !== null}
    <p class="sub">{error}</p>
  {:else if place === null}
    <p class="sub">読み込んでいます…</p>
  {:else}
    <dl>
      <dt>来客</dt>
      <dd>{formatCount(place.count)}</dd>
      <dt>送り元の数</dt>
      <dd>{formatCount(place.sources)}</dd>
      <dt>奪った時間</dt>
      <dd>{formatHeldTotal(place.heldMs)}</dd>
      <dt>一番長く捕まった時間</dt>
      <dd>{place.longestHeldMs === null ? "—" : formatHeld(place.longestHeldMs)}</dd>
    </dl>
    <h3>罠ごと</h3>
    <ul class="traps">
      {#each Object.entries(place.byTrap).sort((a, b) => b[1] - a[1]) as [trap, count] (trap)}
        <li>
          <span
            class="swatch"
            style:background={trapColor(trap)}
            aria-hidden="true"
          ></span>{trapName(trap)} <span class="n">{formatCount(count)}</span>
        </li>
      {/each}
    </ul>
    <h3>送り元</h3>
    {#if place.topSources.length === 0}
      <p class="sub">生の記録が残っていません</p>
    {:else}
      <ol class="sources">
        {#each place.topSources as row, i (i)}
          <li>
            <span class="mono">{row.source}</span> <span class="n">{formatCount(row.count)}</span>
          </li>
        {/each}
      </ol>
    {/if}
    {#if place.city !== null}
      <p class="sub">{countryName(place.country)}の中の、{place.city}の分です</p>
    {/if}
  {/if}
</aside>

<style>
.detail {
  border-color: var(--green);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
header h2 {
  margin: 0;
}
header button {
  background: none;
  border: 1px solid var(--line);
  border-radius: 4px;
  color: var(--text);
  font-size: 18px;
  line-height: 1;
  padding: 2px 8px;
  cursor: pointer;
}
header button:focus-visible {
  outline: 2px solid var(--green);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  margin: 10px 0;
}
dt {
  color: var(--dim);
}
dd {
  margin: 0;
  text-align: right;
  font-family: var(--mono);
  color: var(--green);
}
h3 {
  margin: 12px 0 4px;
  font-size: 13px;
  color: var(--cyan);
}
ul,
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
}
.swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
}
.n {
  margin-left: auto;
  font-family: var(--mono);
  color: var(--green);
}
.mono {
  /* IPv6 の長いアドレスでも、枠からはみ出さないよう折り返す */
  overflow-wrap: anywhere;
  font-family: var(--mono);
  color: var(--cyan);
}
</style>
