#!/usr/bin/env bash
# docker compose で立ち上げた罠と記録係が、決めたとおりにつながっているかを確かめる。
# 先に `docker compose -f docker/compose.yaml up -d --build --wait` で立ち上げておく。
# CI（.github/workflows/compose.yml）から呼ぶ。どこから呼んでも、この横の compose.yaml を相手にする
set -euo pipefail
export COMPOSE_FILE="$(dirname "$0")/compose.yaml"

BASE="http://127.0.0.1:${TRAP_PORT:-8080}"
failed=0
pass() { echo "ok   $1"; }
fail() {
  echo "FAIL $1"
  failed=1
}

# 記録係の中で、たまった記録を SQL で読む
query() {
  docker compose exec -T recorder node -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
    console.log(JSON.stringify(db.prepare(process.argv[1]).all()));
  ' "$1"
}

# コンテナの中から外へ出られないことを確かめる（出られたら失敗）
cannot_reach() {
  local service=$1 url=$2
  if docker compose exec -T "$service" node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(5000) }).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  ' "$url"; then
    fail "$service から $url に届いてしまう"
  else
    pass "$service から $url には届かない"
  fi
}

# 1. 入口から罠に届き、罠の Server がそのまま見える
headers=$(curl -s -D - -o /dev/null "$BASE/")
if grep -qi '^server: nginx/1.14.514' <<<"$headers" && [ "$(grep -ci '^server:' <<<"$headers")" = 1 ]; then
  pass "入口の返事に、罠の Server だけが付く"
else
  fail "入口の返事の Server が違う: $(grep -i '^server:' <<<"$headers" | tr -d '\r')"
fi

# 2. 攻撃者が攻撃元を偽るヘッダーを送っても、記録には本当の送り元が残る
curl -s -o /dev/null -H 'X-Real-IP: 198.51.100.7' -H 'X-Real-Port: 1919' \
  -d 'log=admin&pwd=smoke-test' "$BASE/wp-login.php"
sleep 2
rows=$(query "select source_ip, source_port from attacks where detail like '%smoke-test%'")
echo "     記録: $rows"
if [ "$rows" = "[]" ]; then
  fail "ログインの試行が記録されていない"
elif grep -q '198.51.100.7' <<<"$rows"; then
  fail "偽のヘッダーの IP がそのまま記録された"
elif grep -q '"source_port":1919[,}]' <<<"$rows"; then
  fail "偽のヘッダーのポートがそのまま記録された"
else
  pass "ログインの試行が、本当の送り元で記録された"
fi

# 3. 記録係はホストのどのポートにも出ていない
published=$(docker port "$(docker compose ps -q recorder)")
if [ -n "$published" ]; then
  fail "記録係のポートがホストに出ている: $published"
elif curl -s -m 3 -o /dev/null "http://127.0.0.1:3000/health"; then
  fail "ホストから記録係に届いてしまう"
else
  pass "記録係のポートはホストに出ていない"
fi

# 4. 罠と記録係は外へ出られない（名前を引けても引けなくても、IP 直でも）
cannot_reach traps "https://example.com/"
cannot_reach traps "http://1.1.1.1/"
cannot_reach recorder "https://example.com/"
cannot_reach recorder "http://1.1.1.1/"

# 5. 入口も外へは出られない（世界からは受けるが、自分から外へは出ない）
if docker compose exec -T edge wget -q -T 5 -O /dev/null "http://1.1.1.1/" 2>/dev/null; then
  fail "edge から http://1.1.1.1/ に届いてしまう"
else
  pass "edge から http://1.1.1.1/ には届かない"
fi

# 6. 入口から記録係へは届かない（記録係は入口と同じネットワークにいない）
if docker compose exec -T edge wget -q -T 5 -O /dev/null "http://recorder:3000/health" 2>/dev/null; then
  fail "入口から記録係に届いてしまう"
else
  pass "入口から記録係には届かない"
fi

exit "$failed"
