import { describe, expect, it } from "vitest";
import { ARC_RATE, arcRates, HOME, isNearHome, pickWeighted } from "./globe";

describe("isNearHome", () => {
  it("野獣邸そのものと、緯度・経度が 1.5 度より近いところはそばとみなす", () => {
    expect(isNearHome(HOME.lat, HOME.lng)).toBe(true);
    expect(isNearHome(HOME.lat + 1.49, HOME.lng - 1.49)).toBe(true);
  });

  it("ちょうど 1.5 度離れたところは、そばとみなさない", () => {
    expect(isNearHome(HOME.lat + 1.5, HOME.lng)).toBe(false);
    expect(isNearHome(HOME.lat, HOME.lng - 1.5)).toBe(false);
  });

  it("緯度か経度のどちらかが離れていれば、そばとみなさない", () => {
    expect(isNearHome(HOME.lat, HOME.lng + 10)).toBe(false);
    expect(isNearHome(HOME.lat - 10, HOME.lng)).toBe(false);
  });
});

describe("pickWeighted", () => {
  const items = [
    { name: "a", weight: 1 },
    { name: "b", weight: 3 },
  ];
  const weightOf = (item: { weight: number }) => item.weight;

  it("乱数の位置に合わせて、重みの幅で選ぶ", () => {
    expect(pickWeighted(items, weightOf, () => 0)?.name).toBe("a");
    expect(pickWeighted(items, weightOf, () => 0.24)?.name).toBe("a");
    expect(pickWeighted(items, weightOf, () => 0.25)?.name).toBe("b");
    expect(pickWeighted(items, weightOf, () => 0.999)?.name).toBe("b");
  });

  it("空の並びや、重みの合計が 0 のときは選ばない", () => {
    expect(pickWeighted([], weightOf, () => 0.5)).toBeUndefined();
    expect(pickWeighted([{ weight: 0 }, { weight: 0 }], weightOf, () => 0.5)).toBeUndefined();
  });

  it("負の重みは 0 として扱い、選ばない", () => {
    const mixed = [
      { name: "minus", weight: -5 },
      { name: "plus", weight: 2 },
    ];
    expect(pickWeighted(mixed, weightOf, () => 0)?.name).toBe("plus");
  });

  it("丸めで最後まで残っても、末尾の重み 0 のものは選ばない", () => {
    const tail = [
      { name: "a", weight: 1 },
      { name: "zero", weight: 0 },
    ];
    // 乱数は 1 未満の約束だが、丸めで合計ちょうどに届いた場合を作る
    expect(pickWeighted(tail, weightOf, () => 1)?.name).toBe("a");
  });
});

describe("arcRates", () => {
  it("いちばん多い都市は上限、来客 0 の都市は下限になる", () => {
    const [most, none] = arcRates([100, 0], Number.POSITIVE_INFINITY);
    expect(most).toBeCloseTo(ARC_RATE.max);
    expect(none).toBeCloseTo(ARC_RATE.min);
  });

  it("あいだは来客の数の平方根でならす", () => {
    const [, quarter] = arcRates([100, 25], Number.POSITIVE_INFINITY);
    expect(quarter).toBeCloseTo(ARC_RATE.min + (ARC_RATE.max - ARC_RATE.min) * 0.5);
  });

  it("どの都市も来客が 1 件でも、いちばん多い都市として上限になる", () => {
    expect(arcRates([1, 1], Number.POSITIVE_INFINITY)).toEqual([ARC_RATE.max, ARC_RATE.max]);
  });

  it("合計が上限以下なら、そのまま返す", () => {
    const rates = arcRates([100, 1], 10);
    expect(rates[0]).toBeCloseTo(ARC_RATE.max);
  });

  it("合計が上限を超えたら、割合を保ったまま合計を上限まで縮める", () => {
    const counts = Array.from({ length: 2000 }, (_, i) => i + 1);
    const loose = arcRates(counts, Number.POSITIVE_INFINITY);
    const rates = arcRates(counts, 38.4);
    const total = rates.reduce((sum, rate) => sum + rate, 0);
    expect(total).toBeCloseTo(38.4);
    expect((rates[0] ?? 0) / (rates[1999] ?? 1)).toBeCloseTo((loose[0] ?? 0) / (loose[1999] ?? 1));
  });

  it("都市が無ければ空の並びを返す", () => {
    expect(arcRates([], 10)).toEqual([]);
  });
});
