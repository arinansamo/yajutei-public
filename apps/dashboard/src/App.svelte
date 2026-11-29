<script lang="ts">
/**
 * 来客の地球儀。攻撃が来た瞬間を、地球儀の上で眺める。
 * 開いたときに読む口（/globe/api/summary）で全部を並べ、LIVE の口（/globe/api/events）で来たそばから足す。
 * 番付や国ごとの件数は、LIVE で足したぶんがずれないよう、1 分ごとに読み直す。
 */
import { onMount } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import CountryRanking from "./components/CountryRanking.svelte";
import Globe from "./components/Globe.svelte";
import LiveFeed from "./components/LiveFeed.svelte";
import LoginRanking from "./components/LoginRanking.svelte";
import LongestHold from "./components/LongestHold.svelte";
import PlacePanel from "./components/PlacePanel.svelte";
import StatCards from "./components/StatCards.svelte";
import TrapBreakdown from "./components/TrapBreakdown.svelte";
import { connectLive, fetchPlace, fetchSummary } from "./lib/api";
import { countryName, isTodayJst } from "./lib/format";
import type { Arc, View } from "./lib/globe";
import { regionOf } from "./lib/region";
import type {
  CityCount,
  CountryCount,
  LoginRank,
  Place,
  Stats,
  TrapSummary,
  Visit,
} from "./lib/types";

/** 「いま来た客」に並べておく数の上限。 */
const FEED_SIZE = 200;
/** 地球儀に一度に飛ばしておく弧の数の上限と、弧を消すまでの時間（ミリ秒）。 */
const ARC_LIMIT = 80;
const ARC_LIFE_MS = 5000;
/** 番付などを読み直す間隔（ミリ秒）。 */
const REFRESH_MS = 60_000;
/** 開いたときの分が読めなかったとき、読み直すまでの間（ミリ秒）。 */
const START_RETRY_MS = 10_000;
/** 「地球全体」と「地域」の境目の高さ（地球の半径を 1 とした高さ）。 */
const REGION_ALTITUDE = 1.8;

let loading = $state(true);
let loadError = $state<string | null>(null);
let stats = $state<Stats | null>(null);
let byTrap: TrapSummary[] = $state([]);
let countries: CountryCount[] = $state([]);
let cities: CityCount[] = $state([]);
let logins: LoginRank[] = $state([]);
let todaysLongest = $state<Visit | null>(null);
let recent: Visit[] = $state([]);
let arcs: Arc[] = $state([]);
const fresh = new SvelteSet<number>();
let live = $state(false);
let view = $state<View>({ lat: 25, lng: 150, altitude: 2.4 });

/** 選んでいる国と都市。lat・lng は地域を決めるのに使う。 */
let selection = $state<{ country: string; city: string | null; lat: number; lng: number } | null>(
  null,
);
let place = $state<Place | null>(null);
let placeError = $state<string | null>(null);
let globe = $state<ReturnType<typeof Globe> | undefined>();
let arcKey = 0;

/** 「地球全体 › 地域 › 国 › 都市」の道しるべ。 */
const region = $derived(
  selection !== null
    ? regionOf(selection.lat, selection.lng)
    : view.altitude < REGION_ALTITUDE
      ? regionOf(view.lat, view.lng)
      : null,
);
const placeTitle = $derived(
  selection === null
    ? ""
    : selection.city === null
      ? countryName(selection.country)
      : `${countryName(selection.country)} › ${selection.city}`,
);

/** 開いたときに少しずつ弧を飛ばす分のタイマー。読み直すときと、画面を閉じるときに止める。 */
const introTimers = new Set<ReturnType<typeof setTimeout>>();

/** 開いたときの弧のタイマーを、まだ飛んでいない分も含めて止める。 */
function clearIntroTimers(): void {
  for (const timer of introTimers) clearTimeout(timer);
  introTimers.clear();
}

/** 開いたときの分を読む（1 分ごとにも、番付などだけ読み直す）。 */
async function load(first: boolean): Promise<number | null> {
  try {
    const summary = await fetchSummary();
    loadError = null;
    if (summary === null) {
      loadError = "まだ来客なし。アイスティーを冷やして待ちましょう";
      return first ? 0 : null;
    }
    stats = summary.stats;
    byTrap = summary.byTrap;
    countries = summary.countries;
    cities = summary.cities;
    logins = summary.logins;
    todaysLongest = summary.todaysLongest;
    if (first) {
      recent = summary.recent;
      // 開いたときにも地球儀がにぎやかに見えるよう、新しい来客の分の弧を少しずつ飛ばす
      clearIntroTimers();
      summary.recent.slice(0, 20).forEach((visit, i) => {
        const timer = setTimeout(() => {
          introTimers.delete(timer);
          launchArc(visit);
        }, i * 200);
        introTimers.add(timer);
      });
    }
    return summary.lastId;
  } catch (error) {
    console.error(error);
    loadError = "来客名簿の箱から読めませんでした。しばらくしてから読み直してください";
    return null;
  } finally {
    loading = false;
  }
}

/**
 * 来客の場所から、野獣邸へ弧を飛ばす。場所の分からない来客は飛ばさない。
 * @param visit 来客
 */
function launchArc(visit: Visit): void {
  if (visit.latitude === null || visit.longitude === null) return;
  const arc: Arc = {
    key: arcKey++,
    startLat: visit.latitude,
    startLng: visit.longitude,
    trap: visit.trap,
    bornAt: Date.now(),
  };
  arcs = [...arcs.slice(-(ARC_LIMIT - 1)), arc];
}

/**
 * LIVE で来客が来たとき。いま来た客の上に足し（同じ来客の繰り返しなら上へ動かし）、弧を飛ばし、国と都市の件数を足す。
 * @param visit 来客
 * @param added この知らせで増えた回数
 */
function onVisit(visit: Visit, added: number): void {
  recent = [visit, ...recent.filter((v) => v.id !== visit.id)].slice(0, FEED_SIZE);
  fresh.add(visit.id);
  setTimeout(() => fresh.delete(visit.id), 3000);
  launchArc(visit);
  if (visit.country !== null) {
    const known = countries.find((c) => c.country === visit.country);
    const next = known ?? { country: visit.country, count: 0, sources: 0, heldMs: 0, byTrap: {} };
    next.count += added;
    next.byTrap[visit.trap] = (next.byTrap[visit.trap] ?? 0) + added;
    countries = (known ? countries : [...countries, next]).toSorted((a, b) => b.count - a.count);
    const city = cities.find((c) => c.country === visit.country && c.city === visit.city);
    if (city !== undefined) {
      city.count += added;
      city.byTrap[visit.trap] = (city.byTrap[visit.trap] ?? 0) + added;
      cities = [...cities];
    } else if (visit.city !== null && visit.latitude !== null && visit.longitude !== null) {
      cities = [
        ...cities,
        {
          country: visit.country,
          city: visit.city,
          latitude: visit.latitude,
          longitude: visit.longitude,
          count: added,
          heldMs: visit.heldMs,
          byTrap: { [visit.trap]: added },
        },
      ];
    }
  }
  if (isTodayJst(visit.startedAt, new Date()) && visit.heldMs > (todaysLongest?.heldMs ?? -1)) {
    todaysLongest = visit;
  }
}

/**
 * 国（と都市）を選び、地球儀をそこへ向け、詳しい中身を読む。
 * @param country 国（2 文字）
 * @param city 都市。国全体なら null
 * @param lat 向ける緯度
 * @param lng 向ける経度
 */
async function select(
  country: string,
  city: string | null,
  lat: number,
  lng: number,
): Promise<void> {
  selection = { country, city, lat, lng };
  place = null;
  placeError = null;
  globe?.flyTo({ lat, lng, altitude: city === null ? 1.2 : 0.7 });
  try {
    const loaded = await fetchPlace(country, city);
    // 読み込むあいだに別の場所を選んでいたら、古い方は捨てる
    if (selection?.country === country && selection.city === city) place = loaded;
  } catch (error) {
    console.error(error);
    placeError = "詳しい中身を読めませんでした";
  }
}

/**
 * 国の番付から国を選ぶ。地球儀は、その国の都市の点の真ん中（来客の多さで重みを付ける）へ向ける。
 * @param country 国（2 文字）
 */
function selectFromRanking(country: string): void {
  const points = cities.filter((c) => c.country === country);
  const weight = points.reduce((sum, c) => sum + c.count, 0);
  const lat =
    weight === 0 ? view.lat : points.reduce((s, c) => s + c.latitude * c.count, 0) / weight;
  const lng =
    weight === 0 ? view.lng : points.reduce((s, c) => s + c.longitude * c.count, 0) / weight;
  void select(country, null, lat, lng);
}

/** 選ぶのをやめ、地球全体に戻る。 */
function showWorld(): void {
  selection = null;
  place = null;
  globe?.flyTo({ lat: view.lat, lng: view.lng, altitude: 2.4 });
}

/** 選ぶのをやめ、地域を眺める。 */
function showRegion(): void {
  if (region === null) return;
  const target = region;
  selection = null;
  place = null;
  globe?.flyTo({ lat: target.lat, lng: target.lng, altitude: 1.6 });
}

onMount(() => {
  let disconnect: (() => void) | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /**
   * 開いたときの分を読み、その最後の番号から LIVE の口につなぐ（取りこぼしが多すぎると言われたら、ここからやり直す）。
   * 読めなかったときは、間をあけてやり直す（記録係が起きる途中や、通信が一瞬切れただけで LIVE が止まったままにならないように）。
   */
  const start = (): void =>
    void load(true).then((lastId) => {
      if (stopped) return;
      if (lastId === null) {
        retry = setTimeout(() => {
          retry = null;
          start();
        }, START_RETRY_MS);
        return;
      }
      disconnect = connectLive(lastId, {
        onVisit,
        onStats: (next) => {
          stats = next;
        },
        onStatus: (connected) => {
          live = connected;
        },
        onReload: () => {
          disconnect?.();
          disconnect = null;
          start();
        },
      });
    });
  start();
  const refresh = setInterval(() => void load(false), REFRESH_MS);
  const sweep = setInterval(() => {
    const now = Date.now();
    if (arcs.some((arc) => now - arc.bornAt > ARC_LIFE_MS)) {
      arcs = arcs.filter((arc) => now - arc.bornAt <= ARC_LIFE_MS);
    }
  }, 1000);
  return () => {
    stopped = true;
    if (retry !== null) clearTimeout(retry);
    clearIntroTimers();
    disconnect?.();
    clearInterval(refresh);
    clearInterval(sweep);
  };
});
</script>

<div class="page">
  <header class="top">
    <h1>野獣邸 来客の地球儀</h1>
    <nav class="crumbs" aria-label="今見ている場所">
      <ol>
        <li>
          <button
            type="button"
            onclick={showWorld}
            aria-current={region === null && selection === null ? "location" : undefined}
          >
            地球全体
          </button>
        </li>
        {#if region !== null}
          <li>
            <button
              type="button"
              onclick={showRegion}
              aria-current={selection === null ? "location" : undefined}
            >
              {region.name}
            </button>
          </li>
        {/if}
        {#if selection !== null}
          <li><span aria-current="location">{placeTitle}</span></li>
        {/if}
      </ol>
    </nav>
  </header>

  {#if stats !== null}
    <StatCards {stats} />
  {:else if loading}
    <p class="sub">読み込んでいます…</p>
  {/if}
  {#if loadError !== null}
    <p class="notice" role="status">{loadError}</p>
  {/if}

  <div class="layout">
    <div class="left">
      <CountryRanking
        {countries}
        selected={selection?.country ?? null}
        onSelect={selectFromRanking}
      />
      <TrapBreakdown {byTrap} />
    </div>
    <div class="center">
      <Globe
        bind:this={globe}
        {countries}
        {cities}
        {arcs}
        selectedCountry={selection?.country ?? null}
        onCountry={(country, lat, lng) => void select(country, null, lat, lng)}
        onCity={(city) => void select(city.country, city.city, city.latitude, city.longitude)}
        onView={(pov) => {
          view = pov;
        }}
      />
      <p class="legend">
        <span class="swatch wp" aria-hidden="true"></span>偽 WordPress（明るい水色・細い弧）
        <span class="swatch ssh" aria-hidden="true"></span>SSH の時間稼ぎ（暗めの橙・太い弧）
      </p>
      {#if selection !== null}
        <div class="detail">
          <PlacePanel {place} title={placeTitle} error={placeError} onClose={showWorld} />
        </div>
      {/if}
    </div>
    <div class="right">
      <LiveFeed visits={recent} {live} {fresh} />
      <LoginRanking {logins} />
      <LongestHold visit={todaysLongest} />
    </div>
  </div>
</div>

<style>
.page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 1680px;
  margin: 0 auto;
  padding: 16px;
}
.top {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 24px;
}
h1 {
  margin: 0;
  font-size: 24px;
  color: var(--green);
  text-shadow: 0 0 8px rgba(61, 255, 160, 0.6);
  letter-spacing: 0.08em;
}
.crumbs ol {
  display: flex;
  flex-wrap: wrap;
  list-style: none;
  margin: 0;
  padding: 0;
}
.crumbs li + li::before {
  content: "›";
  margin: 0 8px;
  color: var(--dim);
}
.crumbs button {
  background: none;
  border: none;
  padding: 0;
  color: var(--cyan);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.crumbs button[aria-current] {
  color: var(--text);
  text-decoration: none;
}
.crumbs span {
  color: var(--text);
}
.notice {
  margin: 0;
  padding: 10px;
  border: 1px dashed var(--line);
  border-radius: 6px;
  color: var(--dim);
  text-align: center;
}
.layout {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(0, 2.4fr) minmax(280px, 1.2fr);
  gap: 12px;
  align-items: start;
}
.left,
.right {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.center {
  position: relative;
  height: min(72vh, 820px);
  border: 1px solid var(--line);
  border-radius: 6px;
  background: radial-gradient(circle at 50% 45%, #06202a 0%, var(--bg) 70%);
  overflow: hidden;
}
.legend {
  position: absolute;
  left: 10px;
  bottom: 6px;
  margin: 0;
  font-size: 12px;
  color: var(--dim);
  pointer-events: none;
}
.swatch {
  display: inline-block;
  width: 14px;
  height: 4px;
  margin: 0 4px 2px 10px;
  vertical-align: middle;
}
.swatch.wp {
  height: 2px;
  background: #8eeaff;
}
.swatch.ssh {
  height: 5px;
  background: #d9661c;
}
.detail {
  position: absolute;
  top: 10px;
  right: 10px;
  width: min(320px, calc(100% - 20px));
  max-height: calc(100% - 20px);
  overflow-y: auto;
}
@media (max-width: 1100px) {
  .layout {
    grid-template-columns: 1fr 1fr;
  }
  .center {
    grid-column: 1 / -1;
    order: -1;
    height: 60vh;
  }
}
@media (max-width: 640px) {
  .page {
    padding: 12px;
  }
  .layout {
    grid-template-columns: 1fr;
  }
  .center {
    height: 56vh;
  }
  .detail {
    top: auto;
    left: 10px;
    bottom: 10px;
    width: auto;
    max-height: 65%;
  }
}
</style>
