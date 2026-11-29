/**
 * 来客名簿の箱（apps/viewer）の、来客の地球儀のための読むだけの口を呼ぶ。どれも同じサーバーの /globe/api の下。
 */
import type { Place, Stats, Summary, Visit } from "./types";

/** 読むだけの口の始まり。ページと同じサーバーから読む（CSP も自分のサーバーへの読み込みしか許さない）。 */
const API = `${import.meta.env.BASE_URL}api`;

/** 開いたときに読む分。DB や表がまだ無ければ null。 */
export async function fetchSummary(): Promise<Summary | null> {
  const res = await fetch(`${API}/summary`, { cache: "no-store" });
  if (!res.ok) throw new Error(`読むだけの口が ${res.status} を返しました`);
  return (await res.json()) as Summary | null;
}

/**
 * 国や都市の詳しい中身を読む。
 * @param country 国（2 文字）
 * @param city 都市。国全体なら null
 */
export async function fetchPlace(country: string, city: string | null): Promise<Place | null> {
  const query = new URLSearchParams({ country });
  if (city !== null) query.set("city", city);
  const res = await fetch(`${API}/place?${query}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`読むだけの口が ${res.status} を返しました`);
  return (await res.json()) as Place | null;
}

/** LIVE の口から受け取る出来事。 */
export type LiveHandlers = {
  /** 新しい来客か、同じ来客の繰り返しが増えた。added はこの知らせで増えた回数 */
  onVisit: (visit: Visit, added: number) => void;
  onStats: (stats: Stats) => void;
  /** つながったか、切れたか */
  onStatus: (connected: boolean) => void;
  /** 取りこぼした分が多すぎて送りきれないので、初めに読む口から読み直してほしいと言われた（この口はもう閉じてある） */
  onReload: () => void;
};

/**
 * LIVE の口（SSE）につなぐ。切れたら、少し待ってから、それまでに受け取った最後の番号の先からつなぎ直す。
 * @param after 開いたときに読んだ分の、最後の番号
 * @param handlers 出来事を受け取る口
 * @returns つなぐのをやめる口
 */
export function connectLive(after: number, handlers: LiveHandlers): () => void {
  let lastId = after;
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let waitMs = 1000;

  const open = () => {
    source = new EventSource(`${API}/events?after=${lastId}`);
    source.addEventListener("open", () => {
      waitMs = 1000;
      handlers.onStatus(true);
    });
    source.addEventListener("visit", (event) => {
      const { visit, added } = JSON.parse((event as MessageEvent<string>).data) as {
        visit: Visit;
        added: number;
      };
      lastId = Math.max(lastId, visit.id);
      handlers.onVisit(visit, added);
    });
    source.addEventListener("stats", (event) => {
      handlers.onStats(JSON.parse((event as MessageEvent<string>).data) as Stats);
    });
    source.addEventListener("reload", () => {
      closed = true;
      source?.close();
      handlers.onReload();
    });
    source.addEventListener("error", () => {
      // ブラウザに任せずに、受け取った最後の番号を付けて、間をあけながら自分でつなぎ直す
      source?.close();
      handlers.onStatus(false);
      if (closed) return;
      retry = setTimeout(open, waitMs);
      waitMs = Math.min(waitMs * 2, 30_000);
    });
  };
  open();
  return () => {
    closed = true;
    if (retry !== null) clearTimeout(retry);
    source?.close();
  };
}
