#!/usr/bin/env bash
# 时间解析工具（#75 评审 Standards 4：此前 reclaim.sh 与验收 harness 各维护
# 一份 civil-date/ISO→epoch 算法，易随平台语义漂移——此处单一实现，两处共用）。
#
# reclaim_iso_epoch <ISO8601>：输出 Unix epoch 秒；无法解析则输出空串。
# 实现说明：days-from-civil（Howard Hinnant 公式）——纯 POSIX awk 可算，
# 不依赖 GNU date -d（macOS BSD date 无此选项），也不依赖 awk mktime（BSD 无）。
reclaim_iso_epoch() {
  local iso="${1:-}"
  [[ -n "$iso" ]] || return 0
  local civil="${RECLAIM_CIVIL_AWK:-}"
  if [[ -z "$civil" || ! -f "$civil" ]]; then
    civil="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/civil-date.awk"
  fi
  awk -f "$civil" -v iso="$iso" /dev/null 2>/dev/null
}
