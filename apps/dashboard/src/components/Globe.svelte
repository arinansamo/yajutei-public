<script lang="ts">
/**
 * 真ん中の大きな地球儀（globe.gl）。攻撃元の都市に点を置き、点から野獣邸（東京）へ弧を飛ばす。
 * 弧の色は罠ごと、点の大きさは来客の数。ドラッグで回し、ホイールで近づき、点や国を押すと選べる。
 * 地図の形（国の境）は Natural Earth のデータ（world-atlas の countries-110m）を、組み立てたファイルに入れて自分のサーバーから配る。
 * 外の地図の画像は使わない。Natural Earth のデータはパブリックドメイン、world-atlas（データを TopoJSON にまとめたもの）は ISC ライセンス。
 * 地球儀のラベル（polygonLabel・pointLabel）は HTML として出されるので使わない（攻撃者が送った文字を混ぜないため）。
 */
import type { Feature, Geometry } from "geojson";
import type { GlobeInstance } from "globe.gl";
import { onMount } from "svelte";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlasUrl from "world-atlas/countries-110m.json?url";
import { alpha2Of } from "../lib/countries";
import { countryName, trapColor } from "../lib/format";
import { type Arc, HOME, type View } from "../lib/globe";
import type { CityCount, CountryCount } from "../lib/types";

type Props = {
  countries: CountryCount[];
  cities: CityCount[];
  arcs: Arc[];
  /** 選んでいる国（2 文字）。選んでいなければ null */
  selectedCountry: string | null;
  /** 国を押したとき。lat・lng は押した場所 */
  onCountry: (country: string, lat: number, lng: number) => void;
  /** 都市の点を押したとき */
  onCity: (city: CityCount) => void;
  /** 近づいたり離れたりしたとき（今見ている場所と高さ） */
  onView: (pov: View) => void;
};
let { countries, cities, arcs, selectedCountry, onCountry, onCity, onView }: Props = $props();

let container: HTMLDivElement;
let globe = $state<GlobeInstance | null>(null);
let failed = $state(false);
/** 国の境（GeoJSON）。properties.code に 2 文字の書き方を入れておく */
let shapes = $state<Feature<Geometry, { name: string; code: string | null }>[]>([]);

/** 国ごとの件数（国の塗りの濃さを決める）。 */
const countByCountry = $derived(new Map(countries.map((c) => [c.country, c.count])));
const maxCountry = $derived(Math.max(1, ...countries.map((c) => c.count)));
const maxCity = $derived(Math.max(1, ...cities.map((c) => c.count)));

/** 件数の多い罠の色（点の色）。 */
function dominantColor(byTrap: Record<string, number>): string {
  const [trap] = Object.entries(byTrap).sort((a, b) => b[1] - a[1])[0] ?? ["wordpress"];
  return trapColor(trap);
}

/**
 * 国の塗り。来客の多い国ほど濃い緑にし、選んだ国は明るくする。
 * 地球儀は、あとから好きなときにこの関数を呼び直す（ほかの層を更新したときなど）。そのときに状態を読みに行くと、
 * 呼ばれた時点の値になって塗りがずれるので、塗るのに要る値はすべて引数で受け取る。
 * @param code 国（2 文字）。分からなければ null
 * @param selected 選んでいる国
 * @param counts 国ごとの来客の数（これまでの累計）
 * @param max いちばん多い国の来客の数
 */
function capColor(
  code: string | null,
  selected: string | null,
  counts: ReadonlyMap<string, number>,
  max: number,
): string {
  if (code === null) return "rgba(14, 34, 42, 0.9)";
  if (code === selected) return "rgba(61, 255, 160, 0.55)";
  const count = counts.get(code) ?? 0;
  if (count === 0) return "rgba(14, 34, 42, 0.9)";
  const strength = 0.15 + 0.45 * Math.sqrt(count / max);
  return `rgba(61, 255, 160, ${strength.toFixed(3)})`;
}

onMount(() => {
  let disposed = false;
  let resize: ResizeObserver | null = null;
  (async () => {
    try {
      // globe.gl（three.js を含む）は大きいので、ほかの部分を先に出せるよう、あとから読み込む
      const [{ default: Globe }, topology] = await Promise.all([
        import("globe.gl"),
        fetch(atlasUrl).then((res) => res.json() as Promise<Topology>),
      ]);
      if (disposed) return;
      const collection = feature(
        topology,
        topology.objects.countries as GeometryCollection<{ name: string }>,
      );
      shapes = collection.features.map((f) => ({
        ...f,
        properties: { name: f.properties.name, code: alpha2Of(f.id, f.properties.name) },
      }));
      const instance = new Globe(container, { animateIn: false })
        .backgroundColor("rgba(0,0,0,0)")
        .showAtmosphere(true)
        .atmosphereColor("#36d6ff")
        .atmosphereAltitude(0.18)
        .polygonSideColor(() => "rgba(0, 0, 0, 0)")
        .polygonStrokeColor(() => "#1f5a5f")
        .polygonsTransitionDuration(300)
        .polygonLabel(() => "")
        .onPolygonClick((shape, _event, coords) => {
          const code = (shape as (typeof shapes)[number]).properties.code;
          if (code !== null) onCountry(code, coords.lat, coords.lng);
        })
        .pointLat("latitude")
        .pointLng("longitude")
        .pointsMerge(false)
        .pointsTransitionDuration(400)
        .pointLabel(() => "")
        .onPointClick((point) => onCity(point as CityCount))
        .arcStartLat("startLat")
        .arcStartLng("startLng")
        .arcEndLat(() => HOME.lat)
        .arcEndLng(() => HOME.lng)
        .arcColor((arc: object) => {
          const color = trapColor((arc as Arc).trap);
          return [`${color}33`, color];
        })
        // 偽 WordPress は細く短い、SSH の時間稼ぎは太く長い弧にして、色が見分けにくくても分かるようにする
        .arcStroke((arc) => ((arc as Arc).trap === "ssh-tarpit" ? 0.9 : 0.45))
        .arcDashLength((arc) => ((arc as Arc).trap === "ssh-tarpit" ? 0.6 : 0.3))
        .arcDashGap(2)
        .arcDashInitialGap(1)
        .arcDashAnimateTime(1600)
        .arcsTransitionDuration(0)
        .arcAltitudeAutoScale(0.4)
        .ringsData([HOME])
        .ringColor(() => (t: number) => `rgba(61, 255, 160, ${(1 - t).toFixed(3)})`)
        .ringMaxRadius(4)
        .ringPropagationSpeed(2)
        .ringRepeatPeriod(1400)
        .htmlElementsData([HOME])
        .htmlElement(() => {
          const label = document.createElement("div");
          label.className = "home-label";
          label.textContent = "野獣邸（東京）";
          return label;
        })
        .onZoom((pov) => onView(pov))
        .pointOfView({ lat: 25, lng: 150, altitude: 2.4 });
      // 地球儀の色（画像は使わず、暗い海の色にする）
      const material = instance.globeMaterial() as unknown as {
        color: { set: (c: string) => void };
        emissive?: { set: (c: string) => void };
      };
      material.color.set("#03141c");
      material.emissive?.set("#020a0f");
      const controls = instance.controls() as unknown as {
        autoRotate: boolean;
        autoRotateSpeed: number;
      };
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.25;
      resize = new ResizeObserver(() => {
        instance.width(container.clientWidth).height(container.clientHeight);
      });
      resize.observe(container);
      globe = instance;
    } catch (error) {
      console.error("地球儀を出せませんでした", error);
      failed = true;
    }
  })();
  return () => {
    disposed = true;
    resize?.disconnect();
    globe?._destructor();
    globe = null;
  };
});

// 国の境と塗り。国ごとの件数が変わるたび（読み直し・LIVE で来客が来たとき）に塗り直す
$effect(() => {
  if (globe === null) return;
  const selected = selectedCountry;
  const counts = countByCountry;
  const max = maxCountry;
  globe
    .polygonsData(shapes)
    .polygonCapColor((shape) =>
      capColor((shape as (typeof shapes)[number]).properties.code, selected, counts, max),
    )
    .polygonAltitude((shape) =>
      selected !== null && (shape as (typeof shapes)[number]).properties.code === selected
        ? 0.02
        : 0.006,
    );
});

// 都市の点（大きさは来客の数）
$effect(() => {
  if (globe === null) return;
  const max = maxCity;
  globe
    .pointsData(cities)
    .pointColor((city) => dominantColor((city as CityCount).byTrap))
    .pointAltitude((city) => 0.01 + 0.06 * Math.sqrt((city as CityCount).count / max))
    .pointRadius((city) => 0.25 + 0.9 * Math.sqrt((city as CityCount).count / max));
});

// 野獣邸へ飛ぶ弧
$effect(() => {
  globe?.arcsData(arcs);
});

/**
 * 地球儀の向きを変える（国や地域を選んだとき）。
 * @param pov 見る場所と高さ
 */
export function flyTo(pov: View): void {
  if (globe === null) return;
  const controls = globe.controls() as unknown as { autoRotate: boolean };
  controls.autoRotate = false;
  globe.pointOfView(pov, 1200);
}

/** 選んだ国の名前（読み上げ用）。 */
const selectedName = $derived(selectedCountry === null ? null : countryName(selectedCountry));
</script>

<div
  class="globe"
  bind:this={container}
  role="img"
  aria-label={selectedName === null
    ? "攻撃元から野獣邸（東京）へ弧が飛ぶ地球儀"
    : `攻撃元から野獣邸（東京）へ弧が飛ぶ地球儀。${selectedName}を選んでいます`}
>
  {#if failed}
    <p class="fallback">
      地球儀を出せませんでした（WebGL
      が使えないブラウザかもしれません）。数字と番付はそのまま見られます
    </p>
  {/if}
</div>

<style>
.globe {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  cursor: grab;
}
.globe:active {
  cursor: grabbing;
}
.fallback {
  position: absolute;
  inset: 40% 10% auto;
  text-align: center;
  color: var(--dim);
}
:global(.home-label) {
  color: var(--green);
  font-size: 12px;
  text-shadow: 0 0 6px rgba(61, 255, 160, 0.8);
  white-space: nowrap;
  pointer-events: none;
  transform: translate(8px, -50%);
}
</style>
