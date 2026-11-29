<script lang="ts">
/** 右に出す、試されたログインの番付。名前と合言葉は攻撃者が送った文字なので、文字として出す。 */
import { clip, formatCount } from "../lib/format";
import type { LoginRank } from "../lib/types";

let { logins }: { logins: LoginRank[] } = $props();
</script>

<section class="panel" aria-labelledby="login-ranking">
  <h2 id="login-ranking">試されたログインの番付（見ろよ見ろよ）</h2>
  {#if logins.length === 0}
    <p class="sub">まだログインを試した客はいません</p>
  {:else}
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>名前</th>
          <th>合言葉</th>
          <th>回数</th>
        </tr>
      </thead>
      <tbody>
        {#each logins as row, i (`${row.username}\u0000${row.password}`)}
          <tr>
            <td class="n">{i + 1}</td>
            <td class="mono" title={row.username}>{clip(row.username, 24)}</td>
            <td class="mono" title={row.password}>{clip(row.password, 24)}</td>
            <td class="n">{formatCount(row.count)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

<style>
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
th,
td {
  padding: 3px 4px;
  border-bottom: 1px solid var(--line);
  text-align: left;
}
th {
  color: var(--dim);
  font-weight: 400;
}
.n {
  text-align: right;
  font-family: var(--mono);
  color: var(--green);
}
.mono {
  font-family: var(--mono);
  color: var(--cyan);
  word-break: break-all;
}
</style>
