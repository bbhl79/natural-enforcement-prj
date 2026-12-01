# shellcheck shell=bash
# ============================================================================
# e2e 回收窗口与钉住（#113；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §12「回收与钉住」/ GLOSSARY「钉住」「运行（e2e run）」/ ADR 双轨决策 9：
#   - 保留窗口机会式清理：ci/explore 启动时顺手执行（默认 7 天，实测单 run 占用
#     校准）；清理到期且**未钉住**的 run 资源（库/bucket/队列键空间）+ 产物。
#     可复用函数 e2e_recycle_cleanup 供 #112 cmd_ci 钩入（本票不建 ci 命令）。
#   - 删除双条件：e2e 专属前缀 AND run 登记册记录，缺一不删只 WARN（宁漏勿误）；
#     开发库 natural_enforcement_dev / 开发 bucket ne-dev-evidence 永不进候选集。
#   - explore run 默认钉住：数据环境 + 产物豁免窗口；run 结束停 per-run 计算容器
#     （连接池预算 + 基础设施重启鲁棒），但**不**删数据。解除 = 发现全部过门禁
#     登记（登记册关联）或显式放弃（记原因）；ci/replay/report run 不钉住。
#   - 钉住防失控：每 worktree 上限（达上限拒绝新 explore exit 6 + 待复核清单）；
#     超期（默认 14 天）ci/explore 启动输出机器可解析 JSONL 到期清单，强制显式
#     复核（解钉或续钉记原因）；**到期不自动删除**。钉住清单可查询（原因 + 时长）。
#
# 并发：回收持 stack-<wt> 共享租约（调用方持有或自取）+ e2e-recycle-<wt> 排他
#   （串行化回收者）+ 每候选 e2e-owner-<wt>-<rid>（防同 id 新 run 竞态；带
#   recycle-held 标记，不计入并发上限）。锁序：stack 租约 → recycle → owner。
#
# 沙箱时间：DEVENV_E2E_NOW（epoch 秒）覆盖「现在」，供离线测试注入老化时间。
# 退出码：0 成功 | 2 用法 | 3 环境未就绪 | 6 锁冲突 / 钉住上限 / 到期强制复核 |
#   8 状态转移/前置不符（解钉/续钉非法状态）。
# ============================================================================

# --- 配置（同名环境变量显式覆盖；正整数校验）---------------------------------
E2E_RETENTION_WINDOW_DAYS="${E2E_RETENTION_WINDOW_DAYS:-7}"   # 保留窗口（Spec §12 默认 7 天）
E2E_PIN_EXPIRY_DAYS="${E2E_PIN_EXPIRY_DAYS:-14}"              # 钉住超期复核（Spec §12 如 14 天）
E2E_MAX_PINNED_RUNS="${E2E_MAX_PINNED_RUNS:-8}"               # 每 worktree 钉住上限（实施定值，ADR 论证）
E2E_PIN_JSON=""                                              # 本次 run 的 pin 块（cmd_explore 设置）

e2e_recycle_config_validate() {
  local v
  for v in "$E2E_RETENTION_WINDOW_DAYS" "$E2E_PIN_EXPIRY_DAYS" "$E2E_MAX_PINNED_RUNS"; do
    [[ "$v" =~ ^[1-9][0-9]*$ ]] || die 2 "回收/钉住配置需为正整数（窗口=${E2E_RETENTION_WINDOW_DAYS} 超期=${E2E_PIN_EXPIRY_DAYS} 上限=${E2E_MAX_PINNED_RUNS}）"
  done
}

# --- 时间助手（GNU/BSD date 双兼容；macOS 宿主 bash 3.2）----------------------
e2e_now() { # → epoch 秒（DEVENV_E2E_NOW 沙箱覆盖）
  if [[ -n "${DEVENV_E2E_NOW:-}" ]]; then
    [[ "$DEVENV_E2E_NOW" =~ ^[0-9]+$ ]] || die 2 "DEVENV_E2E_NOW 需为非负整数 epoch 秒：$DEVENV_E2E_NOW"
    printf '%s' "$DEVENV_E2E_NOW"
  else
    date +%s
  fi
}
e2e_now_iso() { e2e_epoch_to_iso "$(e2e_now)"; }
e2e_epoch_to_iso() { # <epoch> → ISO8601Z
  date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ
}
e2e_iso_to_epoch() { # <iso> → epoch；不可解析返回非 0（调用方保守跳过，宁漏勿误）
  local iso="$1" e
  e="$(date -u -d "$iso" +%s 2>/dev/null)" || e="$(date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "$iso" +%s 2>/dev/null)" || return 1
  [[ "$e" =~ ^[0-9]+$ ]] || return 1
  printf '%s' "$e"
}

# --- 登记册定向合并（原子 tmp+mv；保留 #70/#109 既有字段，增量不重写）---------
e2e_registry_merge() { # <rid> <jq-filter> [jq args...] → 0 已合并 / 非 0 失败
  local rid="$1" filter="$2"; shift 2
  local reg="$E2E_REGISTRY_DIR/$rid.json" tmp
  [[ -f "$reg" ]] || return 1
  tmp="$E2E_REGISTRY_DIR/.$rid.$$.tmp"
  jq "$@" "$filter" "$reg" > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 1; }
  mv "$tmp" "$reg"
}

# --- pin 块构造 ---------------------------------------------------------------
e2e_pin_default_json() { # <by> → explore 默认钉住 pin 块（单行 JSON）
  local by="$1" now expires
  now="$(e2e_now)"; expires=$(( now + E2E_PIN_EXPIRY_DAYS * 86400 ))
  jq -cn --arg since "$(e2e_epoch_to_iso "$now")" --arg expires "$(e2e_epoch_to_iso "$expires")" \
    --arg by "$by" --arg reason "explore 默认钉住：发现待门禁登记或显式放弃" \
    '{pinned:true,reason:$reason,since:$since,expires:$expires,by:$by,
      history:[{at:$since,by:$by,action:"pin",reason:$reason}],
      unpinnedAt:null,unpinReason:null,registeredDefects:[],abandoned:null}'
}

# --- 计算容器停止（不删数据环境；钉住 run 的 run 结束回收）--------------------
e2e_compute_stop() { # 依赖当前 E2E_* 全局；停 per-run 容器 + 拆 per-run 网络，保留库/bucket/队列
  local rid="$E2E_RUN_ID"
  [[ -n "$rid" ]] || return 0
  ( e2e_compose down --remove-orphans -v ) >/dev/null 2>&1 || true
  ( e2e_disconnect_infra ) >/dev/null 2>&1 || true
  note "e2e run 计算容器已停（run=${rid}）；数据环境（库/bucket/队列键空间）+ 产物按钉住保留"
}

# --- 资源枚举（孤儿扫描用；best-effort，失败返回空不阻塞）---------------------
e2e_enum_dbs() {
  compose exec -T db psql -U ne -d natural_enforcement_dev -Atc \
    "SELECT datname FROM pg_database WHERE datname ~ '^e2e_'" 2>/dev/null || true
}
e2e_enum_buckets() {
  compose run --rm -T tools pnpm --filter @ne/api exec node -e \
    'const{S3Client,ListBucketsCommand}=require("@aws-sdk/client-s3");const c=new S3Client({endpoint:process.env.S3_ENDPOINT,region:process.env.S3_REGION||"us-east-1",forcePathStyle:true,credentials:{accessKeyId:process.env.S3_ACCESS_KEY,secretAccessKey:process.env.S3_SECRET_KEY}});c.send(new ListBucketsCommand({})).then(r=>{(r.Buckets||[]).forEach(b=>{if(/^e2e-/.test(b.Name||""))console.log(b.Name)})}).catch(e=>{console.error(e.message);process.exit(1)});' \
    2>/dev/null || true
}
e2e_enum_queues() {
  compose exec -T redis sh -c 'redis-cli --scan --pattern "bull:e2e-*"' 2>/dev/null \
    | sed 's/^bull://; s/:.*$//' | sort -u || true
}
e2e_enum_artifacts() {
  local d
  for d in "$E2E_ARTIFACTS_ROOT"/*; do
    [[ -d "$d" ]] || continue
    printf '%s\n' "${d##*/}"
  done
}

# 资源名 → 登记册 run id（按字段精确匹配；无记录返回空 = 孤儿）
e2e_record_for_resource() { # <field> <name> → runId（无则空）
  local field="$1" name="$2" f
  shopt -s nullglob
  local -a files=("$E2E_REGISTRY_DIR"/*.json)
  shopt -u nullglob
  for f in ${files[@]+"${files[@]}"}; do
    if [[ "$(jq -r --arg n "$name" ".$field // \"\"" "$f" 2>/dev/null)" == "$name" ]]; then
      jq -r '.runId' "$f"; return 0
    fi
  done
  return 0
}

# --- 单 run 回收（双条件核对 + 所有权锁 + teardown + 产物清理 + 标 recycled）---
e2e_recycle_one() { # <rid> <regfile>
  local rid="$1" f="$2" rc=0
  (
    trap 'lock_release_all' EXIT
    HELD_LOCKS=()   # 隔离子 shell 锁跟踪：只释放本候选取得的所有权锁，不误释外层回收锁
    # 所有权锁防同 id 新 run 竞态；recycle-held 标记使其不计入并发上限
    lock_acquire "e2e-owner-$WT_SUFFIX-$rid" 2
    touch "$LOCK_ROOT/e2e-owner-$WT_SUFFIX-$rid.lock/recycle-held"
    local db bucket queue project network artdir
    db="$(jq -r '.database' "$f")"; bucket="$(jq -r '.bucket' "$f")"
    queue="$(jq -r '.queue' "$f")"; project="$(jq -r '.project' "$f")"
    network="$(jq -r '.network' "$f")"; artdir="$(jq -r '.artifactsDir' "$f")"
    # 删除双条件·第一条件：e2e 专属前缀 AND 与 run id 派生名一致（防篡改记录指向开发资源）
    # network 也在条件内（review2 P9）：派生网络名 = ${PROJECT_NAME}-e2e-<rid>-net——
    # 缺失该条件时，被篡改成开发栈网络名的登记册会让双条件通过，
    # e2e_disconnect_infra 拿开发栈 db/redis/rustfs 跑 `network disconnect -f`（开发栈下线）。
    if [[ "$db" != e2e_* || "$db" != "$(e2e_db_name "$rid")" ]] \
      || [[ "$bucket" != e2e-* || "$bucket" != "$(e2e_bucket_name "$rid")" ]] \
      || [[ "$queue" != "$(e2e_queue_name "$rid")" ]] \
      || [[ "$project" != "${PROJECT_NAME}-e2e-${rid}" ]] \
      || [[ "$network" != "${PROJECT_NAME}-e2e-${rid}-net" ]]; then
      warn "回收跳过（双条件不满足：资源名缺 e2e 前缀或与 run id 派生名不符，宁漏勿误）：${rid}（db=$db bucket=$bucket network=${network}）"
      ev e2e_recycle.skipped runId="$rid" reason="prefix-or-derivation-mismatch"
      exit 0
    fi
    E2E_RUN_ID="$rid"; E2E_DB_NAME="$db"; E2E_BUCKET="$bucket"; E2E_QUEUE_NAME="$queue"
    E2E_PROJECT="$project"; E2E_NETWORK="$network"; E2E_RUN_DIR="$artdir"
    E2E_IMAGE_EFFECTIVE="$(jq -r '.images.executor // "recycle"' "$f")"
    WS_IMAGE_EFFECTIVE="$(jq -r '.images.workspace // ""' "$f")"
    ev e2e_recycle.candidate runId="$rid" database="$db" bucket="$bucket" queue="$queue"
    e2e_teardown
    # 产物清理（路径守卫：只删本 run 证据目录，绝不越界）
    if [[ "$artdir" == "$E2E_ARTIFACTS_ROOT/$rid" && -d "$artdir" ]]; then
      rm -rf "$artdir"
    fi
    e2e_registry_merge "$rid" '. + {status:"recycled", recycledAt:$now, updatedAt:$now}' \
      --arg now "$(e2e_now_iso)" || warn "回收后登记册标记失败：$rid"
    ev e2e_recycle.recycled runId="$rid"
  ) || rc=$?
  if (( rc != 0 )); then warn "回收跳过/失败（best-effort，所有权锁占用或引擎错误）：${rid}（exit ${rc}）"; fi
  return 0
}

# --- 孤儿扫描（双条件·第二条件：无登记册记录 → WARN 不删；recycled 残留 → 重试）-
e2e_recycle_orphan_scan() {
  local name rid
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    rid="$(e2e_record_for_resource database "$name")"
    if [[ -z "$rid" ]]; then
      warn "孤儿资源（有 e2e 前缀但无登记册记录）——不删只 WARN（宁漏勿误）：db=$name"
      ev e2e_recycle.orphan kind=database name="$name"
    elif [[ "$(jq -r '.status' "$E2E_REGISTRY_DIR/$rid.json" 2>/dev/null)" == "recycled" ]]; then
      e2e_recycle_one "$rid" "$E2E_REGISTRY_DIR/$rid.json"   # 残留重试（幂等）
    fi
  done < <(e2e_enum_dbs)
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    rid="$(e2e_record_for_resource bucket "$name")"
    if [[ -z "$rid" ]]; then
      warn "孤儿资源（有 e2e 前缀但无登记册记录）——不删只 WARN（宁漏勿误）：bucket=$name"
      ev e2e_recycle.orphan kind=bucket name="$name"
    elif [[ "$(jq -r '.status' "$E2E_REGISTRY_DIR/$rid.json" 2>/dev/null)" == "recycled" ]]; then
      e2e_recycle_one "$rid" "$E2E_REGISTRY_DIR/$rid.json"
    fi
  done < <(e2e_enum_buckets)
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    rid="$(e2e_record_for_resource queue "$name")"
    if [[ -z "$rid" ]]; then
      warn "孤儿资源（有 e2e 前缀但无登记册记录）——不删只 WARN（宁漏勿误）：queue=$name"
      ev e2e_recycle.orphan kind=queue name="$name"
    fi
  done < <(e2e_enum_queues)
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    [[ "$name" =~ ^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$ ]] || continue
    if [[ ! -f "$E2E_REGISTRY_DIR/$name.json" ]]; then
      warn "孤儿产物目录（无登记册记录）——不删只 WARN（宁漏勿误）：$E2E_ARTIFACTS_ROOT/$name"
      ev e2e_recycle.orphan kind=artifacts name="$name"
    fi
  done < <(e2e_enum_artifacts)
}

# --- 机会式回收主过程（登记册驱动候选；调用方须持 stack 共享租约）-------------
e2e_recycle_pass() {
  local now window_sec f rid status pinned upd upd_epoch age
  now="$(e2e_now)"; window_sec=$(( E2E_RETENTION_WINDOW_DAYS * 86400 ))
  shopt -s nullglob
  local -a files=("$E2E_REGISTRY_DIR"/*.json)
  shopt -u nullglob
  for f in ${files[@]+"${files[@]}"}; do
    rid="$(jq -r '.runId' "$f" 2>/dev/null)" || continue
    status="$(jq -r '.status' "$f" 2>/dev/null)"
    pinned="$(jq -r '.pin.pinned // false' "$f" 2>/dev/null)"
    [[ "$pinned" == "true" ]] && continue                 # 钉住豁免窗口
    [[ "$status" == "recycled" ]] && continue             # 已回收（残留由孤儿扫描重试）
    upd="$(jq -r '.updatedAt' "$f" 2>/dev/null)"
    upd_epoch="$(e2e_iso_to_epoch "$upd")" || { warn "登记册时间不可解析，跳过（宁漏勿误）：$rid"; continue; }
    age=$(( now - upd_epoch ))
    if [[ "$status" == "running" ]]; then
      e2e_run_live "$rid" && continue                     # 活动容器：绝不删
      (( age < window_sec )) && continue                  # 启动中预留：保留
      # SIGKILL 残留（无活动容器 + 超窗）：标 aborted 后回收
      e2e_registry_merge "$rid" '. + {status:"aborted", updatedAt:$now}' --arg now "$(e2e_epoch_to_iso "$now")" || true
    else
      (( age < window_sec )) && continue                  # 窗口内保留
    fi
    e2e_recycle_one "$rid" "$f"
  done
  e2e_recycle_orphan_scan
}

# 机会式回收入口（explore 启动钩子 / 未来 cmd_ci 复用）：best-effort，失败不阻塞启动。
# 串行化回收者（e2e-recycle-<wt>）；每候选另取所有权锁。调用方须已持 stack-<wt> 共享租约。
e2e_recycle_cleanup() {
  e2e_recycle_config_validate
  local rc=0
  (
    trap 'lock_release_all' EXIT
    HELD_LOCKS=()   # 隔离：本回收过程只释放自己取得的回收锁/所有权锁，不动调用方持有的锁
    lock_acquire "e2e-recycle-$WT_SUFFIX" 15
    e2e_recycle_pass
  ) || rc=$?
  if (( rc != 0 )); then warn "机会式回收未完成（exit ${rc}，best-effort 不阻塞启动）"; fi
  return 0
}

# --- 钉住清单收集（原因 + 时长 + 到期标记；due 优先排序）----------------------
E2E_PINS_JSON="[]"
E2E_PINS_DUE_JSON="[]"
E2E_PIN_COUNT=0
E2E_PIN_DUE_COUNT=0
e2e_pins_collect() {
  local now f rid since expires since_e expires_e dur overdue odays track status reason
  now="$(e2e_now)"
  local tmp; tmp="$(mktemp)" || die 4 "无法创建钉住清单临时文件"
  shopt -s nullglob
  local -a files=("$E2E_REGISTRY_DIR"/*.json)
  shopt -u nullglob
  for f in ${files[@]+"${files[@]}"}; do
    [[ "$(jq -r '.pin.pinned // false' "$f" 2>/dev/null)" == "true" ]] || continue
    rid="$(jq -r '.runId' "$f")"; track="$(jq -r '.track' "$f")"; status="$(jq -r '.status' "$f")"
    reason="$(jq -r '.pin.reason // ""' "$f")"
    since="$(jq -r '.pin.since // ""' "$f")"; expires="$(jq -r '.pin.expires // ""' "$f")"
    since_e="$(e2e_iso_to_epoch "$since")" || since_e="$now"
    expires_e="$(e2e_iso_to_epoch "$expires")" || expires_e="$now"
    dur=$(( now - since_e )); (( dur < 0 )) && dur=0
    overdue=false; odays=0
    if (( now > expires_e )); then overdue=true; odays=$(( (now - expires_e) / 86400 )); fi
    jq -cn --arg rid "$rid" --arg track "$track" --arg status "$status" --arg reason "$reason" \
      --arg since "$since" --arg expires "$expires" --argjson dur "$dur" \
      --argjson overdue "$overdue" --argjson odays "$odays" \
      '{runId:$rid,track:$track,status:$status,reason:$reason,since:$since,expires:$expires,
        durationSeconds:$dur,overdue:$overdue,overdueDays:$odays}' >> "$tmp"
  done
  E2E_PINS_JSON="$(jq -s 'sort_by(.overdue) | reverse' "$tmp" 2>/dev/null || printf '[]')"
  E2E_PINS_DUE_JSON="$(printf '%s' "$E2E_PINS_JSON" | jq -c '[.[] | select(.overdue)]')"
  E2E_PIN_COUNT="$(printf '%s' "$E2E_PINS_JSON" | jq 'length')"
  E2E_PIN_DUE_COUNT="$(printf '%s' "$E2E_PINS_DUE_JSON" | jq 'length')"
  rm -f "$tmp"
}

# 清单输出：JSON 模式发 JSONL 事件（机器可解析）；人读表走 stderr（runs 同口径）
e2e_pins_emit_list() { # <event-name> <pins-array-json>
  local evname="$1" pins="$2"
  if (( JSON )); then
    jq -cn --arg ev "$evname" --argjson pins "$pins" '{event:$ev,count:($pins|length),pins:$pins}'
  fi
  note "钉住清单（${evname}，共 $(printf '%s' "$pins" | jq 'length') 项）："
  printf '%s' "$pins" | jq -r '.[] | "  \(.runId)  overdue=\(.overdue)  时长=\(.durationSeconds)s  原因=\(.reason)  到期=\(.expires)"' >&2
}

# explore 启动钉住门（#113）：超期强制复核 / 达上限 → 拒绝新 explore（exit 6）+ 清单。
# 纯登记册读，零引擎工作；在创建任何资源前调用（拒绝即零资源）。
e2e_pin_gate_explore() {
  e2e_recycle_config_validate
  e2e_pins_collect
  if (( E2E_PIN_DUE_COUNT > 0 )); then
    e2e_pins_emit_list "e2e_pins.due" "$E2E_PINS_DUE_JSON"
    e2e_pins_emit_list "e2e_pins.pending_review" "$E2E_PINS_JSON"
    die 6 "钉住超期 ${E2E_PIN_DUE_COUNT} 项——强制显式复核（**到期不自动删除**）：devenv e2e unpin <rid>（发现已过门禁登记 / --abandon --reason 显式放弃）或 devenv e2e pin <rid> --reason R 续钉。复核前拒绝新 explore。"
  fi
  if (( E2E_PIN_COUNT >= E2E_MAX_PINNED_RUNS )); then
    e2e_pins_emit_list "e2e_pins.pending_review" "$E2E_PINS_JSON"
    die 6 "每 worktree 钉住已达上限（${E2E_PIN_COUNT}/${E2E_MAX_PINNED_RUNS}）：复核待复核清单（devenv e2e pins 查询；unpin 解钉 / pin --reason 续钉）后重试。"
  fi
}

# ci 启动到期清单（#112 cmd_ci 复用）：advisory——输出 JSONL 到期清单，**不阻塞** ci
# （复现轨道质量门不被探索钉住复核 backlog 阻塞；强制复核门只在 explore 侧）。
e2e_pins_due_list() {
  e2e_pins_collect
  if (( E2E_PIN_DUE_COUNT > 0 )); then
    e2e_pins_emit_list "e2e_pins.due" "$E2E_PINS_DUE_JSON"
    warn "钉住超期 ${E2E_PIN_DUE_COUNT} 项——请显式复核（unpin / pin --reason）；到期不自动删除（ci 不因此阻塞）"
  fi
}

# --- 解钉判定：发现全部过门禁登记（登记册关联）--------------------------------
# 关联 = 缺陷记录 evidence URI 指向本 run 产物目录，或 gate.keySpaces/rounds 含本 run id
e2e_defect_links_run() { # <defect-file> <rid> → 0 关联 / 1 无
  local f="$1" rid="$2" dir=".artifacts/e2e/$rid" adir="$E2E_ARTIFACTS_ROOT/$rid"
  jq -e --arg rid "$rid" --arg dir "$dir" --arg adir "$adir" '
    ((.evidence // []) | any(.[].uri; (. == $dir) or startswith($dir + "/") or (. == $adir) or startswith($adir + "/")))
    or ((.reproducibility.gate.keySpaces // []) | index($rid) != null)
    or ((.reproducibility.gate.rounds // []) | any(.[].runId; . == $rid))
  ' "$f" >/dev/null 2>&1
}
# 过门禁登记 = 状态 reported/graduated/fixed/retired（retired 保留 gate 历史）且 gate 实测达标
e2e_defect_gate_registered() { # <defect-file> → 0 已登记 / 1 未
  jq -e '(.status as $s | ["reported","graduated","fixed","retired"] | index($s) != null)
    and (.reproducibility.gate.allFailed == true)
    and ((.reproducibility.gate.attempts // 0) >= 1)' "$f" >/dev/null 2>&1
}
# 发现判定三态（review2 P7）：区分「无发现」与「不可判定」。
#   none       无失败发现（run.json 完好 + stats.unexpected=0 + run 未失败）
#   count:<n>  有 n 个失败发现（run.json 完好；run 失败但计数为 0 时按 ≥1 计）
#   unknown    **不可判定**（run.json 缺失/损坏/stats 不可解析）——证据不可读时
#              不得把「读不到」说成「没有」（旧实现把缺失/损坏当无发现 → 可解钉）
e2e_run_findings_state() { # <rid> → stdout: none | count:<n> | unknown
  local rid="$1" rj="$E2E_ARTIFACTS_ROOT/$rid/run.json" u st
  [[ -f "$rj" ]] || { printf 'unknown'; return 0; }
  u="$(jq -r '(.stats.unexpected // 0)' "$rj" 2>/dev/null)" || { printf 'unknown'; return 0; }
  st="$(jq -r '(.status // "")' "$rj" 2>/dev/null)" || { printf 'unknown'; return 0; }
  [[ "$u" =~ ^[0-9]+$ ]] || { printf 'unknown'; return 0; }
  if (( u > 0 )); then printf 'count:%s' "$u"; return 0; fi
  if [[ "$st" == "failed" ]]; then printf 'count:1'; return 0; fi
  printf 'none'
}

e2e_run_had_findings() { # <rid> → 0 有失败发现 / 1 无 / 2 不可判定（保守：不确定按有）
  local st; st="$(e2e_run_findings_state "$1")"
  case "$st" in
    none) return 1 ;;
    unknown) return 2 ;;
    *) return 0 ;;
  esac
}

# 钉住 run 计数（**保守**：登记册损坏计为不可判定，不得当「无钉住」）
# 输出：<可判定钉住数> <不可判定登记册数>
e2e_pins_guard_count() {
  local f n=0 unknown=0
  shopt -s nullglob
  local -a files=("$E2E_REGISTRY_DIR"/*.json)
  shopt -u nullglob
  for f in ${files[@]+"${files[@]}"}; do
    if ! jq -e . "$f" >/dev/null 2>&1; then unknown=$((unknown + 1)); continue; fi
    [[ "$(jq -r '.pin.pinned // false' "$f" 2>/dev/null)" == "true" ]] && n=$((n + 1))
  done
  printf '%s %s' "$n" "$unknown"
}

# --- 命令面 -------------------------------------------------------------------
cmd_e2e_pins() { # 钉住清单查询（原因 + 时长 + 到期标记；只读）
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e pins）"
  e2e_recycle_config_validate
  e2e_pins_collect
  if (( JSON )); then
    jq -cn --argjson pins "$E2E_PINS_JSON" --argjson cap "$E2E_MAX_PINNED_RUNS" \
      --argjson count "$E2E_PIN_COUNT" --argjson due "$E2E_PIN_DUE_COUNT" \
      '{command:"e2e",subcommand:"pins",status:"ok",exitCode:0,pins:$pins,cap:$cap,pinnedCount:$count,dueCount:$due}'
    return 0
  fi
  e2e_pins_emit_list "e2e_pins.list" "$E2E_PINS_JSON"
  note "钉住 ${E2E_PIN_COUNT}/${E2E_MAX_PINNED_RUNS}（超期 ${E2E_PIN_DUE_COUNT}）；窗口 ${E2E_RETENTION_WINDOW_DAYS} 天 / 超期 ${E2E_PIN_EXPIRY_DAYS} 天"
}

cmd_e2e_pin() { # 续钉 / 重新钉住（记原因）：e2e pin <rid> --reason R [--by WHO]
  local rid="" reason="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --reason) [[ $# -ge 2 ]] || die 2 "--reason 需要值"; reason="$2"; shift 2 ;;
      --by) [[ $# -ge 2 ]] || die 2 "--by 需要值"; by="$2"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e pin <rid> --reason R [--by WHO]）" ;;
      *) [[ -z "$rid" ]] || die 2 "多余参数：$1"; rid="$1"; shift ;;
    esac
  done
  [[ -n "$rid" ]] || die 2 "缺 run id（用法：e2e pin <rid> --reason R）"
  e2e_run_id_validate "$rid"
  [[ -n "$reason" ]] || die 2 "缺 --reason（续钉/重新钉住必须记原因）"
  [[ -n "${reason// /}" ]] || die 2 "--reason 不得为空白"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"
  local reg="$E2E_REGISTRY_DIR/$rid.json"
  [[ -f "$reg" ]] || die 8 "run 不在登记册：${rid}（无登记册记录不得钉住）"
  [[ "$(jq -r '.status' "$reg")" != "recycled" ]] || die 8 "run 已回收（资源已删）：${rid}——无法钉住"
  e2e_recycle_config_validate
  # 与回收者串行化（防解钉/续钉写登记册时回收者并发删除同一 run）；不触引擎，不取栈租约
  lock_acquire "e2e-recycle-$WT_SUFFIX" 60
  local now expires now_iso pinned
  now="$(e2e_now)"; expires=$(( now + E2E_PIN_EXPIRY_DAYS * 86400 )); now_iso="$(e2e_epoch_to_iso "$now")"
  pinned="$(jq -r '.pin.pinned // false' "$reg")"
  local action="pin" since="$now_iso"
  if [[ "$pinned" == "true" ]]; then
    action="renew"; since="$(jq -r '.pin.since' "$reg")"   # 续钉保留原始 since（总时长可见）
  fi
  e2e_registry_merge "$rid" \
    '.pin = ((.pin // {}) + {pinned:true,reason:$reason,since:$since,expires:$expires,by:$by,
       unpinnedAt:null,unpinReason:null,abandoned:null,
       history:((.pin.history // []) + [{at:$at,by:$by,action:$action,reason:$reason}])})
     | .updatedAt=$at' \
    --arg reason "$reason" --arg since "$since" --arg expires "$(e2e_epoch_to_iso "$expires")" \
    --arg by "$by" --arg at "$now_iso" --arg action "$action" \
    || die 4 "钉住状态写入失败：$rid"
  ev e2e_pin.renewed runId="$rid" action="$action" expires="$(e2e_epoch_to_iso "$expires")"
  note "已${action}（记原因）：$rid —— ${reason}（到期 $(e2e_epoch_to_iso "$expires")）"
  final ok 0 runId="$rid" action="$action" reason="$reason" expires="$(e2e_epoch_to_iso "$expires")"
}

cmd_e2e_unpin() { # 解钉：e2e unpin <rid> [--abandon --reason R] [--by WHO]
  local rid="" abandon=0 reason="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --abandon) abandon=1; shift ;;
      --reason) [[ $# -ge 2 ]] || die 2 "--reason 需要值"; reason="$2"; shift 2 ;;
      --by) [[ $# -ge 2 ]] || die 2 "--by 需要值"; by="$2"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e unpin <rid> [--abandon --reason R] [--by WHO]）" ;;
      *) [[ -z "$rid" ]] || die 2 "多余参数：$1"; rid="$1"; shift ;;
    esac
  done
  [[ -n "$rid" ]] || die 2 "缺 run id（用法：e2e unpin <rid> [--abandon --reason R]）"
  e2e_run_id_validate "$rid"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"
  local reg="$E2E_REGISTRY_DIR/$rid.json"
  [[ -f "$reg" ]] || die 8 "run 不在登记册：$rid"
  [[ "$(jq -r '.status' "$reg")" != "recycled" ]] || die 8 "run 已回收：${rid}——无需解钉"
  [[ "$(jq -r '.pin.pinned // false' "$reg")" == "true" ]] || die 8 "run 未钉住：${rid}（已解钉或本不钉住）"
  # 与回收者串行化（防解钉写登记册时回收者并发删除同一 run）；不触引擎，不取栈租约
  lock_acquire "e2e-recycle-$WT_SUFFIX" 60
  local now now_iso unpin_reason defects_json="[]"
  now="$(e2e_now)"; now_iso="$(e2e_epoch_to_iso "$now")"
  if (( abandon )); then
    [[ -n "$reason" ]] || die 2 "显式放弃必须 --reason（记原因）"
    [[ -n "${reason// /}" ]] || die 2 "--reason 不得为空白"
    unpin_reason="abandoned: $reason"
    e2e_registry_merge "$rid" \
      '.pin = (.pin + {pinned:false,unpinnedAt:$at,unpinReason:$r,
         abandoned:{at:$at,by:$by,reason:$reason},
         history:(.pin.history + [{at:$at,by:$by,action:"unpin",reason:$r}])})
       | .updatedAt=$at' \
      --arg at "$now_iso" --arg by "$by" --arg reason "$reason" --arg r "$unpin_reason" \
      || die 4 "解钉状态写入失败：$rid"
    ev e2e_pin.unpinned runId="$rid" mode=abandon reason="$reason"
    note "已显式放弃解钉（记原因）：$rid —— ${reason}；数据环境 + 产物转入保留窗口（${E2E_RETENTION_WINDOW_DAYS} 天）"
    final ok 0 runId="$rid" mode=abandon reason="$reason"
    return 0
  fi
  # 登记路径：发现全部过门禁登记（关联缺陷记录核对）
  local f id
  local -a registered=() unregistered=()
  shopt -s nullglob
  local -a dfiles=("$E2E_LIFECYCLE_DIR"/defects/DEF-*.json)
  shopt -u nullglob
  for f in ${dfiles[@]+"${dfiles[@]}"}; do
    e2e_defect_links_run "$f" "$rid" || continue
    id="$(jq -r '.id' "$f")"
    if e2e_defect_gate_registered "$f"; then registered+=("$id"); else unregistered+=("$id"); fi
  done
  if (( ${#unregistered[@]} > 0 )); then
    die 8 "关联缺陷未过门禁登记（${unregistered[*]}）——发现尚未稳定登记，不得解钉；先 devenv e2e report 登记，或 --abandon --reason 显式放弃"
  fi
  # 「全部发现已登记」必须**可证明**（review2 P7）：旧口径只要有一条登记就放行，
  # 发现数明显多于登记数也只是 WARN（bot 实测 unexpected=2 / registered=1 → 仍解钉）。
  # 新口径：发现数 ≤ 已登记缺陷数方为「全部登记」；证据不可判定（run.json 缺失/
  # 损坏）一律保持钉住——解钉只剩 `--abandon --reason`（显式人工放弃）一条路。
  local fstate findings_count=0
  fstate="$(e2e_run_findings_state "$rid")"
  if [[ "$fstate" == "unknown" ]]; then
    die 8 "run 证据不可判定（run.json 缺失或损坏：$E2E_ARTIFACTS_ROOT/$rid/run.json）——不得以「无发现」解钉；补跑取证或 --abandon --reason 显式放弃"
  fi
  if [[ "$fstate" == count:* ]]; then
    findings_count="${fstate#count:}"
    if (( ${#registered[@]} < findings_count )); then
      die 8 "「全部发现已登记」不可证明：发现数 ${findings_count} > 已登记缺陷数 ${#registered[@]}——不得解钉；先 devenv e2e report 登记剩余发现，或 --abandon --reason 显式放弃"
    fi
    unpin_reason="findings-registered: ${registered[*]}"
    defects_json="$(printf '%s\n' ${registered[@]+"${registered[@]}"} | jq -R -s 'split("\n") | map(select(length > 0))')"
  elif (( ${#registered[@]} > 0 )); then
    unpin_reason="findings-registered: ${registered[*]}"
    defects_json="$(printf '%s\n' ${registered[@]+"${registered[@]}"} | jq -R -s 'split("\n") | map(select(length > 0))')"
  else
    unpin_reason="no-findings（绿跑，无发现需登记）"
  fi
  e2e_registry_merge "$rid" \
    '.pin = (.pin + {pinned:false,unpinnedAt:$at,unpinReason:$r,registeredDefects:$defects,
       history:(.pin.history + [{at:$at,by:$by,action:"unpin",reason:$r}])})
     | .updatedAt=$at' \
    --arg at "$now_iso" --arg by "$by" --arg r "$unpin_reason" --argjson defects "$defects_json" \
    || die 4 "解钉状态写入失败：$rid"
  ev e2e_pin.unpinned runId="$rid" mode=registered reason="$unpin_reason"
  note "已解钉（发现登记核对通过）：$rid —— ${unpin_reason}；数据环境 + 产物转入保留窗口（${E2E_RETENTION_WINDOW_DAYS} 天）"
  final ok 0 runId="$rid" mode=registered reason="$unpin_reason"
}

cmd_e2e_recycle() { # 显式机会式回收（与 explore/ci 启动钩子同一函数）：e2e recycle
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e recycle）"
  lease_acquire "stack-$WT_SUFFIX" 120
  require_services db redis rustfs
  e2e_recycle_cleanup
  e2e_pins_due_list
  final ok 0 windowDays="$E2E_RETENTION_WINDOW_DAYS"
}