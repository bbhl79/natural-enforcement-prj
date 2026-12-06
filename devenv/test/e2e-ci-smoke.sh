#!/usr/bin/env bash
# ============================================================================
# e2e ci 判定矩阵真跑冒烟/敏感性演练（#112；Spec-e2e §7 验收项 5/6/8 的可复用脚本）
#
# 真实引擎演练（opt-in，需 ./devenv/devenv doctor 通过 + devenv up）：
#   baseline    基线：devenv ci 判绿（DEF-0001 预期失败且签名匹配，exit 0 可见失败用例）
#   infra       停 per-run api 制造基础设施错误 → 判红 exit 4（branch=infrastructure）
#   weaken      弱化断言（预期状态码 400→500）→ 判红 exit 4（signature-mismatch）
#   wording     合法重构只改断言消息措辞 → 仍判绿 exit 0（签名不绑定消息文本）
#   locator     临时 UI 夹具（元素找不到）→ 判红 exit 4 +「待判断」标记
#   confirm-fix 临时 api 修复（纯空白名拒绝）→ confirm-fix 真跑 expect=pass → fixed
#               → devenv ci 真绿 → **全量还原**（DEF-0001 必须保持 graduated/unfixed，
#               它是 #116/#117 的稳定夹具；永久修复 + 单测归 #117 项 8）
#   all         依次执行全部演练（每步还原后再进行下一步）
#
# 证据：$EVIDENCE_DIR（默认 .artifacts/112-e2e-ci-smoke/<演练>/），每步 .out/.err/.exitcode；
# run 产物按 run 组织在 .artifacts/e2e/<run-id>/（ci-verdict.json 是逐条判定证据）。
# 用法：bash devenv/test/e2e-ci-smoke.sh <baseline|infra|weaken|wording|locator|confirm-fix|all>
# ============================================================================
set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"
DEVENV="./devenv/devenv"
EVIDENCE_DIR="${E2E_CI_SMOKE_EVIDENCE:-$REPO_ROOT/.artifacts/112-e2e-ci-smoke}"
CASE_REL="apps/e2e/tests/repro/def-0001.spec.ts"
RECORD_REL="apps/e2e/defects/DEF-0001.json"
SERVICE_REL="apps/api/src/enforcement-point/enforcement-point.service.ts"
DRILL_CASE="apps/e2e/tests/repro/ui-locator-drill.spec.ts"

mkdir -p "$EVIDENCE_DIR"

capture() { # <label> <cmd...> → 捕获 .out/.err/.exitcode，返回该命令退出码
  local label="$1"; shift
  local dir="$EVIDENCE_DIR/$label"
  mkdir -p "$dir"
  local rc=0
  printf '%s\n' "$*" > "$dir/command.txt"
  "$@" > "$dir/out.jsonl" 2> "$dir/err.log" || rc=$?
  printf '%s\n' "$rc" > "$dir/exitcode"
  printf '[smoke] %s → exit %s（证据 %s）\n' "$label" "$rc" "$dir" >&2
  return "$rc"
}

verdict_of() { # <label> → 该 run 的 ci-verdict.json 路径（从终值事件取 runId）
  local label="$1" rid
  rid="$(jq -rs '[.[] | select(.command=="ci")][0].runId // empty' "$EVIDENCE_DIR/$label/out.jsonl" 2>/dev/null || true)"
  [[ -n "$rid" ]] || return 1
  printf '%s/.artifacts/e2e/%s/ci-verdict.json' "$REPO_ROOT" "$rid"
}

expect_rc() { # <label> <expected-rc>
  local label="$1" want="$2" got
  got="$(cat "$EVIDENCE_DIR/$label/exitcode")"
  if [[ "$got" == "$want" ]]; then
    printf 'PASS: %s exit=%s\n' "$label" "$got"
  else
    printf 'FAIL: %s exit=%s（期望 %s）—— %s\n' "$label" "$got" "$want" "$(tail -3 "$EVIDENCE_DIR/$label/err.log")"
    return 1
  fi
}

expect_branch() { # <label> <branch>
  local label="$1" want="$2" vf got
  vf="$(verdict_of "$label")" || { printf 'FAIL: %s 无 ci-verdict.json\n' "$label"; return 1; }
  got="$(jq -r '[.cases[].branch] | join(",")' "$vf")"
  if [[ "$got" == *"$want"* ]]; then
    printf 'PASS: %s branch=%s\n' "$label" "$got"
  else
    printf 'FAIL: %s branch=%s（期望含 %s）\n' "$label" "$got" "$want"
    return 1
  fi
}

restore_case() { git checkout -- "$CASE_REL" 2>/dev/null || true; }

drill_baseline() {
  capture baseline "$DEVENV" --json ci --run-id "ci-smoke-base-$(date +%s)" || true
  expect_rc baseline 0
  expect_branch baseline expected-fail-match
  grep -q '签名匹配' "$EVIDENCE_DIR/baseline/err.log" \
    && printf 'PASS: baseline 判绿输出可见失败用例与签名匹配\n' \
    || { printf 'FAIL: baseline 可见性\n'; return 1; }
}

drill_infra() {
  local rid="ci-smoke-infra-$(date +%s)" cid health
  mkdir -p "$EVIDENCE_DIR/infra"
  printf '%s\n' "$DEVENV --json ci --run-id ${rid}（api 健康后立即 docker stop -t 0）" > "$EVIDENCE_DIR/infra/command.txt"
  "$DEVENV" --json ci --run-id "$rid" > "$EVIDENCE_DIR/infra/out.jsonl" 2> "$EVIDENCE_DIR/infra/err.log" &
  local pid=$! stopped=0
  # 持续轮询直到 ci 进程结束（引擎慢时起栈窗口可达数分钟；固定次数会在 api 健康前耗尽）
  while kill -0 "$pid" 2>/dev/null; do
    cid="$(docker ps --filter "label=devenv.e2e.run-id=$rid" --filter "label=com.docker.compose.service=api" --format '{{.ID}}' 2>/dev/null || true)"
    if [[ -n "$cid" ]]; then
      health="$(docker inspect "$cid" --format '{{.State.Health.Status}}' 2>/dev/null || true)"
      if [[ "$health" == "healthy" ]]; then
        docker stop -t 0 "$cid" > "$EVIDENCE_DIR/infra/stopped-container.txt" 2>&1 || true
        stopped=1
        break
      fi
    fi
    sleep 2
  done
  local rc=0
  wait "$pid" || rc=$?
  printf '%s\n' "$rc" > "$EVIDENCE_DIR/infra/exitcode"
  printf '[smoke] infra → exit %s（停服 %s）\n' "$rc" "$stopped" >&2
  (( stopped == 1 )) || { printf 'FAIL: infra 未能停到 per-run api（演练无效）\n'; return 1; }
  expect_rc infra 4
  expect_branch infra infrastructure
}

drill_weaken() {
  # 弱化断言：预期状态码 400 → 500（语义标记 expected 不符 → 红）
  mkdir -p "$EVIDENCE_DIR"
  sed -i.bak 's/\.toBe(400)/.toBe(500)/' "$CASE_REL" && rm -f "$CASE_REL.bak"
  grep -q 'toBe(500)' "$CASE_REL" || { printf 'FAIL: weaken 断言未改\n'; restore_case; return 1; }
  cp "$CASE_REL" "$EVIDENCE_DIR/weaken-case.ts"
  capture weaken "$DEVENV" --json ci --run-id "ci-smoke-weaken-$(date +%s)" || true
  restore_case
  expect_rc weaken 4
  expect_branch weaken signature-mismatch
}

drill_wording() {
  # 合法重构：只改断言自定义消息措辞（三要素不变 → 仍判绿）
  mkdir -p "$EVIDENCE_DIR"
  sed -i.bak 's|"P0/GAP-PT-NAME-01/point-name-nonblank"|"点位名称不得为纯空白（措辞重构演练）"|' "$CASE_REL" && rm -f "$CASE_REL.bak"
  grep -q '措辞重构演练' "$CASE_REL" || { printf 'FAIL: wording 措辞未改\n'; restore_case; return 1; }
  cp "$CASE_REL" "$EVIDENCE_DIR/wording-case.ts"
  capture wording "$DEVENV" --json ci --run-id "ci-smoke-wording-$(date +%s)" || true
  restore_case
  expect_rc wording 0
  expect_branch wording expected-fail-match
}

drill_locator() {
  mkdir -p "$EVIDENCE_DIR"
  cat > "$DRILL_CASE" <<'TS'
// 临时 UI 定位演练夹具（#112 验收敏感性实证；演练后移除，不入缺陷账本）
import { expect, test } from '@playwright/test'

test('UI 定位演练：元素找不到（临时夹具）', async ({ page }) => {
  await page.goto(process.env.E2E_WEB_BASE_URL ?? 'http://web:4173')
  await page.locator('#nonexistent-element-112').click({ timeout: 5000 })
  expect(true).toBe(true)
})
TS
  capture locator "$DEVENV" --json ci --run-id "ci-smoke-locator-$(date +%s)" || true
  rm -f "$DRILL_CASE"
  expect_rc locator 4
  expect_branch locator locator
  grep -q '需要人判断是 UI 改版还是缺陷' "$EVIDENCE_DIR/locator/err.log" \
    && printf 'PASS: locator 带「待判断」标记\n' \
    || { printf 'FAIL: locator 待判断标记缺失\n'; return 1; }
}

drill_confirm_fix() {
  mkdir -p "$EVIDENCE_DIR/confirm-fix"
  cp "$CASE_REL" "$EVIDENCE_DIR/confirm-fix/case-before.ts"
  cp "$RECORD_REL" "$EVIDENCE_DIR/confirm-fix/record-before.json"
  cp "$SERVICE_REL" "$EVIDENCE_DIR/confirm-fix/service-before.ts"
  # 临时 api 修复（演练用；永久修复 + 单测归 #117 项 8）：纯空白名拒绝 → 400
  sed -i.bak "s|import { ConflictException, Injectable } from '@nestjs/common'|import { BadRequestException, ConflictException, Injectable } from '@nestjs/common'|" "$SERVICE_REL" && rm -f "$SERVICE_REL.bak"
  awk '{print}
    /async create\(dto: CreateEnforcementPointDto\)/ {
      print "    // 【#112 临时演练修复，验收后还原；永久修复 + 单测归 #117 项 8】"
      print "    if (dto.name.trim().length === 0) {"
      print "      throw new BadRequestException(\"name 不得为纯空白\")"
      print "    }"
    }' "$SERVICE_REL" > "$SERVICE_REL.drill" && mv "$SERVICE_REL.drill" "$SERVICE_REL"
  grep -q 'BadRequestException' "$SERVICE_REL" || { printf 'FAIL: confirm-fix 临时修复未注入\n'; restore_all; return 1; }
  cp "$SERVICE_REL" "$EVIDENCE_DIR/confirm-fix/service-drill.ts"

  capture confirm-fix-run "$DEVENV" --json e2e confirm-fix DEF-0001 --run-id "ci-smoke-fix-$(date +%s)" --by ci-smoke || true
  local rc
  rc="$(cat "$EVIDENCE_DIR/confirm-fix-run/exitcode")"
  if [[ "$rc" != 0 ]]; then
    printf 'FAIL: confirm-fix exit=%s —— %s\n' "$rc" "$(tail -3 "$EVIDENCE_DIR/confirm-fix-run/err.log")"
    restore_all
    return 1
  fi
  printf 'PASS: confirm-fix exit=0\n'
  cp "$CASE_REL" "$EVIDENCE_DIR/confirm-fix/case-after.ts"
  cp "$RECORD_REL" "$EVIDENCE_DIR/confirm-fix/record-after.json"
  if grep -q 'test.fail()' "$CASE_REL"; then printf 'FAIL: 注解未摘除\n'; restore_all; return 1; fi
  printf 'PASS: 预期失败注解已摘除（精确行匹配）\n'
  if [[ "$(jq -r '.status' "$RECORD_REL")" != "fixed" ]]; then printf 'FAIL: 记录未转 fixed\n'; restore_all; return 1; fi
  printf 'PASS: 记录转 fixed（fix=%s）\n' "$(jq -c '.fix' "$RECORD_REL")"

  capture confirm-fix-ci "$DEVENV" --json ci --run-id "ci-smoke-fixed-$(date +%s)" || true
  expect_rc confirm-fix-ci 0 || { restore_all; return 1; }
  expect_branch confirm-fix-ci evergreen-pass || { restore_all; return 1; }

  # 全量还原（DEF-0001 必须保持 graduated/unfixed —— #116/#117 稳定夹具）
  restore_all
  capture confirm-fix-restored "$DEVENV" --json ci --run-id "ci-smoke-restored-$(date +%s)" || true
  expect_rc confirm-fix-restored 0 || return 1
  expect_branch confirm-fix-restored expected-fail-match || return 1
  if [[ "$(jq -r '.status' "$RECORD_REL")" != "graduated" ]]; then printf 'FAIL: 还原后记录非 graduated\n'; return 1; fi
  printf 'PASS: 全量还原（api + 记录 + 用例回到 graduated/unfixed 基线，ci 仍判绿）\n'
}

restore_all() {
  git checkout -- "$SERVICE_REL" "$CASE_REL" "$RECORD_REL" 2>/dev/null || true
  rm -f "$DRILL_CASE"
  "$DEVENV" e2e registry rebuild > "$EVIDENCE_DIR/registry-rebuild.out" 2> "$EVIDENCE_DIR/registry-rebuild.err" || true
}

main() {
  local what="${1:-all}"
  case "$what" in
    baseline) drill_baseline ;;
    infra) drill_infra ;;
    weaken) drill_weaken ;;
    wording) drill_wording ;;
    locator) drill_locator ;;
    confirm-fix) drill_confirm_fix ;;
    all)
      drill_baseline
      drill_infra
      drill_weaken
      drill_wording
      drill_locator
      drill_confirm_fix
      ;;
    *) printf '用法：bash devenv/test/e2e-ci-smoke.sh <baseline|infra|weaken|wording|locator|confirm-fix|all>\n' >&2; exit 2 ;;
  esac
}

main "$@"