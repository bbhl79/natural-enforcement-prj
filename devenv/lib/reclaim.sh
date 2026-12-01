# shellcheck shell=bash
# ============================================================================
# devenv 保守回收无主镜像库（被 devenv/devenv source，不直接执行；#75）
#
# Spec-工程基座 §10 + ADR 2026-11-29-01-30：
#   - 仅项目标签镜像进入范围：natural-enforcement/* 任意 tag + 无 tag 但带
#     devenv.* 产物 label 的悬空镜像；上游镜像/lockgen 靶/构建中间层排除。
#   - 默认 dry-run 只列不删，--apply 才执行；不提供默认 prune。
#   - 回收前核对所有 worktree 登记 + 容器引用（含已停止）；共享镜像任何引用
#     存在都保留。
#   - worktree 目录与登记不一致且无法确定 → 待确认，不自动清登记、不删除。
#   - 与 down --volumes 严格分离：本命令只操作镜像，不动容器/卷/网络。
#
# 机器级 worktree 登记册：$XDG_STATE_HOME/natural-enforcement/worktree-registry/
# （默认 ~/.local/state/…；DEVENV_REGISTRY_ROOT 测试覆盖）。engine 命令执行前
# upsert 本 worktree 条目（DEVENV_WORKTREE_ID 注入时跳过——离线测试身份是
# 合成的，不得污染真实登记册）。登记永不自动注销（评审裁决）：worktree
# 被删除后 gitDir 消失，条目自然判定 dead——保留 dead 条目正是回收其镜像
# 的依据；注销会使 suffix 落入「未登记=待确认」，镜像成为永久垃圾。
#
# 性能：扫描到的镜像可达千级（悬空产物累积），分类/报告用单个 awk 进程完成
# （bash 每镜像多 fork 在 WSL2 下分钟级）；ISO 时间用纯 awk days-from-civil
# 换算（macOS BSD awk 无 mktime，awk 正则不依赖 {n} 区间量词——BSD awk 不支持）。
# ============================================================================

RECLAIM_PROJECT_PREFIX="natural-enforcement/"
# 共享时间解析（ISO→epoch，跨平台单一实现；见 lib/timeutil.sh）
if [[ -f "$(dirname "${BASH_SOURCE[0]}")/timeutil.sh" ]]; then
  # shellcheck source=/dev/null
  source "$(dirname "${BASH_SOURCE[0]}")/timeutil.sh"
fi

# worktree suffix 派生（gitDir 路径 sha256 前 8 hex；与 stack.sh 身份口径一致——
# printf '%s' 不带换行）。库内单一事实源，调用处不复制管道。
reclaim_suffix_of() { printf '%s' "$1" | sha256sum | awk '{print $1}' | cut -c1-8; }

# --- worktree 登记 ------------------------------------------------------------

reclaim_registry_root() {
  if [[ -n "${DEVENV_REGISTRY_ROOT:-}" ]]; then
    printf '%s' "$DEVENV_REGISTRY_ROOT"
  else
    printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}/natural-enforcement/worktree-registry"
  fi
}

# 登记本 worktree（best-effort，失败仅 warn 不阻断工程命令）。
# DEVENV_WORKTREE_ID 注入（离线测试合成身份）时跳过——不污染真实登记册。
worktree_register() {
  [[ -z "${DEVENV_WORKTREE_ID:-}" ]] || return 0
  local root tmp
  root="$(reclaim_registry_root)"
  mkdir -p "$root" 2>/dev/null || { warn "worktree 登记目录不可写：${root}（回收核对将按未登记=待确认处理，不影响本命令）"; return 0; }
  tmp="$root/.wt-$WT_SUFFIX.$$.tmp"
  jq -n \
    --arg suffix "$WT_SUFFIX" --arg gitDir "$WT_IDENTITY" --arg root "$REPO_ROOT" \
    --arg project "$PROJECT_NAME" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{schemaVersion:1,suffix:$suffix,gitDir:$gitDir,worktreeRoot:$root,projectName:$project,registeredAt:$at}' \
    > "$tmp" 2>/dev/null && mv "$tmp" "$root/$WT_SUFFIX.json" 2>/dev/null || {
      rm -f "$tmp" 2>/dev/null
      warn "worktree 登记写入失败：$root/$WT_SUFFIX.json（不影响本命令）"
    }
  return 0
}

# --- 扫描：候选镜像 / 容器引用 -------------------------------------------------

# 候选镜像 ID 收集（stdout，每行一个全长度 sha256:… ID，去重）：
#  1) natural-enforcement/* 任意 tag（reference glob 过滤器，实测 podman 支持）
#  2) 带 devenv.* 产物 label 的镜像（label 过滤器——含 tag 被覆盖后的悬空历史构建）
# 排除：上游镜像（非 ne 前缀）、ne-lockgen:tmp（无前缀且自建自清）、构建中间层
# （无产物 label）。
reclaim_scan_image_ids() {
  # 枚举失败必须 fail closed：失败被掩盖成「空候选」会让命令报告成功且零删除，
  # 而真实情况是「无法确定」——语义完全不同（复核实测：四次 ls 的失败被
  # 末尾 sort 吞掉）。任一次 ls 失败即 return 1。
  local out rc=0 filter
  out="$(mktemp /tmp/ne-reclaim-ids.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-ids.%s' "$$")"
  : > "$out"
  for filter in \
    "reference=${RECLAIM_PROJECT_PREFIX}*" \
    'label=devenv.snapshot.hash' \
    'label=devenv.tools.input-hash' \
    'label=devenv.playwright.image'; do
    rc=0
    reclaim_docker_timeout 60 docker image ls -a --no-trunc --filter "$filter" --format '{{.ID}}' 2>/dev/null >> "$out" || rc=$?
    if (( rc != 0 )); then
      rm -f "$out"
      return 1
    fi
  done
  awk 'NF && /^sha256:[0-9a-f]+$/' "$out" | sort -u
  local prc=$?
  rm -f "$out"
  return "$prc"
}

# 全部容器（含已停止）引用的 image ID 集合（stdout 去重）。
# 实测 podman：容器 .Image 是创建时固化的不可变 image ID（非可变 tag）。
# 逐容器 inspect——批量 inspect 对扫描窗口内消失的容器整体失败（竞态实测）；
# 单个失败跳过（该容器正被删除，其引用随之消失，不阻断扫描——宁多留由后续
# 删除前 ancestor 复核与引擎 in-use 原子拒绝兜底）。
# 引擎韧性：podman API 服务在多 worktree 高负载下有线程泄漏死锁前科（本机实测，
# 表现为一族调用超时/失败而非全部）——docker ps 带 timeout 防挂起，失败重试 3 次
# （间隔递增），仍失败才 return 1（fail closed，不回收）。
reclaim_docker_timeout() { # reclaim_docker_timeout <秒> <cmd...>：timeout 包装（macOS gtimeout）
  local t="$1"; shift
  local tb
  tb="$(command -v timeout || command -v gtimeout || true)"
  if [[ -n "$tb" ]]; then "$tb" "$t" "$@"; else "$@"; fi
}

reclaim_scan_container_images() {
  local cids="" c attempt ok=0
  for attempt in 1 2 3; do
    if cids="$(reclaim_docker_timeout 30 docker ps -aq 2>/dev/null)"; then ok=1; break; fi
    sleep "$attempt"
  done
  # 三次均失败 → fail closed；空输出但命令成功是合法空集（确实无容器）
  (( ok )) || return 1
  [[ -n "$cids" ]] || return 0
  # 逐容器 inspect（评审修复）：失败二分——确证容器已消失（no such container，
  # 扫描窗口内被并发删除，其引用随之消失）才跳过；超时/引擎异常一律 return 1
  # （fail closed：漏掉容器引用会把仍被引用的镜像误判无主——apply 的 ancestor
  # 复核与引擎 in-use 是兜底，不替代扫描正确性；且 dry-run 分类也依赖此扫描）。
  # 结构注意：不能 while … done <<< … | awk——管道使 while 进子 shell，
  # return 1 只杀死子 shell，函数整体仍按 awk 的 0 返回（评审实测坑）。
  # 先收集到变量（无管道），循环外再一次性过滤去重。
  local rc=0 errf out=""
  errf="$(mktemp /tmp/ne-reclaim-cinspect-err.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-cinspect-err.%s' "$$")"
  while IFS= read -r c; do
    [[ -n "$c" ]] || continue
    rc=0
    line="$(reclaim_docker_timeout 30 docker inspect "$c" --format '{{.Image}}' 2>"$errf")" || rc=$?
    if (( rc != 0 )); then
      if grep -qiE 'no such container|no such object' "$errf" 2>/dev/null; then
        continue  # 扫描窗口内容器被并发删除——引用随之消失，跳过
      fi
      rm -f "$errf"
      return 1  # 引擎异常/超时——fail closed
    fi
    [[ -n "$line" ]] && out+="${out:+$'\n'}$line"
  done <<< "$cids"
  rm -f "$errf"
  [[ -n "$out" ]] || return 0
  printf '%s\n' "$out" | sed 's|^sha256:||' | awk 'NF {print "sha256:"$1}' | sort -u
}

# --- 扫描：worktree 登记核对 + 存活判定 ----------------------------------------
# 输出 worktrees.tsv：suffix<TAB>status(live|dead|undetermined)<TAB>root<TAB>gitDir<TAB>origin
# origin = registry | git-list（本克隆未登记的存活 worktree，视为 live——登记册
# 不是唯一事实源）

reclaim_scan_worktrees() { # $1=输出文件
  local out="$1" root entry suffix gd rt status
  root="$(reclaim_registry_root)"
  : > "$out"
  shopt -s nullglob
  local -a entries=("$root"/*.json)
  shopt -u nullglob
  for entry in ${entries[@]+"${entries[@]}"}; do
    # 登记条目损坏 → fail closed（静默跳过会让该条目的存活 root 失去 pin，
    # 仍存活的镜像被判「无引用」→ 误删。这是无法确定，不是「没有引用」）
    if ! jq -e . "$entry" >/dev/null 2>&1; then
      printf '登记册条目无法解析（JSON 损坏）——fail closed，不回收：%s\n' "$entry" >&2
      return 1
    fi
    suffix="$(jq -r '.suffix // empty' "$entry" 2>/dev/null)"
    gd="$(jq -r '.gitDir // empty' "$entry" 2>/dev/null)"
    rt="$(jq -r '.worktreeRoot // empty' "$entry" 2>/dev/null)"
    if [[ ! "$suffix" =~ ^[0-9a-f]{8}$ || -z "$gd" ]]; then
      printf '登记册条目字段不完整（suffix/gitDir 缺失或非法）——fail closed，不回收：%s\n' "$entry" >&2
      return 1
    fi
    # 存活判定（ADR）：gitDir 消失 = git 层面确定死亡；gitDir 在而 root 缺失 =
    # 登记与目录不一致且无法确定 → 待确认
    if [[ ! -e "$gd" ]]; then
      # gitDir 消失但 root 目录尚存 → 可能是 git 元数据损坏/半删除——无法确定，
      # 不能判「确定死亡」（其 root 内的状态绑定仍可能钉住镜像）
      if [[ -n "$rt" && -d "$rt" ]]; then
        status="undetermined"
      else
        status="dead"
      fi
    elif [[ -n "$rt" && ! -d "$rt" ]]; then
      status="undetermined"
    else
      status="live"
    fi
    printf '%s\t%s\t%s\t%s\t%s\n' "$suffix" "$status" "$rt" "$gd" "registry" >> "$out"
  done
  # 补充：本克隆 git worktree list 中未登记的存活 worktree（按 live 钉住）。
  # 非 git 上下文（离线沙箱）git worktree list 失败即空——不报错。
  local line wt wgd wsuffix
  while IFS= read -r line; do
    case "$line" in
      "worktree "*)
        wt="${line#worktree }"
        [[ -d "$wt" ]] || continue
        wgd="$(git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null)" || continue
        [[ -n "$wgd" && -e "$wgd" ]] || continue
        wsuffix="$(reclaim_suffix_of "$wgd")"
        # 已在登记册条目中（任意状态）则跳过——登记册的原值优先
        if ! awk -v s="$wsuffix" '$1 == s {found=1} END {exit !found}' "$out"; then
          printf '%s\t%s\t%s\t%s\t%s\n' "$wsuffix" "live" "$wt" "$wgd" "git-list" >> "$out"
        fi
        ;;
    esac
  done < <(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null || true)
  return 0
}

# live worktree 状态文件引用的 image ID（stdout：imageId<TAB>来源描述）。
# 覆盖：workspace-image.env（IMAGE_ID/TOOLS_IMAGE_ID）、e2e-image.env
# （E2E_IMAGE_ID）、e2e-runs/*.json 中 status=running/aborted 的 run 绑定。
# 只读解析（awk/jq），绝不 source 状态文件——损坏/手改的状态文件不构成执行面。
reclaim_scan_state_pins() { # $1=worktrees.tsv（stdout pins）
  local line suffix status rt gd origin st f eid rid rstatus ws_ids ws_valid
  while IFS=$'\t' read -r suffix status rt gd origin; do
    # live 与 undetermined（gitDir 消失但 root 尚存）都要读状态绑定：
    # undetermined 意味着「无法确定」——其 root 内的状态文件仍可能钉住镜像。
    # 只扫 live 会让「A dead tag + B(undetermined) 的状态绑定」组合丢失 pin →
    # 共享镜像被判无主（正是 AC4 要防的路径；评审复现 matching_pin=0）。
    case "$status" in
      live|undetermined) ;;
      *) continue ;;
    esac
    [[ -n "$rt" ]] || continue
    st="$rt/.devenv-state"
    [[ -d "$st" ]] || continue
    f="$st/workspace-image.env"
    if [[ -f "$f" ]]; then
      # 状态文件存在却读不出内容（权限/损坏）→ 无法核实 → fail closed
      # （静默跳过 = 丢失该 worktree 的镜像 pin = 共享镜像被误判无主，
      #  正是 AC4 要防的路径）
      if [[ ! -r "$f" ]]; then
        printf 'live worktree 状态文件不可读——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      ws_ids="$(awk -F= '/^(IMAGE_ID|TOOLS_IMAGE_ID)=/{print $2}' "$f" 2>/dev/null)" || {
        printf 'live worktree 状态文件解析失败——fail closed，不回收：%s\n' "$f" >&2
        return 1
      }
      if [[ -z "$ws_ids" ]] && [[ -s "$f" ]]; then
        printf 'live worktree 状态文件无可识别镜像 ID——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      ws_valid=0
      for eid in $ws_ids; do
        [[ -z "$eid" ]] && continue          # 空值＝该镜像未构建（非非法 ID；但若文件
                                            # 无任何可用绑定 → 下方 ws_valid 检查
                                            # 仍 fail closed——无法核实即不回收）
        if [[ ! "$eid" =~ ^sha256:[0-9a-f]{64}$ ]]; then
          printf '状态文件含非法镜像 ID——fail closed，不回收：%s\n' "$f" >&2
          return 1
        fi
        ws_valid=1
        printf '%s\t%s\n' "$eid" "state:${suffix}:workspace-image.env"
      done
      if (( ws_valid == 0 )) && [[ -s "$f" ]]; then
        printf 'live/待确认 worktree 状态文件无可用镜像绑定——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
    fi
    f="$st/e2e-image.env"
    if [[ -f "$f" ]]; then
      if [[ ! -r "$f" ]]; then
        printf 'live worktree 状态文件不可读——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      eid="$(awk -F= '/^E2E_IMAGE_ID=/{print $2}' "$f" 2>/dev/null | tail -1)" || {
        printf 'live worktree 状态文件解析失败——fail closed，不回收：%s\n' "$f" >&2
        return 1
      }
      if [[ -n "$eid" && ! "$eid" =~ ^sha256:[0-9a-f]{64}$ ]]; then
        printf '状态文件含非法镜像 ID——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      if [[ -z "$eid" ]] && [[ -s "$f" ]]; then
        printf 'live/待确认 worktree 状态文件无可用镜像绑定——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      [[ -n "$eid" ]] && printf '%s\t%s\n' "$eid" "state:${suffix}:e2e-image.env"
    fi
    shopt -s nullglob
    local -a runs=("$st/e2e-runs"/*.json)
    shopt -u nullglob
    for f in ${runs[@]+"${runs[@]}"}; do
      rq=0
      rstatus="$(jq -r '.status // empty' "$f" 2>/dev/null)" || rq=$?
      if (( rq != 0 )); then
        printf 'e2e run 记录解析失败——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      [[ "$rstatus" == "running" || "$rstatus" == "aborted" ]] || continue
      rid="$(jq -r '.runId // "?"' "$f" 2>/dev/null)" || rid="?"
      # 镜像列表提取必须显式捕获 rc：`for eid in $(jq ...)` 会吞掉 jq 的非零状态
      # ——合法 JSON 但 images schema 错误（如 images 是字符串）时静默丢 run pin
      # （评审复现 rc=0、pins=0）。schema 异常 → fail closed；images 为对象但
      # 键为空 → 该 run 无镜像绑定（可证实的空绑定，不视为异常）。
      rq=0
      run_ids="$(jq -r 'if (.images // null) == null then empty
                      elif (.images | type) == "object" then (.images.workspace // empty), (.images.executor // empty)
                      else error("images 字段不是对象") end' "$f" 2>/dev/null)" || rq=$?
      if (( rq != 0 )); then
        printf 'e2e run 记录的 images 字段无法解析——fail closed，不回收：%s\n' "$f" >&2
        return 1
      fi
      for eid in $run_ids; do
        [[ -z "$eid" ]] && continue
        if [[ ! "$eid" =~ ^sha256:[0-9a-f]{64}$ ]]; then
          printf 'e2e run 记录含非法镜像 ID——fail closed，不回收：%s\n' "$f" >&2
          return 1
        fi
        printf '%s\t%s\n' "$eid" "run:${rid}(${rstatus}):${suffix}"
      done
    done
  done < "$1"
  return 0
}

# --- 分类 + 报告（单 awk 进程）---------------------------------------------------
# reclaim_classify <images.tsv> <pins.txt> <worktrees.tsv> <containers.txt> \
#                  <minage-sec> <minage-min> <now-epoch> <outdir>
# images.tsv：id<TAB>createdISO<TAB>size<TAB>tags（空格分隔，已去 docker.io/ 前缀）
# 注意 awk 按 ARGV 顺序逐文件读取——lookup 表（pins/worktrees/containers）必须先于
# 镜像输入读完，否则分类时表尚为空（实测坑）；故实参顺序 lookup 在前、镜像在最后。
# 产出（outdir 下）：
#   verdicts.tsv  id<TAB>verdict(reclaim|keep|confirm|young)<TAB>主原因
#   events.jsonl  每镜像一条 reclaim.image 事件（--json 直接 cat）
#   human.txt     人读报告行（非 --json 直接 cat 到 stderr）
#   counts.env    n_reclaim/n_keep/n_confirm/n_young/total_reclaim_size
# 分类器主程序（awk）：与共享时间实现 lib/civil-date.awk 拼接后执行——函数
# days_from_civil / iso_epoch 来自共享文件，避免两份实现漂移（评审 Standards 4）
RECLAIM_CLASSIFY_AWK=$(cat <<'AWKPROGRAM_EOF'
    function is_suffix(s) { return length(s) == 8 && s ~ /^[0-9a-f]+$/ }
    function tagclass(tag,   rest, suffix, st) {
      if (tag ~ /^natural-enforcement\/(tools|workspace|e2e):/) {
        rest = tag; sub(/^natural-enforcement\/(tools|workspace|e2e):/, "", rest)
        if (rest ~ /^wt-/ && is_suffix(substr(rest, 4))) {
          suffix = substr(rest, 4)
          st = (suffix in wtstatus) ? wtstatus[suffix] : "none"
          if (st == "live") return "live-wt"
          if (st == "dead") return "dead-wt"
          return "confirm-wt"   # undetermined 或未登记 = 无法确定
        }
        if (rest ~ /^imm-[0-9a-f]/) return "imm"
        if (rest == "local") return "local"
        return "other-project"  # 人工存档等未知形态 → 待确认
      }
      return "foreign"          # 非三兄弟 tag（含非项目前缀，人工存档）→ 待确认
    }
    # 注意：双引号匹配用字符串正则（gsub 的第一个参数）而非正则字面量——bash 3.2
    # （macOS 自带）在 $(…) 内嵌 heredoc 时会把正则字面量里的裸双引号计入引号配对，
    # 导致整个脚本解析失败（unexpected EOF）。
    function jesc(s) { gsub(/\\/, "\\\\", s); gsub("\"", "\\\"", s); return s }
    function emit(id, verdict, reason, tags, size,   cntkey) {
      printf "%s\t%s\t%s\n", id, verdict, reason >> (outdir "/verdicts.tsv")
      printf "{\"event\":\"reclaim.image\",\"id\":\"%s\",\"verdict\":\"%s\",\"reason\":\"%s\",\"tags\":\"%s\",\"sizeBytes\":\"%s\"}\n", \
        id, verdict, jesc(reason), jesc(tags), size >> (outdir "/events.jsonl")
      printf "  [%s] %s %s（%s）\n", verdict, substr(id, 8, 12), reason, (tags == "" ? "untagged" : tags) >> (outdir "/human.txt")
      if (verdict == "reclaim") { n_reclaim++; total_reclaim_size += size }
      else if (verdict == "keep") n_keep++
      else if (verdict == "confirm") n_confirm++
      else if (verdict == "young") n_young++
    }
    BEGIN { FS = "\t" }
    FILENAME == ARGV[1] && NF { pins[$1] = $2; next }
    FILENAME == ARGV[2] && NF { wtstatus[$1] = $2; next }
    FILENAME == ARGV[3] && NF { containers[$1] = 1; next }
    FILENAME == ARGV[4] && NF {
      id = $1; created = $2; size = $3 + 0; tagstr = $4
      pin = ""
      if (id in containers) pin = "container"
      else if (id in pins) pin = pins[id]
      live = ""; confirm = ""; foreign = ""; imm = ""; wt_any = 0
      n = split(tagstr, T, " ")
      for (i = 1; i <= n; i++) {
        c = tagclass(T[i])
        if (c == "live-wt" && live == "") live = T[i]
        else if ((c == "confirm-wt" || c == "other-project") && confirm == "") confirm = c ":" T[i]
        else if (c == "foreign" && foreign == "") foreign = T[i]
        else if (c == "imm" && imm == "") imm = T[i]
        # wt- 系列（live/dead/confirm）都带归属标记——有它才谈得上「谁拥有」
        if (c == "live-wt" || c == "dead-wt" || c == "confirm-wt") wt_any = 1
      }
      # 仅存内容寻址别名（imm-<ID>）而无任何 wt- 归属标记 → 无法确定归属
      # → 待确认（宁多留勿误删；内容寻址别名只表达内容等价，不表达归属）
      if (imm != "" && wt_any == 0) confirm = "imm-only:" imm
      ce = iso_epoch(created)
      age = (ce == "" ? "" : now - ce)
      if (pin != "") emit(id, "keep", "引用钉住:" pin, tagstr, size)
      else if (live != "") emit(id, "keep", "live tag:" live, tagstr, size)
      else if (foreign != "") emit(id, "confirm", "非项目 tag（人工存档？）:" foreign, tagstr, size)
      else if (confirm != "") emit(id, "confirm", "worktree 状态无法确定:" confirm, tagstr, size)
      else if (age == "") emit(id, "confirm", "镜像创建时间不可解析（宁多留）", tagstr, size)
      else if (age + 0 < minage_sec + 0) emit(id, "young", "宽限期内（年龄 " int(age / 60) "min < " minage_min "min；层缓存价值）", tagstr, size)
      else emit(id, "reclaim", "确定无主（无引用/dead 归属/超宽限期）", tagstr, size)
      next
    }
    END {
      printf "n_reclaim=%d\nn_keep=%d\nn_confirm=%d\nn_young=%d\ntotal_reclaim_size=%d\n", \
        n_reclaim + 0, n_keep + 0, n_confirm + 0, n_young + 0, total_reclaim_size + 0 \
        > (outdir "/counts.env")
    }
AWKPROGRAM_EOF
)

reclaim_classify() {
  local images="$1" pins="$2" wtfile="$3" containers="$4" minage_sec="$5" minage_min="$6" now="$7" outdir="$8"
  local civil_file="${RECLAIM_CIVIL_AWK:-}"
  if [[ -z "$civil_file" || ! -f "$civil_file" ]]; then
    civil_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/civil-date.awk"
  fi
  local prog_file
  prog_file="$(mktemp /tmp/ne-reclaim-classify.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-classify.%s' "$$")"
  { cat "$civil_file"; printf '%s\n' "$RECLAIM_CLASSIFY_AWK"; } > "$prog_file"
  awk -v minage_sec="$minage_sec" -v minage_min="$minage_min" -v now="$now" -v outdir="$outdir" \
    -f "$prog_file" "$pins" "$wtfile" "$containers" "$images"
  local crc=$?
  rm -f "$prog_file"
  return "$crc"
}

# --- 应用（--apply）-------------------------------------------------------------
# 逐镜像：删除前复核 ① 容器引用（ancestor 过滤，实测 podman 支持）② tag 集未变
# （分类后被并发登记新 live tag 即放弃——宁多留）。然后逐 tag 摘除
# natural-enforcement/*（多 tag 时 rmi <tag> 仅摘 tag，不动本体），最后
# docker rmi <ID>（无 -f；in-use 被引擎原子拒绝即保留）。
# 输出 stdout 一行：imageId<TAB>deleted|kept<TAB>原因
reclaim_apply_one() { # <imageId> <scan-tag-set（空格分隔，已去 docker.io/）>
  # set -Eeuo pipefail 调用路径注意（评审实测坑）：本函数在 apply 循环中是普通
  # 简单命令——任何未守卫的命令赋值在子命令非零时直接终止整个进程，根本走不到
  # 后续分类。所有引擎调用一律 `|| rc=$?` 显式捕获，失败语义落在保守侧。
  local id="$1" scan_tags="$2"
  # 复核 1：容器引用（含已停止）——比对 RECLAIM_APPLY_CONTAINERS 快照文件
  # （apply 开始时一次性重扫；逐镜像重扫在容器×候选规模下不可行）。
  # 实测坑（#75 验收发现）：podman 的 ancestor 过滤器对全长度 sha256 ID 不匹配
  # 容器（短 hex 才命中）——不能依赖过滤器。快照之后、rmi 之前的并发容器创建
  # 竞态由引擎 in-use 原子拒绝兜底（实测 podman 拒删被引用镜像，绝不用 -f）。
  # 快照缺失即「无法核实」——保守保留（fail closed；生产路径 cmd 必先重扫）
  if [[ -z "${RECLAIM_APPLY_CONTAINERS:-}" || ! -f "${RECLAIM_APPLY_CONTAINERS}" ]]; then
    printf '%s\t%s\t%s\n' "$id" "kept" "容器引用复核快照缺失——无法核实，保守保留"
    return 0
  fi
  if grep -qxF "$id" "${RECLAIM_APPLY_CONTAINERS}"; then
    printf '%s\t%s\t%s\n' "$id" "kept" "复核发现容器引用——保留"
    return 0
  fi
  # 复核 2：tag 集未变（并发 build/tag 登记即放弃本次删除）。
  # inspect 失败二分（实测语义）：「镜像已不在」（podman 级联删除会连带清理无引用
  # 父镜像——本次回收期望的结果）按成功计入 gone；「引擎异常/超时」才保守保留。
  local now_tags scan_sorted now_sorted inspect_err inspect_rc=0
  inspect_err="$(mktemp /tmp/ne-reclaim-inspect-err.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-inspect-err.%s' "$$")"
  now_tags="$(reclaim_docker_timeout 30 docker image inspect "$id" --format '{{range .RepoTags}}{{.}} {{end}}' 2>"$inspect_err")" || inspect_rc=$?
  if (( inspect_rc != 0 )); then
    if grep -qiE 'no such image|not known|failed to find image' "$inspect_err" 2>/dev/null; then
      rm -f "$inspect_err"
      printf '%s\t%s\t%s\n' "$id" "gone" "镜像在删除前已消失（级联删除/并发清理——回收目标已达成）"
      return 0
    fi
    rm -f "$inspect_err"
    printf '%s\t%s\t%s\n' "$id" "kept" "复核 inspect 失败（引擎异常/超时）——保留"
    return 0
  fi
  rm -f "$inspect_err"
  scan_sorted="$(printf '%s\n' $scan_tags | sed '/^$/d' | sort | tr '\n' ' ')"
  now_sorted="$(printf '%s\n' $now_tags | sed 's|^docker\.io/||; /^$/d' | sort | tr '\n' ' ')"
  if [[ "$scan_sorted" != "$now_sorted" ]]; then
    printf '%s\t%s\t%s\n' "$id" "kept" "tag 集在分类后变化（并发登记/删除）——放弃本次删除"
    return 0
  fi
  # 摘除本项目 tag（不用 -f；失败即放弃该镜像，不推进到本体删除）。
  # 失败原因分类（验收需要区分「引擎正当拒绝」与「其它故障」——统一记 kept
  # 会让真缺陷被当成保守保留）：
  #   in-use（镜像被容器/子镜像引用）→ 良性，正当拒绝
  #   其它（超时/连接错误/参数错等）  → 可疑，单独标注
  local t fail_untag="" untag_err="" untag_kind=""
  for t in $scan_tags; do
    case "$t" in
      natural-enforcement/*)
        untag_err="$(mktemp /tmp/ne-reclaim-untag-err.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-untag-err.%s' "$$")"
        if ! reclaim_docker_timeout 60 docker rmi "$t" >/dev/null 2>"$untag_err"; then
          fail_untag="$t"
          if grep -qiE 'is in use|used by|in use by' "$untag_err" 2>/dev/null; then
            untag_kind="引擎拒绝：镜像被引用"
          else
            untag_kind="非引用类失败：超时/引擎错误等"
          fi
        fi
        rm -f "$untag_err"
        ;;
    esac
  done
  if [[ -n "$fail_untag" ]]; then
    printf '%s\t%s\t%s\n' "$id" "kept" "tag 摘除失败（${fail_untag}；${untag_kind}）——本体保留"
    return 0
  fi
  # 摘除后复核本体是否仍在（podman 行为：摘除最后一个 tag 时会连带删除本体——
  # 此时再 rmi <ID> 会以「image not known」失败；若按失败记「kept」会把已回收
  # 的镜像误报为保留——报告失真。复核先行，区分「已回收」与「引擎拒绝」）。
  local gone_rc=0 gone_err=""
  gone_err="$(mktemp /tmp/ne-reclaim-gone-err.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-gone-err.%s' "$$")"
  now_tags="$(reclaim_docker_timeout 30 docker image inspect "$id" --format '{{.Id}}' 2>"$gone_err")" || gone_rc=$?
  if (( gone_rc != 0 )); then
    if grep -qiE 'no such image|not known|failed to find image' "$gone_err" 2>/dev/null; then
      rm -f "$gone_err"
      printf '%s\t%s\t%s\n' "$id" "deleted" "已回收（摘除最后 tag 时连带删除本体）"
      return 0
    fi
    rm -f "$gone_err"
    printf '%s\t%s\t%s\n' "$id" "kept" "摘除后复核失败（引擎异常/超时）——无法核实，保留"
    return 0
  fi
  rm -f "$gone_err"
  # 删除本体：in-use（并发容器创建）或存在被引用的子镜像由引擎原子拒绝
  # ——失败即保留，绝不 -f
  local rmi_err rmi_kind
  rmi_err="$(mktemp /tmp/ne-reclaim-rmi-err.XXXXXX 2>/dev/null || printf '/tmp/ne-reclaim-rmi-err.%s' "$$")"
  if reclaim_docker_timeout 120 docker rmi "$id" >/dev/null 2>"$rmi_err"; then
    rm -f "$rmi_err"
    printf '%s\t%s\t%s\n' "$id" "deleted" "已回收"
  else
    if grep -qiE 'is in use|used by|in use by' "$rmi_err" 2>/dev/null; then
      rmi_kind="引擎拒绝：镜像被引用"
    else
      rmi_kind="非引用类失败：超时/引擎错误等"
    fi
    rm -f "$rmi_err"
    printf '%s\t%s\t%s\n' "$id" "kept" "rmi 失败（${rmi_kind}）——保留"
  fi
  return 0
}
