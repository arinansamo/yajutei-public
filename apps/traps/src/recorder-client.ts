import type { AttackRecord } from "@yajutei/shared";

/** 記録を記録係へ送る口。送れなくても罠は止めない。 */
export type Reporter = (record: AttackRecord) => void;

/** 記録係へ送るときの決まり。 */
export type RecorderClientOptions = {
  /** 1件を送るのを待つ長さ（ミリ秒）。これを過ぎたら諦める */
  timeoutMs?: number;
  /** 同時に送っている途中の件数の上限。超えた分は捨てる（記録係が遅いときに、罠のメモリを食わないように） */
  maxInFlight?: number;
  /** 送れなかったときに知らせる口 */
  onDrop?: (reason: string) => void;
};

/**
 * 記録係の POST /records へ記録を送る口を作る。
 * 送るのは待たずに裏で行い、記録係が落ちていても遅くても、罠の応答は止めない。
 * @param url 記録係の受け取り口（例: http://127.0.0.1:3000/records）
 * @param options 送るときの決まり
 * @returns 記録を送る口
 */
export function createRecorderClient(url: string, options: RecorderClientOptions = {}): Reporter {
  const { timeoutMs = 2000, maxInFlight = 100, onDrop = () => {} } = options;
  let inFlight = 0;
  return (record) => {
    if (inFlight >= maxInFlight) {
      onDrop("送っている途中の記録が多すぎるので、捨てた");
      return;
    }
    inFlight++;
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((res) => {
        if (!res.ok) onDrop(`記録係が ${res.status} を返した`);
        return res.body?.cancel();
      })
      .catch((error: unknown) => {
        onDrop(`記録係に届かなかった: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        inFlight--;
      });
  };
}
