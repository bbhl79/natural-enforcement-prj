# 共享的 civil-date / ISO8601→epoch 实现（#75 评审 Standards 4：此前
# reclaim.sh 的分类器内联一份、lib/timeutil.sh 又一份——「单一实现」名不副实）。
# 本文件只含函数定义（无副作用的 BEGIN 除外）；两处使用者：
#   1) 分类器：awk -f <(cat 本文件 + 分类器主程序) ——函数直接可用
#   2) bash 侧 reclaim_iso_epoch：awk -f 本文件 -v iso=... ——BEGIN 输出 epoch
# 实现：days-from-civil（Howard Hinnant 公式）——纯 POSIX awk 可算，不依赖
# GNU date -d（macOS BSD date 无此选项），也不依赖 awk mktime（BSD 无）。
function days_from_civil(y, m, d,   era, yoe, doy, doe) {
  y -= (m <= 2)
  era = int((y >= 0 ? y : y - 399) / 400)
  yoe = y - era * 400
  doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
  doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
  return era * 146097 + doe - 719468
}
function iso_epoch(iso,   y, mo, d, h, mi, s) {
  if (length(iso) < 19) return ""
  y = substr(iso, 1, 4) + 0; mo = substr(iso, 6, 2) + 0; d = substr(iso, 9, 2) + 0
  h = substr(iso, 12, 2) + 0; mi = substr(iso, 15, 2) + 0; s = substr(iso, 18, 2) + 0
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 61) return ""
  return days_from_civil(y, mo, d) * 86400 + h * 3600 + mi * 60 + s
}
BEGIN {
  # CLI 模式（-v iso=...）：直接输出 epoch；未给 iso 时不产出（供分类器复用）
  if (iso != "") print iso_epoch(iso)
}
