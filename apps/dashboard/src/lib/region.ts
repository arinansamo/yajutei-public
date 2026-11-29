/**
 * 「地球全体 › 地域 › 国」の「地域」を、緯度経度からおおまかに決める。
 * 国の境ではなく、緯度と経度の範囲で分けるだけなので、境のあたりの国（トルコやロシアなど）は、どちらに入るかが目安になる。
 */

/** 地域の名前と、そこを眺めるときの地球儀の向き。 */
export type Region = { name: string; lat: number; lng: number };

const REGIONS: Readonly<Record<string, Region>> = {
  europe: { name: "ヨーロッパ", lat: 50, lng: 15 },
  africa: { name: "アフリカ", lat: 5, lng: 20 },
  asia: { name: "アジア", lat: 30, lng: 95 },
  oceania: { name: "オセアニア", lat: -25, lng: 140 },
  northAmerica: { name: "北アメリカ", lat: 40, lng: -100 },
  southAmerica: { name: "南アメリカ", lat: -15, lng: -60 },
  antarctica: { name: "南極", lat: -80, lng: 0 },
};

/**
 * 緯度経度から、おおまかな地域を決める。
 * @param lat 緯度
 * @param lng 経度（-180〜180）
 */
export function regionOf(lat: number, lng: number): Region {
  if (lat < -60) return REGIONS.antarctica as Region;
  if (lng < -30) return (lat > 12 ? REGIONS.northAmerica : REGIONS.southAmerica) as Region;
  if (lng < 60) {
    if (lat > 36) return REGIONS.europe as Region;
    if (lat > 12 && lng > 34) return REGIONS.asia as Region;
    return REGIONS.africa as Region;
  }
  if (lat < -10 || (lng > 150 && lat < 0)) return REGIONS.oceania as Region;
  return REGIONS.asia as Region;
}
