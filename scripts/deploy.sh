#!/usr/bin/env bash
# 1Panel 在宿主机上执行。凭据只由 Compose 从 .env 读取。
set -Eeuo pipefail
umask 077
cd /opt/party-games
mode=${1:-deploy}
case "$mode" in deploy|--check|--rollback) ;; *) echo '用法: deploy.sh [--check|--rollback]' >&2; exit 2;; esac
exec 9>.deploy.lock
flock -n 9 || { echo '已有发版任务运行中'; exit 1; }
fail() { echo "失败：$*" >&2; exit 1; }
test -s .env || fail '缺少 .env'
project=party-games
base=http://127.0.0.1:8080
repo=androidmumo/party-games
tmp=$(mktemp -d)
probe=
cleanup() {
  if [[ -n "$probe" ]]; then docker rm -f "$probe" >/dev/null || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
compose() {
  docker compose --env-file .env -p "$project" -f compose.yaml -f compose.release.yaml "$@"
}
version() {
  curl -fsS --max-time 6 "$1/api/health" | python3 -c '
import json,sys
h=json.load(sys.stdin)
if h.get("app")!="party-games" or h.get("status")!="ok": sys.exit(1)
print(h["version"])'
}
idle() {
  curl -fsS --max-time 6 "$base/api/stage" | python3 -c '
import json,sys
s=json.load(sys.stdin)
if not s.get("ok") or not s.get("games"): sys.exit(1)
for g in s["games"]:
    if g["phase"] not in ("idle","ended") or g["drawing"]:
        print(g["slug"],g["phase"],"当前不允许切换版本")
        sys.exit(1)'
}
container=$(compose ps -q party)
test -n "$container" || fail '请先检查原服务'
old=$(docker inspect -f '{{.Image}}' "$container")
before=$(version "$base")
echo "线上版本 $before"
if [[ "$mode" == --rollback ]]; then
  target=party-games-release:previous
  docker image inspect "$target" >/dev/null || fail '没有上一个版本'
else
  api="https://api.github.com/repos/$repo/releases/latest"
  download=(curl -fsSL --proto '=https' --retry 2 --connect-timeout 10 --max-time 180)
  "${download[@]}" "$api" -o "$tmp/meta.json"
  python3 - "$tmp/meta.json" >"$tmp/asset" <<'PY'
import json,re,sys
r=json.load(open(sys.argv[1]))
tag=r["tag_name"]
m=re.fullmatch(r"party-\d+-\d+-([0-9a-f]{40})",tag)
if not m or r["draft"] or r["prerelease"]: sys.exit("发布标签不符合要求")
name="party-linux-amd64.tar.gz"
a=next(x for x in r["assets"] if x["name"]==name)
if not re.fullmatch(r"sha256:[0-9a-f]{64}",a.get("digest") or ""): sys.exit("缺少 SHA256 校验值")
print(m[1],a["digest"][7:],tag,a["size"])
PY
  read -r sha digest tag size <"$tmp/asset"
  echo "最新发布 $tag"
  if [[ "$mode" == deploy && "$before" == "$sha" ]]; then echo '已经是最新版本，无需重启'; exit 0; fi
  target="party-games-release:$sha"
  url="https://github.com/$repo/releases/download/$tag/party-linux-amd64.tar.gz"
  cache=.last-release.tar.gz
  if ! echo "$digest  $cache" | sha256sum --check --status 2>/dev/null; then
    python3 - "$url" "$size" "$tmp/image.gz" <<'PY'
import concurrent.futures as futures
import os, subprocess, sys, time
url, length, path = sys.argv[1:]
size = int(length)
if not 0 < size <= 512 * 1024**2:
    sys.exit("镜像大小异常")
# 只获取一次 GitHub 签名跳转地址，分片均使用 HTTPS，避免重复访问 API。
curl = ["curl", "-fsS", "--proto", "=https", "--connect-timeout", "10"]
location = subprocess.check_output(curl + ["--max-time","30","-o","/dev/null","-w","%{redirect_url}",url]).decode()
if not location.startswith("https://release-assets.githubusercontent.com/"):
    sys.exit("镜像下载地址异常")
chunk = 512 * 1024
offsets = range(0, size, chunk)
def part(start):
    end = min(start + chunk, size) - 1
    for attempt in range(4):
        result = subprocess.run(curl + ["--max-time","75","-r",f"{start}-{end}",location],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if result.returncode == 0 and len(result.stdout) == end-start+1:
            os.pwrite(out.fileno(), result.stdout, start)
            return
        time.sleep(1 + attempt)
    raise RuntimeError(f"下载失败，分片起点 {start}")
with open(path,"wb") as out, futures.ThreadPoolExecutor(max_workers=16) as pool:
    jobs = [pool.submit(part, start) for start in offsets]
    for count, job in enumerate(futures.as_completed(jobs), 1):
        job.result()
        if count % 16 == 0 or count == len(jobs):
            print(f"镜像下载 {count}/{len(jobs)}", flush=True)
PY
    echo "$digest  $tmp/image.gz" | sha256sum --check
    mv -f "$tmp/image.gz" "$cache"
  fi
  docker load -i "$cache"
fi
# 用临时口令和独立文件系统预检，禁止访问现场数据。
probe=$(docker run -d --network none -e STAGE_KEY="$(openssl rand -hex 16)" "$target")
candidate=
for i in {1..15}; do
  if candidate=$(docker exec "$probe" node -e '
    fetch("http://127.0.0.1:3000/api/health").then(r=>r.json()).then(h=>{
      if(h.status!=="ok" || h.app!=="party-games" || h.apps.length!==4)process.exit(1)
      console.log(h.version)
    })' 2>/dev/null); then break; fi
  sleep 1
done
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]] || fail '镜像预检失败'
[[ "$mode" == --rollback || "$candidate" == "$sha" ]] || fail '镜像版本不匹配'
echo "预检通过 $candidate"
if [[ "$mode" == --check ]]; then echo '仅检查，未切换线上服务'; exit 0; fi
idle || fail '请在比赛及抽奖结束后发版'
new=$(docker image inspect -f '{{.Id}}' "$target")
docker tag "$old" party-games-release:previous
activate() {
  docker tag "$1" party-games-release:active &&
  compose up -d --no-build --pull never --wait --wait-timeout 90 party &&
  [[ "$(version "$base")" == "$2" ]] &&
  [[ "$(version https://party.mcloc.cn)" == "$2" ]]
}
if activate "$new" "$candidate"; then
  echo "部署成功 $candidate"
else
  echo '新版本启动或健康检查失败，恢复原镜像'
  activate "$old" "$before" || fail '自动恢复未通过，请立即检查容器和反代'
  fail "已恢复 $before"
fi
