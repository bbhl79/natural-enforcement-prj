#!/usr/bin/env bash
# ============================================================================
# 宿主工具链残留检查（Spec-工程基座 强制验收清单 1「冷启动清单」配套；#77）
#
# 检查口径（SPEC 原文「诚实表述」的落地）：
#   检查为**项目特征路径比对**，不声称「从未向宿主安装过任何东西」的全称证明。
#   宿主因其他项目装有 node/pnpm 不影响本检查——查的是**本项目依赖特征**，
#   特征包集合取自 pnpm-workspace.yaml catalog（第三方版本唯一事实源）。
#
# 检查范围（SPEC 验收清单 1「宿主残留检查（范围明示）」）：
#   1. 源码工作区：递归扫描 node_modules/（.git 内部除外）——一律违规，
#      无 bind 架构下容器内安装绝不应落到宿主工作区。
#   2. pnpm metadata 缓存 ~/.cache/pnpm/*/metadata*/<registry>/ 下的
#      <pkg>.jsonl 文件名（scoped 包为 @scope/pkg.jsonl 目录路径形态）：
#      命中 catalog 包名 = 宿主 pnpm 曾解析过该项目依赖。
#      注：pnpm store 本体是内容寻址（files/ 哈希），无法按包名归因，
#      本检查以 metadata 缓存为代理证据并在输出中注明此边界。
#   3. npm cache ~/.npm/_cacache/index-v5/ 条目 key：
#      make-fetch-happen 缓存键内含 registry.npmjs.org/<pkg> 或
#      registry.npmjs.org/@scope%2f<pkg>（大小写不敏感）——命中即违规。
#   4. 全局 node_modules（~/.local/lib、/usr/local/lib、/usr/lib）顶层包名
#      命中 catalog = 违规。
#
# 用法：
#   host-residue-check.sh --workspace <路径> [--workspace <路径>...]
#
# 退出码：
#   0  无项目特征残留
#   1  发现残留（每行 [residue] <区域>: <细节> 输出到 stdout）
#   2  用法错误
#
# 反例验证（证明检查非永真）：在任一区域受控放入特征残留 → exit 1；
# 清理后 → exit 0。验收证据见 .artifacts/77-windows-coldstart/residue/。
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
      sed -n '2,40p' "$0"; exit 0 ;;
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
  echo "[residue] fatal: 找不到 catalog 事实源 $WORKSPACE_YAML（须从仓库内脚本位置运行）" >&2
  exit 2
}

# --- 从 catalog 提取特征包名 -------------------------------------------------
# catalog 块 = 以 `catalog:` 起、下一个顶层键止；条目形态 `  name: "x.y.z"`
# （scoped 名可带引号）。allowBuilds 的 pkg@version 键不在 catalog 块内，不混入。
mapfile -t CATALOG_PKGS < <(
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

# --- 1. 源码工作区 node_modules ---------------------------------------------
for ws in "${WORKSPACES[@]}"; do
  [[ -d "$ws" ]] || {
    echo "usage: 工作区路径不存在：$ws" >&2
    exit 2
  }
  while IFS= read -r nm; do
    report "workspace" "$nm"
  done < <(find "$ws" -path '*/.git' -prune -o -type d -name node_modules -print 2>/dev/null)
done

# --- 2. pnpm metadata 缓存 ---------------------------------------------------
# 路径形态：~/.cache/pnpm/v<N>/metadata{,-full}/https%3A+registry.npmjs.org/...
# scoped 包落为 @scope/pkg.jsonl（子目录形态），unscoped 为 pkg.jsonl。
pnpm_cache_root="$HOME/.cache/pnpm"
if [[ -d "$pnpm_cache_root" ]]; then
  while IFS= read -r meta_file; do
    rel="${meta_file#*/metadata/}"; rel="${rel#*/metadata-full/}"
    rel="${rel#*/}"  # 去掉 registry 编码目录段
    pkg="${rel%.jsonl}"
    for c in "${CATALOG_PKGS[@]}"; do
      if [[ "$pkg" == "$c" ]]; then
        report "pnpm-metadata-cache" "$meta_file（包 $c）"
        break
      fi
    done
  done < <(find "$pnpm_cache_root" -type f -name '*.jsonl' -path '*registry*' 2>/dev/null)
fi
# store 本体存在性只报告事实（内容寻址无法按包名归因，不参与判定）
if [[ -d "$HOME/.local/share/pnpm/store" ]]; then
  printf '[info] pnpm store 存在于 %s（内容寻址，无法按包名归因；判定以 metadata 缓存为代理证据）\n' \
    "$HOME/.local/share/pnpm/store"
fi

# --- 3. npm cache ------------------------------------------------------------
# index-v5 条目为 JSON 行，key 形态：
#   make-fetch-happen:request-cache:https://registry.npmjs.org/<pkg>
#   make-fetch-happen:request-cache:https://registry.npmjs.org/@scope%2f<pkg>
# tarball 键含 /<pkg>/-/<file>.tgz。统一按包名边界匹配，避免子串误中
# （如 zod 误中 zod-extras）。
npm_cache="$HOME/.npm/_cacache/index-v5"
if [[ -d "$npm_cache" ]]; then
  for c in "${CATALOG_PKGS[@]}"; do
    if [[ "$c" == */* ]]; then
      # scoped：缓存键中斜杠编码为 %2f（大小写不敏感）
      enc="${c/\//%2f}"
      if grep -rilF "registry.npmjs.org/${enc}" "$npm_cache" 2>/dev/null | head -1 | grep -q .; then
        report "npm-cache" "cacache 条目含 $c"
      fi
    else
      if grep -rlE "registry\.npmjs\.org/${c}([\"/-]|$)" "$npm_cache" 2>/dev/null \
          | head -1 | grep -q .; then
        # 排除 /-/ 之外的子串误中：name 后只允许引号结尾、斜杠或连字符+斜杠边界
        if grep -rlE "registry\.npmjs\.org/${c}(\"|/|-/)" "$npm_cache" 2>/dev/null \
            | head -1 | grep -q .; then
          report "npm-cache" "cacache 条目含 $c"
        fi
      fi
    fi
  done
fi

# --- 3b. npx 运行缓存（npm cache 的实质上延伸） -------------------------------
# ~/.npm/_npx/<hash>/node_modules/<pkg> —— npx 临时环境缓存，同样能证明宿主
# 曾联网安装过项目依赖。
npx_cache="$HOME/.npm/_npx"
if [[ -d "$npx_cache" ]]; then
  for entry in "$npx_cache"/*/node_modules/*; do
    [[ -e "$entry" ]] || continue
    base="$(basename "$entry")"
    if [[ "$base" == @* && -d "$entry" ]]; then
      for sub in "$entry"/*; do
        [[ -e "$sub" ]] || continue
        name="$base/$(basename "$sub")"
        for c in "${CATALOG_PKGS[@]}"; do
          [[ "$name" == "$c" ]] && report "npx-cache" "$entry/$(basename "$sub")"
        done
      done
    else
      for c in "${CATALOG_PKGS[@]}"; do
        [[ "$base" == "$c" ]] && report "npx-cache" "$entry"
      done
    fi
  done
fi

# --- 4. 全局 node_modules ----------------------------------------------------
for groot in "$HOME/.local/lib/node_modules" /usr/local/lib/node_modules /usr/lib/node_modules; do
  [[ -d "$groot" ]] || continue
  for entry in "$groot"/*; do
    [[ -e "$entry" ]] || continue
    base="$(basename "$entry")"
    if [[ "$base" == @* && -d "$entry" ]]; then
      for sub in "$entry"/*; do
        [[ -e "$sub" ]] || continue
        name="$base/$(basename "$sub")"
        for c in "${CATALOG_PKGS[@]}"; do
          [[ "$name" == "$c" ]] && report "global-node_modules" "$groot/$name"
        done
      done
    else
      for c in "${CATALOG_PKGS[@]}"; do
        [[ "$base" == "$c" ]] && report "global-node_modules" "$groot/$base"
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
