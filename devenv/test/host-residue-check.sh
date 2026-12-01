#!/usr/bin/env bash
# ============================================================================
# 宿主工具链残留检查（Spec-工程基座 强制验收清单 1「冷启动清单」配套；#77）
#
# 检查口径（SPEC 原文「诚实表述」的落地）：
#   检查为**项目特征路径比对**，不声称「从未向宿主安装过任何东西」的全称证明。
#   宿主因其他项目装有 node/pnpm 不影响本检查——查的是**本项目依赖特征**，
#   特征包集合取自 pnpm-workspace.yaml catalog（第三方版本唯一事实源）。
#
# 检查范围（SPEC 验收清单 1「宿主残留检查（范围明示）」；两平台路径取并集，
# 不存在的路径自然跳过，macOS 与 Linux 同一检查器——#78 复用）：
#   1. 源码工作区：递归扫描 node_modules/（.git 内部除外）——一律违规，
#      无 bind 架构下容器内安装绝不应落到宿主工作区。
#   2. pnpm metadata 缓存（~/.cache/pnpm 与 ~/Library/Caches/pnpm 下的
#      metadata{,-full}/<registry>/）<pkg>.jsonl 文件名（scoped 为 @scope/pkg.jsonl
#      目录路径形态）：命中 catalog 包名 = 宿主 pnpm 曾解析过该项目依赖。
#      注：pnpm store 本体是内容寻址（files/ 哈希），无法按包名归因，
#      本检查以 metadata 缓存为代理证据并在输出中注明此边界。
#   3. npm cache ~/.npm/_cacache/index-v5/ 条目 key：
#      make-fetch-happen 缓存键内含 registry.npmjs.org/<pkg> 或
#      registry.npmjs.org/@scope%2f<pkg>（大小写不敏感）——命中即违规；
#      包名带右边界（引号/斜杠/-/），@types/node-fetch 不误中 @types/node。
#   4. npx 运行缓存 ~/.npm/_npx/<hash>/node_modules/ 顶层包名。
#   5. 全局 node_modules（~/.local/lib、/usr/local/lib、/usr/lib、
#      /opt/homebrew/lib）顶层包名命中 catalog = 违规。
#
# 失败语义（fail-closed）：
#   - 任何区域**无法完整读取**（find/grep/遍历出错、目录不可读）→ exit 2 并
#     指出未核查区域——「未扫描」绝不转换成「无残留」。
#   - grep 命中判定不用 head 截断管道（pipefail 下 SIGPIPE 会把大量命中误判
#     为无命中）；grep 退出码 0=命中 / 1=无命中 / >1=读取失败。
#
# 兼容性：bash 3.2（macOS 宿主）可用——不用 mapfile，数组收集用
# while-read + ${arr[@]+"${arr[@]}"} 形态（仓库惯例，见 devenv/lib/ci.sh）。
#
# 用法：
#   host-residue-check.sh --workspace <路径> [--workspace <路径>...]
#
# 退出码：
#   0  无项目特征残留
#   1  发现残留（每行 [residue] <区域>: <细节> 输出到 stdout）
#   2  用法错误或区域无法完整读取（fail-closed）
#
# 反例验证（证明检查非永真）：在任一区域受控放入特征残留 → exit 1；
# 清理后 → exit 0。可重复回归见 devenv/test/host-residue-check.test.sh；
# 验收证据见 .artifacts/77-windows-coldstart/residue/。
# ============================================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORKSPACE_YAML="$REPO_ROOT/pnpm-workspace.yaml"

WORKSPACES=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --workspace)
      [[ $# -ge 2 ]] || { echo "usage: --workspace 缺值" >&2; exit 2; }
      WORKSPACES+=("$2"); shift 2 ;;
    -h|--help)
      awk 'NR==1{next} /^#/{print; next} {exit}' "$0"; exit 0 ;;
    *)
      echo "usage: host-residue-check.sh --workspace <路径> [--workspace <路径>...]" >&2
      exit 2 ;;
  esac
done
[[ ${#WORKSPACES[@]} -ge 1 ]] || {
  echo "usage: host-residue-check.sh --workspace <路径> [--workspace <路径>...]" >&2
  exit 2
}
[[ -f "$WORKSPACE_YAML" ]] || {
  echo "[residue] fatal: 找不到 catalog 事实源 ${WORKSPACE_YAML}（须从仓库内脚本位置运行）" >&2
  exit 2
}

# --- 从 catalog 提取特征包名（bash 3.2：while-read，不用 mapfile） ------------
# catalog 块 = 以 `catalog:` 起、下一个顶层键止；条目形态 `  name: "x.y.z"`
# （scoped 名可带引号）。allowBuilds 的 pkg@version 键不在 catalog 块内，不混入。
CATALOG_PKGS=()
while IFS= read -r pkg; do
  CATALOG_PKGS+=("$pkg")
done < <(
  awk '
    /^catalog:/ { in_catalog=1; next }
    in_catalog && /^[a-zA-Z]/ { in_catalog=0 }
    in_catalog && /^[[:space:]]+[^#[:space:]]+:/ {
      line=$0
      sub(/^[[:space:]]+/, "", line)
      sub(/:.*/, "", line)
      gsub(/"/, "", line)
      gsub(/'"'"'/, "", line)
      if (line != "" && line !~ /^#/) print line
    }
  ' "$WORKSPACE_YAML" | sort -u
)
[[ ${#CATALOG_PKGS[@]} -gt 0 ]] || {
  echo "[residue] fatal: catalog 解析为空——检查器失效，不得视为通过" >&2
  exit 2
}

FINDINGS=0
report() {  # report <区域> <细节>
  printf '[residue] %s: %s\n' "$1" "$2"
  FINDINGS=$((FINDINGS + 1))
}

fatal_unreadable() {  # fatal_unreadable <区域> <细节>：未核查不得视为无残留
  echo "[residue] fatal: 区域无法完整读取（$1）：$2——未核查不得视为无残留" >&2
  exit 2
}

# collect_find <区域> <find 参数...>：显式检查 find 退出状态，结果入 COLLECTED
# （-print0 + while-read -d ''，bash 3.2 安全；任何 find 错误 fail-closed exit 2）
COLLECTED=()
collect_find() {
  local area="$1"; shift
  local tmp rc detail
  tmp="$(mktemp)" || { echo "[residue] fatal: mktemp 失败" >&2; exit 2; }
  rc=0
  find "$@" -print0 > "$tmp" 2>"$tmp.err" || rc=$?
  if (( rc != 0 )); then
    detail="$(head -1 "$tmp.err" 2>/dev/null || true)"
    rm -f "$tmp" "$tmp.err"
    fatal_unreadable "$area" "find 退出码 $rc${detail:+：$detail}"
  fi
  rm -f "$tmp.err"
  COLLECTED=()
  while IFS= read -r -d '' p; do
    COLLECTED+=("$p")
  done < "$tmp"
  rm -f "$tmp"
}

# grep_hit <区域> <grep 参数...>：0=命中 1=无命中；>1=读取失败 fail-closed。
# 不用 head 截断管道（pipefail 下 SIGPIPE 会把大量命中误判为无命中）。
grep_hit() {
  local area="$1"; shift
  local rc=0
  grep "$@" 2>/dev/null || rc=$?
  case $rc in
    0) return 0 ;;
    1) return 1 ;;
    *) fatal_unreadable "$area" "grep 退出码 $rc" ;;
  esac
}

# require_readable <区域> <目录>：目录存在但不可读时 fail-closed（glob 遍历
# 对不可读目录不报错、静默跳过——必须显式拦截）
require_readable() {
  [[ -r "$2" && -x "$2" ]] || fatal_unreadable "$1" "$2 不可读"
}

# --- 1. 源码工作区 node_modules ---------------------------------------------
for ws in ${WORKSPACES[@]+"${WORKSPACES[@]}"}; do
  [[ -d "$ws" ]] || {
    echo "usage: 工作区路径不存在：$ws" >&2
    exit 2
  }
  collect_find "workspace($ws)" "$ws" -path '*/.git' -prune -o -type d -name node_modules
  for nm in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
    report "workspace" "$nm"
  done
done

# --- 2. pnpm metadata 缓存（Linux 与 macOS 默认路径并集） ----------------------
# 路径形态：<root>/v<N>/metadata{,-full}/https%3A+registry.npmjs.org/...
# scoped 包落为 @scope/pkg.jsonl（子目录形态），unscoped 为 pkg.jsonl。
for pnpm_cache_root in "$HOME/.cache/pnpm" "$HOME/Library/Caches/pnpm"; do
  [[ -d "$pnpm_cache_root" ]] || continue
  collect_find "pnpm-metadata-cache($pnpm_cache_root)" "$pnpm_cache_root" \
    -type f -name '*.jsonl' -path '*registry*'
  for meta_file in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
    rel="${meta_file#*/metadata/}"; rel="${rel#*/metadata-full/}"
    rel="${rel#*/}"  # 去掉 registry 编码目录段
    pkg="${rel%.jsonl}"
    for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
      if [[ "$pkg" == "$c" ]]; then
        report "pnpm-metadata-cache" "${meta_file}（包 ${c}）"
        break
      fi
    done
  done
done
# store 本体存在性只报告事实（内容寻址无法按包名归因，不参与判定）
for pnpm_store in "$HOME/.local/share/pnpm/store" "$HOME/Library/pnpm/store"; do
  if [[ -d "$pnpm_store" ]]; then
    printf '[info] pnpm store 存在于 %s（内容寻址，无法按包名归因；判定以 metadata 缓存为代理证据）\n' \
      "$pnpm_store"
  fi
done

# --- 3. npm cache ------------------------------------------------------------
# index-v5 条目为 JSON 行，key 形态：
#   make-fetch-happen:request-cache:https://registry.npmjs.org/<pkg>
#   make-fetch-happen:request-cache:https://registry.npmjs.org/@scope%2f<pkg>
# tarball 键含 /<pkg>/-/<file>.tgz。包名带右边界（引号 / 斜杠 / -/ 结尾），
# 避免子串误中（zod 误中 zod-extras、@types/node 误中 @types/node-fetch）。
npm_cache="$HOME/.npm/_cacache/index-v5"
if [[ -d "$npm_cache" ]]; then
  require_readable "npm-cache" "$npm_cache"
  for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
    if [[ "$c" == */* ]]; then
      enc="${c/\//%2f}"  # scoped：缓存键中斜杠编码为 %2f（大小写不敏感）
      pat="registry\\.npmjs\\.org/${enc}(\"|/|-/|$)"
    else
      pat="registry\\.npmjs\\.org/${c}(\"|/|-/|$)"
    fi
    if grep_hit "npm-cache" -rqEi "$pat" "$npm_cache"; then
      report "npm-cache" "cacache 条目含 $c"
    fi
  done
fi

# --- 4. npx 运行缓存（npm cache 的实质上延伸） --------------------------------
# ~/.npm/_npx/<hash>/node_modules/<pkg> —— npx 临时环境缓存，同样能证明宿主
# 曾联网安装过项目依赖。枚举全程走 collect_find：hash/node_modules/@scope 任一
# 嵌套层不可读，find 退出非零 → exit 2（glob 对不可读目录静默跳过，不得使用）。
npx_cache="$HOME/.npm/_npx"
if [[ -d "$npx_cache" ]]; then
  require_readable "npx-cache" "$npx_cache"
  collect_find "npx-cache" "$npx_cache" -mindepth 3 -maxdepth 3
  for entry in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
    base="$(basename "$entry")"
    if [[ "$base" == @* && -d "$entry" ]]; then
      collect_find "npx-cache($entry)" "$entry" -mindepth 1 -maxdepth 1
      for sub in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
        name="$base/$(basename "$sub")"
        for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
          [[ "$name" == "$c" ]] && report "npx-cache" "$sub"
        done
      done
    else
      for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
        [[ "$base" == "$c" ]] && report "npx-cache" "$entry"
      done
    fi
  done
fi

# --- 5. 全局 node_modules（含 Apple Silicon /opt/homebrew） -------------------
# HRC_GLOBAL_ROOTS（冒号分隔）仅供回归测试覆盖默认全局根——默认值为下述列表。
if [[ -n "${HRC_GLOBAL_ROOTS:-}" ]]; then
  IFS=':' read -r -a global_roots <<< "$HRC_GLOBAL_ROOTS"
else
  global_roots=("$HOME/.local/lib/node_modules" /usr/local/lib/node_modules \
                /usr/lib/node_modules /opt/homebrew/lib/node_modules)
fi
for groot in ${global_roots[@]+"${global_roots[@]}"}; do
  [[ -d "$groot" ]] || continue
  require_readable "global-node_modules" "$groot"
  collect_find "global-node_modules($groot)" "$groot" -mindepth 1 -maxdepth 1
  for entry in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
    base="$(basename "$entry")"
    if [[ "$base" == @* && -d "$entry" ]]; then
      collect_find "global-node_modules($entry)" "$entry" -mindepth 1 -maxdepth 1
      for sub in ${COLLECTED[@]+"${COLLECTED[@]}"}; do
        name="$base/$(basename "$sub")"
        for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
          [[ "$name" == "$c" ]] && report "global-node_modules" "$sub"
        done
      done
    else
      for c in ${CATALOG_PKGS[@]+"${CATALOG_PKGS[@]}"}; do
        [[ "$base" == "$c" ]] && report "global-node_modules" "$entry"
      done
    fi
  done
done

# --- 终值 --------------------------------------------------------------------
if [[ $FINDINGS -gt 0 ]]; then
  printf '[verdict] FAIL：发现 %d 处项目特征残留（检查口径：项目特征路径比对，非全称证明）\n' "$FINDINGS"
  exit 1
fi
printf '[verdict] PASS：工作区与包管理器存储无项目特征残留（catalog 特征包 %d 个）\n' "${#CATALOG_PKGS[@]}"
exit 0
