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
  awk -v iso="$iso" '
    function dfc(y, m, d,   era, yoe, doy, doe) {
      y -= (m <= 2); era = int((y >= 0 ? y : y - 399) / 400); yoe = y - era * 400
      doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
      doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
      return era * 146097 + doe - 719468
    }
    BEGIN {
      if (length(iso) < 19) { print ""; exit }
      y = substr(iso, 1, 4) + 0; mo = substr(iso, 6, 2) + 0; d = substr(iso, 9, 2) + 0
      h = substr(iso, 12, 2) + 0; mi = substr(iso, 15, 2) + 0; s = substr(iso, 18, 2) + 0
      if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 61) { print ""; exit }
      print dfc(y, mo, d) * 86400 + h * 3600 + mi * 60 + s
    }' 2>/dev/null
}
