# shellcheck shell=bash
# ============================================================================
# e2e 生命周期决策引擎宿主桥（#106；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §3 事实源分层 / §4 缺陷报告 schema / §10 命令面：
#   - 每缺陷一个入库 JSON（apps/e2e/defects/DEF-NNNN.json）是生命周期唯一事实源；
#     注册表（apps/e2e/.registry.json）是派生缓存，不入库，始终重建、漂移仅 WARN。
#   - 生命周期 CLI 是**纯决策引擎**（apps/e2e/src/cli.ts，容器内运行）：宿主树经
#     stdin tar 只读进容器 /tmp/in（无 bind 架构的读取通道），CLI 不落盘，写/删/
#     校验运行以 op 行协议输出，由本库在**宿主侧原子应用**（全有或全无）：
#       W\t<relpath>\t<base64>   写文件（relpath 相对 apps/e2e）
#       D\t<relpath>             删文件
#       V\t<id数字段>\t<expect>\t<b64>  校验运行载荷（只属只读计划命令 transcribe/plan
#                                      的输出：宿主编排直接解析驱动 per-run 真跑，不经 op
#                                      应用——review 整改 R5；落账流含 V 行 = 协议异常 exit 4）
#       END\t<status>\t<code>\t<message> 终值（status=ok|error）
#     真跑判定不符 → exit 9 零落盘（编排层驱动）；END error → 透传码零落盘；拒绝原因透出 stderr。
#   - 原型坑收口（NOTES-e2e §5.2）：`set -e` + 命令替换会吞掉 END 行诊断——
#     先捕获 rc，再判协议：有 END 行按协议拒绝（透传码 + 消息），无 END 行 =
#     容器/构建问题（映射 exit 4，子进程码入 taskRc，不外逸枚举）。
#   - 生命周期写锁 per-worktree（mkdir 目录锁，lib/lock.sh；**不是 flock**）：
#     写命令从取锁到应用结束持同一把 e2e-lifecycle-<wt>（校验与写入之间无间隙）。
#     与栈锁/租约正交（决策命令不做栈变更）；V 校验运行所在的 run 另持栈租约。
#
# 退出码（COMMANDS.md 枚举）：0 成功 | 2 用法 | 3 环境未就绪 | 4 任务失败 |
#   5 超时 | 6 锁冲突 | 9 毕业校验运行判定不符 | 10 缺陷不存在或 schema 不符。
#   7/8 由后续票（#116 校验器 / #109 门禁）登记；END error 的码由引擎声明并透传。
# ============================================================================

# 事实源根（宿主）；DEVENV_E2E_LIFECYCLE_DIR 仅供离线测试注入临时树
E2E_LIFECYCLE_DIR="${DEVENV_E2E_LIFECYCLE_DIR:-$REPO_ROOT/apps/e2e}"
E2E_LIFECYCLE_REGISTRY=".registry.json"   # 派生缓存（.gitignore 排除，不入库）
E2E_LIFECYCLE_OPS=""                      # 本次 CLI 协议输出临时文件
E2E_LIFECYCLE_DATA=""                     # 查询命令的数据载荷（非协议行）
E2E_LIFECYCLE_REFUSAL=""                  # 拒绝原因（人类可读，透出 stderr/终值）
E2E_LIFECYCLE_TASK_RC=""                  # 容器侧原始退出码（诊断用，不外逸枚举）

e2e_lifecycle_write_lock() { # 生命周期写锁：per-worktree 排他（mkdir 基，非 flock）
  lock_acquire "e2e-lifecycle-$WT_SUFFIX" 60
}

# --- 容器桥：宿主树 stdin tar 只读进容器，协议 stdout 捕获到临时文件 -----------
e2e_lifecycle_cli() { # <args...> → 返回 CLI 退出码（不 die；协议输出入 $E2E_LIFECYCLE_OPS）
  ensure_fresh_workspace
  local -a tar_paths=()
  local p
  for p in defects replay tests "$E2E_LIFECYCLE_REGISTRY"; do
    if [[ -e "$E2E_LIFECYCLE_DIR/$p" ]]; then tar_paths+=("$p"); fi
  done
  E2E_LIFECYCLE_OPS="$(mktemp)"
  # 容器内脚本：解包到 /tmp/in（容器 overlay，只读语义——无宿主写通道），
  # exec 决策引擎；人类可读摘要走 stderr（不污染协议通道）。
  local inner='mkdir -p /tmp/in && tar -x -C /tmp/in && exec node /workspace/apps/e2e/dist/main.js --root /tmp/in "$@"'
  local rc=0
  # COPYFILE_DISABLE=1：macOS bsdtar 默认把扩展属性（如 com.apple.provenance）
  # 写成 AppleDouble 成员；容器内 GNU tar 解包时会落成 `._<name>` 旁文件，污染
  # 事实源树（#78 Mac 验收实测：defects/._DEF-*.json → 生命周期校验 JSON 解析失败、
  # tests/repro/._def-*.spec.ts → index:unexpected）。该环境变量在 Linux/GNU tar
  # 下无副作用；其它宿主 tar → 容器通道同样遵守。
  if (( ${#tar_paths[@]} > 0 )); then
    (cd "$E2E_LIFECYCLE_DIR" && COPYFILE_DISABLE=1 tar -cf - "${tar_paths[@]}") \
      | compose run --rm -T tools bash -c "$inner" _ "$@" > "$E2E_LIFECYCLE_OPS" || rc=$?
  else
    # 空树（绿地无缺陷记录）：空 tar 仍进容器，CLI 以空树工作
    COPYFILE_DISABLE=1 tar -cf - -T /dev/null \
      | compose run --rm -T tools bash -c "$inner" _ "$@" > "$E2E_LIFECYCLE_OPS" || rc=$?
  fi
  return "$rc"
}

# --- 树 tar + 载荷同一 stdin 通道（review 整改 R4 统一实现）----------------------
# 既需事实源树（判定读入库签名 / 落账重预检 / 编号占用核对）又需实测证据载荷的命令
# 共用同一桥：载荷作为 tar 成员 <member-name>（如 `.lifecycle-payload.json`）与树同批
# 只读进容器，解包后以该成员为 stdin exec 引擎（--root 指向解包目录）。无 bind 架构的
# 读取通道语义不变；协议输出写入 <out-var> 指名的全局变量（调用方按 END/数据行解析）。
# 此前同一实现复制三份（lifecycle/graduate/report，仅成员名不同），已合并于此。
e2e_lifecycle_payload_bridge() { # <payload-file> <member-name> <out-var> <args...> → 引擎退出码（不 die）
  local payload="$1" member="$2" outvar="$3"; shift 3
  [[ -n "${WS_IMAGE_EFFECTIVE:-}" ]] || die 3 "生命周期引擎需要 workspace 镜像（先 ensure_fresh_workspace）"
  local tarfile stagedir p
  tarfile="$(mktemp)" || die 4 "无法创建生命周期树 tar 临时文件"
  stagedir="$(mktemp -d)" || { rm -f "$tarfile"; die 4 "无法创建生命周期载荷暂存目录"; }
  if ! cp "$payload" "$stagedir/$member"; then
    rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "生命周期载荷暂存失败：$payload"
  fi
  local -a tar_paths=()
  for p in defects replay tests "$E2E_LIFECYCLE_REGISTRY"; do
    if [[ -e "$E2E_LIFECYCLE_DIR/$p" ]]; then tar_paths+=("$p"); fi
  done
  if (( ${#tar_paths[@]} > 0 )); then
    (cd "$E2E_LIFECYCLE_DIR" && COPYFILE_DISABLE=1 tar -cf "$tarfile" "${tar_paths[@]}") \
      || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "生命周期事实源树打包失败"; }
  else
    COPYFILE_DISABLE=1 tar -cf "$tarfile" -T /dev/null \
      || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "生命周期空树打包失败"; }
  fi
  (cd "$stagedir" && COPYFILE_DISABLE=1 tar -rf "$tarfile" "$member") \
    || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "生命周期载荷入 tar 失败"; }
  rm -rf "$stagedir"
  local outfile
  outfile="$(mktemp)" || { rm -f "$tarfile"; die 4 "无法创建生命周期协议输出临时文件"; }
  printf -v "$outvar" '%s' "$outfile"
  local inner="mkdir -p /tmp/in && tar -x -C /tmp/in && exec node /workspace/apps/e2e/dist/main.js --root /tmp/in \"\$@\" < /tmp/in/$member"
  local rc=0
  compose run --rm -T tools bash -c "$inner" _ "$@" < "$tarfile" > "$outfile" || rc=$?
  rm -f "$tarfile"
  return "$rc"
}

# ci judge / confirm-fix commit / retire 等（#112/#116）：协议输出入 E2E_LIFECYCLE_OPS
e2e_lifecycle_payload_cli() { # <payload-file> <args...> → 引擎退出码（不 die）
  local payload="$1"; shift
  e2e_lifecycle_payload_bridge "$payload" .lifecycle-payload.json E2E_LIFECYCLE_OPS "$@"
}

# 协议行提取用 awk（POSIX，macOS 可用）——不用 grep -P（BSD grep 无 -P，原型坑）
e2e_lifecycle_ops_end() { # <opsfile> → 最后一行 END（无则空）
  awk -F'\t' '$1=="END"{l=$0} END{if(l!="")print l}' "$1"
}

e2e_lifecycle_ops_has_end() { # <opsfile>
  awk -F'\t' '$1=="END"{found=1} END{exit found?0:1}' "$1"
}

e2e_lifecycle_data() { # <opsfile> → 查询数据行（非协议行；查询命令的数据直接走 stdout）
  awk -F'\t' '$1!="W" && $1!="D" && $1!="V" && $1!="END"' "$1"
}

# --- op 路径守卫：只允许 apps/e2e 内相对路径（协议不可写工作树之外）-----------
# 分量切分**禁 glob**（review2 P12）：`for seg in $p` 未加引号时，路径里的 * / ?
# 会被当作通配符展开（展开结果与路径分量无关），使 ".." 分量检查与符号链接分量
# 检查双双失效——含通配符的路径可绕出 apps/e2e。set -f 关掉 pathname expansion，
# 只保留按 IFS 的切分（bash 3.2 兼容，不用 read -a 以免空分量差异）。
e2e_ops_path_check() { # <relpath> → 0 合法 / 1 越界
  local p="$1" seg
  [[ -n "$p" ]] || return 1
  [[ "$p" != /* ]] || return 1
  case "$p" in *$'\t'*|*$'\n'*|*$'\r'*) return 1 ;; esac
  # 通配符字符一律拒绝（review2 P12）：路径里的 * / ? 会让「按分量」的守卫在
  # **另一个路径**上做检查（glob 展开后的匹配集 ≠ 字面路径），符号链接分量检查
  # 因此不成立于真正被写入的那条路径。
  case "$p" in *[\*\?\[\]]*) return 1 ;; esac
  local IFS='/'
  set -f
  for seg in $p; do
    [[ "$seg" != ".." ]] || { set +f; return 1; }
  done
  set +f
  return 0
}

# 路径分量含符号链接即拒绝（防经 symlink 逃出 apps/e2e）
e2e_ops_path_symlink_check() { # <relpath> → 0 安全 / 1 有符号链接分量
  local rel="$1" acc="$E2E_LIFECYCLE_DIR" seg
  local IFS='/'
  set -f
  for seg in $rel; do
    [[ -n "$seg" && "$seg" != "." ]] || continue
    acc="$acc/$seg"
    [[ ! -L "$acc" ]] || { set +f; return 1; }
  done
  set +f
  return 0
}

# --- op 协议严格化前置（review2 P1）---------------------------------------------
# 落账流的协议契约（W/D 行 … END 终值行）：END 必须**恰有一行**、必须是流的
# **最后一条有效行**（其后不得再有 W/D 或任何数据行）、status 必须是 ok。
# 缺 END（截断流——即便引擎 rc=0）/ 提前 END / END 后附加数据 / 多 END 一律
# **exit 4 且零落盘**：协议异常不得被当作成功落账（原型坑：截断流曾静默落盘）。
# 校验下沉在 e2e_ops_apply 内（不依赖各调用方兜底）。
e2e_ops_protocol_check() { # <opsfile> → 0 合法 / 4 协议异常（原因入 E2E_LIFECYCLE_REFUSAL）
  local ops="$1"
  local stats ends endline lastline rest
  stats="$(awk -F'\t' '
    { if ($0 ~ /^[[:space:]]*$/) next
      last = NR
      if ($1 == "END") { endline = NR; ends++ }
    }
    END { printf "%d %d %d\n", ends+0, endline+0, last+0 }
  ' "$ops")"
  ends="${stats%% *}"
  rest="${stats#* }"
  endline="${rest%% *}"
  lastline="${rest##* }"
  if (( ends == 0 )); then
    E2E_LIFECYCLE_REFUSAL="op 协议异常：落账流缺 END 终值行（截断流）——工作区零改动"
    return 4
  fi
  if (( ends > 1 )); then
    E2E_LIFECYCLE_REFUSAL="op 协议异常：落账流含 ${ends} 行 END 终值（必须恰有一行）——工作区零改动"
    return 4
  fi
  if (( endline != lastline )); then
    E2E_LIFECYCLE_REFUSAL="op 协议异常：END 终值行之后仍有数据行（END 必须是最后一条有效行）——工作区零改动"
    return 4
  fi
  return 0
}

# --- 宿主侧原子应用：END 后 W/D；任一拒绝 → 零落盘 + 原因 -----------------------
# V 行协议的诚实口径（review 整改 R5）：V 载荷只由**只读计划命令**（graduate
# transcribe / confirm-fix plan）发射，宿主编排从查询输出直接解析并驱动 per-run
# 真跑（e2e_verdict_verify_run），**不经本函数**。落账 op（commit/confirm）从不含
# V 行——本路径曾是 #106 一段式设计的死代码（判定弱于 judgeVerifyRun：空转可伪过），
# 故删除；V 行出现在落账流是协议异常，fail-closed 拒绝（exit 4 零落盘）。
#
# 原子性口径（review2 P6）：**全量暂存 → 统一切换**——所有载荷先解码到暂存区、
# 所有既有目标先备份（预检全过才动工作树），落位用同目录临时文件 + rename
# （原子替换）；中途失败按记录回滚并**逐字节校验**，还原不完整时明确报错
# （「还原不完整，请人工核对」）并保留备份与操作日志供人工恢复——
# **禁止把失败宣称成成功**（原型坑：`cp || true` 静默失败仍输出「已全量还原」）。
e2e_ops_apply() { # <opsfile> → 0 已应用 / 非 0 拒绝码（原因入 E2E_LIFECYCLE_REFUSAL）
  local ops="$1"
  E2E_LIFECYCLE_REFUSAL=""
  local vline
  vline="$(awk -F'\t' '$1=="V"{print; exit}' "$ops")"

  # 1) V 行在落账流属协议异常（真跑由编排层驱动，不经 op 应用）→ fail-closed
  if [[ -n "$vline" ]]; then
    E2E_LIFECYCLE_REFUSAL="op 协议异常：V 校验载荷出现在落账流（V 行只属只读计划命令 graduate transcribe/confirm-fix plan 的输出，真跑由宿主编排驱动）——工作区零改动"
    return 4
  fi

  # 2) 协议严格化前置（review2 P1）：END 恰一行 + END 为最后一条有效行
  local prc=0
  e2e_ops_protocol_check "$ops" || prc=$?
  if (( prc != 0 )); then return "$prc"; fi

  local endline
  endline="$(awk -F'\t' '$1=="END"{print; exit}' "$ops")"
  local endnf
  endnf="$(printf '%s\n' "$endline" | awk -F'\t' '{print NF}')"
  if (( endnf < 4 )); then
    E2E_LIFECYCLE_REFUSAL="op 协议异常：END 终值行字段不全（END/status/code/message）——工作区零改动"
    return 4
  fi

  # 3) END error → 透传引擎声明的退出码，零落盘
  local _t status code msg
  IFS=$'\t' read -r _t status code msg <<<"$endline"
  if [[ "$status" != "ok" ]]; then
    E2E_LIFECYCLE_REFUSAL="${msg:-生命周期引擎拒绝（无消息）}"
    # 引擎声明 error 却给 0 码属协议异常：不得静默判成功，按前置条件不合法收口
    if [[ ! "$code" =~ ^[0-9]+$ ]] || (( code == 0 )); then code=8; fi
    return "$code"
  fi

  # 3) 收集 W/D：路径守卫 + 载荷预解码全部通过后才动工作树
  local -a kinds=() paths=() payloads=()
  local line op f1 f2
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    IFS=$'\t' read -r op f1 f2 <<<"$line"
    case "$op" in W|D) ;; *) continue ;; esac
    if ! e2e_ops_path_check "$f1" || ! e2e_ops_path_symlink_check "$f1"; then
      E2E_LIFECYCLE_REFUSAL="op 路径越界或含符号链接（只允许 apps/e2e 内相对路径）：${f1}——工作区零改动"
      return 4
    fi
    if [[ "$op" == "W" && ! "${f2:-}" =~ ^[A-Za-z0-9+/]*={0,2}$ ]]; then
      E2E_LIFECYCLE_REFUSAL="op 载荷非 base64：${f1}——工作区零改动"
      return 4
    fi
    kinds+=("$op"); paths+=("$f1"); payloads+=("${f2:-}")
  done < <(awk -F'\t' '$1=="W"||$1=="D"{print}' "$ops")

  local n=${#kinds[@]}
  if (( n == 0 )); then
    note "生命周期引擎未产生文件操作（0 项）"
    return 0
  fi

  # 4) 全量暂存 → 统一切换（review2 P6）：**全部**预检通过后才动工作树；
  #    落位用同目录临时文件 + rename（原子替换），中途失败按记录回滚并逐字节校验。
  local stage opdir backup
  stage="$(mktemp -d)" || die 4 "无法创建 op 暂存目录"
  local op_state="${DEVENV_STATE_DIR:-$REPO_ROOT/.devenv-state}/e2e-op"
  mkdir -p "$op_state" 2>/dev/null || true
  opdir="$(mktemp -d "$op_state/run.XXXXXX" 2>/dev/null)" || opdir="$(mktemp -d)" \
    || { rm -rf "$stage"; die 4 "无法创建 op 备份目录"; }
  backup="$opdir/backup"

  # 4a) 预解码全部 W 载荷（解码失败 = 零落盘）
  local i rel
  for ((i = 0; i < n; i++)); do
    rel="${paths[$i]}"
    if [[ "${kinds[$i]}" == "W" ]]; then
      mkdir -p "$stage/$(dirname "$rel")" 2>/dev/null || { rm -rf "$stage" "$opdir"; E2E_LIFECYCLE_REFUSAL="op 暂存目录创建失败：$rel"; return 4; }
      if ! printf '%s' "${payloads[$i]}" | openssl base64 -d -A > "$stage/$rel" 2>/dev/null; then
        rm -rf "$stage" "$opdir"
        E2E_LIFECYCLE_REFUSAL="op 载荷解码失败：${rel}——工作区零改动"
        return 4
      fi
    fi
  done

  # 4b) 备份全部既有目标（回滚依据；备份失败 = 零落盘）
  local -a existed=()
  local target
  for ((i = 0; i < n; i++)); do
    rel="${paths[$i]}"; target="$E2E_LIFECYCLE_DIR/$rel"
    if [[ -e "$target" ]]; then
      existed+=("1")
      mkdir -p "$backup/$(dirname "$rel")" 2>/dev/null && cp -p "$target" "$backup/$rel" 2>/dev/null || {
        rm -rf "$stage" "$opdir"
        E2E_LIFECYCLE_REFUSAL="op 备份失败：${rel}——工作区零改动"
        return 4
      }
    else
      existed+=("0")
    fi
  done

  # 4c) 切换计划落盘（可恢复日志：失败时人工可据此还原）
  {
    printf 'op-run %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'backup-dir %s\n' "$opdir"
    for ((i = 0; i < n; i++)); do
      printf '%s %s existed=%s\n' "${kinds[$i]}" "${paths[$i]}" "${existed[$i]}"
    done
  } > "$opdir/ops.log" 2>/dev/null || true

  # 5) 统一切换：逐文件 rename 落位（同目录临时文件 → rename 原子替换）
  local applied=0 tmpfile
  for ((i = 0; i < n; i++)); do
    rel="${paths[$i]}"; target="$E2E_LIFECYCLE_DIR/$rel"
    local ok=0
    if [[ "${kinds[$i]}" == "W" ]]; then
      tmpfile="$(dirname "$target")/.e2e-op.$$.tmp"
      if mkdir -p "$(dirname "$target")" 2>/dev/null \
        && cp "$stage/$rel" "$tmpfile" 2>/dev/null \
        && mv -f "$tmpfile" "$target" 2>/dev/null; then
        ok=1
      else
        rm -f "$tmpfile" 2>/dev/null || true
      fi
    else
      rm -f "$target" 2>/dev/null && ok=1
    fi
    if (( ok == 0 )); then
      # 回滚 0..i（含失败项）：既有文件还原（**逐字节校验**），新建文件删除
      local j r t restored=1
      for ((j = 0; j <= i; j++)); do
        r="${paths[$j]}"; t="$E2E_LIFECYCLE_DIR/$r"
        if [[ "${existed[$j]}" == "1" ]]; then
          mkdir -p "$(dirname "$t")" 2>/dev/null || true
          cp -p "$backup/$r" "$t" 2>/dev/null || restored=0
          if [[ -f "$t" ]] && [[ "$(sha256sum "$t" 2>/dev/null | awk '{print $1}')" \
            != "$(sha256sum "$backup/$r" 2>/dev/null | awk '{print $1}')" ]]; then
            restored=0
          fi
        else
          rm -f "$t" 2>/dev/null || restored=0
        fi
      done
      rm -rf "$stage"
      if (( restored == 1 )); then
        rm -rf "$opdir"
        E2E_LIFECYCLE_REFUSAL="op 应用失败（${rel}）——工作区已全量还原（原子性：不留半成品）"
      else
        E2E_LIFECYCLE_REFUSAL="op 应用失败（${rel}）——还原不完整，请人工核对（备份与操作日志：${opdir}）"
      fi
      return 4
    fi
    applied=$((applied + 1))
  done
  rm -rf "$stage" "$opdir"
  note "生命周期落账：${applied} 项文件操作已原子应用到 apps/e2e/"
  return 0
}

# --- 写命令收口：写锁单一临界区 → CLI → 原子应用（拒绝即零落盘）---------------
e2e_lifecycle_write() { # <args...>：失败自终值 + 退出；成功返回 0
  e2e_lifecycle_write_lock
  local rc=0
  e2e_lifecycle_cli "$@" || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  E2E_LIFECYCLE_TASK_RC="$rc"
  # 先捕获 rc 再判协议（set -e 不吞 END 诊断）：无 END = 容器/构建问题
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    final failed 4 taskRc="$rc" hint="生命周期 CLI 异常退出（无 END 行——容器/构建问题？）"
    die 4 "生命周期 CLI 异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
  fi
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then
    final failed "$apply_rc" reason="$E2E_LIFECYCLE_REFUSAL"
    die "$apply_rc" "$E2E_LIFECYCLE_REFUSAL"
  fi
  return 0
}

# --- 查询命令收口：数据入 E2E_LIFECYCLE_DATA；拒绝原因入 E2E_LIFECYCLE_REFUSAL --
# 注意：数据经全局变量回传，**不经函数 stdout**——ensure_fresh_workspace 的 JSONL
# 事件必须留在命令的结果流里，不能被查询数据的命令替换吞掉（输出协议三类）。
e2e_lifecycle_query() { # <args...> → 0 数据已入全局 / 非 0 拒绝码
  local rc=0
  E2E_LIFECYCLE_REFUSAL=""
  E2E_LIFECYCLE_DATA=""
  e2e_lifecycle_cli "$@" || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  E2E_LIFECYCLE_TASK_RC="$rc"
  if (( rc != 0 )); then
    local endline
    endline="$(e2e_lifecycle_ops_end "$ops")"
    rm -f "$ops"
    if [[ -n "$endline" ]]; then
      local _t status code msg
      IFS=$'\t' read -r _t status code msg <<<"$endline"
      E2E_LIFECYCLE_REFUSAL="${msg:-生命周期引擎拒绝（无消息）}"
      if [[ ! "$code" =~ ^[0-9]+$ ]] || (( code == 0 )); then code="$rc"; fi
      return "$code"
    fi
    E2E_LIFECYCLE_REFUSAL="生命周期 CLI 异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  E2E_LIFECYCLE_DATA="$(e2e_lifecycle_data "$ops")"
  rm -f "$ops"
  return 0
}

# 查询拒绝的统一收口：终值事件（机器可解析）+ stderr 原因 + 退出码
e2e_lifecycle_refuse() { # <code>
  local code="$1"
  final failed "$code" reason="$E2E_LIFECYCLE_REFUSAL" taskRc="$E2E_LIFECYCLE_TASK_RC"
  die "$code" "$E2E_LIFECYCLE_REFUSAL"
}

# --- verify 真跑 + 判定（review 整改 R4 统一实现；graduate/confirm-fix 共用）-----
# graduate（#110/#111）与 confirm-fix（#112）的「verify 形态注入执行器 → 独立 verify
# 配置真跑一次 → 导出 verify-results.json」与「graduate judge 真跑判定（#110 同一
# 判定器，两方向核对证据真实执行）」两段编排机械同构，仅标签/载荷字段不同，统一于此。
# 拒绝原因入 E2E_VRUN_REFUSAL（调用方复制到模块全局）；Playwright 原始退出码入
# E2E_VRUN_TASK_RC（诊断）；判定证据（单行紧凑 JSON）入 E2E_VRUN_VERDICT_JSON。
E2E_VRUN_REFUSAL=""
E2E_VRUN_TASK_RC=""
E2E_VRUN_VERDICT_JSON="null"

e2e_verdict_verify_run() { # <label> <vid> <expect> <b64> → 0 结果已导出 / 非 0 环境错误码
  local label="$1" vid="$2" expect="$3" b64="$4"
  [[ -n "$vid" && -n "$b64" ]] || { E2E_VRUN_REFUSAL="缺 V 校验载荷（计划/转写协议异常）"; return 4; }
  # 前置健康检查（v1 失败归因靠前置健康 + 日志判读，Spec-e2e 风险节）
  e2e_wait_healthy api 120
  local tmpd="$E2E_LIFECYCLE_DIR/.verify-run"
  rm -rf "$tmpd"
  mkdir -p "$tmpd" || { E2E_VRUN_REFUSAL="校验运行临时目录不可写：$tmpd"; return 4; }
  if ! printf '%s' "$b64" | openssl base64 -d -A > "$tmpd/def-$vid.verify.spec.ts" 2>/dev/null; then
    rm -rf "$tmpd"
    E2E_VRUN_REFUSAL="V 载荷 base64 解码失败（def-${vid}）"
    return 4
  fi
  ev step.started target="$label verify-run" defect="$vid" expect="$expect" runId="$E2E_ACTIVE_RUN_ID"
  local rc=0
  (cd "$tmpd" && COPYFILE_DISABLE=1 tar -cf - .) \
    | e2e_compose run --rm -T e2e bash -c \
      'mkdir -p /workspace/apps/e2e/.verify-run && tar -x -C /workspace/apps/e2e/.verify-run && cd /workspace/apps/e2e && pnpm --filter @ne/e2e exec playwright test --config=playwright.verify.config.ts' >&2 || rc=$?
  rm -rf "$tmpd"
  E2E_VRUN_TASK_RC="$rc"
  # 导出产物（verify-results.json 全量结果 → 签名提取与判定）；导出失败 = 无证据
  local export_rc=0
  e2e_export_artifacts || export_rc=$?
  if (( export_rc != 0 )); then
    E2E_VRUN_REFUSAL="校验运行产物导出失败（exit ${export_rc}）——无法留存证据：$E2E_RUN_DIR"
    return 4
  fi
  if [[ ! -f "$E2E_RUN_DIR/verify-results.json" ]]; then
    E2E_VRUN_REFUSAL="校验运行未产出 verify-results.json（执行器/配置异常？）——无证据不得判定"
    return 4
  fi
  return 0
}

e2e_verdict_judge() { # <label> <vid> <expect> <specRel> <assertionId> <method> <path> <expectStatus|空>
                      # → 0 判定相符 / 9 不符 / 非 0 其它
  local label="$1" vid="$2" expect="$3" spec_rel="$4" assertion_id="$5" method="$6" path="$7" expect_status="$8"
  local payload verdict rc=0
  E2E_VRUN_VERDICT_JSON="null" # 每次判定重新采集（失败路径不留陈旧证据）
  payload="$(mktemp)" || { E2E_VRUN_REFUSAL="无法创建 judge 载荷临时文件"; return 4; }
  local es="null"
  [[ -n "$expect_status" ]] && es="$expect_status"
  jq -cn --argjson results "$(cat "$E2E_RUN_DIR/verify-results.json")" \
    --arg expect "$expect" --arg specRel "$spec_rel" \
    --arg assertionId "$assertion_id" --arg method "$method" \
    --arg path "$path" --argjson es "$es" \
    '{results:$results,expect:$expect,specRel:$specRel,assertionId:$assertionId,
      request:{method:$method,path:$path},expectStatus:$es}' > "$payload" \
    || { rm -f "$payload"; E2E_VRUN_REFUSAL="judge 载荷装配失败"; return 4; }
  e2e_signature_query "$payload" graduate judge || rc=$?
  rm -f "$payload"
  if (( rc != 0 )); then
    E2E_VRUN_REFUSAL="真跑判定引擎拒绝（exit ${rc}）：${E2E_SIG_REFUSAL}"
    return "$rc"
  fi
  verdict="$(printf '%s\n' "$E2E_SIG_DATA" | awk -F'\t' '$1=="VERDICT"{print $2}')"
  if [[ -z "$verdict" ]]; then
    E2E_VRUN_REFUSAL="判定引擎未输出 VERDICT 数据线（协议通道被污染？）"
    return 4
  fi
  E2E_VRUN_VERDICT_JSON="$verdict"
  local ok kind reason
  ok="$(printf '%s' "$verdict" | jq -r '.ok')"
  kind="$(printf '%s' "$verdict" | jq -r '.verdict')"
  reason="$(printf '%s' "$verdict" | jq -r '.reason')"
  ev step.completed target="$label verify-run" defect="$vid" expect="$expect" \
    verdict="$kind" executed="$(printf '%s' "$verdict" | jq -r '.executed')" taskRc="$E2E_VRUN_TASK_RC"
  if [[ "$ok" != "true" ]]; then
    E2E_VRUN_REFUSAL="${label} 真跑判定不符（expect=${expect}，verdict=${kind}）：${reason}——工作区零改动（全有或全无）"
    return 9
  fi
  return 0
}

# --- 远端编号叠读（best-effort，经 devenv gh 入口；失败回退本地）---------------
e2e_remote_defect_max() { # <ref> → 远端 defects/ 下最大编号（十进制）；读不到返回非 0
  local ref="$1" names rc=0
  names="$( (cd "$REPO_ROOT" && gha_cmd_gh api "repos/{owner}/{repo}/contents/apps/e2e/defects?ref=$ref" --jq '.[].name') 2>/dev/null )" || rc=$?
  if (( rc != 0 )); then return 1; fi
  printf '%s\n' "$names" | awk '/^DEF-[0-9][0-9][0-9][0-9]\.json$/ { n=substr($0,5,4)+0; if(n>m)m=n } END{ print m+0 }'
}

# --- 命令面 -------------------------------------------------------------------
cmd_e2e_defect_show() {
  local id="${1:-}"
  [[ -n "$id" ]] || die 2 "缺 ID（用法：e2e defect show <DEF-NNNN>）"
  shift
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e defect show <DEF-NNNN>）"
  [[ "$id" =~ ^DEF-[0-9]{4}$ ]] || die 2 "ID 格式应为 DEF-NNNN：$id"
  local -a qargs=(defect show "$id")
  (( JSON )) && qargs+=(--json)
  local rc=0
  e2e_lifecycle_query "${qargs[@]}" || rc=$?
  if (( rc != 0 )); then e2e_lifecycle_refuse "$rc"; fi
  local data="$E2E_LIFECYCLE_DATA"
  if (( JSON )); then
    printf '%s' "$data" | jq -e . >/dev/null 2>&1 || die 4 "生命周期引擎输出非 JSON（协议通道被污染？）"
    jq -cn --argjson defect "$data" \
      '{command:"e2e",subcommand:"defect",action:"show",status:"ok",exitCode:0,defect:$defect}'
  else
    printf '%s\n' "$data"
  fi
}

cmd_e2e_defect_list() {
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e defect list）"
  local -a qargs=(defect list)
  (( JSON )) && qargs+=(--json)
  local rc=0
  e2e_lifecycle_query "${qargs[@]}" || rc=$?
  if (( rc != 0 )); then e2e_lifecycle_refuse "$rc"; fi
  local data="$E2E_LIFECYCLE_DATA"
  if (( JSON )); then
    printf '%s' "$data" | jq -e 'type == "array"' >/dev/null 2>&1 || die 4 "生命周期引擎输出非缺陷数组（协议通道被污染？）"
    jq -cn --argjson defects "$data" \
      '{command:"e2e",subcommand:"defect",action:"list",status:"ok",exitCode:0,defects:$defects}'
  else
    printf '%s\n' "$data"
  fi
}

cmd_e2e_defect_next_id() { # 取号：本地 max+1；--remote 叠读远端已有编号（best-effort）
  local remote=0 ref="${DEVENV_E2E_NUMBER_REMOTE_REF:-dev}"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --remote) remote=1; shift ;;
      --remote-ref) [[ $# -ge 2 ]] || die 2 "--remote-ref 需要值"; ref="$2"; shift 2 ;;
      *) die 2 "未知参数：$1（用法：e2e defect next-id [--remote] [--remote-ref REF]）" ;;
    esac
  done
  local rmax="" rstatus="skipped"
  if (( remote )); then
    if rmax="$(e2e_remote_defect_max "$ref")"; then
      rstatus="ok"
    else
      rmax=""; rstatus="unavailable"
      warn "远端编号叠读失败（ref=${ref}，best-effort）：只用本地 max+1；撞号由后合入方机械重排（#116 renumber）"
    fi
  fi
  local -a qargs=(next-id)
  (( JSON )) && qargs+=(--json)
  if [[ -n "$rmax" ]]; then qargs+=(--remote-max "$rmax"); fi
  local rc=0
  e2e_lifecycle_query "${qargs[@]}" || rc=$?
  if (( rc != 0 )); then e2e_lifecycle_refuse "$rc"; fi
  local data="$E2E_LIFECYCLE_DATA"
  if (( JSON )); then
    printf '%s' "$data" | jq -e '.id' >/dev/null 2>&1 || die 4 "生命周期引擎取号输出非法（协议通道被污染？）"
    jq -cn --argjson r "$data" --arg ref "$ref" --arg rs "$rstatus" \
      '{command:"e2e",subcommand:"defect",action:"next-id",status:"ok",exitCode:0,
        id:$r.id,localMax:$r.localMax,remoteMax:$r.remoteMax,remoteRef:$ref,remoteStatus:$rs}'
  else
    printf '%s\n' "$(printf '%s' "$data" | jq -r '.id' 2>/dev/null || printf '%s' "$data")"
  fi
}

cmd_e2e_defect() {
  local action="${1:-}"
  [[ -n "$action" ]] || die 2 "用法：e2e defect <show <ID>|list|next-id [--remote]>"
  shift
  case "$action" in
    show)    cmd_e2e_defect_show "$@" ;;
    list)    cmd_e2e_defect_list "$@" ;;
    next-id) cmd_e2e_defect_next_id "$@" ;;
    *) die 2 "未知 defect 动作：${action}（当前：show | list | next-id）" ;;
  esac
}

cmd_e2e_registry_rebuild() { # 注册表 = 派生缓存：始终重建；漂移仅 WARN，不硬门禁
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e registry rebuild）"
  local reg="$E2E_LIFECYCLE_DIR/$E2E_LIFECYCLE_REGISTRY"
  local had=0 before="" after="" drift="no"
  if [[ -f "$reg" ]]; then
    had=1
    before="$(sha256sum "$reg" | awk '{print $1}')"
  fi
  e2e_lifecycle_write registry rebuild
  if [[ -f "$reg" ]]; then after="$(sha256sum "$reg" | awk '{print $1}')"; fi
  if (( had )) && [[ "$before" != "$after" ]]; then drift="yes"; fi
  if [[ "$drift" == "yes" ]]; then
    warn "注册表缓存过期或被手改，已自动重建；完整性以入库缺陷记录（apps/e2e/defects/*.json）与 git 历史为准（漂移不作硬门禁）"
  fi
  local count="0"
  if [[ -f "$reg" ]]; then count="$(jq '.defects | length' "$reg" 2>/dev/null || printf '0')"; fi
  ev registry.rebuilt drift="$drift" defects="$count" path="$reg"
  note "注册表已重建（派生缓存，不入库）：${reg}（${count} 条）"
  final ok 0 drift="$drift" defects="$count"
}

cmd_e2e_registry() {
  local action="${1:-}"
  [[ -n "$action" ]] || die 2 "用法：e2e registry rebuild"
  shift
  case "$action" in
    rebuild) cmd_e2e_registry_rebuild "$@" ;;
    *) die 2 "未知 registry 动作：${action}（当前：rebuild）" ;;
  esac
}