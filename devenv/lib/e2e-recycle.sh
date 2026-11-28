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