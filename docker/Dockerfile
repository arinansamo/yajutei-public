# 罠（traps）と記録係（recorder）と来客名簿のページ（viewer。来客の地球儀も配る）のイメージを、このファイル 1 つから作る。
# compose.yaml の target で、どれを作るかを選ぶ。リポジトリの直下を渡して作る:
#   docker build -f docker/Dockerfile --target traps .
#
# TypeScript はビルドしない。Node が型を取り除いて src/index.ts をそのまま動かす。

# Node の版は .node-version とそろえる。
# ダイジェストで固定して、同じ版の名前のまま中身が差し替わっても、知らないうちに入れ替わらないようにする
ARG NODE_IMAGE=node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072

# ---- 依存とソースをそろえる ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/traps/package.json apps/traps/
COPY apps/recorder/package.json apps/recorder/
COPY apps/viewer/package.json apps/viewer/
COPY apps/dashboard/package.json apps/dashboard/
# pnpm は package.json の packageManager に書いた版を入れる（版を書く場所を 1 つにする）。
# 本番で要る依存だけを、罠・記録係・来客名簿のページのぶんだけ入れる。入れるときのスクリプトは、どれも要らないので走らせない
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
  && pnpm install --frozen-lockfile --prod --ignore-scripts \
    --filter "@yajutei/traps..." --filter "@yajutei/recorder..." --filter "@yajutei/viewer..."
COPY packages/shared/src packages/shared/src
COPY apps/traps/src apps/traps/src
COPY apps/recorder/src apps/recorder/src
COPY apps/viewer/src apps/viewer/src

# ---- 来客の地球儀（apps/dashboard）を組み立てる ----
# 組み立てに要る道具（Vite・Svelte）は、来客の地球儀のぶんだけ入れる。組み立てたもの（dist）だけを来客名簿のページの箱へ写すので、
# 道具は本番の箱には入らない。サーバーはメモリが 1 GB の小さな機械なので、組み立てに使うメモリに上限を付ける
FROM ${NODE_IMAGE} AS dashboard
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/traps/package.json apps/traps/
COPY apps/recorder/package.json apps/recorder/
COPY apps/viewer/package.json apps/viewer/
COPY apps/dashboard/package.json apps/dashboard/
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
  && pnpm install --frozen-lockfile --ignore-scripts --filter "@yajutei/dashboard..."
COPY apps/dashboard apps/dashboard
RUN NODE_OPTIONS=--max-old-space-size=512 pnpm --filter @yajutei/dashboard build

# ---- 罠・記録係・来客名簿のページに共通の土台 ----
# ファイルは root のもののまま置き、動かすのは一般ユーザーの node にする（動いている途中で書き換えられないように）
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages packages
CMD ["node", "src/index.ts"]

# ---- 罠 ----
FROM runtime AS traps
COPY --from=build /app/apps/traps apps/traps
WORKDIR /app/apps/traps
ENV PORT=8080
# 8080 は偽 WordPress、2222 は SSH の時間稼ぎ
EXPOSE 8080 2222
USER node

# ---- 記録係 ----
FROM runtime AS recorder
# 記録の置き場所。compose.yaml でボリュームをここに重ねる。
# 空のボリュームを初めて重ねるとき、この持ち主（node）が引き継がれる
RUN mkdir /data && chown node:node /data
COPY --from=build /app/apps/recorder apps/recorder
WORKDIR /app/apps/recorder
ENV PORT=3000 DB_PATH=/data/attacks.sqlite
EXPOSE 3000
USER node

# ---- 来客名簿の箱（来客の地球儀のページと、その読むだけの口） ----
FROM runtime AS viewer
COPY --from=build /app/apps/viewer apps/viewer
# 来客の地球儀の組み立て済みのファイル。来客名簿の箱がトップ（/）で配る（apps/viewer/src/index.ts の DASHBOARD_DIR の既定）
COPY --from=dashboard /app/apps/dashboard/dist apps/dashboard/dist
WORKDIR /app/apps/viewer
ENV PORT=3000 DB_PATH=/data/attacks.sqlite
EXPOSE 3000
USER node
