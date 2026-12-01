#!/usr/bin/env bash
# ============================================================================
# 保守回收无主镜像受控验收 harness（真实引擎；#75）
#
# 覆盖 #75 验收标准（Windows/WSL2 实机；证据写入 .artifacts/75-image-reclaim/）：
#   AC1  dry-run 只列不删（候选清单 vs 前后镜像全集 diff 为空）；
#        仅项目标签镜像在候选（上游镜像不出现）
#   AC2  核对全部 worktree 登记与容器引用（含已停止）：共享/停止容器/状态文件
#        钉住的镜像一律 keep
#   AC3  undetermined worktree（登记与目录不一致）→ 待确认，登记不被清理
#   AC4  反例（本 harness 核心）：A 与 B 两 worktree 共享同一快照镜像；B 消失
#        （git worktree remove）后，镜像仍被 A 需要 → reclaim --apply 不回收
#   AC5  与 down --volumes 严格分离：apply 前后容器清单与卷清单逐字节不变；
#        legacy :local 镜像被其停止容器钉住 → keep（其容器不被本命令触碰）
#   正向  dead 归属 scratch 镜像（过期）被回收；待确认/宽限期镜像保留
#
# 用法：
#   devenv/test/image-reclaim-acceptance.sh [--evidence-dir DIR] [--skip-build]
#
#   --skip-build   跳过 A/B 构建（复用既有镜像；仅调试 harness 自身时用——
#                  正式验收必须完整构建以证明共享语义）
#
# 作用域与风险（诚实口径，勿删）：
#   本 harness 在**共享引擎**上执行 `devenv reclaim-images --apply`——那是
#   **全局回收**（删除引擎上全部「确定无主」的项目镜像，不限本 harness 自造的
#   fixture）。它**不触碰其它 worktree 的运行栈**（容器/卷/网络一律不动，
#   回收只删镜像），但确实可能删除其它项目镜像——这正是被回收命令的定义。
#   因此 apply 阶段需要显式操作者确认：设 RECLAIM_ACCEPTANCE_GLOBAL_APPLY=1
#   才会执行；未设置则跳过 apply 阶段并记 NOT-COVERED（dry-run 分类、keep
#   判据、容器/卷不动性仍全程验证）。
#   正向删除断言同样依赖一个「dead 归属 + 超龄 + 无引用」的候选存在——
#   机器上此类候选不存在时记 NOT-COVERED（不构造 young fixture 强删）。
#
# 前置：在主 worktree（本仓库 dev/特性分支）内执行；真实引擎可用
# （devenv doctor 通过）。脚本自行创建/清理 linked worktree B 与 scratch
# fixture。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/../lib" && pwd)/timeutil.sh"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"
# shellcheck source=lib-evidence.sh
source "$TEST_DIR/lib-evidence.sh"

EV_DIR_ARG=""
SKIP_BUILD=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --evidence-dir) EV_DIR_ARG="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    -h|--help) sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done
EV_DIR="${EV_DIR_ARG:-$REPO_ROOT/.artifacts/75-image-reclaim}"
# 覆盖计数：每个可选探针显式登记「已实证 / 未覆盖」——未覆盖必须进入结果文件
# （不能只写日志 NOTE 后仍报 PASS——复核实测：harness 多条路径可假通过）
COVERAGE_OK=() COVERAGE_MISSED=()
cover_ok() { COVERAGE_OK+=("$1"); }
cover_missed() { COVERAGE_MISSED+=("$1"); }
ev_init "$EV_DIR"
: > "$EV_DIR/99-result.txt"
printf 'RESULT=INCOMPLETE\n' > "$EV_DIR/99-result.txt"
FAILURES=0

pass() { ev_log "PASS: $1"; }
fail() { ev_log "FAIL: $1 —— $2"; FAILURES=$((FAILURES + 1)); }
chk() { # chk <name> <condition-as-string-already-evaluated-0/1> <detail>
  if [[ "$2" == 0 ]]; then pass "$1"; else fail "$1" "$3"; fi
}

REGISTRY_ROOT_REAL="${DEVENV_REGISTRY_ROOT:-$HOME/.local/state/natural-enforcement/worktree-registry}"
B_DIR=""
B_SUFFIX=""
SCRATCH_IMG=""
SCRATCH_TAG_SUFFIX="dec0de75"   # scratch fixture 用的伪 dead suffix（8hex，不会撞真实 wt）

cleanup() {
  # 尽力恢复：删 B 的登记、清 scratch/undetermined fixture 与 B worktree 残骸
  [[ -n "${CREATED_MAP:-}" ]] && rm -f "$CREATED_MAP"
  rm -f "$REGISTRY_ROOT_REAL/$SCRATCH_TAG_SUFFIX.json" 2>/dev/null || true
  rm -f "$REGISTRY_ROOT_REAL/0bad75cc.json" 2>/dev/null || true
  rm -rf "/tmp/ne-75-undet-gitdir" 2>/dev/null || true
  if [[ -n "${B_SUFFIX:-}" ]]; then rm -f "$REGISTRY_ROOT_REAL/$B_SUFFIX.json" 2>/dev/null || true; fi
  if [[ -n "${SCRATCH_IMG:-}" ]]; then docker rmi "sha256:$SCRATCH_IMG" >/dev/null 2>&1 || true; fi
  docker rmi "natural-enforcement/tools:wt-$SCRATCH_TAG_SUFFIX" >/dev/null 2>&1 || true
  if [[ -n "${B_DIR:-}" && -d "${B_DIR:-}" ]]; then
    git -C "$REPO_ROOT" worktree remove --force "$B_DIR" >/dev/null 2>&1 || rm -rf "$B_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 0. 环境记录与前置
# ---------------------------------------------------------------------------
ev_log "== 0. 环境与前缀检查"
{
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "host: $(uname -a)"
  echo "repo: $REPO_ROOT"
  echo "HEAD: $(git -C "$REPO_ROOT" rev-parse HEAD)"
  echo "branch: $(git -C "$REPO_ROOT" symbolic-ref --short HEAD 2>/dev/null || echo detached)"
  echo "worktree-dirty: $(git -C "$REPO_ROOT" status --porcelain | wc -l | tr -d ' ') files"
  docker version --format 'engine: {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}' 2>&1 || true
  echo "DOCKER_HOST=${DOCKER_HOST:-}"
  echo "registry: $REGISTRY_ROOT_REAL"
} | tee "$EV_DIR/00-environment.txt" >/dev/null

ev_run 00-doctor "$REPO_ROOT/devenv/devenv" --json doctor || true
if ! docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
  ev_log "引擎不可用——harness 终止"; echo "RESULT=FAIL-NO-ENGINE" > "$EV_DIR/99-result.txt"; exit 3
fi

WT_MAIN_GITDIR="$(git -C "$REPO_ROOT" rev-parse --absolute-git-dir)"
WT_MAIN_SUFFIX="$(printf '%s' "$WT_MAIN_GITDIR" | sha256sum | awk '{print $1}' | cut -c1-8)"
ev_log "主 worktree suffix=$WT_MAIN_SUFFIX"

# ---------------------------------------------------------------------------
# 1. A 构建（主 worktree；确保共享镜像存在且状态文件钉住）
# ---------------------------------------------------------------------------
if (( SKIP_BUILD )); then
  ev_log "== 1. 跳过构建（--skip-build；复用既有镜像）"
else
  ev_log "== 1. A 构建（主 worktree devenv build）"
  rc=0; ev_run 01-a-build "$REPO_ROOT/devenv/devenv" --json build || rc=$?
  if (( rc != 0 )); then ev_log "A 构建失败 rc=${rc}——harness 终止"; echo "RESULT=FAIL-BUILD" > "$EV_DIR/99-result.txt"; exit "$rc"; fi
fi
A_WS_ID=""
if [[ -f "$REPO_ROOT/.devenv-state/workspace-image.env" ]]; then
  A_WS_ID="$(awk -F= '/^IMAGE_ID=/{print $2}' "$REPO_ROOT/.devenv-state/workspace-image.env")"
fi
[[ "$A_WS_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || { ev_log "主 worktree 无 workspace 绑定——harness 终止"; echo "RESULT=FAIL-NO-BINDING" > "$EV_DIR/99-result.txt"; exit 4; }
ev_log "A workspace 镜像：$A_WS_ID"
printf '%s\n' "$A_WS_ID" > "$EV_DIR/01-a-workspace-image.txt"

# ---------------------------------------------------------------------------
# 2. B（linked worktree）同快照构建 → 镜像共享（同 ID）
# ---------------------------------------------------------------------------
ev_log "== 2. B linked worktree 构建（镜像共享验证）"
B_DIR="$(mktemp -d /tmp/ne-75-wtb.XXXXXX)"
rmdir "$B_DIR"  # git worktree add 要求目标不存在
git -C "$REPO_ROOT" worktree add --detach "$B_DIR" HEAD >"$EV_DIR/02-worktree-add.log" 2>&1
[[ -d "$B_DIR" ]] || { ev_log "B worktree 创建失败——harness 终止"; echo "RESULT=FAIL-WORKTREE" > "$EV_DIR/99-result.txt"; exit 4; }
# 镜像共享前置：B 内容必须与 A 的工作树快照逐字节一致（快照采集覆盖未提交修改/
# 新增/删除——git worktree add 只物化已提交状态）。把 A 的脏状态（tracked 修改/
# 删除补丁 + untracked 文件副本）叠加到 B，使两边 snapshot_capture 同一树哈希。
git -C "$REPO_ROOT" diff --binary HEAD > "$EV_DIR/02-a-dirty.patch" 2>/dev/null || true
if [[ -s "$EV_DIR/02-a-dirty.patch" ]]; then
  git -C "$B_DIR" apply --whitespace=nowarn "$EV_DIR/02-a-dirty.patch" 2>>"$EV_DIR/02-worktree-add.log" \
    || { ev_log "脏状态补丁应用失败——harness 终止"; echo "RESULT=FAIL-PATCH" > "$EV_DIR/99-result.txt"; exit 4; }
fi
git -C "$REPO_ROOT" ls-files -o --exclude-standard | while IFS= read -r f; do
  mkdir -p "$B_DIR/$(dirname "$f")"
  cp "$REPO_ROOT/$f" "$B_DIR/$f"
done
B_GITDIR="$(git -C "$B_DIR" rev-parse --absolute-git-dir 2>/dev/null)"
B_SUFFIX="$(printf '%s' "$B_GITDIR" | sha256sum | awk '{print $1}' | cut -c1-8)"
ev_log "B worktree：${B_DIR}（suffix=${B_SUFFIX}；已叠加 A 未提交状态）"

# 镜像共享的确定性演示（评审迭代三裁决）：不依赖 cache-hit——实测 podman
# 重建即使输入逐字节相同也生成新 image config（Created 时间戳）→ 新 ID，
# cache-hit 复用镜像对象不是稳定保证。走 #59 ADR 的真实采纳路径：
# 植入 A 的状态文件 → 用消费命令（test:unit，前置 ensure_fresh_workspace）
# 触发新鲜度核对 → 命中则 B 绑定 A 的同一镜像（workspace.fresh 事件佐证）。
# 命中条件链：快照哈希一致（B 内容已叠加 A 脏状态）↔ 镜像 label ↔ 状态文件，
# 且 base.image label == tools 绑定——全成立才采纳，不成立即重建（则共享
# 语义未复现，前置失败如实报）。
if [[ -f "$REPO_ROOT/.devenv-state/workspace-image.env" ]]; then
  mkdir -p "$B_DIR/.devenv-state"
  cp "$REPO_ROOT/.devenv-state/workspace-image.env" "$B_DIR/.devenv-state/workspace-image.env"
  [[ -f "$REPO_ROOT/.devenv-state/e2e-image.env" ]] \
    && cp "$REPO_ROOT/.devenv-state/e2e-image.env" "$B_DIR/.devenv-state/e2e-image.env" || true
  ev_log "B 植入 A 的快照绑定状态（采纳路径前置）"
fi
if (( SKIP_BUILD )); then :; else
  rc=0; (cd "$B_DIR" && ev_run 02-b-freshness ./devenv/devenv --json test:unit) || rc=$?
  # test:unit 前置 ensure_fresh_workspace：命中=采纳同一镜像；未命中=触发重建
  # （重建也算流程成功，但共享验证随后如实失败）。测试本身失败不阻断 harness
  # （这里只取新鲜度绑定语义）。
  if jq -e 'select(.event == "workspace.fresh")' "$EV_DIR/02-b-freshness.out" >/dev/null 2>&1; then
    cover_ok "跨 worktree 采纳路径（workspace.fresh）"
    pass "B 新鲜度命中采纳既有镜像（workspace.fresh——#59 采纳路径实证）"
  elif jq -e 'select(.event == "workspace.built")' "$EV_DIR/02-b-freshness.out" >/dev/null 2>&1; then
    ev_log "NOTE: B 未命中新鲜度（重建）——共享语义未复现"
  fi
fi
B_WS_ID=""
if [[ -f "$B_DIR/.devenv-state/workspace-image.env" ]]; then
  B_WS_ID="$(awk -F= '/^IMAGE_ID=/{print $2}' "$B_DIR/.devenv-state/workspace-image.env")"
fi
if [[ "$B_WS_ID" == "$A_WS_ID" ]]; then
  pass "AC4 前置：B 与 A 共享同一 workspace 镜像 ID（${A_WS_ID:0:19}…；采纳路径）"
else
  fail "AC4 前置" "B 镜像 ${B_WS_ID:-无} ≠ A 镜像 ${A_WS_ID}（新鲜度采纳未命中——检查快照一致性/label 链）"
fi
# B 登记已生成（其 build 自动登记）
[[ -f "$REGISTRY_ROOT_REAL/$B_SUFFIX.json" ]] \
  && pass "B 已自动登记（engine 命令 upsert）" \
  || fail "B 登记" "$REGISTRY_ROOT_REAL/$B_SUFFIX.json 不存在"

# ---------------------------------------------------------------------------
# 3. B 消失（模拟 worktree 消亡：git worktree remove + 登记 dead 化）
# ---------------------------------------------------------------------------
ev_log "== 3. 模拟 B 消失"
# AC4 语义：worktree 消失。用 git worktree remove 后手工补一条登记（gitDir 已不存在）
# ——模拟「worktree 已死但登记残留」的真实场景（如手动 rm -rf / 机器迁移）。
B_REG_GITDIR="$B_GITDIR"
git -C "$REPO_ROOT" worktree remove --force "$B_DIR" >>"$EV_DIR/03-b-remove.log" 2>&1
[[ ! -e "$B_GITDIR" ]] \
  && pass "B gitdir 已随 worktree remove 消失（dead 语义成立）" \
  || fail "B 消失" "gitdir 仍存在：$B_GITDIR"
# 保留/重建 dead 登记（若 remove 前 build 已登记，条目仍在——gitDir 已不存在即 dead）
if [[ ! -f "$REGISTRY_ROOT_REAL/$B_SUFFIX.json" ]]; then
  jq -n --arg suffix "$B_SUFFIX" --arg gd "$B_REG_GITDIR" --arg rt "$B_DIR" \
    '{schemaVersion:1,suffix:$suffix,gitDir:$gd,worktreeRoot:$rt,projectName:"x",registeredAt:"2026-01-01T00:00:00Z"}' \
    > "$REGISTRY_ROOT_REAL/$B_SUFFIX.json"
fi
ev_log "B dead 登记：$REGISTRY_ROOT_REAL/$B_SUFFIX.json"

# scratch 可回收 fixture：复用一个**已超龄**（>24h，满足默认宽限期）的悬空产物镜像，
# 加 tag wt-<伪 dead suffix>。不新建 scratch 镜像——新镜像在宽限期内（young），
# 用 --min-age 0 强行回收会把同样在宽限期内的其它 worktree 在飞构建产物一并卷入
# （其它 agent 共享本机引擎，宽限期是它们的保护）。该镜像本身已确定无主（>24h 悬空
# 无引用），回收它与回收 fixture 等价——验证的是同一条删除路径。
ev_log "== 3b. 构造 scratch 回收 fixture（复用超龄悬空镜像）"
SCRATCH_IMG=""
CONTAINER_IMAGES="$(docker ps -aq 2>/dev/null | while IFS= read -r c; do
  [[ -n "$c" ]] && docker inspect "$c" --format '{{.Image}}' 2>/dev/null
done | awk 'NF' | sort -u)"
ev_log "容器引用集已快照（$(printf '%s\n' "$CONTAINER_IMAGES" | grep -c .) 个镜像被引用）"
# 候选的创建时间：批量 inspect 一次（逐候选 inspect 在慢引擎上是数百次往返——
# 与产品代码同一策略：每批 100 个 ID 一次引擎往返）
CREATED_MAP="$(mktemp /tmp/ne-75-created-map.XXXXXX 2>/dev/null || printf '/tmp/ne-75-created-map.%s' "$$")"
: > "$CREATED_MAP"
mapfile -t CAND_IDS < <(
  {
    docker image ls -aq --no-trunc --filter 'label=devenv.snapshot.hash' 2>/dev/null
    docker image ls -aq --no-trunc --filter 'label=devenv.tools.input-hash' 2>/dev/null
    docker image ls -aq --no-trunc --filter 'label=devenv.playwright.image' 2>/dev/null
  } | sort -u
)
if [[ "${#CAND_IDS[@]}" -gt 0 ]]; then
  for (( bi = 0; bi < ${#CAND_IDS[@]}; bi += 100 )); do
    batch=("${CAND_IDS[@]:bi:100}")
    docker image inspect "${batch[@]}" --format '{{.Id}} {{.Created}}' 2>/dev/null >> "$CREATED_MAP" || true
  done
fi
created_of() { awk -v id="$1" '$1 == id {print $2; exit}' "$CREATED_MAP" 2>/dev/null; }
while IFS= read -r cand; do
  [[ -n "$cand" ]] || continue
  # 跳过被容器引用的（container 钉住会改判 keep，fixture 失效）。
  # 实测坑：podman ancestor 过滤器对全长度 sha256 ID 不匹配（短 hex 才命中）——
  # 用容器 .Image 全量扫描比对，不用过滤器。
  # 性能：容器镜像集在循环外算一次（逐候选重扫 = 候选数×容器数 次 inspect，
  # 数百候选时不可行）。
  if printf '%s\n' "$CONTAINER_IMAGES" | grep -qxF "$cand"; then continue; fi
  age_check="$(created_of "$cand")"
  # 需超过 25h（宽限期 1440min + 余量）。ISO→epoch 用纯 awk days-from-civil
  # （GNU date -d 在 macOS BSD date 不存在——验收清单项 15 为〔W〕〔M〕双平台；
  # BSD awk 无 mktime，故 Howard Hinnant 公式手算）
  # 共享 ISO→epoch 实现（lib/timeutil.sh）——此前 harness 与 reclaim.sh 各
  # 维护一份算法，易随平台语义漂移（评审 Standards 4）
  created_epoch="$(reclaim_iso_epoch "$age_check")"
  [[ -n "$created_epoch" ]] || created_epoch=0
  # 阈值对齐产品宽限期（1440min = 86400s）+ 5min 余量——此前用 25h 会漏掉
  # 24h~25h 之间的合法可回收候选（fixture 明明可回收却判「无超龄产物」）
  if (( created_epoch > 0 && $(date +%s) - created_epoch > 86700 )); then
    SCRATCH_IMG="${cand#sha256:}"
    break
  fi
done < <(
  # 候选集与产品一致（三个产物 label 过滤）——此前只用 devenv.snapshot.hash，
  # 漏掉 tools 输入哈希标记的父镜像（它们恰是无 tag 的超龄悬空产物）
  {
    docker image ls -a --no-trunc --filter 'label=devenv.snapshot.hash' --format '{{.ID}} {{.Repository}}' 2>/dev/null
    docker image ls -a --no-trunc --filter 'label=devenv.tools.input-hash' --format '{{.ID}} {{.Repository}}' 2>/dev/null
    docker image ls -a --no-trunc --filter 'label=devenv.playwright.image' --format '{{.ID}} {{.Repository}}' 2>/dev/null
  } | awk '$2 == "<none>" {print $1}' | sort -u
)
if [[ -z "$SCRATCH_IMG" ]]; then
  # 无超龄悬空产物（回收已清光/机器太干净）→ 评审裁决：不在共享引擎上自动
  # --min-age 0（那会把其它在飞构建的年轻产物一并卷入回收——宽限期正是它们
  # 的保护）。正向删除断言跳过并记录 NOT-COVERED（dry-run 分类、keep 判据、
  # 容器/卷不动性仍全程验证；正向删除由带超龄 fixture 的环境与离线 T3/T11 覆盖）。
  ev_log "无超龄悬空产物（已清光）——跳过正向删除断言（NOT-COVERED；不在共享引擎关闭宽限期）"
  SCRATCH_SKIP_DELETE=1
  SCRATCH_IMG=""
else
  SCRATCH_SKIP_DELETE=0
  docker tag "sha256:$SCRATCH_IMG" "natural-enforcement/tools:wt-$SCRATCH_TAG_SUFFIX" >/dev/null
fi
ev_log "scratch fixture：${SCRATCH_IMG:-无}（tag wt-${SCRATCH_TAG_SUFFIX}；skip-delete=${SCRATCH_SKIP_DELETE}）"
printf '%s\n' "$SCRATCH_IMG" > "$EV_DIR/03-scratch-image.txt"
# scratch 的 dead 登记
jq -n --arg suffix "$SCRATCH_TAG_SUFFIX" --arg gd "/nonexistent/$SCRATCH_TAG_SUFFIX" --arg rt "/nonexistent/rt" \
  '{schemaVersion:1,suffix:$suffix,gitDir:$gd,worktreeRoot:$rt,projectName:"x",registeredAt:"2026-01-01T00:00:00Z"}' \
  > "$REGISTRY_ROOT_REAL/$SCRATCH_TAG_SUFFIX.json"

# undetermined fixture：gitdir 存在但 root 缺失
UNDET_SUFFIX="0bad75cc"
mkdir -p "/tmp/ne-75-undet-gitdir"
# undetermined-tag 镜像：空 tar import（无父镜像、无子镜像——不干扰其它断言）
UNDET_IMG=""
if command -v tar >/dev/null 2>&1; then
  # docker import 输出形如 "sha256:<id>: sha256:<id>"（两字段）——取首字段
  UOUT="$(tar -cf - -T /dev/null 2>/dev/null | docker import - "natural-enforcement/tools:wt-$UNDET_SUFFIX" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  # podman 的 docker import 输出 "sha256:<id>: sha256:<id>"——首字段带尾冒号
  UOUT="${UOUT#sha256:}"; UOUT="${UOUT%:}"
  [[ "$UOUT" =~ ^[0-9a-f]{64}$ ]] && UNDET_IMG="$UOUT"
  ev_log "undetermined-tag fixture：${UNDET_IMG:-构造失败}（tag wt-${UNDET_SUFFIX}）"
fi
jq -n --arg suffix "$UNDET_SUFFIX" --arg gd "/tmp/ne-75-undet-gitdir" --arg rt "/nonexistent/undet-root" \
  '{schemaVersion:1,suffix:$suffix,gitDir:$gd,worktreeRoot:$rt,projectName:"x",registeredAt:"2026-01-01T00:00:00Z"}' \
  > "$REGISTRY_ROOT_REAL/$UNDET_SUFFIX.json"

# ---------------------------------------------------------------------------
# 4. dry-run 验收（AC1/AC2/AC3）
# ---------------------------------------------------------------------------
ev_log "== 4. dry-run 验收"
docker image ls -aq --no-trunc | sort > "$EV_DIR/04-images-before.txt"
docker ps -aq | sort > "$EV_DIR/04-containers-before.txt"
docker volume ls -q | sort > "$EV_DIR/04-volumes-before.txt"
rc=0; ev_run 04-dry-run "$REPO_ROOT/devenv/devenv" --json reclaim-images || rc=$?
cover_ok "AC1 dry-run 退出码与只列不删"
chk "AC1 dry-run exit 0" "$(( rc == 0 ? 0 : 1 ))" "rc=$rc"

verdict_of() { # verdict_of <id64> → verdict（从 dry-run JSONL）
  jq -r --arg id "sha256:$1" 'select(.event == "reclaim.image" and .id == $id) | .verdict' "$EV_DIR/04-dry-run.out" | head -1
}
V_SHARED="$(verdict_of "${A_WS_ID#sha256:}")"
[[ "$V_SHARED" == keep ]] \
  && cover_ok "AC2/AC4 共享镜像被 live 状态钉住 → keep" \
  && pass "AC2+AC4 反例（dry-run）：共享镜像被 A 状态钉住 → keep（B 已消失）" \
  || fail "AC4 dry-run" "共享镜像 verdict=${V_SHARED}（期望 keep）"
if [[ -n "$SCRATCH_IMG" ]]; then
  V_SCRATCH="$(verdict_of "$SCRATCH_IMG")"
  [[ "$V_SCRATCH" == reclaim ]] \
    && cover_ok "正向回收的 dry-run 分类（dead 归属 + 超龄 → reclaim 候选）" \
  && pass "scratch（dead 归属超龄）→ reclaim 候选" \
    || fail "scratch verdict" "verdict=${V_SCRATCH}（期望 reclaim）"
else
  ev_log "NOTE: 无 scratch fixture——跳过其 dry-run 分类断言"
fi
# legacy 容器固化镜像（含已停止容器引用）→ keep。注意区分：legacy 容器 .Image 是
# 创建时固化的不可变 ID（≠ 当前 :local tag 指向——tag 已被后来的构建覆盖）；无主的
# :local tag 本身被判 reclaim 是正确语义（不钉住任何东西），AC5 的关键是容器
# 引用的实际镜像不得被删。
LEGACY_IMG=""
if docker inspect natural-enforcement-api-1 >/dev/null 2>&1; then
  LEGACY_IMG="$(docker inspect natural-enforcement-api-1 --format '{{.Image}}' 2>/dev/null | sed 's/^sha256://')"
fi
if [[ -n "$LEGACY_IMG" ]]; then
  V_LEGACY="$(verdict_of "$LEGACY_IMG")"
  [[ "$V_LEGACY" == keep ]] \
    && cover_ok "legacy 停止容器引用探针" \
    && cover_ok "AC5 legacy 停止容器固化镜像 → keep" \
    && pass "AC5 衔接：legacy 容器固化镜像（已停止容器引用）→ keep" \
    || fail "legacy container image" "verdict=${V_LEGACY}（期望 keep）"
else
  ev_log "NOTE: 无 legacy 容器（natural-enforcement-api-1）——legacy 探针跳过"
  cover_missed "legacy 停止容器引用探针（机器上无 legacy 容器）"
fi
# AC3 镜像级实证：undetermined suffix 的 tag 判 confirm（待确认、不删），
# 且 apply 后仍在——此前只断言「登记未被清理 + 计数」，即使真实引擎把
# undetermined tag 错判 reclaim，harness 仍会 PASS（复核实测盲区）。
if [[ -n "$UNDET_IMG" ]]; then
  cover_ok "AC3 undetermined-tag 镜像级判据"
  V_UNDET="$(verdict_of "$UNDET_IMG")"
  [[ "$V_UNDET" == "confirm" ]] \
    && pass "AC3：undetermined suffix 的镜像判 confirm（待确认，不进 reclaim）" \
    || fail "AC3 verdict" "verdict=${V_UNDET}（期望 confirm）"
else
  fail "AC3 fixture" "undetermined-tag 镜像构造失败"
fi
[[ -f "$REGISTRY_ROOT_REAL/$UNDET_SUFFIX.json" ]] \
  && pass "AC3：undetermined 登记未被自动清理" \
  || fail "AC3" "undetermined 登记被清理"
scan_undet="$(jq -r 'select(.event == "reclaim.scan") | .worktreeUndetermined' "$EV_DIR/04-dry-run.out" | head -1)"
scan_dead="$(jq -r 'select(.event == "reclaim.scan") | .worktreeDead' "$EV_DIR/04-dry-run.out" | head -1)"
[[ "${scan_undet:-0}" -ge 1 && "${scan_dead:-0}" -ge 1 ]] \
  && pass "AC2 登记核对执行：dead=$scan_dead undetermined=$scan_undet" \
  || fail "AC2 scan" "dead=$scan_dead undet=$scan_undet"
# AC1：上游镜像不在候选；dry-run 后镜像全集不变
if jq -r 'select(.event == "reclaim.image") | .tags' "$EV_DIR/04-dry-run.out" | grep -qE 'postgis|redis:|rustfs|node:'; then
  fail "AC1 范围" "上游镜像出现在候选"
else
  pass "AC1：上游镜像不进入候选"
fi
docker image ls -aq --no-trunc | sort > "$EV_DIR/04-images-after-dry.txt"
if diff -q "$EV_DIR/04-images-before.txt" "$EV_DIR/04-images-after-dry.txt" >/dev/null; then
  pass "AC1 dry-run 只列不删（镜像全集逐字节不变）"
else
  fail "AC1 dry-run" "镜像集合变化：$(diff "$EV_DIR/04-images-before.txt" "$EV_DIR/04-images-after-dry.txt" | head -3)"
fi

# ---------------------------------------------------------------------------
# 5. apply 验收（AC2/AC4/AC5 + 正向回收）
# ---------------------------------------------------------------------------
ev_log "== 5. apply 验收（生产路径，默认宽限期 1440min 不关闭）"
# 共享引擎上的全局回收是破坏性操作 → 需显式操作者确认（RECLAIM_ACCEPTANCE_
# GLOBAL_APPLY=1）。未确认则跳过 apply 阶段并记 NOT-COVERED（不假装已实证）。
APPLY_RAN=1
if [[ "${RECLAIM_ACCEPTANCE_GLOBAL_APPLY:-}" != "1" ]]; then
  APPLY_RAN=0
  cover_missed "apply 全局回收阶段（需 RECLAIM_ACCEPTANCE_GLOBAL_APPLY=1 显式确认）"
  ev_log "NOT-COVERED: 未设 RECLAIM_ACCEPTANCE_GLOBAL_APPLY=1——跳过 apply 全局回收阶段"
  ev_run 05-apply-skipped "$REPO_ROOT/devenv/devenv" --json reclaim-images || true
  : > "$EV_DIR/05-apply.out"
fi
rc=0
if (( APPLY_RAN )); then
  ev_run 05-apply "$REPO_ROOT/devenv/devenv" --json reclaim-images --apply || rc=$?
else
  rc=0
fi
if (( APPLY_RAN )); then
  # apply 的退出码必须落在约定集合 {0, 4}——exit 2/3/6（参数/引擎/锁）或
  # 未执行删除都要判失败（复核实测：apply rc 此前无任何断言，可完全没删也 PASS）
  APPLY_RC_EXPECTED=0
  [[ "$rc" == 0 || "$rc" == 4 ]] && APPLY_RC_EXPECTED=1
  if (( APPLY_RC_EXPECTED )); then
    pass "apply 退出码在约定集合 {0,4}（rc=${rc}）"
  else
    fail "apply 退出码" "rc=${rc}（期望 0 或 4——2/3/6 分别是参数/引擎/锁错误）"
  fi
  # apply 的终值事件必须如实反映模式与删除数
  FINAL_LINE="$(tail -1 "$EV_DIR/05-apply.out" 2>/dev/null)"
  FINAL_ACTION="$(printf '%s' "$FINAL_LINE" | jq -r '.action // empty' 2>/dev/null)"
  [[ "$FINAL_ACTION" == "apply" ]] \
    && pass "apply 终值 action=apply（未误报 dry-run）" \
    || fail "apply action" "action=${FINAL_ACTION}（期望 apply）"
else
  cover_missed "apply 退出码/终值协议断言（apply 未执行）"
  cover_missed "正向删除断言（apply 未执行）"
  cover_missed "apply 后镜像存活断言（apply 未执行）"
fi
# apply 允许 exit 0（全部删除成功）或 4（部分失败）；关键是分类语义
applied_verdict() { jq -r --arg id "sha256:$1" 'select(.event == "reclaim.image" and .id == $id) | .verdict' "$EV_DIR/05-apply.out" | head -1; }
applied_result() { jq -r --arg id "sha256:$1" 'select(.event == "reclaim.applied" and .id == $id) | .result' "$EV_DIR/05-apply.out" | head -1; }

# 正向：scratch 被删除（无 fixture / apply 未跑时记 NOT-COVERED）
if (( ! APPLY_RAN )); then
  ev_log "NOT-COVERED: 正向删除断言（apply 未执行）"
elif (( SCRATCH_SKIP_DELETE )); then
  ev_log "NOT-COVERED: 正向删除断言（无超龄 fixture；共享引擎不关闭宽限期）"
else
  SCRATCH_GONE="$(docker image inspect "sha256:$SCRATCH_IMG" --format '{{.Id}}' 2>/dev/null)"
  SCRATCH_APPLIED="$(applied_result "$SCRATCH_IMG")"
  if [[ -z "$SCRATCH_GONE" ]]; then
    # 镜像确已消失——但还须证明是「被回收」而非「inspect 引擎错误导致的假象」
    # （复核实测：末次 tag 摘除连带删除本体时曾被误报 kept）
    if [[ "$SCRATCH_APPLIED" == "deleted" || "$SCRATCH_APPLIED" == "gone" ]]; then
      cover_ok "正向删除（dead 归属超龄镜像确被回收）"
      pass "正向：dead 归属 scratch 镜像已被回收（applied=${SCRATCH_APPLIED}）"
    else
      fail "正向回收" "镜像已消失但未记为回收（applied=${SCRATCH_APPLIED}——期望 deleted/gone）"
    fi
  elif [[ "$SCRATCH_APPLIED" == "kept" ]]; then
    # kept 必须区分「良性 in-use 拒绝」与「其它故障」——统一记 NOT-COVERED 会把
    # 真缺陷（tag 集变化 / 复核引擎异常 / 非引用类 rmi 失败）当成保守保留。
    # 产品侧已把原因分级（引擎拒绝（镜像被引用） vs 非引用类失败（超时/引擎错误等））。
    SCRATCH_REASON="$(jq -r --arg id "sha256:$SCRATCH_IMG" 'select(.event == "reclaim.applied" and .id == $id) | .reason' "$EV_DIR/05-apply.out" 2>/dev/null | head -1)"
    if [[ "$SCRATCH_REASON" == *"引擎拒绝：镜像被引用"* ]]; then
      cover_missed "正向删除实机实证（引擎良性 in-use 拒绝删除该候选）"
      ev_log "NOT-COVERED: 引擎良性 in-use 拒绝（reason=${SCRATCH_REASON}）——保守保留，非缺陷"
    else
      fail "正向回收" "kept 但原因非良性 in-use（reason=${SCRATCH_REASON}）——按真缺陷处理"
    fi
  else
    fail "正向回收" "scratch 镜像仍存在（applied=${SCRATCH_APPLIED}）"
  fi
fi
# apply 后的镜像存活断言只在 apply 真跑时有效——未跑时它们会「空跑即真」
# （假通过路径，正是评审指出的 harness 缺陷）
if (( ! APPLY_RAN )); then
  ev_log "NOT-COVERED: apply 后镜像存活断言（apply 未执行——空跑不构成证据）"
  cover_missed "AC4/AC3 apply 后镜像存活断言（apply 未执行）"
  cover_missed "AC5 apply 前后容器/卷清单比对（apply 未执行）"
# AC4：共享镜像仍在
elif [[ -n "$(docker image inspect "$A_WS_ID" --format '{{.Id}}' 2>/dev/null)" ]]; then
  cover_ok "AC4 共享镜像在 apply 后未被回收"
  pass "AC4 Windows 反例实证：B 消失后共享镜像未被回收（A 仍需要）"
else
  fail "AC4 反例" "共享镜像 $A_WS_ID 被误删！"
fi
# AC3 镜像级：apply 后 undetermined-tag 镜像仍在（未被回收）
if (( ! APPLY_RAN )); then
  :
elif [[ -n "$UNDET_IMG" ]]; then
  if [[ -n "$(docker image inspect "sha256:$UNDET_IMG" --format '{{.Id}}' 2>/dev/null)" ]]; then
    cover_ok "AC3 undetermined-tag 镜像 apply 后仍在"
    pass "AC3：undetermined-tag 镜像 apply 后仍在（未被回收）"
  else
    fail "AC3 survived" "undetermined-tag 镜像被回收（应判待确认保留）"
  fi
fi
# AC5：容器/卷清单逐字节不变（不动容器/卷/数据）——仅在 apply 真跑时有意义
if (( APPLY_RAN )); then
docker ps -aq | sort > "$EV_DIR/05-containers-after.txt"
docker volume ls -q | sort > "$EV_DIR/05-volumes-after.txt"
if diff -q "$EV_DIR/04-containers-before.txt" "$EV_DIR/05-containers-after.txt" >/dev/null \
   && diff -q "$EV_DIR/04-volumes-before.txt" "$EV_DIR/05-volumes-after.txt" >/dev/null; then
  cover_ok "AC5 apply 前后容器/卷清单逐字节不变"
  pass "AC5：apply 前后容器与卷清单逐字节不变（与数据删除严格分离）"
else
  fail "AC5" "容器/卷变化：$(diff "$EV_DIR/04-containers-before.txt" "$EV_DIR/05-containers-after.txt" | head -2) $(diff "$EV_DIR/04-volumes-before.txt" "$EV_DIR/05-volumes-after.txt" | head -2)"
fi
fi
# 非 fixture 的 reclaimable 镜像也被删除是预期行为（它们确定无主）——记录但不判失败
if (( APPLY_RAN )); then
  n_deleted="$(jq -r 'select(.command == "reclaim-images") | .deleted' "$EV_DIR/05-apply.out" | tail -1)"
  n_failed="$(jq -r 'select(.command == "reclaim-images") | .deleteFailed' "$EV_DIR/05-apply.out" | tail -1)"
  ev_log "apply 汇总：deleted=${n_deleted:-?} deleteFailed=${n_failed:-?}（exit=${rc}）"
fi

# ---------------------------------------------------------------------------
# 6. 幂等复核：二次 dry-run 无 fixture 残留；B 镜像仍 keep
# ---------------------------------------------------------------------------
ev_log "== 6. 幂等复核"
ev_run 06-redry "$REPO_ROOT/devenv/devenv" --json reclaim-images || true
V_SHARED2="$(jq -r --arg id "$A_WS_ID" 'select(.event == "reclaim.image" and .id == $id) | .verdict' "$EV_DIR/06-redry.out" | head -1)"
[[ "$V_SHARED2" == keep ]] \
  && pass "二次 dry-run：共享镜像仍 keep（判定稳定）" \
  || fail "二次 dry-run" "verdict=$V_SHARED2"
if [[ -z "$SCRATCH_IMG" ]]; then
  ev_log "NOTE: 无 scratch fixture——幂等断言跳过"
elif jq -r 'select(.event == "reclaim.image") | .id' "$EV_DIR/06-redry.out" | grep -q "$SCRATCH_IMG"; then
  fail "幂等" "已删除 scratch 仍出现在候选"
else
  cover_ok "幂等复核（二次 dry-run 判定稳定）"
  pass "幂等：已回收镜像不再出现"
fi

# ---------------------------------------------------------------------------
# 汇总
# ---------------------------------------------------------------------------
{
  echo "# #75 保守回收无主镜像 验收汇总"
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "HEAD: $(git -C "$REPO_ROOT" rev-parse HEAD)"
  echo "A_WS_ID: $A_WS_ID"
  echo "B_SUFFIX(dead): $B_SUFFIX"
  echo "scratch: sha256:$SCRATCH_IMG (wt-$SCRATCH_TAG_SUFFIX)"
  echo "undet_img: sha256:$UNDET_IMG (wt-$UNDET_SUFFIX)"
  echo "apply_ran: $APPLY_RAN"
  echo "failures: $FAILURES"
  echo "covered: ${#COVERAGE_OK[@]} 项"
  for c in ${COVERAGE_OK[@]+"${COVERAGE_OK[@]}"}; do echo "  - $c"; done
  echo "uncovered: ${#COVERAGE_MISSED[@]} 项"
  for c in ${COVERAGE_MISSED[@]+"${COVERAGE_MISSED[@]}"}; do echo "  - $c"; done
} > "$EV_DIR/90-summary.txt"

# 未覆盖项必须显式进入结果文件——只写日志 NOTE 后仍报 PASS 会让人误以为
# 该维度已实证（复核实测：harness 多条路径可假通过）
if (( FAILURES == 0 )); then
  if (( ${#COVERAGE_MISSED[@]} == 0 )); then
    echo "RESULT=PASS" > "$EV_DIR/99-result.txt"
    echo "COVERAGE=full" >> "$EV_DIR/99-result.txt"
    ev_log "验收通过（0 失败，覆盖完整）"
  else
    echo "RESULT=PASS-PARTIAL" > "$EV_DIR/99-result.txt"
    echo "COVERAGE=partial" >> "$EV_DIR/99-result.txt"
    echo "UNCOVERED=${#COVERAGE_MISSED[@]}" >> "$EV_DIR/99-result.txt"
    for c in ${COVERAGE_MISSED[@]+"${COVERAGE_MISSED[@]}"}; do echo "UNCOVERED_ITEM=$c" >> "$EV_DIR/99-result.txt"; done
    ev_log "验收通过但覆盖不完整（未覆盖 ${#COVERAGE_MISSED[@]} 项，见 99-result.txt）"
  fi
  exit 0
else
  echo "RESULT=FAIL failures=$FAILURES" > "$EV_DIR/99-result.txt"
  ev_log "验收未通过：$FAILURES 项失败"
  exit 1
fi
