import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ASN_FILE, CITY_FILE, createGeoLookup, type GeoLookup, NO_GEO } from "./geo.ts";

const lookups: GeoLookup[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const geo of lookups.splice(0)) geo.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** City の住所録に載っている 1 件（GeoLite2 と同じ形の一部）。 */
const TOKYO = {
  country: { iso_code: "JP", names: { en: "Japan", ja: "日本" } },
  city: { names: { en: "Tokyo", ja: "東京" } },
  location: { latitude: 35.6893, longitude: 139.6899 },
};
/** ASN の住所録に載っている 1 件。 */
const GOOGLE = { autonomous_system_number: 15169, autonomous_system_organization: "Google LLC" };

/** 作り物の住所録。載っていない IP は null、"bad" は書き方が読めないことにして投げる。 */
function fakeDb(entries: Record<string, unknown>) {
  return {
    get(ip: string) {
      if (ip === "bad") throw new Error("読めない IP");
      return entries[ip] ?? null;
    },
  };
}

/** 作り物のファイルの置き場で、場所を割り出す口を作る。 */
function setup(
  files: Record<string, { mtime: number; entries: Record<string, unknown> } | "broken">,
) {
  const opened: string[] = [];
  const loadedFiles: string[] = [];
  const errors: string[] = [];
  const geo = createGeoLookup({
    dir: "/geoip",
    mtimeOf: async (file) => {
      const entry = files[path.basename(file)];
      if (entry === undefined) return null;
      // 壊れたファイルは、書き換わったばかり（新しい時刻）ということにする
      return entry === "broken" ? 99 : entry.mtime;
    },
    openFile: async (file) => {
      opened.push(path.basename(file));
      const entry = files[path.basename(file)];
      if (entry === undefined || entry === "broken") throw new Error("壊れたファイル");
      return fakeDb(entry.entries);
    },
    onLoad: (file) => loadedFiles.push(path.basename(file)),
    onError: (file) => errors.push(path.basename(file)),
  });
  lookups.push(geo);
  return { geo, opened, loadedFiles, errors };
}

describe("場所の割り出し", () => {
  it("City と ASN の住所録から、国・都市・緯度経度・回線を出す（都市は日本語の名前を使う）", async () => {
    const { geo, loadedFiles } = setup({
      [CITY_FILE]: { mtime: 1, entries: { "192.0.2.1": TOKYO } },
      [ASN_FILE]: { mtime: 1, entries: { "192.0.2.1": GOOGLE } },
    });
    await geo.refresh();
    expect(loadedFiles).toEqual([CITY_FILE, ASN_FILE]);
    expect(geo.lookup("192.0.2.1")).toEqual({
      country: "JP",
      city: "東京",
      latitude: 35.6893,
      longitude: 139.6899,
      asn: 15169,
      asOrg: "Google LLC",
    });
  });

  it("日本語の名前が無ければ英語、国が分からなければ割り当ての国で代える", async () => {
    const { geo } = setup({
      [CITY_FILE]: {
        mtime: 1,
        entries: {
          "192.0.2.2": {
            city: { names: { en: "Ashburn" } },
            registered_country: { iso_code: "US" },
          },
        },
      },
    });
    await geo.refresh();
    expect(geo.lookup("192.0.2.2")).toEqual({ ...NO_GEO, country: "US", city: "Ashburn" });
  });

  it("住所録が無い・載っていない・IP が読めないときは、すべて null にする", async () => {
    const empty = setup({});
    await empty.geo.refresh();
    expect(empty.geo.lookup("192.0.2.1")).toEqual(NO_GEO);

    const { geo } = setup({ [CITY_FILE]: { mtime: 1, entries: { "192.0.2.1": TOKYO } } });
    await geo.refresh();
    expect(geo.lookup("198.51.100.1")).toEqual(NO_GEO);
    expect(geo.lookup("bad")).toEqual(NO_GEO);
  });

  it("ファイルの更新の時刻が変わったときだけ読み直す", async () => {
    const files = {
      [CITY_FILE]: { mtime: 1, entries: { "192.0.2.1": TOKYO } as Record<string, unknown> },
    };
    const { geo, opened } = setup(files);
    await geo.refresh();
    await geo.refresh();
    expect(opened).toEqual([CITY_FILE]);

    files[CITY_FILE] = { mtime: 2, entries: {} };
    await geo.refresh();
    expect(opened).toEqual([CITY_FILE, CITY_FILE]);
    expect(geo.lookup("192.0.2.1")).toEqual(NO_GEO);
  });

  it("読めないファイルは知らせて、前に読めていた分を使い続ける", async () => {
    const files: Parameters<typeof setup>[0] = {
      [CITY_FILE]: { mtime: 1, entries: { "192.0.2.1": TOKYO } },
    };
    const { geo, errors } = setup(files);
    await geo.refresh();
    files[CITY_FILE] = "broken";
    await geo.refresh();
    expect(errors).toEqual([CITY_FILE]);
    expect(geo.lookup("192.0.2.1").country).toBe("JP");
  });

  it("本物のファイルの読み方: 無いファイルは飛ばし、住所録でないファイルは読めないと知らせる", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "yajutei-geo-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, CITY_FILE), "これは住所録ではない");
    const errors: string[] = [];
    const geo = createGeoLookup({ dir, onError: (file) => errors.push(path.basename(file)) });
    lookups.push(geo);
    await geo.refresh();
    expect(errors).toEqual([CITY_FILE]);
    expect(geo.lookup("192.0.2.1")).toEqual(NO_GEO);
  });
});
