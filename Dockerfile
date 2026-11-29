# 罠（traps）と記録係（recorder）のイメージを、このファイル 1 つから作る。
# compose.yaml から target で選ぶ（docker build --target traps . でも作れる）。
#
# TypeScript はビルドしない。Node が型を取り除いてそのまま動かすので、tsx もビルドの手順も要らない。

# Node の版は .node-version とそろえる。
# ダイジェストで固定して、同じ版の名前のまま中身が差し替わっても、知らないうちに入れ替わらないようにする
ARG NODE_IMAGE=node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072

# ---- 依存を入れる ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/traps/package.json apps/traps/
COPY apps/recorder/package.json apps/recorder/
COPY apps/dashboard/package.json apps/dashboard/
# pnpm は package.json の packageManager に書いた版を入れる（版を書く場所を 1 つにする）。
# 本番で要る依存だけを、罠と記録係のぶんだけ入れる。入れるときのスクリプトは走らせない（どれも要らない）
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
  && pnpm install --frozen-lockfile --prod --ignore-scripts \
    --filter "@yajutei/traps..." --filter "@yajutei/recorder..."
COPY packages/shared/src packages/shared/src

# ---- 罠 ----
FROM ${NODE_IMAGE} AS traps
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
WORKDIR /app
# ファイルは root のもののまま置き、動かすのは node（書き換えられないように）
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/shared packages/shared
COPY --from=deps /app/apps/traps/node_modules apps/traps/node_modules
COPY apps/traps/package.json apps/traps/
COPY apps/traps/src apps/traps/src
USER node
WORKDIR /app/apps/traps
EXPOSE 8080
CMD ["node", "src/index.ts"]

# ---- 記録係 ----
FROM ${NODE_IMAGE} AS recorder
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/data/attacks.sqlite
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/shared packages/shared
COPY --from=deps /app/apps/recorder/node_modules apps/recorder/node_modules
COPY apps/recorder/package.json apps/recorder/
COPY apps/recorder/src apps/recorder/src
# 記録の置き場所。compose.yaml でボリュームをここに重ねる。node が書けるように持ち主を変えておく
# （空のボリュームを初めて重ねるとき、この持ち主が引き継がれる）
RUN mkdir /data && chown node:node /data
USER node
WORKDIR /app/apps/recorder
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/index.ts"]
