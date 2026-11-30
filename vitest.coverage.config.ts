import { defineConfig } from "vitest/config";

/**
 * リポジトリの直下からテストをまとめて回し、カバレッジ（テストがコードのどこまでを通ったか）を測る。
 *   pnpm test:coverage
 * ふだんの pnpm test は、今までどおり各パッケージで回す。
 * 名前を vitest.config.ts にしないのは、各パッケージの vitest が上の階層へこの設定を探しに来て、読んでしまうため。
 */
export default defineConfig({
  test: {
    // テストのあるパッケージ
    projects: ["apps/traps", "apps/recorder", "apps/viewer", "packages/shared", "apps/dashboard"],
    coverage: {
      provider: "v8",
      include: [
        "apps/traps/src/**/*.ts",
        "apps/recorder/src/**/*.ts",
        "apps/viewer/src/**/*.ts",
        "packages/shared/src/**/*.ts",
        // ダッシュボードは画面の部品が多く、テストのあるのは地球儀の計算だけなので、そこだけ測る
        "apps/dashboard/src/lib/globe.ts",
      ],
      // 各アプリの index.ts は、環境変数を読んで起動するだけの入口。Docker で立ち上げて確かめる（docker/smoke.sh）
      // index.ts と *-cli.ts は、部品を組んで立ち上げるだけの入口（中身は部品の側でテストする）
      exclude: ["**/*.test.ts", "apps/*/src/index.ts", "apps/*/src/*-cli.ts"],
      // 画面に表、CI のまとめ用に同じ表を coverage/coverage.txt に、細かく見る用に HTML を出す
      reporter: ["text", ["text", { file: "coverage.txt" }], "html"],
      // 下限。入れたときの値（行 98%・文 96%・分岐 93%・関数 91%）から少しだけ下げた数にして、
      // テストの無いコードが増えて下がったら CI を落とす
      thresholds: {
        lines: 95,
        statements: 93,
        branches: 90,
        functions: 88,
      },
    },
  },
});
