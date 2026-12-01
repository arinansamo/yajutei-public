<script lang="ts">
/**
 * 右に出す「いま来た客」の流れ。開いたときに新しい 100 件を並べ、LIVE で来たそばから上に足す。
 * 攻撃者が送った文字（ページ・道具の名前）は、Svelte の {…} で文字として出す（HTML としては出さない）。
 */
import {
  clip,
  countryName,
  formatCount,
  formatHeld,
  formatJst,
  trapColor,
  trapName,
} from "../lib/format";
import type { Visit } from "../lib/types";

type Props = {
  visits: Visit[];
  /** LIVE の口につながっているか */
  live: boolean;
  /** 新しく来た来客の番号（しばらく光らせる） */
  fresh: ReadonlySet<number>;
};
let { visits, live, fresh }: Props = $props();

/**
 * 来客の、叩いたページか罠の中身の書き方。
 * @param visit 来客
 */
function what(visit: Visit): string {
  if (visit.path === null) return trapName(visit.trap);
  return `${visit.method ?? ""} ${visit.path}`.trim();
}
</script>

<section class="panel feed" aria-labelledby="live-feed">
  <h2 id="live-feed">
    いま来た客
    <span class="live" class:on={live} role="status"
      >{live ? "● LIVE" : "○ つなぎ直しています"}</span
    >
  </h2>
  {#if visits.length === 0}
    <p class="sub">まだ来客なし</p>
  {:else}
    <ol aria-live="off">
      {#each visits as visit (visit.id)}
        <li class:fresh={fresh.has(visit.id)}>
          <span class="time">{formatJst(visit.startedAt)}</span>
          <span class="trap" style:color={trapColor(visit.trap)}>{trapName(visit.trap)}</span>
          <span
            class="tag tag-{visit.label === "攻撃"
              ? "attack"
              : visit.label === "下見"
                ? "scout"
                : "other"}"
            >{visit.label}</span
          >
          {#if visit.repeatCount > 1}
            <span class="repeat">×{formatCount(visit.repeatCount)}</span>
          {/if}
          <span class="source">{visit.source}</span>
          <span class="where"
            >{visit.country === null ? "—" : countryName(visit.country)}{visit.city
              ? ` ${visit.city}`
              : ""}</span
          >
          <span class="what" title={what(visit)}>{clip(what(visit), 60)}</span>
          {#if visit.userAgent !== null}
            <span class="ua" title={visit.userAgent}>{clip(visit.userAgent, 48)}</span>
          {/if}
          <span class="held">{formatHeld(visit.heldMs)}</span>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
/*
 * 右の列の残りの高さを、この欄が埋める。ただし下に並ぶ番付などに押されても、数件は見える高さより縮めない
 * （画面の高さの 4 割。足りないときは右の列ごと送る）。来た客が多ければ、欄の中で送る
 */
.feed {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: max(16rem, 40vh);
}
.live {
  float: right;
  font-size: 12px;
  color: var(--dim);
}
.live.on {
  color: var(--green);
  text-shadow: 0 0 6px rgba(61, 255, 160, 0.7);
}
ol {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
}
/* 幅が狭く、欄を縦に並べてページごと送る形（App.svelte の 900px の切り替えと同じ幅）では、高さの決まった列が無いので、欄の高さで止める */
@media (max-width: 900px) {
  .feed {
    flex: none;
    min-height: 0;
  }
  ol {
    flex: none;
    max-height: 46vh;
  }
}
li {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  padding: 5px 4px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  transition: background 1.5s;
}
li.fresh {
  background: rgba(61, 255, 160, 0.12);
}
.time,
.source,
.held,
.repeat {
  font-family: var(--mono);
}
.time {
  color: var(--dim);
}
.source {
  color: var(--cyan);
  /* IPv6 の長いアドレスでも、行からはみ出さないよう折り返す */
  overflow-wrap: anywhere;
}
.repeat {
  color: var(--cyan);
}
.held {
  margin-left: auto;
  color: var(--green);
}
.what,
.ua {
  flex-basis: 100%;
  font-family: var(--mono);
  word-break: break-all;
}
.ua {
  color: var(--dim);
}
.tag {
  padding: 0 5px;
  border: 1px solid;
  border-radius: 3px;
}
.tag-attack {
  color: var(--red);
}
.tag-scout {
  color: var(--amber);
}
.tag-other {
  color: var(--dim);
}
</style>
