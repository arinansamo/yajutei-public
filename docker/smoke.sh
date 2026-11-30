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
# ホストの 3000 番には来客名簿のページがいるので、記録係の health だけが返す traps の項目で見分ける
elif curl -s -m 3 "http://127.0.0.1:3000/health" | grep -q '"traps"'; then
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

# 7. SSH の時間稼ぎ: 名乗り（SSH-）の無い行が届き、切ると ssh-tarpit の記録がたまる
TARPIT="${TARPIT_PORT:-2222}"
before=$(query "select coalesce(sum(repeat_count), 0) as n from attacks where trap = 'ssh-tarpit'")
if exec 3<>"/dev/tcp/127.0.0.1/$TARPIT"; then
  # 行の間隔は既定 10 秒。1 行目が届くまで待つ
  if IFS= read -r -t 15 line <&3; then
    if [[ "$line" == SSH-* ]]; then
      fail "時間稼ぎが SSH の名乗りを返した: $line"
    else
      pass "時間稼ぎから、名乗りの無い行が届く"
    fi
  else
    fail "時間稼ぎから 15 秒待っても行が届かない"
  fi
  exec 3>&-
  sleep 2
  after=$(query "select coalesce(sum(repeat_count), 0) as n from attacks where trap = 'ssh-tarpit'")
  echo "     記録の件数: $before → $after"
  if [ "$before" != "$after" ]; then
    pass "切ると、ssh-tarpit の記録がたまる"
  else
    fail "切っても、ssh-tarpit の記録がたまらない"
  fi
  # PROXY protocol の 1 行目が読めていないと、送り元が入口（edge）の住所になる
  tarpit_source=$(query "select source_ip from attacks where trap = 'ssh-tarpit' order by id desc limit 1")
  edge_ips=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$(docker compose ps -q edge)")
  echo "     時間稼ぎの記録の送り元: $tarpit_source（入口の住所: $edge_ips）"
  edge_hit=0
  for ip in $edge_ips; do
    if grep -q "\"$ip\"" <<<"$tarpit_source"; then edge_hit=1; fi
  done
  if [ "$edge_hit" = 1 ]; then
    fail "時間稼ぎの記録の送り元が、入口（edge）の住所になっている"
  else
    pass "時間稼ぎの記録は、入口の住所ではなく本当の送り元で残る"
  fi
else
  fail "時間稼ぎ（$TARPIT 番）につながらない"
fi

# 7b. 2 つめの入口（サーバーでは世界向けの 22 番）からも、同じ時間稼ぎにつながる
TARPIT_ALT="${TARPIT_ALT_PORT:-2223}"
if exec 4<>"/dev/tcp/127.0.0.1/$TARPIT_ALT"; then
  if IFS= read -r -t 15 line <&4 && [[ "$line" != SSH-* ]]; then
    pass "2 つめの入口（$TARPIT_ALT 番）からも、名乗りの無い行が届く"
  else
    fail "2 つめの入口（$TARPIT_ALT 番）から、名乗りの無い行が届かない"
  fi
  exec 4>&-
else
  fail "2 つめの入口（$TARPIT_ALT 番）につながらない"
fi

# 7c. Telnet の時間稼ぎ: login: と Password: に答えると、組み合わせが本当の送り元で telnet の記録に残る
TELNET="${TELNET_PORT:-2323}"
if exec 5<>"/dev/tcp/127.0.0.1/$TELNET"; then
  # login: のあとには改行が無いので、決まった長さだけ読む（つないですぐ送る「\r\nlogin: 」の 9 バイト）
  if IFS= read -r -t 10 -N 9 prompt <&5 && [[ "$prompt" == *"login: " ]]; then
    pass "Telnet の時間稼ぎから login: が届く"
  else
    fail "Telnet の時間稼ぎから login: が届かない"
  fi
  printf 'smoke-user\r\nsmoke-pass\r\n' >&5
  sleep 1
  exec 5>&-
  sleep 2
  telnet_row=$(query "select source_ip, detail from attacks where trap = 'telnet' and detail like '%smoke-pass%' order by id desc limit 1")
  echo "     Telnet の記録: $telnet_row"
  edge_ips=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$(docker compose ps -q edge)")
  edge_hit=0
  for ip in $edge_ips; do
    if grep -q "\"$ip\"" <<<"$telnet_row"; then edge_hit=1; fi
  done
  if ! grep -q '"username\\":\\"smoke-user\\"' <<<"$telnet_row"; then
    fail "Telnet で入れた組み合わせが記録されていない"
  elif [ "$edge_hit" = 1 ]; then
    fail "Telnet の記録の送り元が、入口（edge）の住所になっている"
  else
    pass "Telnet で入れた組み合わせが、本当の送り元で記録された"
  fi
else
  fail "Telnet の時間稼ぎ（$TELNET 番）につながらない"
fi

# 7d. 同じ送り元から同時につなげるのは、時間稼ぎごとに 16 本まで。17 本目は入口が罠に渡さずに切る
# 引数: 名前、番号、最初に届くものの長さ（Telnet は「\r\nlogin: 」の 9 バイト、SSH は語録の 1 行目の先頭 1 バイト）
check_per_source_limit() {
  local name=$1 port=$2 first=$3 fds=() fd over reached=0
  for _ in $(seq 1 16); do
    exec {fd}<>"/dev/tcp/127.0.0.1/$port" || break
    fds+=("$fd")
    if IFS= read -r -t 15 -N "$first" _ <&"$fd"; then reached=$((reached + 1)); fi
  done
  if [ "$reached" = 16 ]; then
    pass "$name の時間稼ぎは、同じ送り元から 16 本までは相手をする"
  else
    fail "$name の時間稼ぎで、同じ送り元の 16 本のうち $reached 本にしか届かない"
  fi
  # 17 本目: 罠につながれば最初のものがすぐ届くので、5 秒待っても何も届かなければ、入口で切られている
  if exec {over}<>"/dev/tcp/127.0.0.1/$port"; then
    if IFS= read -r -t 5 -N 1 _ <&"$over"; then
      fail "$name の時間稼ぎで、同じ送り元の 17 本目も相手をしてしまう"
    else
      pass "$name の時間稼ぎで、同じ送り元の 17 本目は切られる"
    fi
    exec {over}>&-
  else
    pass "$name の時間稼ぎで、同じ送り元の 17 本目は切られる"
  fi
  for fd in "${fds[@]}"; do exec {fd}>&-; done
}
check_per_source_limit Telnet "$TELNET" 9
check_per_source_limit SSH "$TARPIT" 1

# 8. 来客名簿の箱が、トップ（/）で来客の地球儀の組み立て済みのページと、読むだけの口と、LIVE の口（SSE）を配る。外へは出られない
VIEWER="http://127.0.0.1:${VIEWER_PORT:-3000}"
globe_headers=$(curl -s -m 10 -D - -o /tmp/globe.html "$VIEWER/")
script_path=$(grep -o '/assets/[^"]*\.js' /tmp/globe.html | head -n 1)
if grep -q '<div id="app">' /tmp/globe.html && [ -n "$script_path" ] &&
  grep -qi "^content-security-policy:.*script-src 'self'" <<<"$globe_headers" &&
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$VIEWER$script_path")" = 200 ]; then
  pass "トップで来客の地球儀のページと、組み立て済みのスクリプトが届く"
else
  fail "トップで来客の地球儀のページか、組み立て済みのスクリプトが届かない"
fi
# 前の道（/globe/）は、トップへ 301 で転送する
old_globe=$(curl -s -o /dev/null -m 10 -w '%{http_code} %{redirect_url}' "$VIEWER/globe/")
if [ "$old_globe" = "301 $VIEWER/" ]; then
  pass "前の道（/globe/）は、トップへ転送する"
else
  fail "前の道（/globe/）が、トップへ転送しない: $old_globe"
fi
summary=$(curl -s -m 10 "$VIEWER/api/summary")
last_source=$(query "select source_ip from attacks order by id desc limit 1" | grep -o '"source_ip":"[^"]*"' | cut -d '"' -f 4)
if grep -q '"stats"' <<<"$summary" && grep -q '"recent"' <<<"$summary" &&
  [ -n "$last_source" ] && grep -qF "\"source\":\"$last_source\"" <<<"$summary"; then
  pass "来客の地球儀の初めに読む口が、送り元を伏せずに中身を返す"
else
  fail "来客の地球儀の初めに読む口が、中身を返さないか、送り元が入っていない"
fi
# 読むだけの DB から記録を出せる（ここまでに SSH の時間稼ぎの記録がたまっている）。満杯メーターの上限は compose の既定の 10 GiB
if grep -q '"trap":"ssh-tarpit"' <<<"$summary" && grep -q '"maxBytes":10737418240' <<<"$summary"; then
  pass "来客の地球儀の初めに読む口が、読むだけの DB の記録と、満杯メーター（使っている大きさと上限）を返す"
else
  fail "来客の地球儀の初めに読む口に、記録か満杯メーターが無い"
fi
# LIVE の口は、つないだらすぐ基本の数字を送る。curl は 5 秒で切る（切ると 28 で終わるので、終わり方は見ない）
events=$(curl -s -N -m 5 "$VIEWER/api/events" || true)
if grep -q '^event: stats' <<<"$events"; then
  pass "来客の地球儀の LIVE の口が、SSE で出来事を送る"
else
  fail "来客の地球儀の LIVE の口が、出来事を送らない"
fi
cannot_reach viewer "http://1.1.1.1/"
# 記録係は、ためた記録を消さない集計表にも足している（ここまでの記録は、どれも除ける送り元ではない）
rows=$(query "select (select coalesce(sum(count), 0) from rollup_hours) = (select coalesce(sum(repeat_count), 0) from attacks) as same")
if [ "$rows" = '[{"same":1}]' ]; then
  pass "集計表の件数が、ためた記録の件数と一致する"
else
  fail "集計表の件数が、ためた記録の件数と食い違う: $rows"
fi
# 記録係は、1 日にためる総数の上限を確かめるため、日ごとの総数も数えている
rows=$(query "select (select coalesce(sum(stored), 0) from daily_totals) = (select coalesce(sum(repeat_count), 0) from attacks) as same")
if [ "$rows" = '[{"same":1}]' ]; then
  pass "日ごとの総数が、ためた記録の件数と一致する"
else
  fail "日ごとの総数が、ためた記録の件数と食い違う: $rows"
fi
rows=$(query "select count(*) as n from attacks where country is not null")
if [ "$rows" = '[{"n":0}]' ]; then
  pass "住所録が無くても、記録は場所を空にしてたまる"
else
  fail "住所録が無いのに、場所の入った記録がある: $rows"
fi

exit "$failed"
