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
    # 所有权锁防同 id 新 run 竞态；recycle-held 标记使其不计入并发上限
    lock_acquire "e2e-owner-$WT_SUFFIX-$rid" 2
    touch "$LOCK_ROOT/e2e-owner-$WT_SUFFIX-$rid.lock/recycle-held"
    local db bucket queue project network artdir
    db="$(jq -r '.database' "$f")"; bucket="$(jq -r '.bucket' "$f")"
    queue="$(jq -r '.queue' "$f")"; project="$(jq -r '.project' "$f")"
    network="$(jq -r '.network' "$f")"; artdir="$(jq -r '.artifactsDir' "$f")"
    # 删除双条件·第一条件：e2e 专属前缀 AND 与 run id 派生名一致（防篡改记录指向开发资源）
    if [[ "$db" != e2e_* || "$db" != "$(e2e_db_name "$rid")" ]] \
      || [[ "$bucket" != e2e-* || "$bucket" != "$(e2e_bucket_name "$rid")" ]] \
      || [[ "$queue" != "$(e2e_queue_name "$rid")" ]] \
      || [[ "$project" != "${PROJECT_NAME}-e2e-${rid}" ]]; then
      warn "回收跳过（双条件不满足：资源名缺 e2e 前缀或与 run id 派生名不符，宁漏勿误）：$rid（db=$db bucket=$bucket）"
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
  if (( rc != 0 )); then warn "回收跳过/失败（best-effort，所有权锁占用或引擎错误）：$rid（exit ${rc}）"; fi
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
    lock_acquire "e2e-recycle-$WT_SUFFIX" 15
    e2e_recycle_pass
  ) || rc=$?
  if (( rc != 0 )); then warn "机会式回收未完成（exit ${rc}，best-effort 不阻塞启动）"; fi
  return 0
}