import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

/**
 * 来客の地球儀を組み立てる。組み立てたもの（dist）は、来客名簿の箱（apps/viewer）がトップ（/）で配る。
 * 手元で動かすとき（pnpm dev）は、読むだけの口（/api）を手元の来客名簿の箱へ中継する。
 */
export default defineConfig({
  base: "/",
  plugins: [svelte()],
  build: {
    // 配るファイルの名前に中身の印（ハッシュ）を入れ、来客名簿の箱が長く取っておかせられるようにする（vite の既定）
    assetsDir: "assets",
    // ソースマップは配らない
    sourcemap: false,
    // 地球儀（globe.gl と three.js）は 1 つで 2 MB ほど（gzip で 0.6 MB ほど）あり、分けても小さくならないので、知らせの線をその上に置く
    chunkSizeWarningLimit: 2200,
  },
  server: {
    proxy: {
      "/api": process.env.VIEWER_URL ?? "http://127.0.0.1:3000",
    },
  },
});
