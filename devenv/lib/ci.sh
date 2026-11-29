# shellcheck shell=bash
# ============================================================================
# CI 同构质量门库（#71；被 devenv/devenv source，不直接执行）
#
# 职责（Spec-工程基座 §6 质量门与 CI）：
#   - .github/workflows 静态门禁：workflow 中直接调用 compose（docker compose /
#     docker-compose / podman compose / podman-compose——含 CI 托管 runner 预装
#     podman 的绕过路径）即拒绝。CI 的项目操作必须经 devenv 唯一入口
#     （AGENTS.md 硬不变量），本地与 CI 同一校验器（doctor 检查项
#     ci-workflows）。
#   - 诚实口径（Spec §6 同款声明）：这是 workflow 文件内的静态反例拦截，
#     不是阻止——人可在终端手动绕过 devenv，不声称已阻止。
#
# 实现口径：逐行分词扫描（空白 + 引号/常见 shell 分隔符分词；跳过空行、
# 整行注释、行内注释、name: 展示字段；词元精确匹配——全局选项不遮蔽
# docker/podman 与 compose 的先后关系）。不做 YAML 语义解析——静态门禁只需
# 捕获「写进 run 步骤的 compose 调用」反例，不声称语法级完备；fail-closed：
# 含 docker+compose 词元的其余行一律拦截。
# ============================================================================

CI_WF_ERRORS=()
CI_WF_SCANNED=0

ci_workflow_reset() { CI_WF_ERRORS=(); CI_WF_SCANNED=0; }

# ci_workflow_scan <repo_root>
#   → rc 0 无违规（CI_WF_SCANNED=扫描的 workflow 文件数）
#   → rc 1 有违规（CI_WF_ERRORS=「相对路径:行号: 违规行」数组）
#
# 词元扫描（#71 评审两轮整改）：按空白 + 引号/常见 shell 分隔符分词后词元精确
# 匹配——引号包裹（"docker compose"）、$(docker compose)、foo;docker compose、
# 带全局选项（docker -H … compose / podman --remote compose）与路径限定形
# （/usr/bin/docker compose）统一命中；行内注释（首个 # 词元起）与 name:
# 展示字段不扫（说明文字非调用）。fail-closed：其余含 docker+compose 词元的
# 行一律拦截（如 echo 文案——宁可误报阻断，不静默放行），不声称语法级完备。
# bash 3.2 + set -u 防卫：空行/纯分隔符行跳过（不产生空数组），数组展开一律
# 用仓库惯用 ${arr[@]+"${arr[@]}"} 形态（bash 4.4 前空数组展开是 unbound）。
ci_workflow_scan() {
  local root="$1"
  local wf_dir="$root/.github/workflows"
  ci_workflow_reset
  [[ -d "$wf_dir" ]] || return 0
  # 不用 mapfile（macOS 宿主 bash 3.2）；find -print0 + while-read -d '' 收集
  local f line trimmed lineno tok engine_seen
  local -a toks
  local ifs_scan=$' \t"'
  ifs_scan+="'()|;&<>"  # 单引号/括号/管道/分号/与/重定向一并作分词边界
  while IFS= read -r -d '' f; do
    CI_WF_SCANNED=$((CI_WF_SCANNED + 1))
    lineno=0
    while IFS= read -r line || [[ -n "$line" ]]; do
      lineno=$((lineno + 1))
      trimmed="${line#"${line%%[![:space:]]*}"}"
      # 空行 / 整行注释 / name: 展示字段（YAML 名称非命令）不扫
      if [[ -z "$trimmed" || "$trimmed" == \#* || "$trimmed" =~ ^(-[[:space:]]+)?name[[:space:]]*: ]]; then
        continue
      fi
      IFS="$ifs_scan" read -r -a toks <<< "$trimmed"
      engine_seen=0
      # 空数组防卫（macOS bash 3.2 + set -u；纯分隔符行会产生空 toks）
      for tok in ${toks[@]+"${toks[@]}"}; do
        case "$tok" in
          \#*) break ;;  # 行内注释：其后是说明文字，不是调用
          # 精确词元 + 路径限定形（*/docker 命中 /usr/bin/docker）
          docker|podman|*/docker|*/podman) engine_seen=1 ;;
          compose)
            if (( engine_seen )); then
              CI_WF_ERRORS+=("${f#"$root"/}:${lineno}: ${trimmed}")
              break
            fi ;;
          docker-compose|podman-compose|*/docker-compose|*/podman-compose)
            CI_WF_ERRORS+=("${f#"$root"/}:${lineno}: ${trimmed}")
            break ;;
        esac
      done
    done < "$f"
  done < <(find "$wf_dir" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print0)
  (( ${#CI_WF_ERRORS[@]} == 0 )) && return 0
  return 1
}

# 报错摘要（doctor fail 详情用）：总数 + 逐条「文件:行号: 违规行」
ci_workflow_error_summary() {
  local n=$(( ${#CI_WF_ERRORS[@]} )) msg="" e
  for e in ${CI_WF_ERRORS[@]+"${CI_WF_ERRORS[@]}"}; do
    msg="${msg}${msg:+；}${e}"
  done
  printf '%s 处直接 compose 调用（%s）' "$n" "$msg"
}

# ============================================================================
# CI diff 基线解析（#72；Spec-e2e §8 防降级 / §13 CI 集成）
#
# GHA 事件 → 真实基线 commit（quality-gate 的 verify --diff-base 消费；本地
# verify 默认不变——不跑 diff 级）：
#   pull_request      → GITHUB_BASE_REF（GHA 预置真实 base ref 名；显式 fetch
#                       origin 基线分支 → origin/<base> tip）
#   push              → 事件载荷 .before（真实前一提交；全零/空/不可解析 = 初始推送/
#                       force-push 边缘 → 显式报错，绝不静默跳过防降级）。
#                       **载荷是唯一自包含来源**：GHA 不预置 before 环境变量
#                       （GITHUB_EVENT_BEFORE 不存在于 runner），workflow 无需任何
#                       env 接线——payload 是 GHA 保证存在的输入。
#   workflow_dispatch → 事件载荷 .repository.default_branch（同 PR 路径 fetch+解析）
# 非 GHA 上下文 / 未知事件 / 缺失输入 → 显式错误（fail-closed）。
# 结果入全局 CI_DIFF_BASE_SHA（不用 stdout 子shell——die 在子shell 只杀子shell，
# 仓库惯用全局形态）；cmd_diff_base 负责打印。
# 前置：actions/checkout 须 fetch-depth: 0（diff 级判定的 merge-base 需要连通
# 历史；浅克隆下 merge-base 失败会显式报错——不静默跳过，但属配置缺陷而非真实
# 违规，workflow 直接修）。
# 退出码：0 成功 | 2 上下文/输入/基线不可解析 | 4 git fetch 失败。
# ============================================================================
CI_DIFF_BASE_SHA=""

ci_fetch_base_ref() { # <branch>：显式 fetch origin 基线分支（checkout fetch-depth 0 已有全历史，此步保新鲜）
  local base="$1" rc=0
  git -C "$REPO_ROOT" fetch origin "+refs/heads/${base}:refs/remotes/origin/${base}" >&2 || rc=$?
  if (( rc != 0 )); then
    die 4 "git fetch 基线分支失败：${base}（rc=${rc}；网络/权限/分支不存在？）——不静默跳过防降级"
  fi
}

ci_resolve_diff_base() {
  CI_DIFF_BASE_SHA=""
  local event="${GITHUB_EVENT_NAME:-}" base="" sha=""
  if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
    die 2 "diff-base 仅在 GHA CI 上下文可用（GITHUB_ACTIONS=true）；本地 verify 默认不跑 diff 级"
  fi
  case "$event" in
    pull_request)
      base="${GITHUB_BASE_REF:-}"
      [[ -n "$base" ]] || die 2 "pull_request 事件缺 GITHUB_BASE_REF（无法确定真实 base ref——不静默跳过防降级）"
      ci_fetch_base_ref "$base"
      sha="$(git -C "$REPO_ROOT" rev-parse --verify -q "origin/${base}^{commit}" 2>/dev/null)" || sha=""
      [[ -n "$sha" ]] || die 2 "base ref 不可解析：origin/${base}（fetch 后仍无此分支？）——不静默跳过防降级"
      ;;
    workflow_dispatch)
      # 手动触发无事件基线：取载荷 repository.default_branch（与 PR 同路径 fetch+解析）
      local payload="${GITHUB_EVENT_PATH:-}"
      [[ -n "$payload" && -f "$payload" ]] || die 2 "workflow_dispatch 缺事件载荷（GITHUB_EVENT_PATH 不存在）——无法确定默认分支基线，不静默跳过防降级"
      base="$(jq -r '.repository.default_branch // empty' "$payload" 2>/dev/null)" || base=""
      [[ -n "$base" ]] || die 2 "workflow_dispatch 事件载荷缺 repository.default_branch——无法确定基线分支，不静默跳过防降级"
      ci_fetch_base_ref "$base"
      sha="$(git -C "$REPO_ROOT" rev-parse --verify -q "origin/${base}^{commit}" 2>/dev/null)" || sha=""
      [[ -n "$sha" ]] || die 2 "默认分支基线不可解析：origin/${base}（fetch 后仍无此分支？）——不静默跳过防降级"
      ;;
    push)
      # 真实前一提交 = 事件载荷 .before（GHA 不预置 before 环境变量；载荷自包含，
      # workflow 无需 env 接线）
      local payload="${GITHUB_EVENT_PATH:-}"
      [[ -n "$payload" && -f "$payload" ]] || die 2 "push 事件缺事件载荷（GITHUB_EVENT_PATH 不存在）——无法确定真实前一提交，不静默跳过防降级"
      sha="$(jq -r '.before // empty' "$payload" 2>/dev/null)" || sha=""
      [[ -n "$sha" ]] || die 2 "push 事件载荷缺 .before（无法确定真实前一提交——不静默跳过防降级）"
      if [[ "$sha" =~ ^0+$ ]]; then
        die 2 "push 事件 before 全零（${sha}）：初始推送/新分支边缘无真实前一提交——显式失败，不静默跳过防降级"
      fi
      git -C "$REPO_ROOT" rev-parse --verify -q "${sha}^{commit}" >/dev/null 2>&1 \
        || die 2 "push 前一提交不可解析：${sha}（force-push 后旧 tip 不在检出历史？checkout 需 fetch-depth: 0）——显式失败，不静默跳过防降级"
      ;;
    *)
      die 2 "不支持的事件类型：${event:-（空）}（diff 基线解析覆盖 pull_request/push/workflow_dispatch；未知事件显式失败）"
      ;;
  esac
  CI_DIFF_BASE_SHA="$sha"
}

cmd_diff_base() { # devenv diff-base：GHA 事件 → 真实 diff 基线 commit SHA（stdout；--json 终值 base 字段）
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：diff-base）"
  ci_resolve_diff_base
  if (( JSON )); then
    final ok 0 base="$CI_DIFF_BASE_SHA" event="${GITHUB_EVENT_NAME:-}"
  else
    printf '%s\n' "$CI_DIFF_BASE_SHA"
  fi
}
