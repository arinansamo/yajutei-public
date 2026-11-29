#!/usr/bin/env bash
# 手元の PC から、今コミットしてあるコードをサーバーに送り、罠・記録係・入口・来客名簿のページを立ち上げ直す。
#   bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
#
# - 送り先は Tailscale の住所（100.x.y.z）にする。公開 IP の 22 番は閉じてあるので届かない
# - サーバーには GitHub の鍵を置かない。手元で git archive したものを SSH で送る
# - コミットしていない変更は送らない（送ったものと、リポジトリの中身を食い違わせないため）
# - 記録（/srv/yajutei/data の DB）は、コードのフォルダの外にあるので消えない
# - 世界に開くかどうかは、環境変数で決める。既定は手元（127.0.0.1）だけ。サーバーでは:
#     TRAP_BIND=0.0.0.0 TRAP_PORT=80 VIEWER_BIND=0.0.0.0 \
#       VIEWER_EXCLUDE_SOURCES=<自分たちの IP をカンマ区切り> \
#       bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
#   VIEWER_BIND=0.0.0.0 にしても、来客名簿のページには Tailscale からしか届かない（server/setup.sh のファイアウォール）
set -euo pipefail

TARGET="${1:?送り先を ubuntu@<サーバー> の形で渡してください}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/yajutei_ed25519}"
TRAP_BIND="${TRAP_BIND:-127.0.0.1}"
TRAP_PORT="${TRAP_PORT:-8080}"
# SSH の時間稼ぎの番号（世界向け）
TARPIT_PORT="${TARPIT_PORT:-2222}"
# 来客名簿のページの待ち受け先と番号、数えずに除ける送り元
VIEWER_BIND="${VIEWER_BIND:-127.0.0.1}"
VIEWER_PORT="${VIEWER_PORT:-3000}"
VIEWER_EXCLUDE_SOURCES="${VIEWER_EXCLUDE_SOURCES:-}"
# 記録の DB を置くサーバーのフォルダ（docker/compose.yaml の既定と同じ）
RECORDER_DATA_DIR="${RECORDER_DATA_DIR:-/srv/yajutei/data}"
REMOTE_DIR=yajutei

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo "コミットしていない変更があります。コミットしてから送ってください" >&2
  exit 1
fi
COMMIT="$(git rev-parse --short HEAD)"

ssh_() { ssh -i "$SSH_KEY" -o BatchMode=yes "$TARGET" "$@"; }

# 記録の DB を置くフォルダが、記録係（箱の中の node、番号 1000）の持ち物で用意されているかを先に確かめる。
# 無いまま立ち上げると、Docker が root の持ち物で勝手に作ってしまい、記録係が書けずに止まり続ける
if ! ssh_ "test -d ${RECORDER_DATA_DIR} && test \"\$(stat -c %u ${RECORDER_DATA_DIR})\" = 1000"; then
  echo "${TARGET} に ${RECORDER_DATA_DIR} が無いか、持ち主が番号 1000 ではありません。" >&2
  echo "先に server/setup.sh を流すか、サーバーで次を打ってください:" >&2
  echo "  sudo install -d -o 1000 -g 1000 -m 755 ${RECORDER_DATA_DIR}" >&2
  exit 1
fi

# サーバーのシェルに渡す環境変数。空白や ; などが入っていても、そのままの値として渡るように引用しておく
COMPOSE_ENV=""
for name in TRAP_BIND TRAP_PORT TARPIT_PORT VIEWER_BIND VIEWER_PORT VIEWER_EXCLUDE_SOURCES RECORDER_DATA_DIR; do
  COMPOSE_ENV+="$name=$(printf '%q' "${!name}") "
done

echo "${COMMIT} を ${TARGET} に送ります"
# 前に送ったものは丸ごと入れ替える（消したファイルが残らないように）。記録は /srv/yajutei/data にあるので消えない
git archive --format=tar HEAD | ssh_ "rm -rf ${REMOTE_DIR}.new && mkdir ${REMOTE_DIR}.new && tar -x -C ${REMOTE_DIR}.new && echo ${COMMIT} > ${REMOTE_DIR}.new/.deployed && rm -rf ${REMOTE_DIR} && mv ${REMOTE_DIR}.new ${REMOTE_DIR}"

echo "立ち上げます（罠: ${TRAP_BIND}:${TRAP_PORT} と ${TRAP_BIND}:${TARPIT_PORT}、来客名簿のページ: ${VIEWER_BIND}:${VIEWER_PORT}）"
ssh_ "cd ${REMOTE_DIR} && ${COMPOSE_ENV} docker compose -f docker/compose.yaml up -d --build --wait --wait-timeout 300 --remove-orphans"
# 入口の nginx は、設定ファイル（docker/nginx.conf）を外から差し込んでいる。フォルダごと入れ替えたので、
# 作り直さないと消えた古いファイルを見続け、nginx.conf だけ変えても効かない。入口だけは毎回作り直す
ssh_ "cd ${REMOTE_DIR} && ${COMPOSE_ENV} docker compose -f docker/compose.yaml up -d --wait --no-deps --force-recreate edge"
ssh_ "docker compose -f ${REMOTE_DIR}/docker/compose.yaml ps --format 'table {{.Service}}\t{{.Status}}'"
