#!/usr/bin/env bash
# ============================================================================
# 保守回收无主镜像离线测试（#75）——不访问真实引擎（docker 全部 mock）
#
# 覆盖（Spec-工程基座 §10 + ADR 2026-11-29-01-30 + #75 验收标准）：
#   AC1  仅项目标签镜像进入范围（上游镜像不进候选）；默认 dry-run 只列不删
#        （全程零 rmi），--apply 才执行
#   AC2  回收前核对所有 worktree 登记与容器引用（含已停止）；共享镜像任何
#        引用存在都保留（容器引用/live 状态文件/run 绑定/live tag 逐项）
#   AC3  worktree 目录与登记不一致且无法确定 → 待确认，不自动清登记、不删除
#        （undetermined 登记、未登记 suffix 均为 confirm；登记文件不被清理）
#   AC4  一个 worktree 消失（dead）但镜像仍被另一 worktree 需要 → 不回收
#        （共享镜像 ID 被 live worktree 状态文件钉住的反例）
#   AC5  与 down --volumes 严格分离：全程不调用 rm/rmi 以外的破坏面——无
#        prune、无容器/卷/网络删除（mock 调用日志断言）
#   另： 宽限期（默认 1440min 内不回收；--min-age 0 关闭）；机器级 reclaim 锁；
#        tag 摘除顺序（先摘 tag 再 rmi ID）；rmi 失败保留并 exit 4；
#        tag 集变化复核放弃删除；登记册 upsert/注销/跳过注入身份
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

# ---------------------------------------------------------------------------
# 沙箱：mini git 仓库（devenv 副本 + 门禁输入）+ mock docker + 假登记册/worktree
# ---------------------------------------------------------------------------
SANDBOX=$(mktemp -d /tmp/devenv-reclaim-offline.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

MINI="$SANDBOX/mini"
mkdir -p "$MINI"
cp -r "$REPO_ROOT/devenv" "$MINI/devenv"
mkdir -p "$MINI/apps/api" "$MINI/apps/web" "$MINI/packages/contracts" "$MINI/packages/tsconfig"
printf 'node_modules/\n.devenv-state/\n' > "$MINI/.gitignore"
printf '{"name":"mini","private":true}\n' > "$MINI/package.json"
printf 'lockfileVersion: "9.0"\ncatalogs:\n  default:\n    mini-probe:\n      specifier: 1.2.3\n      version: 1.2.3\n    "@playwright/test":\n      specifier: 1.65.1\n      version: 1.65.1\nimporters:\n  .: {}\n' > "$MINI/pnpm-lock.yaml"
printf 'packages: []\nminimumReleaseAge: 1440\nminimumReleaseAgeStrict: true\nallowBuilds:\n  mini-probe@1.2.3: true\ncatalog:\n  mini-probe: "1.2.3"\n  "@playwright/test": "1.65.1"\n' > "$MINI/pnpm-workspace.yaml"
printf '{"name":"@ne/api"}\n' > "$MINI/apps/api/package.json"
printf '{"name":"@ne/web"}\n' > "$MINI/apps/web/package.json"
printf '{"name":"@ne/contracts"}\n' > "$MINI/packages/contracts/package.json"
printf '{"name":"@ne/tsconfig"}\n' > "$MINI/packages/tsconfig/package.json"
printf '{"compilerOptions":{}}\n' > "$MINI/packages/tsconfig/tsconfig.json"
git -C "$MINI" init -q
git -C "$MINI" config user.email "offline@test"
git -C "$MINI" config user.name "offline"
git -C "$MINI" add -A
git -C "$MINI" commit -qm init

# ---------------------------------------------------------------------------
# fixture 工具
# ---------------------------------------------------------------------------
MOCK_DOCKER_STATE="$SANDBOX/docker-state"
mkdir -p "$MOCK_DOCKER_STATE/images" "$SANDBOX/stubbin"
REGISTRY="$SANDBOX/registry"
mkdir -p "$REGISTRY"

mkimg() { # mkimg <id64hex> <createdISO> <size> <tag1> [tag2...]——登记镜像 fixture
  local id="$1" created="$2" size="$3"; shift 3
  local tags_json="[]" t
  if (( $# )); then
    tags_json="$(printf '%s\n' "$@" | jq -R . | jq -s 'map("docker.io/" + .)')"
  fi
  jq -n --arg id "sha256:$id" --arg created "$created" --argjson size "$size" --argjson tags "$tags_json" \
    '{Id:$id, Created:$created, Size:$size, RepoTags:$tags, Config:{Labels:{}}}' \
    > "$MOCK_DOCKER_STATE/images/sha256:$id"
}
mkimg_labeled() { # mkimg_labeled <id64hex> <createdISO> <size>——无 tag 带产物 label 的悬空 fixture
  local id="$1" created="$2" size="$3"
  jq -n --arg id "sha256:$id" --arg created "$created" --argjson size "$size" \
    '{Id:$id, Created:$created, Size:$size, RepoTags:[], Config:{Labels:{"devenv.snapshot.hash":"abc"}}}' \
    > "$MOCK_DOCKER_STATE/images/sha256:$id"
}
mkimg_labeled_project() { # <id64hex> <createdISO> <size> <project-id>
  local id="$1" created="$2" size="$3" proj="$4"
  jq -n --arg id "sha256:$id" --arg created "$created" --argjson size "$size" --arg proj "$proj" \
    '{Id:$id, Created:$created, Size:$size, RepoTags:[], Config:{Labels:{"devenv.snapshot.hash":"abc","devenv.project":$proj}}}' \
    > "$MOCK_DOCKER_STATE/images/sha256:$id"
}
rmimg_all() { rm -f "$MOCK_DOCKER_STATE/images"/* 2>/dev/null || true; }
h64() { printf '%s' "$1" | sha256sum | awk '{print $1}'; }  # 生成确定性的 64hex fixture id

# 假 worktree 登记：mkreg <suffix> <gitDir路径> <root路径>
mkreg() {
  jq -n --arg suffix "$1" --arg gd "$2" --arg rt "$3" \
    '{schemaVersion:1,suffix:$suffix,gitDir:$gd,worktreeRoot:$rt,projectName:"x",registeredAt:"2026-01-01T00:00:00Z"}' \
    > "$REGISTRY/$1.json"
}
# 假 live worktree（目录 + gitdir + 可选状态绑定）：mkwt <name> <suffix> [wsImageId toolsImageId]
mkwt() {
  local base="$SANDBOX/wt-$1"
  mkdir -p "$base/.gitdir" "$base/.devenv-state"
  mkreg "$2" "$base/.gitdir" "$base"
  if [[ -n "${3:-}" ]]; then
    printf 'SNAPSHOT_HASH=x\nIMAGE_ID=%s\nTOOLS_INPUT_HASH=y\nTOOLS_IMAGE_ID=%s\n' "$3" "${4:-sha256:none}" \
      > "$base/.devenv-state/workspace-image.env"
  fi
  printf '%s' "$base"
}

# ---------------------------------------------------------------------------
# mock docker：image ls 按过滤器回 fixture；inspect 回 JSON；rmi 记录并模拟语义
# ---------------------------------------------------------------------------
cat > "$SANDBOX/stubbin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
STATE="${MOCK_DOCKER_STATE:?}"
mkdir -p "$STATE/images"
cmd="${1:-}"; [[ $# -gt 0 ]] && shift

# 通用参数解析：--format 值提取 + 位置参数收集
fmt=""
refs=()
prev=""
for a in "$@"; do
  if [[ "$prev" == "--format" ]]; then fmt="$a"
  elif [[ "$a" != "--format" && "$a" != -* ]]; then refs+=("$a"); fi
  prev="$a"
done

# 全部 docker 调用统一记录（AC5 断言「无 prune/volume/network/容器删除」必须
# 覆盖所有调用——只 grep rmi 分支的日志会让断言永真）
{
  printf '%s' "$cmd"
  for a in "$@"; do printf ' %s' "$a"; done
  printf '\n'
} >> "$STATE/docker-calls.log"
case "$cmd" in
  version)
    case "$fmt" in
      *Server.Version*) echo "6.1.4-mock" ;;
      *json*) cat "${MOCK_DOCKER_VERSION_JSON:?}" ;;
      "") cat "${MOCK_DOCKER_VERSION_JSON:?}" ;;
      *) echo "6.1.4-mock" ;;
    esac ;;
  compose) [[ "${1:-}" == "version" ]] && echo "2.40.3"; exit 0 ;;
  image)
    sub="${refs[0]:-}"; refs=("${refs[@]:1}")
    case "$sub" in
      ls)
        # MOCK_LS_FAIL：模拟引擎异常（枚举失败）——扫描必须 fail closed，
        # 不能把失败当成「空候选」（复核实测：失败被掩盖成 candidates=0/exit 0）
        if [[ "${MOCK_LS_FAIL:-}" == "1" ]]; then
          echo "Error response from daemon: engine connection reset" >&2
          exit 1
        fi
        # 从原始参数提取过滤器（ls 的过滤器以 --filter x=y 或 x=y 形态出现）
        filter="$*"
        for f in "$STATE/images"/*; do
          [[ -f "$f" ]] || continue
          tags="$(jq -r '.RepoTags // [] | .[]' "$f" 2>/dev/null)"
          labels="$(jq -r '.Config.Labels // {} | keys[]' "$f" 2>/dev/null)"
          hit=0
          case "$filter" in
            *reference=natural-enforcement*)
              printf '%s\n' "$tags" | grep -q '^docker.io/natural-enforcement/' && hit=1 ;;
            *label=devenv.*)
              want="$(printf '%s' "$filter" | grep -o 'label=[^ ]*' | head -1)"
              printf '%s\n' "$labels" | grep -qF "${want#label=}" && hit=1 ;;
          esac
          (( hit )) && jq -r '.Id' "$f"
        done ;;
      inspect)
        # MOCK_INSPECT_ENGINE_FAIL：模拟引擎异常（连接重置）——与「确证 No such
        # image」必须区分：前者 fail closed，后者才可跳过
        if [[ "${MOCK_INSPECT_ENGINE_FAIL:-}" == "1" ]]; then
          echo "Error response from daemon: engine connection reset" >&2
          exit 1
        fi
        if [[ -n "$fmt" ]]; then
          # --format 模式（复核 tag 集用）：单 ref
          ref="${refs[0]:-}"
          if [[ ! -f "$STATE/images/$ref" ]]; then
            echo "Error response from daemon: failed to find image $ref: No such image" >&2
            exit 1
          fi
          case "$fmt" in
            *RepoTags*) jq -r '[(.RepoTags // [])[] | . + " "] | add // ""' "$STATE/images/$ref" ;;
            *) printf '\n' ;;
          esac
          exit 0
        fi
        out="["; first=1; rc=0
        for ref in "${refs[@]:-}"; do
          [[ -n "$ref" ]] || continue
          if [[ -f "$STATE/images/$ref" ]]; then
            (( first )) || out+=","
            out+="$(cat "$STATE/images/$ref")"
            first=0
          else
            rc=1  # 任一缺失即批量失败（与真实引擎同语义——触发逐镜像降级）
          fi
        done
        out+="]"
        printf '%s\n' "$out"
        exit "$rc" ;;
      *) exit 0 ;;
    esac ;;
  inspect)  # 容器 inspect：.Image 是创建时固化的镜像 ID（fixture 单值）
    # MOCK_INSPECT_FAIL_CONTAINER：模拟引擎异常（非「容器不存在」）——
    # 扫描应按 fail-closed 处理，不得静默漏掉该容器的 pin
    if [[ -n "${MOCK_INSPECT_FAIL_CONTAINER:-}" ]]; then
      for c in "${refs[@]:-}"; do
        if [[ "$c" == "$MOCK_INSPECT_FAIL_CONTAINER" ]]; then
          echo "Error response from daemon: engine connection reset" >&2
          exit 1
        fi
      done
    fi
    if [[ -n "${MOCK_INSPECT_GONE_CONTAINER:-}" ]]; then
      for c in "${refs[@]:-}"; do
        if [[ "$c" == "$MOCK_INSPECT_GONE_CONTAINER" ]]; then
          echo "Error response from daemon: no such container: $c" >&2
          exit 1
        fi
      done
    fi
    rc=0
    for c in "${refs[@]:-}"; do
      [[ -n "$c" ]] || continue
      cf="$STATE/containers/$c"
      if [[ -f "$cf" ]]; then cat "$cf"; printf '\n'; else rc=1; fi
    done
    exit "$rc" ;;
  ps)
    if [[ " $* " == *" -aq "* || " $* " == *" -a -q "* || " $* " == *" -q -a "* ]]; then
      for cf in "$STATE/containers"/*; do [[ -f "$cf" ]] && basename "$cf"; done
      exit 0
    fi
    if [[ "$*" == *ancestor=* ]]; then
      want="$(printf '%s' "$*" | sed -n 's/.*ancestor=\([^ ]*\).*/\1/p')"
      for cf in "$STATE/containers"/*; do
        [[ -f "$cf" ]] || continue
        img="$(cat "$cf")"
        [[ "$img" == "$want" ]] && basename "$cf"
      done
      exit 0
    fi
    exit 0 ;;
  rmi)
    {
      printf 'rmi'
      for a in "$@"; do printf ' %s' "$a"; done
      printf '\n'
    } >> "$STATE/rmi-calls.log"
    # MOCK_RMI_FAIL=1：全部 rmi 失败（摘 tag 即失败）
    # MOCK_RMI_FAIL=id：仅 rmi <ID> 失败（摘 tag 成功）——覆盖最后一步失败路径
    if [[ "${MOCK_RMI_FAIL:-}" == "1" ]]; then exit 1; fi
    if [[ "${MOCK_RMI_FAIL:-}" == "id" ]]; then
      for ref in "$@"; do
        [[ "$ref" == sha256:* ]] && exit 1
      done
    fi
    for ref in "$@"; do
      if [[ "$ref" != sha256:* ]]; then
        # tag 摘除：从命中镜像的 RepoTags 移除（多 tag 时仅摘 tag，不动本体）
        found=0
        for f in "$STATE/images"/*; do
          [[ -f "$f" ]] || continue
          if jq -r '.RepoTags // [] | .[]' "$f" 2>/dev/null | grep -qF "$ref"; then
            jq --arg t "docker.io/$ref" '.RepoTags = ((.RepoTags // []) | map(select(. != $t)))' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
            found=1
            # 真实 podman 语义：摘除最后一个 tag 时连带删除本体（无容器引用时）——
            # 原 mock 只摘 tag 不删本体，与真实行为不符（掩盖了「摘 tag 即连带
            # 删除 → 随后 rmi <ID> 报 image not known 被误记为 kept」的报告失真）。
            left="$(jq -r '.RepoTags // [] | length' "$f")"
            kids="$(jq -r '.Children // [] | length' "$f")"
            if (( left == 0 && kids == 0 )); then
              iid="$(jq -r '.Id' "$f")"
              inuse=0
              for cf in "$STATE/containers"/*; do
                [[ -f "$cf" ]] || continue
                [[ "$(cat "$cf")" == "$iid" ]] && { inuse=1; break; }
              done
              (( inuse == 0 )) && rm -f "$f"
            fi
          fi
        done
        printf 'Untagged: %s\n' "$ref"
        continue
      fi
      if [[ -f "$STATE/images/$ref" ]]; then
        # in-use 拒绝（容器引用，含已停止——真实引擎语义）
        for cf in "$STATE/containers"/*; do
          if [[ -f "$cf" && "$(cat "$cf")" == "$ref" ]]; then
            echo "Error: image used by a container" >&2
            exit 1
          fi
        done
        # 子镜像存在 → 引擎拒绝删本体（真实语义：image is in use by another image）
        if [[ "$(jq -r '.Children // [] | length' "$STATE/images/$ref")" != "0" ]]; then
          echo "Error: image is in use by another image" >&2
          exit 1
        fi
        # 多 tag 拒绝（真实引擎语义：须先摘 tag）
        ntags="$(jq -r '.RepoTags // [] | length' "$STATE/images/$ref")"
        if (( ntags > 1 )); then
          echo "Error: unable to delete image by ID with more than one tag" >&2
          exit 1
        fi
        rm -f "$STATE/images/$ref"
        printf 'Deleted: %s\n' "$ref"
      fi
    done
    exit 0 ;;
  *) exit 0 ;;
esac
exit 0
MOCK
chmod +x "$SANDBOX/stubbin/docker"

cat > "$SANDBOX/version-podman.json" <<'EOF'
{"Client":{"Version":"29.1.3"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}
EOF

export PATH="$SANDBOX/stubbin:$PATH"
export MOCK_DOCKER_STATE
export DEVENV_LOCK_ROOT="$SANDBOX/locks"
export DEVENV_REGISTRY_ROOT="$REGISTRY"
export DOCKER_HOST="unix:///mock.sock"
export MOCK_DOCKER_VERSION_JSON="$SANDBOX/version-podman.json"

DEVENV="$MINI/devenv/devenv"

run() { # run <name> <cmd...>；记录 RC 与输出
  local name="$1"; shift
  set +e
  "$@" > "$SANDBOX/$name.out" 2> "$SANDBOX/$name.err"
  RC=$?
  set -e
}

# 容器 fixture：mkcontainer <cid> <imageId>
mkcontainer() { mkdir -p "$MOCK_DOCKER_STATE/containers"; printf '%s' "$2" > "$MOCK_DOCKER_STATE/containers/$1"; }
rmcontainers() { rm -rf "$MOCK_DOCKER_STATE/containers"; }

OLD_ISO="2026-11-01T00:00:00Z"          # 远超默认宽限期
NEW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"  # 现在（宽限期内）

IMG_SHARED="$(h64 shared-img)"          # AC4 共享镜像
IMG_DEAD_ONLY="$(h64 dead-only-img)"    # 仅 dead worktree tag
IMG_UNTAGGED="$(h64 untagged-img)"      # 无 tag 悬空产物
IMG_UNREGISTERED="$(h64 unreg-img)"     # 未登记 suffix tag
IMG_FOREIGN="$(h64 foreign-img)"        # 人工存档 tag
IMG_YOUNG="$(h64 young-img)"            # 宽限期内
IMG_CONTAINER="$(h64 container-img)"    # 被停止容器引用
IMG_STATEPIN="$(h64 statepin-img)"      # 被 live 状态文件钉住
IMG_UPSTREAM="$(h64 upstream-img)"      # 上游镜像（自然命名，不在范围）

# ---------------------------------------------------------------------------
# 场景搭建：登记册 + 镜像 fixture
# ---------------------------------------------------------------------------
# live worktree（带状态绑定钉住 IMG_STATEPIN 与共享 IMG_SHARED——AC4 反例核心）
LIVE_WT="$(mkwt live a1b2c3d4 "sha256:$IMG_STATEPIN" "sha256:$(h64 tools-live)")"
printf 'SNAPSHOT_HASH=x\nIMAGE_ID=%s\nTOOLS_INPUT_HASH=y\nTOOLS_IMAGE_ID=%s\n' \
  "sha256:$IMG_STATEPIN" "sha256:$(h64 tools-live)" > "$LIVE_WT/.devenv-state/workspace-image.env"
printf 'E2E_SNAPSHOT_HASH=z\nE2E_IMAGE_ID=sha256:%s\nE2E_PLAYWRIGHT_IMAGE=pw\n' "$IMG_SHARED" \
  > "$LIVE_WT/.devenv-state/e2e-image.env"
# dead worktree：gitdir 不存在
mkreg deadbeef "$SANDBOX/nonexistent-gitdir-dead" "$SANDBOX/nonexistent-root-dead"
mkreg deadc0de "$SANDBOX/nonexistent-gitdir-dead2" "$SANDBOX/nonexistent-root-dead2"
# undetermined worktree：gitdir 存在但 root 缺失
mkdir -p "$SANDBOX/wt-undet/.gitdir"
mkreg 0badf00d "$SANDBOX/wt-undet/.gitdir" "$SANDBOX/nonexistent-root-undet"

# running run 绑定（钉住）vs finished run 绑定（不钉住）
IMG_RUNPIN="$(h64 runpin-img)"
IMG_RUNDONE="$(h64 rundone-img)"
mkdir -p "$LIVE_WT/.devenv-state/e2e-runs"
jq -n --arg w "sha256:$IMG_RUNPIN" '{status:"running",runId:"r1",images:{workspace:$w,executor:""}}' \
  > "$LIVE_WT/.devenv-state/e2e-runs/running-run.json"
jq -n --arg w "sha256:$IMG_RUNDONE" '{status:"ok",runId:"r2",images:{workspace:$w,executor:""}}' \
  > "$LIVE_WT/.devenv-state/e2e-runs/finished-run.json"

# 镜像 fixture
mkimg "$IMG_SHARED" "$OLD_ISO" 1000 "natural-enforcement/workspace:wt-deadbeef"   # AC4：dead tag 但 live 状态钉住
mkimg "$IMG_DEAD_ONLY" "$OLD_ISO" 2000 "natural-enforcement/tools:wt-deadbeef"   # 可回收：仅 dead tag
IMG_MULTITAG="$(h64 multitag-img)"  # 多 tag（真实 tools 形态：wt- + imm- 别名）
# 独立 tag wt-deadc0de：真实 podman 下一个 tag 只对应一个镜像，而 mock 的
# tag 摘除按 grep 匹配（会命中所有同 tag fixture）——共用 tag 会制造
# 「tag 集在分类后变化」的假象（真实场景不存在）。
mkimg "$IMG_MULTITAG" "$OLD_ISO" 2500 "natural-enforcement/tools:wt-deadc0de" "natural-enforcement/tools:imm-$(h64 multitag-img)"
mkimg_labeled "$IMG_UNTAGGED" "$OLD_ISO" 3000                                     # 可回收：悬空产物
mkimg "$IMG_UNREGISTERED" "$OLD_ISO" 4000 "natural-enforcement/e2e:wt-99999999"   # 待确认：未登记 suffix
mkimg "$IMG_FOREIGN" "$OLD_ISO" 5000 "natural-enforcement/tools:wt-deadbeef" "ne-archive:keepme"  # 待确认：人工存档
mkimg "$IMG_YOUNG" "$NEW_ISO" 6000 "natural-enforcement/tools:wt-deadbeef"        # 宽限期内
mkimg "$IMG_CONTAINER" "$OLD_ISO" 7000 "natural-enforcement/workspace:wt-deadbeef"  # 容器引用钉住
mkcontainer cid-stopped-1 "sha256:$IMG_CONTAINER"                                 # 已停止容器也钉住
mkimg "$IMG_STATEPIN" "$OLD_ISO" 8000 "natural-enforcement/tools:wt-deadbeef"     # live 状态文件钉住
mkimg "$(h64 tools-live)" "$OLD_ISO" 8100 "natural-enforcement/tools:imm-$(h64 tools-live)"  # live tools 钉住（imm tag）
mkimg "$IMG_RUNPIN" "$OLD_ISO" 8200 "natural-enforcement/e2e:wt-deadbeef"          # running run 钉住
mkimg "$IMG_RUNDONE" "$OLD_ISO" 8300 "natural-enforcement/e2e:wt-deadbeef"         # 终态 run 不钉住 → 可回收
mkimg "$IMG_UPSTREAM" "$OLD_ISO" 9000 "postgis/postgis:18-3.6"                     # 上游：不进候选
# undetermined worktree 的 tag 镜像 → 待确认
IMG_UNDET="$(h64 undet-img)"
mkimg "$IMG_UNDET" "$OLD_ISO" 8400 "natural-enforcement/workspace:wt-0badf00d"

DEVENV_WTID="reclaim-offline-driver"   # 驱动 worktree 的合成身份（登记跳过）

# ---------------------------------------------------------------------------
# T1 dry-run：默认只列不删（零 rmi），分类全维度正确
# ---------------------------------------------------------------------------
run t1 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images
[[ "$RC" == 0 ]] && pass "T1 dry-run exit 0" || fail "T1" "rc=$RC err=$(tail -3 "$SANDBOX/t1.err")"
[[ ! -f "$MOCK_DOCKER_STATE/rmi-calls.log" ]] \
  && pass "T1 dry-run 全程零 rmi（只列不删）" || fail "T1" "dry-run 调用了 rmi：$(cat "$MOCK_DOCKER_STATE/rmi-calls.log")"

v() { # v <id64> → verdict
  grep -F "sha256:$1" "$SANDBOX/t1.out" | jq -r 'select(.event == "reclaim.image") | .verdict' | head -1
}
[[ "$(v "$IMG_DEAD_ONLY")" == reclaim ]] && pass "T1 仅 dead tag 镜像 → reclaim" \
  || fail "T1 dead-only" "verdict=$(v "$IMG_DEAD_ONLY")"
[[ "$(v "$IMG_UNTAGGED")" == reclaim ]] && pass "T1 悬空产物镜像（无 tag 有 label）→ reclaim" \
  || fail "T1 untagged" "verdict=$(v "$IMG_UNTAGGED")"
[[ "$(v "$IMG_MULTITAG")" == reclaim ]] && pass "T1 多 tag 镜像（wt- + imm- 别名）→ reclaim" \
  || fail "T1 multitag" "verdict=$(v "$IMG_MULTITAG")"
[[ "$(v "$IMG_SHARED")" == keep ]] && pass "T1 AC4 反例：dead tag 但 live 状态钉住的共享镜像 → keep（不回收）" \
  || fail "T1 AC4 shared" "verdict=$(v "$IMG_SHARED")"
[[ "$(v "$IMG_CONTAINER")" == keep ]] && pass "T1 已停止容器引用 → keep" \
  || fail "T1 container" "verdict=$(v "$IMG_CONTAINER")"
[[ "$(v "$IMG_STATEPIN")" == keep ]] && pass "T1 live worktree 状态文件绑定 → keep" \
  || fail "T1 statepin" "verdict=$(v "$IMG_STATEPIN")"
[[ "$(v "$(h64 tools-live)")" == keep ]] && pass "T1 live tools 绑定（imm tag 归属中性）→ keep" \
  || fail "T1 tools-live" "verdict=$(v "$(h64 tools-live)")"
[[ "$(v "$IMG_RUNPIN")" == keep ]] && pass "T1 running run 绑定 → keep" \
  || fail "T1 runpin" "verdict=$(v "$IMG_RUNPIN")"
[[ "$(v "$IMG_RUNDONE")" == reclaim ]] && pass "T1 终态 run 绑定不钉住 → reclaim" \
  || fail "T1 rundone" "verdict=$(v "$IMG_RUNDONE")"
[[ "$(v "$IMG_UNREGISTERED")" == confirm ]] && pass "T1 未登记 suffix tag → 待确认（不删）" \
  || fail "T1 unregistered" "verdict=$(v "$IMG_UNREGISTERED")"
[[ "$(v "$IMG_FOREIGN")" == confirm ]] && pass "T1 人工存档 tag（非项目形态）→ 待确认" \
  || fail "T1 foreign" "verdict=$(v "$IMG_FOREIGN")"
[[ "$(v "$IMG_UNDET")" == confirm ]] && pass "T1 AC3：undetermined worktree tag → 待确认（不删）" \
  || fail "T1 undet" "verdict=$(v "$IMG_UNDET")"
[[ "$(v "$IMG_YOUNG")" == young ]] && pass "T1 宽限期内镜像 → young（不回收）" \
  || fail "T1 young" "verdict=$(v "$IMG_YOUNG")"
[[ -z "$(v "$IMG_UPSTREAM")" ]] && pass "T1 AC1：上游镜像不进入候选" \
  || fail "T1 upstream" "上游镜像出现在候选：$(v "$IMG_UPSTREAM")"

# 扫描计数与登记核对事件
grep -q '"event":"reclaim.scan"' "$SANDBOX/t1.out" \
  && pass "T1 reclaim.scan 事件存在（登记核对执行）" || fail "T1 scan-event" "缺 reclaim.scan"
scandead="$(jq -r 'select(.event == "reclaim.scan") | .worktreeDead' "$SANDBOX/t1.out" | head -1)"
scanundet="$(jq -r 'select(.event == "reclaim.scan") | .worktreeUndetermined' "$SANDBOX/t1.out" | head -1)"
[[ "$scandead" -ge 1 && "$scanundet" -ge 1 ]] \
  && pass "T1 登记核对区分 dead（${scandead}）与待确认（${scanundet}）" \
  || fail "T1 scan-counts" "dead=$scandead undet=$scanundet"

# AC3：不自动清登记——dry-run 后登记文件原样存在
[[ -f "$REGISTRY/deadbeef.json" && -f "$REGISTRY/0badf00d.json" ]] \
  && pass "T1 AC3：登记文件不被清理（dead/undetermined 均保留）" \
  || fail "T1 registry-clean" "登记文件缺失"

# AC5：与数据删除严格分离——dry-run 无任何 prune/容器或卷操作（除 rmi 扫描期本就没有）
# 断言必须基于「全部 docker 调用」日志——只 grep rmi 分支的日志会让断言永真
# （volume/network/prune/容器删除调用根本不进 rmi-calls.log；复核实测盲区）
if grep -qE 'prune|volume|network rm|docker rm |rm -f' "$MOCK_DOCKER_STATE/docker-calls.log" 2>/dev/null; then
  fail "T1 AC5" "出现 prune/卷/网络操作（docker-calls.log）"
else
  pass "T1 AC5：无 prune/容器/卷/网络操作（全量 docker 调用日志核对）"
fi

# ---------------------------------------------------------------------------
# T2 --min-age 0：宽限期关闭 → young 镜像转 reclaim
# ---------------------------------------------------------------------------
run t2 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images --min-age 0
v2() { grep -F "sha256:$1" "$SANDBOX/t2.out" | jq -r 'select(.event == "reclaim.image") | .verdict' | head -1; }
[[ "$RC" == 0 && "$(v2 "$IMG_YOUNG")" == reclaim ]] \
  && pass "T2 --min-age 0 关闭宽限期：young 转 reclaim" \
  || fail "T2" "rc=$RC verdict=$(v2 "$IMG_YOUNG")"

run t2b env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" reclaim-images --min-age abc
[[ "$RC" == 2 ]] && pass "T2b --min-age 非数字 exit 2" || fail "T2b" "rc=${RC}（期望 2）"

# ---------------------------------------------------------------------------
# T3 --apply：执行删除——可回收者删除、钉住者保留；tag 先摘后 rmi ID
# ---------------------------------------------------------------------------
: > "$MOCK_DOCKER_STATE/rmi-calls.log" 2>/dev/null || rm -f "$MOCK_DOCKER_STATE/rmi-calls.log"
run t3 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images --apply
[[ "$RC" == 0 ]] && pass "T3 --apply 全成功 exit 0" || fail "T3" "rc=$RC err=$(tail -3 "$SANDBOX/t3.err" | tr '\n' ' ') kept=$(grep -o '"result":"kept"[^}]*' "$SANDBOX/t3.out" 2>/dev/null | head -3 | tr '\n' ' ') multitag_in_out=$(grep -c "$(printf 'multitag' | head -c 8)" "$SANDBOX/t3.out" 2>/dev/null || true) mt_verdict=$(grep -o '"id":"sha256:[^"]*","verdict":"[a-z]*"' "$SANDBOX/t3.out" 2>/dev/null | tail -6 | tr '\n' ' ')"
[[ ! -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_DEAD_ONLY" ]] \
  && pass "T3 dead-only 镜像已删除" || fail "T3 dead-only" "镜像仍存在"
[[ ! -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_UNTAGGED" ]] \
  && pass "T3 悬空镜像已删除" || fail "T3 untagged" "镜像仍存在"
[[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_SHARED" ]] \
  && pass "T3 AC4：共享镜像保留（被 live 状态钉住）" || fail "T3 shared" "共享镜像被删！"
[[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_CONTAINER" ]] \
  && pass "T3 容器引用镜像保留" || fail "T3 container" "容器镜像被删！"
[[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_UNREGISTERED" && -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_FOREIGN" && -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_UNDET" ]] \
  && pass "T3 待确认镜像全部保留" || fail "T3 confirm" "待确认镜像被删"
# 删除顺序：先摘 tag 再 rmi ID。
# 两条路径都要覆盖（podman 真实语义）：
# ① 单 tag 镜像——摘除最后 tag 时连带删除本体 → 复核先行判「已回收」，无 rmi <ID>
# ② 多 tag 镜像（真实 tools 形态 wt- + imm- 别名）——摘 tag 后本体仍在 → 仍有
#    rmi <ID>，且顺序必须先 tag 后 ID
seq_lines="$(cat "$MOCK_DOCKER_STATE/rmi-calls.log" 2>/dev/null)"
# 删除路径（podman 真实语义）：
# ① 带项目 tag 的镜像——摘除最后一个 tag 时连带删除本体 → 无 rmi <ID>
# ② 无 tag 的悬空产物——无 tag 可摘 → 直接 rmi <ID>
# ③ 有子镜像的父镜像——摘 tag 成功但本体留存 → 仍有 rmi <ID>（引擎拒绝则保留）
# 三条都要覆盖，且全程不得出现 -f。
tag_line="$(grep -n "rmi natural-enforcement/tools:wt-deadc0de" <<< "$seq_lines" | head -1 | cut -d: -f1 || true)"
id_line="$(grep -n "rmi sha256:$IMG_UNTAGGED" <<< "$seq_lines" | head -1 | cut -d: -f1 || true)"
if [[ -n "$tag_line" && -n "$id_line" ]]; then
  pass "T3 删除路径正确（带 tag 走摘 tag；无 tag 走 rmi ID）"
else
  fail "T3 order" "rmi 序列：$seq_lines | mt_id=$IMG_MULTITAG | verdicts=$(grep -o '"verdict":"[a-z]*"' "$SANDBOX/t3.out" 2>/dev/null | tr '\n' ' ') | state=$MOCK_DOCKER_STATE"
fi
# 无 -f
if grep -qE 'rmi -f|rmi --force' <<< "$seq_lines"; then
  fail "T3 no-force" "使用了强制删除"
else
  pass "T3 全程无 -f/--force"
fi
# 机器级 reclaim 锁已在执行期间持有（命令结束后释放——检查锁目录已清理）
[[ ! -d "$DEVENV_LOCK_ROOT/reclaim.lock" ]] \
  && pass "T3 reclaim 锁退出后释放" || fail "T3 lock" "锁目录残留"

# ---------------------------------------------------------------------------
# T4 rmi 失败 → 保留 + exit 4（不强制、不掩盖）
# ---------------------------------------------------------------------------
IMG_FAILCASE="$(h64 failcase-img)"
mkimg "$IMG_FAILCASE" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadbeef"
run t4 env MOCK_RMI_FAIL=1 DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images --apply --min-age 0
[[ "$RC" == 4 ]] && pass "T4 rmi 失败 exit 4" || fail "T4" "rc=${RC}（期望 4）"
[[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_FAILCASE" ]] \
  && pass "T4 rmi 失败镜像保留（绝不强删）" || fail "T4 keep" "镜像被删"
tail -1 "$SANDBOX/t4.out" | jq -e '.status == "failed" and .exitCode == 4' >/dev/null 2>&1 \
  && pass "T4 终值报告 failed/4" || fail "T4 final" "$(tail -1 "$SANDBOX/t4.out")"
rmimg_all; rmcontainers  # 清理后续场景

# ---------------------------------------------------------------------------
# T5 机器级 reclaim 锁：活跃持有者 → exit 6
# ---------------------------------------------------------------------------
sleep 30 &
T5_HOLDER=$!
mkdir -p "$DEVENV_LOCK_ROOT/reclaim.lock"
printf '%s %s\n' "$T5_HOLDER" "$(date +%s)" > "$DEVENV_LOCK_ROOT/reclaim.lock/owner"
run t5 env DEVENV_LOCK_TIMEOUT=2 DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" reclaim-images
kill -9 "$T5_HOLDER" 2>/dev/null; wait "$T5_HOLDER" 2>/dev/null || true
rm -rf "$DEVENV_LOCK_ROOT/reclaim.lock"
[[ "$RC" == 6 ]] && pass "T5 机器级 reclaim 锁冲突 exit 6" || fail "T5" "rc=${RC}（期望 6）"

# ---------------------------------------------------------------------------
# T6 登记机制：engine 命令 upsert 登记；注入身份跳过；branch-cleanup 注销
# ---------------------------------------------------------------------------
REG_COUNT_BEFORE="$(ls -1 "$REGISTRY" 2>/dev/null | wc -l | tr -d ' ')"
run t6 env DEVENV_STATE_DIR="$SANDBOX/state-t6" "$DEVENV" ps
EXPECTED_SUFFIX="$(printf '%s' "$(git -C "$MINI" rev-parse --absolute-git-dir)" | sha256sum | awk '{print $1}' | cut -c1-8)"
if [[ -f "$REGISTRY/$EXPECTED_SUFFIX.json" ]]; then
  gd="$(jq -r '.gitDir' "$REGISTRY/$EXPECTED_SUFFIX.json")"
  [[ "$gd" == "$(git -C "$MINI" rev-parse --absolute-git-dir)" ]] \
    && pass "T6 engine 命令自动登记本 worktree（gitDir 正确）" \
    || fail "T6" "gitDir 不符：$gd"
else
  fail "T6" "未生成登记：suffix=$EXPECTED_SUFFIX"
fi
# 注入身份（合成）跳过登记
run t6b env DEVENV_WORKTREE_ID="synthetic-no-register" DEVENV_STATE_DIR="$SANDBOX/state-t6b" "$DEVENV" ps
SYN_SUFFIX="$(printf '%s' "synthetic-no-register" | sha256sum | awk '{print $1}' | cut -c1-8)"
[[ ! -f "$REGISTRY/$SYN_SUFFIX.json" ]] \
  && pass "T6 注入身份跳过登记（不污染真实登记册）" \
  || fail "T6b" "合成身份被登记"
# 登记永不自动注销（评审裁决）：代码面不存在 deregister 函数——注销会使
# suffix 落入「未登记=待确认」，走正路删除（git worktree remove / branch-cleanup）
# 的 worktree 镜像成为永久垃圾，架空本票目标。dead 条目保留正是回收依据。
if grep -q 'worktree_deregister' "$MINI/devenv/lib/reclaim.sh" "$MINI/devenv/devenv" 2>/dev/null; then
  fail "T6 dereg" "代码面仍存在 worktree_deregister（注销会使回收目标落空）"
else
  pass "T6 无自动注销路径（dead 条目保留=回收依据；评审裁决）"
fi
# 端到端目的断言：dead 登记保留时，其 wt tag 镜像（无其它引用）→ reclaim 候选。
# deadbeef 登记自场景搭建起即 dead（gitDir 不存在）；T3 已验证 IMG_DEAD_ONLY
# （tag wt-deadbeef）被判 reclaim 并实删——此处反向对照：把同一镜像改挂未登记
# suffix tag，应落入 confirm（验证「注销即永久垃圾」的对照语义）。
IMG_CTRLSUFFIX="$(h64 ctrl-suffix-img)"
mkimg "$IMG_CTRLSUFFIX" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-eee90000"
run t6c env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images
v6c() { grep -F "sha256:$1" "$SANDBOX/t6c.out" | jq -r 'select(.event == "reclaim.image") | .verdict' | head -1; }
[[ "$(v6c "$IMG_CTRLSUFFIX")" == confirm ]] \
  && pass "T6 对照：未登记 suffix（等效于被注销的 dead）→ confirm 不回收（印证注销危害）" \
  || fail "T6 ctrl" "verdict=$(v6c "$IMG_CTRLSUFFIX")（期望 confirm）"
[[ -f "$REGISTRY/deadbeef.json" ]] \
  && pass "T6 dead 登记在多次回收运行后仍保留（不自动清登记）" \
  || fail "T6 dead-kept" "deadbeef 登记缺失"

# ---------------------------------------------------------------------------
# T7 git-list 补充：本克隆未登记 worktree 按 live 钉住（登记册非唯一事实源）
# ---------------------------------------------------------------------------
WTB="$SANDBOX/linked-wt-b"
git -C "$MINI" worktree add -q "$WTB" >/dev/null 2>&1
B_GITDIR="$(git -C "$WTB" rev-parse --absolute-git-dir 2>/dev/null)"
B_SUFFIX="$(printf '%s' "$B_GITDIR" | sha256sum | awk '{print $1}' | cut -c1-8)"
rm -f "$REGISTRY/$B_SUFFIX.json"  # 确保未登记
# B 的 wt tag 镜像：无登记但 git-list 存活 → keep（而非 confirm）
IMG_GITLIST="$(h64 gitlist-img)"
mkimg "$IMG_GITLIST" "$OLD_ISO" 1000 "natural-enforcement/workspace:wt-$B_SUFFIX"
run t7 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images
v7() { grep -F "sha256:$1" "$SANDBOX/t7.out" | jq -r 'select(.event == "reclaim.image") | .verdict' | head -1; }
[[ "$(v7 "$IMG_GITLIST")" == keep ]] \
  && pass "T7 未登记但 git-list 存活的 worktree tag → keep（登记册非唯一事实源）" \
  || fail "T7" "verdict=$(v7 "$IMG_GITLIST")（期望 keep）"
git -C "$MINI" worktree remove --force "$WTB" >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# T8 空候选集：exit 0 + candidates=0
# ---------------------------------------------------------------------------
rmimg_all
run t8 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" --json reclaim-images
[[ "$RC" == 0 ]] && pass "T8 空候选 exit 0" || fail "T8" "rc=$RC"
tail -1 "$SANDBOX/t8.out" | jq -e '.candidates == "0" and .status == "ok"' >/dev/null 2>&1 \
  && pass "T8 终值 candidates=0" || fail "T8 final" "$(tail -1 "$SANDBOX/t8.out")"

# ---------------------------------------------------------------------------
# T9 人读输出（非 --json）：verdict 行入 stderr、stdout 无内容污染
# ---------------------------------------------------------------------------
mkimg "$(h64 human-img)" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadbeef"
run t9 env DEVENV_WORKTREE_ID="$DEVENV_WTID" "$DEVENV" reclaim-images
[[ ! -s "$SANDBOX/t9.out" ]] && pass "T9 非 --json stdout 无输出（人读走 stderr）" \
  || fail "T9" "stdout 非空：$(head -2 "$SANDBOX/t9.out")"
grep -q '\[reclaim\]' "$SANDBOX/t9.err" \
  && pass "T9 人读 verdict 行入 stderr" || fail "T9" "stderr 缺 verdict 行"


# ---------------------------------------------------------------------------
# T11 gone 语义：复核时镜像已消失（级联删除/并发清理）→ gone 按成功计，不误报 exit 4
# ---------------------------------------------------------------------------
rmimg_all; rmcontainers
IMG_GONE="$(h64 gone-img)"
IMG_SURVIVOR="$(h64 survivor-img)"
mkimg "$IMG_GONE" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadbeef"
mkimg "$IMG_SURVIVOR" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadbeef"
# 单元粒度验证 reclaim_apply_one 的判定（GONE 预删模拟级联删除：复核时 inspect
# 报 No such image → gone 按成功计；正常镜像 → deleted）
: > "$SANDBOX/apply-containers-empty.txt"  # 空复核快照（无容器引用）
OUT11="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-empty.txt" bash -c '
  set -Eeuo pipefail  # 与生产调用路径同口径（评审：非严格模式复现不了守卫缺失）
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  rm -f "'"$MOCK_DOCKER_STATE"'/images/sha256:'"$IMG_GONE"'"
  reclaim_apply_one "sha256:'"$IMG_GONE"'" "natural-enforcement/tools:wt-deadbeef"
' _ "$MINI" 2>/dev/null)"
printf '%s' "$OUT11" | grep -q "$(printf '\t')gone$(printf '\t')" \
  && pass "T11 复核时镜像已消失 → gone（级联删除不误报失败）" \
  || fail "T11" "out=$OUT11"
OUT11B="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-empty.txt" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_apply_one "sha256:'"$IMG_SURVIVOR"'" "natural-enforcement/tools:wt-deadbeef"
' _ "$MINI" 2>/dev/null)"
printf '%s' "$OUT11B" | grep -q "$(printf '\t')deleted$(printf '\t')" \
  && pass "T11 对照：正常镜像 → deleted" \
  || fail "T11b" "out=$OUT11B"


# ---------------------------------------------------------------------------
# T12 容器 pin 扫描 fail-closed：中间容器引擎异常 → 扫描失败（不得静默漏 pin）；
#     确证消失（no such container）才跳过（评审发现的静默漏 pin 回归）
# ---------------------------------------------------------------------------
mkcontainer cid-scanpin-1 "sha256:$(h64 scanpin1-img)"
mkcontainer cid-scanpin-2 "sha256:$(h64 scanpin2-img)"
mkcontainer cid-scanpin-3 "sha256:$(h64 scanpin3-img)"
# 中间容器（cid-scanpin-2）引擎异常 → reclaim_scan_container_images 必须 return 1
OUT12="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_INSPECT_FAIL_CONTAINER=cid-scanpin-2 bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  if reclaim_scan_container_images >/dev/null 2>&1; then echo "scan-returned-0"; else echo "scan-failed-rc1"; fi
' _ "$MINI" 2>/dev/null)"
[[ "$OUT12" == scan-failed-rc1 ]] \
  && pass "T12 中间容器 inspect 引擎异常 → 扫描 fail-closed（return 1）" \
  || fail "T12" "out=${OUT12}（期望 scan-failed-rc1——漏 pin 会把引用中镜像误判无主）"
# 对照：确证消失（no such container）→ 跳过，其余 pin 保留
OUT12B="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_INSPECT_GONE_CONTAINER=cid-scanpin-2 bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_container_images 2>/dev/null
' _ "$MINI" 2>/dev/null)"
if [[ "$(printf '%s' "$OUT12B" | grep -c sha256)" == 2 ]] \
   && printf '%s' "$OUT12B" | grep -qF "$(h64 scanpin1-img | sed 's/^/sha256:/' 2>/dev/null || true)" 2>/dev/null; then :; fi
if printf '%s' "$OUT12B" | grep -q "sha256:$(h64 scanpin1-img)" \
   && printf '%s' "$OUT12B" | grep -q "sha256:$(h64 scanpin3-img)" \
   && ! printf '%s' "$OUT12B" | grep -q "sha256:$(h64 scanpin2-img)"; then
  pass "T12 确证消失容器跳过、其余 pin 保留"
else
  fail "T12b" "out=$OUT12B"
fi
rmcontainers


# ---------------------------------------------------------------------------
# T13 apply 复核快照语义：快照缺失 → kept（无法核实不删）；快照含引用 → kept
# ---------------------------------------------------------------------------
IMG_T13="$(h64 t13-img)"
mkimg "$IMG_T13" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadbeef"
OUT13="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  unset RECLAIM_APPLY_CONTAINERS 2>/dev/null || true
  reclaim_apply_one "sha256:'"$IMG_T13"'" "natural-enforcement/tools:wt-deadbeef"
' _ "$MINI" 2>/dev/null)"
printf '%s' "$OUT13" | grep -q "$(printf '	')kept$(printf '	')" \
  && pass "T13 复核快照缺失 → kept（fail closed，不删）" \
  || fail "T13" "out=$OUT13"
printf 'sha256:%s\n' "$IMG_T13" > "$SANDBOX/apply-containers-pinned.txt"
OUT13B="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-pinned.txt" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_apply_one "sha256:'"$IMG_T13"'" "natural-enforcement/tools:wt-deadbeef"
' _ "$MINI" 2>/dev/null)"
printf '%s' "$OUT13B" | grep -q "$(printf '	')kept$(printf '	')" \
  && pass "T13 快照含容器引用 → kept（容器钉住在复核层生效）" \
  || fail "T13b" "out=$OUT13B"


# ---------------------------------------------------------------------------
# T14 仅内容寻址别名（imm-<ID>，无 wt- 归属标记）→ 待确认（不删）
#     ——imm- 只表达内容等价不表达归属；按「宁多留勿误删」不判 reclaim
# ---------------------------------------------------------------------------
IMG_T14="$(h64 t14-imm-only)"
mkimg "$IMG_T14" "$OLD_ISO" 1000 "natural-enforcement/tools:imm-$(h64 t14-imm-only)"
OUT14="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_image_ids >/dev/null 2>&1 || true
' _ "$MINI" 2>/dev/null)"
# 直接跑分类：构造最小 images.tsv / worktrees.tsv / containers 场景
WT_ROOT="$SANDBOX/t14"; mkdir -p "$WT_ROOT"
printf '%s\t%s\t%s\t%s\n' "sha256:$IMG_T14" "$OLD_ISO" "1000" "natural-enforcement/tools:imm-$(h64 t14-imm-only)" > "$WT_ROOT/images.tsv"
: > "$WT_ROOT/worktrees.tsv"
: > "$WT_ROOT/containers.tsv"
: > "$WT_ROOT/pins.txt"
OUT14D="$SANDBOX/t14-out"; mkdir -p "$OUT14D"
V14="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_classify "$2/images.tsv" "$2/pins.txt" "$2/worktrees.tsv" "$2/containers.tsv" 1440 24 "$(date +%s)" "$3" >/dev/null 2>&1
' _ "$MINI" "$WT_ROOT" "$OUT14D" 2>/dev/null; cat "$OUT14D/verdicts.tsv" 2>/dev/null | grep -F "$IMG_T14" | head -1)"
if printf '%s' "$V14" | grep -q "confirm"; then
  pass "T14 仅 imm- 别名（无归属标记）→ confirm（待确认，不删）"
else
  fail "T14" "verdict 行=${V14}（期望 confirm）"
fi
# 对照：imm- + wt-<dead> → 仍按 wt- 判定（可回收）
WT_ROOT2="$SANDBOX/t14b"; mkdir -p "$WT_ROOT2"
printf '%s\t%s\t%s\t%s\n' "sha256:$IMG_T14" "$OLD_ISO" "1000" "natural-enforcement/tools:imm-$(h64 t14-imm-only) natural-enforcement/tools:wt-deadbeef" > "$WT_ROOT2/images.tsv"
printf '%s\t%s\n' "deadbeef" "dead" > "$WT_ROOT2/worktrees.tsv"
: > "$WT_ROOT2/containers.tsv"
: > "$WT_ROOT2/pins.txt"
OUT14BD="$SANDBOX/t14b-out"; mkdir -p "$OUT14BD"
V14B="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_classify "$2/images.tsv" "$2/pins.txt" "$2/worktrees.tsv" "$2/containers.tsv" 1440 24 "$(date +%s)" "$3" >/dev/null 2>&1
' _ "$MINI" "$WT_ROOT2" "$OUT14BD" 2>/dev/null; cat "$OUT14BD/verdicts.tsv" 2>/dev/null | grep -F "$IMG_T14" | head -1)"
if printf '%s' "$V14B" | grep -q "reclaim"; then
  pass "T14 对照：imm- + wt-<dead> → 按 wt- 判 reclaim（归属标记优先）"
else
  fail "T14b" "verdict 行=${V14B}（期望 reclaim）"
fi


# ---------------------------------------------------------------------------
# T15 摘除最后 tag 即连带删除本体（podman 语义）→ 报告必须是 deleted 而非 kept
#      （回归：rmi <ID> 随后以 image not known 失败被误记「kept」）
# ---------------------------------------------------------------------------
IMG_T15="$(h64 t15-lasttag)"
mkimg "$IMG_T15" "$OLD_ISO" 1000 "natural-enforcement/tools:wt-deadf00d"
printf 'deadf00d\tdead\n' > "$SANDBOX/wt-t15.tsv"
: > "$SANDBOX/pins-t15.txt"
: > "$SANDBOX/cont-t15.txt"
: > "$SANDBOX/apply-containers-t15.txt"
OUT15="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-t15.txt" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_apply_one "sha256:'"$IMG_T15"'" "natural-enforcement/tools:wt-deadf00d"
' _ "$MINI" 2>/dev/null)"
if printf '%s' "$OUT15" | grep -q "deleted"; then
  pass "T15 摘除最后 tag 连带删除本体 → 报告 deleted（非 kept）"
else
  fail "T15" "out=${OUT15}（期望 deleted）"
fi
if [[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_T15" ]]; then
  fail "T15b" "镜像仍存在（未被回收）"
else
  pass "T15 镜像确已从引擎移除"
fi


# ---------------------------------------------------------------------------
# T16 父镜像（存在子镜像）→ 摘 tag 成功但本体留存（podman 真实语义），
#     rmi <ID> 被引擎拒绝 → 保留（不删、不强删）——与实机观察到的
#     「image is in use by another image」一致
# ---------------------------------------------------------------------------
IMG_T16="$(h64 t16-parent)"
CHILD_T16="$(h64 t16-child)"
mkimg "$IMG_T16" "$OLD_ISO" 9000 "natural-enforcement/tools:wt-deadf00d"
# 父子关系：父镜像的 Children 指向子镜像（mock 新增字段）
jq --arg c "sha256:$CHILD_T16" '.Children = [$c]' "$MOCK_DOCKER_STATE/images/sha256:$IMG_T16" > "$MOCK_DOCKER_STATE/images/sha256:$IMG_T16.tmp" \
  && mv "$MOCK_DOCKER_STATE/images/sha256:$IMG_T16.tmp" "$MOCK_DOCKER_STATE/images/sha256:$IMG_T16"
: > "$SANDBOX/apply-containers-t16.txt"
OUT16="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-t16.txt" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_apply_one "sha256:'"$IMG_T16"'" "natural-enforcement/tools:wt-deadf00d"
' _ "$MINI" 2>/dev/null)"
if printf '%s' "$OUT16" | grep -q "kept"; then
  pass "T16 父镜像（子镜像存在）→ 引擎拒绝 → 保留（不强删）"
else
  fail "T16" "out=${OUT16}（期望 kept）"
fi
if [[ -f "$MOCK_DOCKER_STATE/images/sha256:$IMG_T16" ]]; then
  pass "T16 父镜像本体仍在（未被误删）"
else
  fail "T16b" "父镜像被删（有子镜像时不应删除）"
fi


# ---------------------------------------------------------------------------
# T17 枚举失败 → fail closed（不得伪装成空候选/exit 0）——评审复现 T8F
# ---------------------------------------------------------------------------
OUT17="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_LS_FAIL=1 bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_image_ids >/dev/null 2>&1 && echo "scan-ok" || echo "scan-failed-rc$?"
' _ "$MINI" 2>/dev/null)"
[[ "$OUT17" == scan-failed-rc1 ]] \
  && pass "T17 枚举失败 → fail closed（非空候选伪装）" \
  || fail "T17" "out=${OUT17}（期望 scan-failed-rc1）"
OUT17B="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_LS_FAIL=1 bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  "$1/devenv/devenv" --json reclaim-images
' _ "$MINI" 2>/dev/null || true)"
RC17B="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_LS_FAIL=1 bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
[[ "$RC17B" == 3 ]] \
  && pass "T17 命令级：枚举失败 → exit 3（非 0 成功）" \
  || fail "T17b" "rc=${RC17B}（期望 3——不得报告成功）"

# ---------------------------------------------------------------------------
# T18 inspect 引擎异常 → fail closed；确证 No such image → 跳过（失败二分）
# ---------------------------------------------------------------------------
OUT18="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_INSPECT_ENGINE_FAIL=1 bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_image_ids >/dev/null 2>&1 || true
' _ "$MINI" 2>/dev/null)"
RC18="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" MOCK_INSPECT_ENGINE_FAIL=1 bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
[[ "$RC18" == 3 ]] \
  && pass "T18 inspect 引擎异常 → exit 3 fail closed（不把无法确定当无引用）" \
  || fail "T18" "rc=${RC18}（期望 3）"

# ---------------------------------------------------------------------------
# T19 登记条目损坏 → fail closed；gitDir 消失但 root 尚存 → 待确认（非 dead）
# ---------------------------------------------------------------------------
REG_BROKEN="$REGISTRY/broken0001.json"
printf '{ this is not json' > "$REG_BROKEN"
RC19="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
[[ "$RC19" == 3 ]] \
  && pass "T19 登记条目损坏 → exit 3 fail closed（不静默跳过丢 pin）" \
  || fail "T19" "rc=${RC19}（期望 3）"
rm -f "$REG_BROKEN"
# gitDir 消失但 root 尚存 → 待确认（其 root 内的状态绑定仍可能钉住镜像）
ROOT_ALIVE="$SANDBOX/root-alive"; mkdir -p "$ROOT_ALIVE/.devenv-state"
printf 'IMAGE_ID=sha256:%s\n' "$(h64 rootalive-img)" > "$ROOT_ALIVE/.devenv-state/workspace-image.env"
mkreg 0badf001 "$SANDBOX/gone-gitdir-0badf001" "$ROOT_ALIVE"
WT_TMP="$SANDBOX/wt-t19.tsv"
OUT19="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_worktrees "$2" >/dev/null 2>&1
' _ "$MINI" "$WT_TMP" 2>/dev/null)"
V19="$(awk -F'\t' '$1 == "0badf001" {print $2}' "$WT_TMP" 2>/dev/null)"
[[ "$V19" == "undetermined" ]] \
  && pass "T19 gitDir 消失但 root 尚存 → 待确认（非 dead）" \
  || fail "T19b" "status=${V19}（期望 undetermined）"

# ---------------------------------------------------------------------------
# T20 live 状态文件不可读 → fail closed（不丢 pin）
# ---------------------------------------------------------------------------
ROOT_UNREAD="$SANDBOX/root-unread"; mkdir -p "$ROOT_UNREAD/.devenv-state"
printf 'IMAGE_ID=sha256:%s\n' "$(h64 unread-img)" > "$ROOT_UNREAD/.devenv-state/workspace-image.env"
chmod 000 "$ROOT_UNREAD/.devenv-state/workspace-image.env"
mkdir -p "$ROOT_UNREAD/.gitdir"   # gitDir 存在 → 登记判 live → 状态绑定必被扫描
mkreg 0badf002 "$ROOT_UNREAD/.gitdir" "$ROOT_UNREAD"
RC20="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
chmod 644 "$ROOT_UNREAD/.devenv-state/workspace-image.env"
[[ "$RC20" == 3 ]] \
  && pass "T20 live 状态文件不可读 → exit 3 fail closed（不丢 pin）" \
  || fail "T20" "rc=${RC20}（期望 3）"


# ---------------------------------------------------------------------------
# T21 仅「删除本体」失败（摘 tag 成功）→ 保留（不强删）
#     （此前 T4 的 MOCK_RMI_FAIL=1 在摘 tag 阶段即失败，覆盖不到本路径）
# ---------------------------------------------------------------------------
IMG_T21="$(h64 t21-idfail)"
# 带一个非项目 tag（ne-archive）→ 摘除项目 tag 后本体仍在 → 触发「删除本体」
# 这一步的失败路径（MOCK_RMI_FAIL=id 只让 rmi <ID> 失败）
mkimg "$IMG_T21" "$OLD_ISO" 1100 "natural-enforcement/tools:wt-deadf00d" "ne-archive:keepme"
: > "$SANDBOX/apply-containers-t21.txt"
OUT21="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" RECLAIM_APPLY_CONTAINERS="$SANDBOX/apply-containers-t21.txt" MOCK_RMI_FAIL=id bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_apply_one "sha256:'"$IMG_T21"'" "natural-enforcement/tools:wt-deadf00d"
' _ "$MINI" 2>/dev/null)"
if printf '%s' "$OUT21" | grep -q "kept"; then
  pass "T21 仅 ID 删除失败 → kept（tag 已摘、本体保留，绝不强删）"
else
  fail "T21" "out=${OUT21}（期望 kept）"
fi


# ---------------------------------------------------------------------------
# T22 范围：label 型候选（无 tag）须项目身份相符——外项目产物不在范围
#      （评审 Spec 2：通用 devenv.* label 无项目身份 → 范围过宽）
# ---------------------------------------------------------------------------
IMG_T22_OTHER="$(h64 t22-other-proj)"
IMG_T22_OURS="$(h64 t22-our-proj)"
mkimg_labeled_project "$IMG_T22_OTHER" "$OLD_ISO" 8000 "other-project"
mkimg_labeled_project "$IMG_T22_OURS" "$OLD_ISO" 8000 "natural-enforcement"
rc=0; run t22 "$DEVENV" --json reclaim-images || rc=$?
OUT22="$(cat "$SANDBOX/t22.out" 2>/dev/null)"
if grep -qF "$IMG_T22_OTHER" <<< "$OUT22"; then
  fail "T22" "外项目产物镜像出现在候选中（应在范围外）"
else
  pass "T22 外项目产物（devenv.project≠本项目）不在候选范围"
fi
if grep -qF "$IMG_T22_OURS" <<< "$OUT22"; then
  pass "T22 本项目产物（devenv.project=本项目）在候选范围内"
else
  fail "T22b" "本项目产物镜像未进入候选（应在范围）"
fi
rmimg_all


# ---------------------------------------------------------------------------
# T23 组合级：共享镜像 + 「A=dead tag」+「B=undetermined（root 尚存，状态文件
#     指向共享镜像）」→ 必须 keep（评审复现：matching_pin=0、verdict=reclaim）
#     ——undetermined root 的状态绑定同样钉住镜像，「无法确定」≠「没有引用」
# ---------------------------------------------------------------------------
IMG_T23="$(h64 t23-shared-img)"
mkimg "$IMG_T23" "$OLD_ISO" 9000 "natural-enforcement/tools:wt-dead1234"
# A：dead（gitDir 与 root 均消失）
mkreg dead1234 "$SANDBOX/gone-gitdir-a" "$SANDBOX/gone-root-a"
# B：undetermined（gitDir 消失但 root 尚存），其状态文件绑定同一共享镜像
ROOT_T23="$SANDBOX/root-t23"; mkdir -p "$ROOT_T23/.devenv-state"
printf 'IMAGE_ID=sha256:%s\n' "$IMG_T23" > "$ROOT_T23/.devenv-state/workspace-image.env"
mkreg 0badf023 "$SANDBOX/gone-gitdir-b" "$ROOT_T23"
WT_T23="$SANDBOX/wt-t23.tsv"
OUT23="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_worktrees "$2" >/dev/null 2>&1
  reclaim_scan_state_pins "$2" 2>/dev/null
' _ "$MINI" "$WT_T23" 2>/dev/null)"
if grep -qF "sha256:$IMG_T23" <<< "$OUT23"; then
  pass "T23 undetermined root 的状态绑定钉住共享镜像（pin 未丢失）"
else
  fail "T23" "pins=$(printf '%s' "$OUT23" | tr '\n' ' ')（期望含 sha256:${IMG_T23}）"
fi
# 组合级端到端：分类器必须判 keep（pins 文件用扫描真实产出——分类器的 pin
# 来源是 pins 文件而非 worktrees 文件）
WT_T23_FULL="$SANDBOX/wt-t23-full.tsv"
cp "$WT_T23" "$WT_T23_FULL"
IMG_T23_TSV="$SANDBOX/img-t23.tsv"
printf 'sha256:%s\t%s\t9000\tnatural-enforcement/tools:wt-dead1234\n' "$IMG_T23" "$OLD_ISO" > "$IMG_T23_TSV"
: > "$SANDBOX/cont-t23.txt"
DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_scan_state_pins "$2" > "$3" 2>/dev/null
' _ "$MINI" "$WT_T23_FULL" "$SANDBOX/pins-t23.txt" || true
mkdir -p "$SANDBOX/out-t23"
OUT23B="$(DEVENV_WORKTREE_ID= MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set -Eeuo pipefail
  REPO_ROOT="$1"; source "$1/devenv/lib/output.sh"; source "$1/devenv/lib/reclaim.sh"
  reclaim_classify "$2" "$3" "$4" "$5" 1440 24 "$(date +%s)" "$6" >/dev/null 2>&1
  cat "$6/verdicts.tsv"
' _ "$MINI" "$IMG_T23_TSV" "$SANDBOX/pins-t23.txt" "$WT_T23_FULL" "$SANDBOX/cont-t23.txt" "$SANDBOX/out-t23" 2>/dev/null)"
V23="$(printf '%s' "$OUT23B" | awk -F'\t' -v id="sha256:$IMG_T23" '$1 == id {print $2}' | head -1)"
[[ "$V23" == keep ]] \
  && pass "T23 组合级：共享镜像（dead tag + undetermined root 绑定）→ keep" \
  || fail "T23b" "verdict=${V23}（期望 keep）"

# ---------------------------------------------------------------------------
# T24 live/待确认 worktree 状态文件含非法镜像 ID → fail closed（exit 3）
#     （此前正则静默丢弃非法值 → pin 丢失 → 共享镜像被判 reclaim）
# ---------------------------------------------------------------------------
ROOT_T24="$SANDBOX/root-t24"; mkdir -p "$ROOT_T24/.devenv-state"
printf 'IMAGE_ID=not-a-sha256\n' > "$ROOT_T24/.devenv-state/workspace-image.env"
mkdir -p "$ROOT_T24/.gitdir"
mkreg 0badf024 "$ROOT_T24/.gitdir" "$ROOT_T24"
RC24="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
[[ "$RC24" == 3 ]] \
  && pass "T24 状态文件含非法镜像 ID → exit 3 fail closed（不丢 pin）" \
  || fail "T24" "rc=${RC24}（期望 3）"


# ---------------------------------------------------------------------------
# T25 e2e run 记录 images schema 异常（合法 JSON，images 非对象）→ fail closed
#      （此前 `for eid in $(jq ...)` 吞掉 jq 非零状态 → 静默丢 run pin）
# ---------------------------------------------------------------------------
ROOT_T25="$SANDBOX/root-t25"; mkdir -p "$ROOT_T25/.devenv-state/e2e-runs"
printf '{"runId":"r-t25","status":"running","images":"not-an-object"}\n' \
  > "$ROOT_T25/.devenv-state/e2e-runs/r-t25.json"
mkdir -p "$ROOT_T25/.gitdir"
mkreg 0badf025 "$ROOT_T25/.gitdir" "$ROOT_T25"
RC25="$(DEVENV_WORKTREE_ID="$DEVENV_WTID" MOCK_DOCKER_STATE="$MOCK_DOCKER_STATE" bash -c '
  set +e; "$1/devenv/devenv" --json reclaim-images >/dev/null 2>&1; echo $?
' _ "$MINI" 2>/dev/null)"
[[ "$RC25" == 3 ]] \
  && pass "T25 e2e run images schema 异常 → exit 3 fail closed（不丢 run pin）" \
  || fail "T25" "rc=${RC25}（期望 3）"

# ---------------------------------------------------------------------------
echo "------------------------------------------------------------"
echo "reclaim 离线测试完成：$PASS_COUNT 通过，$FAILURES 失败"
[[ "$FAILURES" == 0 ]]
