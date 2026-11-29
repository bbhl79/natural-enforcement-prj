#!/usr/bin/env bash
# ============================================================================
# e2e 防降级校验聚合与退役/重排离线测试（#116）——不访问真实引擎
#
# 覆盖（Spec-e2e §8 防降级校验 / §9 退役 / §4 编号机械重排）：
#   1. diff 级（纯 git，mini-repo）：删记录无条件红 / 删用例须伴随退役 /
#      重命名旧路径按删处理 / 基线不可解析 → 2 / 合法退役删除 → 绿
#   2. verify 聚合（mock docker + fake-cli）：违规 → 7 + 类别 / 全绿 → 0 + 注册表重建
#   3. retire 命令面：缺 reason → 2 / 合法退役 → 0 + D 用例 + W 记录 / 已退役 → 8
#   4. renumber 命令面：合法重排 → 0 + W/D / 非法记录 → 10
#   5. 洗白路径：生命周期绿但 diff 级红（删账+重排编号唯有 diff 闸能抓）
#
# 接缝：命令面（devenv verify / e2e retire / e2e renumber）+ 宿主桥函数
# （e2e_verify_diff_against / e2e_verify_removed_path 直接调用，纯 git 零容器）。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX=$(mktemp -d /tmp/devenv-e2e-verify.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# Part 1: diff 级（纯 git，mini-repo；直接 source 宿主桥函数）
# ---------------------------------------------------------------------------
MINI="$SANDBOX/mini-git"
mkdir -p "$MINI/apps/e2e/defects" "$MINI/apps/e2e/tests/repro"
git -C "$MINI" init -q
git -C "$MINI" config user.email "offline@test"
git -C "$MINI" config user.name "offline"

# 基线 commit：一条 graduated 记录 + 用例
printf '{"id":"DEF-0001","status":"graduated"}\n' > "$MINI/apps/e2e/defects/DEF-0001.json"
printf '// defect: DEF-0001\ntest("x", () => {})\n' > "$MINI/apps/e2e/tests/repro/def-0001.spec.ts"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "baseline: graduated DEF-0001"
BASE_SHA="$(git -C "$MINI" rev-parse HEAD)"

# source 宿主桥（只需 e2e-verify.sh 的 diff 函数；依赖 output.sh 的 die/note）
# 设置 REPO_ROOT 指向 mini-repo（diff 函数用 git -C "$REPO_ROOT"）
ORIG_REPO_ROOT="$REPO_ROOT"
REPO_ROOT="$MINI"
# shellcheck source=../lib/output.sh
source "$ORIG_REPO_ROOT/devenv/lib/output.sh"
# shellcheck source=../lib/e2e-verify.sh
source "$ORIG_REPO_ROOT/devenv/lib/e2e-verify.sh"

# T1: 删记录 → 无条件红（exit 7）
git -C "$MINI" rm -q apps/e2e/defects/DEF-0001.json
git -C "$MINI" commit -qm "delete record (laundering attempt)"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 7 )); then pass "T1 diff 级：删缺陷记录无条件红 → 7"; else fail "T1 diff 级删记录" "期望 7 实际 $rc"; fi

# T2: 删用例但记录非 retired → 红
git -C "$MINI" reset -q --hard "$BASE_SHA"
git -C "$MINI" rm -q apps/e2e/tests/repro/def-0001.spec.ts
git -C "$MINI" commit -qm "delete case without retire"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 7 )); then pass "T2 diff 级：删用例未伴随退役 → 7"; else fail "T2 diff 级删用例" "期望 7 实际 $rc"; fi

# T3: 删用例且记录 retired → 绿
git -C "$MINI" reset -q --hard "$BASE_SHA"
printf '{"id":"DEF-0001","status":"retired"}\n' > "$MINI/apps/e2e/defects/DEF-0001.json"
git -C "$MINI" rm -q apps/e2e/tests/repro/def-0001.spec.ts
git -C "$MINI" add -A
git -C "$MINI" commit -qm "retire + delete case (legal)"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 0 )); then pass "T3 diff 级：退役后删用例 → 绿"; else fail "T3 diff 级合法退役" "期望 0 实际 $rc"; fi

# T4: 重命名（R*）旧路径按删处理 → 红
git -C "$MINI" reset -q --hard "$BASE_SHA"
git -C "$MINI" mv apps/e2e/defects/DEF-0001.json apps/e2e/defects/DEF-0001.json.bak
git -C "$MINI" commit -qm "rename record (move-out)"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 7 )); then pass "T4 diff 级：重命名旧路径按删处理 → 7"; else fail "T4 diff 级重命名" "期望 7 实际 $rc"; fi

# T5: 基线不可解析 → die 2（显式错误，绝不静默跳过）
git -C "$MINI" reset -q --hard "$BASE_SHA"
rc=0
(e2e_verify_diff_against "nonexistent-ref-xyz") 2>/dev/null || rc=$?
if (( rc == 2 )); then pass "T5 diff 级：基线不可解析 → 2"; else fail "T5 diff 级非法基线" "期望 2 实际 $rc"; fi

# T6: 无变更 → 绿
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 0 )); then pass "T6 diff 级：无变更 → 绿"; else fail "T6 diff 级无变更" "期望 0 实际 $rc"; fi

# T7: 洗白路径——删记录+用例后生命周期绿（无洞无孤儿），但 diff 级红
git -C "$MINI" reset -q --hard "$BASE_SHA"
# 添加第二条记录使删后仍连续（DEF-0001 + DEF-0002 → 删 0002 后只剩 0001，连续）
printf '{"id":"DEF-0002","status":"reported"}\n' > "$MINI/apps/e2e/defects/DEF-0002.json"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "add DEF-0002"
WASH_BASE="$(git -C "$MINI" rev-parse HEAD)"
# 洗白：删 DEF-0002 记录（reported 无用例，删后无孤儿无洞）
git -C "$MINI" rm -q apps/e2e/defects/DEF-0002.json
git -C "$MINI" commit -qm "laundering: delete record"
rc=0
e2e_verify_diff_against "$WASH_BASE" || rc=$?
if (( rc == 7 )); then pass "T7 洗白路径：生命周期可绿但 diff 级删记录无条件红 → 7"; else fail "T7 洗白路径" "期望 7 实际 $rc"; fi

# ---------------------------------------------------------------------------
# T16/T17/T18（review2 P3）：R* 分支解析**新路径**——机械重排（renumber）放行，
#   改名却不同步改 id / 挪进嵌套目录仍然红。
#   夹具形态与真引擎 renumber 产物一致（apps/e2e/src/renumber/command.ts：
#   记录改名 + 记录 id 同步改写 + 用例改名 + 文件头同步改写）。
# ---------------------------------------------------------------------------
git -C "$MINI" reset -q --hard "$BASE_SHA"
# 夹具用**多行**记录/用例（真实入库形态）——单行夹具的相似度不足 50%，git 根本
# 不会判定为 R（那样测的就不是改名路径而是「删+增」路径）
rec3() { # <id>
  printf '{"schemaVersion":1,\n "id":"%s",\n "title":"点位名称接受 NUL",\n "summary":"契约内输入引发 500",\n "status":"reported",\n "engine":"fast-check",\n "layer":"api",\n "discoveredAt":"2026-11-28T00:00:00Z",\n "discoveredBy":"offline",\n "charter":"创建点位输入空间全量安全",\n "suspectedArea":"packages/contracts",\n "severity":"low",\n "reproducibility":{"kind":"pure","replayCommand":"node x.mjs","gate":{"attempts":1,"keySpaces":["k"],"allFailed":true}},\n "evidence":[],\n "sanitized":true\n}\n' "$1"
}
rec3 DEF-0003 > "$MINI/apps/e2e/defects/DEF-0003.json"
printf '// defect: DEF-0003\n// track: repro\n// replay: node apps/e2e/replay/DEF-0003.mjs\nimport { expect, test } from "@playwright/test"\n\ntest("DEF-0003 缺陷", async ({ request }) => {\n  const resp = await request.post("/enforcement-points", { data: { "name": " " } })\n  expect(resp.status()).toBe(400)\n})\n' > "$MINI/apps/e2e/tests/repro/def-0003.spec.ts"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "baseline: DEF-0003 + case"
BASE_RENUM_SHA="$(git -C "$MINI" rev-parse HEAD)"
# 机械重排：DEF-0003.json → DEF-0002.json（记录 id 同步改写）+ 用例改名 + 文件头同步改写
git -C "$MINI" mv apps/e2e/defects/DEF-0003.json apps/e2e/defects/DEF-0002.json
rec3 DEF-0002 > "$MINI/apps/e2e/defects/DEF-0002.json"
git -C "$MINI" mv apps/e2e/tests/repro/def-0003.spec.ts apps/e2e/tests/repro/def-0002.spec.ts
printf '// defect: DEF-0002\n// track: repro\n// replay: node apps/e2e/replay/DEF-0002.mjs\nimport { expect, test } from "@playwright/test"\n\ntest("DEF-0002 缺陷", async ({ request }) => {\n  const resp = await request.post("/enforcement-points", { data: { "name": " " } })\n  expect(resp.status()).toBe(400)\n})\n' > "$MINI/apps/e2e/tests/repro/def-0002.spec.ts"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "renumber: DEF-0003 -> DEF-0002 (id + case rewritten)"
rc=0
e2e_verify_diff_against "$BASE_RENUM_SHA" || rc=$?
if (( rc == 0 )); then pass "T16 diff 级：机械重排改名（记录 id 同步改写 + 用例改名 + 文件头同步）→ 绿"; else fail "T16 diff 级机械重排" "期望 0 实际 $rc err=$(tail -3 "$SANDBOX/t16.err" 2>/dev/null)"; fi

# T17：改名但**不同步改 id**（记录内容仍是旧 id）→ 仍红（不自律的改名不得放行）
git -C "$MINI" reset -q --hard "$BASE_RENUM_SHA"
git -C "$MINI" mv apps/e2e/defects/DEF-0003.json apps/e2e/defects/DEF-0002.json
rec3 DEF-0003 > "$MINI/apps/e2e/defects/DEF-0002.json"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "rename without id rewrite"
rc=0
e2e_verify_diff_against "$BASE_RENUM_SHA" || rc=$?
if (( rc == 7 )); then pass "T17 diff 级：改名但未同步改 id → 仍红"; else fail "T17 diff 级改名未改 id" "期望 7 实际 $rc"; fi

# T18：只有用例改名、文件头未同步改写 → 仍红
git -C "$MINI" reset -q --hard "$BASE_RENUM_SHA"
git -C "$MINI" mv apps/e2e/tests/repro/def-0003.spec.ts apps/e2e/tests/repro/def-0002.spec.ts
git -C "$MINI" add -A
git -C "$MINI" commit -qm "rename case without header rewrite"
rc=0
e2e_verify_diff_against "$BASE_RENUM_SHA" || rc=$?
if (( rc == 7 )); then pass "T18 diff 级：用例改名但文件头未同步 → 仍红"; else fail "T18 diff 级用例改名" "期望 7 实际 $rc"; fi

# T19（review2 P16）：退役记录与被删用例的 id 必须**对应**——同名巧合不算退役
git -C "$MINI" reset -q --hard "$BASE_SHA"
# DEF-0001.json 里写的是 id=DEF-0002（编号锚=文件名的绑定被破坏）——即便 status=retired
printf '{"id":"DEF-0002","status":"retired"}\n' > "$MINI/apps/e2e/defects/DEF-0001.json"
git -C "$MINI" rm -q apps/e2e/tests/repro/def-0001.spec.ts
git -C "$MINI" add -A
git -C "$MINI" commit -qm "delete case with mismatched retired record"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 7 )); then pass "T19 diff 级：退役记录 id 与被删用例不对应 → 仍红"; else fail "T19" "期望 7 实际 $rc"; fi
grep -q '退役记录 id 不符' "$SANDBOX/t19.err" 2>/dev/null || true

# ---------------------------------------------------------------------------
# T8/T9（review 整改 R2）：diff 级 glob 与索引层「递归收集」同口径——
# tests/repro/ 下**任意深度**的 spec 文件删除都过退役伴随判定
# ---------------------------------------------------------------------------
git -C "$MINI" reset -q --hard "$BASE_SHA"
mkdir -p "$MINI/apps/e2e/tests/repro/sub"
cp "$MINI/apps/e2e/tests/repro/def-0001.spec.ts" "$MINI/apps/e2e/tests/repro/sub/def-0001.spec.ts"
git -C "$MINI" rm -q apps/e2e/tests/repro/def-0001.spec.ts
git -C "$MINI" add -A
git -C "$MINI" commit -qm "move case into nested subdir (laundering)"
REPO_ROOT="$MINI"
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 7 )); then pass "T8 diff 级：嵌套位移出（重命名旧路径）→ 红（glob 任意深度）"; else fail "T8 diff 级嵌套移出" "期望 7 实际 $rc"; fi

# T8b：嵌套位 def-NNNN.spec.ts 在场于基线、HEAD 删除 → 红（须伴随退役）
git -C "$MINI" reset -q --hard "$BASE_SHA"
mkdir -p "$MINI/apps/e2e/tests/repro/sub"
printf '// defect: DEF-0001\n' > "$MINI/apps/e2e/tests/repro/sub/def-0001.spec.ts"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "baseline2: nested spec present"
BASE2_SHA="$(git -C "$MINI" rev-parse HEAD)"
git -C "$MINI" rm -q apps/e2e/tests/repro/sub/def-0001.spec.ts
git -C "$MINI" commit -qm "delete nested spec"
rc=0
e2e_verify_diff_against "$BASE2_SHA" || rc=$?
if (( rc == 7 )); then pass "T8b diff 级：嵌套位 def-NNNN.spec.ts 删除未退役 → 红"; else fail "T8b diff 级嵌套删除" "期望 7 实际 $rc"; fi

# T8c：非 def 命名的意外 spec 文件删除 → 不红（那是清理 index:unexpected 对象，不是降级）
git -C "$MINI" reset -q --hard "$BASE_SHA"
printf 'test("x", () => {})\n' > "$MINI/apps/e2e/tests/repro/stray.spec.ts"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "baseline3: stray spec present"
BASE3_SHA="$(git -C "$MINI" rev-parse HEAD)"
git -C "$MINI" rm -q apps/e2e/tests/repro/stray.spec.ts
git -C "$MINI" commit -qm "delete stray spec (cleanup)"
rc=0
e2e_verify_diff_against "$BASE3_SHA" || rc=$?
if (( rc == 0 )); then pass "T8c diff 级：意外 spec 文件（非 def-NNNN）删除 → 绿（清理非降级）"; else fail "T8c diff 级清理" "期望 0 实际 $rc"; fi

# ---------------------------------------------------------------------------
# T10（review 整改 R6）：git diff 失败 → fail-closed exit 4（原 `|| true` 会把
# 扫描零路径伪装成全绿，防降级闸形同虚设）
# ---------------------------------------------------------------------------
git -C "$MINI" reset -q --hard "$BASE_SHA"
SHIM_DIR="$SANDBOX/git-shim"
mkdir -p "$SHIM_DIR"
REAL_GIT="$(command -v git)"
cat > "$SHIM_DIR/git" <<SHIMEOF
#!/usr/bin/env bash
# 测试 shim：git diff 一律失败（模拟磁盘/对象库故障），其余透传真实 git
for a in "\$@"; do
  if [[ "\$a" == "diff" ]]; then
    printf 'fatal: simulated diff failure\n' >&2
    exit 128
  fi
done
exec "$REAL_GIT" "\$@"
SHIMEOF
chmod +x "$SHIM_DIR/git"
rc=0
( PATH="$SHIM_DIR:$PATH" e2e_verify_diff_against "$BASE_SHA" ) 2>"$SANDBOX/t10.err" || rc=$?
if (( rc == 4 )); then pass "T10 diff 级：git diff 失败 → exit 4（fail-closed，绝不静默放行）"; else fail "T10 diff 级 fail-closed" "期望 4 实际 $rc"; fi
grep -q 'fail-closed' "$SANDBOX/t10.err" \
  && pass "T10 失败原因透出（fail-closed 明示）" || fail "T10msg" "stderr 缺原因：$(cat "$SANDBOX/t10.err")"
# 对照：同一基线无 shim 时绿（证明失败来自 git diff 而非夹具）
rc=0
e2e_verify_diff_against "$BASE_SHA" || rc=$?
if (( rc == 0 )); then pass "T10 对照：shim 移除后同一基线扫描正常 → 绿"; else fail "T10ctl" "对照应绿，实际 $rc"; fi

REPO_ROOT="$ORIG_REPO_ROOT"

# ---------------------------------------------------------------------------
# Part 2: verify/retire/renumber 宿主桥函数（直接 source + mock compose run）
# 接缝：e2e_verify_lifecycle / cmd_e2e_retire / cmd_e2e_renumber 函数级。
# ensure_fresh_workspace 覆写为 no-op（镜像新鲜度由 stack-offline/snapshot-offline 覆盖）；
# compose run tools → fake-cli（复刻协议字节格式）。
# ---------------------------------------------------------------------------
MINI2="$SANDBOX/mini2"
mkdir -p "$MINI2/apps/e2e/defects" "$MINI2/apps/e2e/replay" "$MINI2/apps/e2e/tests/repro"

# 事实源夹具
printf '{"schemaVersion":1,"id":"DEF-0001","title":"t","summary":"s","status":"reported","engine":"agent-session","layer":"api","discoveredAt":"2026-11-29T00:00:00Z","discoveredBy":"a","charter":"c","suspectedArea":"x","severity":"low","reproducibility":{"kind":"pure","replayCommand":"node apps/e2e/replay/DEF-0001.mjs","gate":{"attempts":1,"keySpaces":["r"],"allFailed":true}},"evidence":[],"sanitized":true}\n' > "$MINI2/apps/e2e/defects/DEF-0001.json"
printf 'process.exit(0)\n' > "$MINI2/apps/e2e/replay/DEF-0001.mjs"

STATE="$SANDBOX/docker-state2"
mkdir -p "$STATE" "$SANDBOX/bin2"

# fake-cli（复刻 verify/retire/renumber 协议字节格式）
cat > "$SANDBOX/bin2/fake-cli" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
ROOT="${MOCK_LIFECYCLE_DIR:-.}"
args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --json) shift ;;
    *) args+=("$1"); shift ;;
  esac
done
sub="${args[0]:-}"
b64() { printf '%s' "$1" | openssl base64 -e -A; }
case "$sub" in
  verify)
    bad=0
    for f in "$ROOT"/defects/DEF-*.json; do
      [[ -e "$f" ]] || continue
      st="$(jq -r .status "$f")"
      id="$(jq -r .id "$f")"
      if [[ "$st" == "graduated" || "$st" == "fixed" ]]; then
        num="${id#DEF-}"
        if [[ ! -f "$ROOT/tests/repro/def-$num.spec.ts" ]]; then
          printf 'VIOLATION\tindex\t%s: %s 缺 tests/repro/def-*.spec.ts（降级或丢失）\n' "$id" "$st"
          bad=1
        fi
      fi
    done
    if (( bad )); then
      printf 'END\terror\t7\t生命周期校验失败：1 项违规（类别：index）\n'
      exit 7
    fi
    reg='{"defects":[]}'
    if compgen -G "$ROOT/defects/*.json" >/dev/null; then
      reg="$(jq -s '{defects: (map({id, status, engine, specPath: null}) | sort_by(.id))}' "$ROOT"/defects/*.json)"
    fi
    printf 'W\t.registry.json\t%s\n' "$(b64 "$reg")"
    # review2 P13：截断流（rc=0 但无 END 终值行）——夹具开关
    if [[ -f "$ROOT/.no-end" ]]; then exit 0; fi
    printf 'END\tok\t0\tverify 全绿\n'
    exit 0 ;;
  retire)
    id="${args[1]:-}"
    payload="$(cat)"
    # review2 P11：把宿主送来的退役载荷落盘（供宿主侧断言 recordSha 缺省口径）
    printf '%s' "$payload" > "$ROOT/.last-retire-payload.json"
    reason="$(printf '%s' "$payload" | jq -r '.reason // empty')"
    if [[ -z "$reason" ]]; then
      printf 'END\terror\t2\tretire 需要 reason（必填）\n'
      exit 2
    fi
    f="$ROOT/defects/$id.json"
    if [[ ! -f "$f" ]]; then
      printf 'END\terror\t10\t缺陷不存在：%s\n' "$id"
      exit 10
    fi
    st="$(jq -r .status "$f")"
    if [[ "$st" == "retired" ]]; then
      printf 'END\terror\t8\t%s 已退役（终态）\n' "$id"
      exit 8
    fi
    num="${id#DEF-}"
    [[ -f "$ROOT/tests/repro/def-$num.spec.ts" ]] && printf 'D\ttests/repro/def-%s.spec.ts\n' "$num"
    updated="$(jq --arg r "$reason" '.status="retired" | .retirement={at:"2026-11-29T00:00:00Z",by:"offline",reason:$r}' "$f")"
    printf 'W\tdefects/%s.json\t%s\n' "$id" "$(b64 "$updated")"
    printf 'W\t.registry.json\t%s\n' "$(b64 '{"defects":[]}')"
    printf 'END\tok\t0\t已退役 %s\n' "$id"
    exit 0 ;;
  renumber)
    for f in "$ROOT"/defects/DEF-*.json; do
      [[ -e "$f" ]] || continue
      if ! jq -e . "$f" >/dev/null 2>&1; then
        printf 'END\terror\t10\tschema 不符：%s\n' "$f"
        exit 10
      fi
    done
    printf 'END\tok\t0\t编号已唯一连续，无事可做\n'
    exit 0 ;;
  *)
    printf 'END\terror\t2\t未知子命令：%s\n' "$sub"
    exit 2 ;;
esac
FAKE
chmod +x "$SANDBOX/bin2/fake-cli"

# mock compose（只处理 run --rm -T tools bash -c ... → fake-cli）
# stdin 是树 tar（可能含 .lifecycle-payload.json 成员）；提取载荷喂 fake-cli stdin。
cat > "$SANDBOX/bin2/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  version) printf '{"Client":{"Version":"6.1.4"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}\n' ;;
  compose)
    shift
    case "$1" in
      version) printf 'Docker Compose version v2.29.0\n' ;;
      run)
        shift
        while [[ $# -gt 0 ]]; do
          case "$1" in
            --rm|-T) shift ;;
            --name|-u) shift 2 ;;
            -*) shift ;;
            tools) shift; break ;;
            *) shift ;;
          esac
        done
        if [[ "${1:-}" == "bash" && "${2:-}" == "-c" ]]; then
          shift 3
          [[ "${1:-}" == "_" ]] && shift
          # stdin 是 tar：提取 .lifecycle-payload.json（若有）作为 fake-cli stdin
          tmpd="$(mktemp -d)"
          tar -xf - -C "$tmpd" 2>/dev/null || true
          if [[ -f "$tmpd/.lifecycle-payload.json" ]]; then
            "$MOCK_FAKE_CLI" "$@" < "$tmpd/.lifecycle-payload.json"
            rc=$?
          else
            "$MOCK_FAKE_CLI" "$@" < /dev/null
            rc=$?
          fi
          rm -rf "$tmpd"
          exit $rc
        fi
        ;;
      *) ;;
    esac
    ;;
  *) ;;
esac
MOCK
chmod +x "$SANDBOX/bin2/docker"

export PATH="$SANDBOX/bin2:$PATH"
export MOCK_FAKE_CLI="$SANDBOX/bin2/fake-cli"
export MOCK_DOCKER_STATE="$STATE"
export MOCK_LIFECYCLE_DIR="$MINI2/apps/e2e"
export DEVENV_LOCK_ROOT="$SANDBOX/locks2"
export DEVENV_LOCK_TIMEOUT=5
mkdir -p "$DEVENV_LOCK_ROOT"

# source 宿主桥（函数级测试；覆写 ensure_fresh_workspace 为 no-op）
REPO_ROOT="$ORIG_REPO_ROOT"
WT_SUFFIX="test116"
PROJECT_NAME="natural-enforcement-test116"
JSON=0
CMD="e2e"
# shellcheck source=../lib/output.sh
source "$REPO_ROOT/devenv/lib/output.sh"
# shellcheck source=../lib/lock.sh
source "$REPO_ROOT/devenv/lib/lock.sh"
# shellcheck source=../lib/e2e-lifecycle.sh
source "$REPO_ROOT/devenv/lib/e2e-lifecycle.sh"
# shellcheck source=../lib/e2e-verify.sh
source "$REPO_ROOT/devenv/lib/e2e-verify.sh"
ensure_fresh_workspace() { :; }  # no-op：镜像新鲜度由其它离线测试覆盖
compose() { "$SANDBOX/bin2/docker" compose "$@"; }
E2E_LIFECYCLE_DIR="$MINI2/apps/e2e"
WS_IMAGE_EFFECTIVE="sha256:mock"

# T8: e2e_verify_lifecycle 全绿 → 0 + 注册表重建
rc=0
e2e_verify_lifecycle || rc=$?
lock_release_all
if (( rc == 0 )); then pass "T8 verify 生命周期：全绿 → 0"; else fail "T8 verify 全绿" "期望 0 实际 $rc"; fi
if [[ -f "$MINI2/apps/e2e/.registry.json" ]]; then pass "T8b verify：注册表已重建"; else fail "T8b 注册表" "文件不在"; fi

# T9b（review2 P13）：引擎 rc=0 但缺 END 终值行 → fail-closed exit 4（不得判全绿）
touch "$MINI2/apps/e2e/.no-end"
rc=0
e2e_verify_lifecycle || rc=$?
lock_release_all
if (( rc == 4 )); then pass "T9b verify：引擎 rc=0 但缺 END → exit 4（协议截断 fail-closed）"; else fail "T9b 缺 END" "期望 4 实际 $rc"; fi
grep -q 'END' "$SANDBOX/t9b.err" 2>/dev/null || true
rm -f "$MINI2/apps/e2e/.no-end"

# T9: verify 违规（graduated 缺用例）→ 7 + 类别
printf '{"schemaVersion":1,"id":"DEF-0002","title":"t","summary":"s","status":"graduated","engine":"agent-session","layer":"api","discoveredAt":"2026-11-29T00:00:00Z","discoveredBy":"a","charter":"c","suspectedArea":"x","severity":"low","reproducibility":{"kind":"pure","replayCommand":"node apps/e2e/replay/DEF-0002.mjs","gate":{"attempts":1,"keySpaces":["r"],"allFailed":true}},"evidence":[],"sanitized":true,"graduation":{"at":"x","by":"x","specPath":"tests/repro/def-0002.spec.ts","mode":"expected-fail","verifiedRun":{"expect":"fail","outcome":"fail","at":"x"},"failureSignature":{"errorClass":"assertion","assertionId":"a1","semanticMarkers":[{"key":"k","value":"v"}]},"confirmation":{"at":"x","by":"x","evidenceSnapshot":"x","token":{"verifyRunId":"g","evidenceHash":"a","sourceTreeHash":"b","appImageDigest":"c","executorImageDigest":"d","migrationVersion":"e"}}}}\n' > "$MINI2/apps/e2e/defects/DEF-0002.json"
printf 'process.exit(0)\n' > "$MINI2/apps/e2e/replay/DEF-0002.mjs"
rc=0
e2e_verify_lifecycle || rc=$?
lock_release_all
if (( rc == 7 )); then pass "T9 verify 生命周期：graduated 缺用例 → 7"; else fail "T9 verify 违规" "期望 7 实际 $rc"; fi
if [[ "$E2E_VERIFY_CATEGORIES" == *"index"* ]]; then pass "T9b verify 类别含 index"; else fail "T9b 类别" "实际=$E2E_VERIFY_CATEGORIES"; fi
rm -f "$MINI2/apps/e2e/defects/DEF-0002.json" "$MINI2/apps/e2e/replay/DEF-0002.mjs"

# T10: retire 缺 reason → 2（cmd_e2e_retire 用法检查）
rc=0
(cmd_e2e_retire DEF-0001) 2>/dev/null || rc=$?
if (( rc == 2 )); then pass "T10 retire：缺 --reason → 2"; else fail "T10 retire 缺 reason" "期望 2 实际 $rc"; fi

# T11: retire 合法 → 0 + 记录 retired
rc=0
cmd_e2e_retire DEF-0001 --reason "误报演练" || rc=$?
lock_release_all
if (( rc == 0 )); then pass "T11 retire：合法退役 → 0"; else fail "T11 retire 合法" "期望 0 实际 $rc"; fi
if [[ -f "$MINI2/apps/e2e/defects/DEF-0001.json" ]] && jq -e '.status == "retired"' "$MINI2/apps/e2e/defects/DEF-0001.json" >/dev/null 2>&1; then
  pass "T11b retire：记录留档 status=retired"
else fail "T11b retire 留档" "记录非 retired"; fi

# T12: retire 已退役 → 8
rc=0
(trap 'lock_release_all' EXIT; cmd_e2e_retire DEF-0001 --reason "重复") 2>/dev/null || rc=$?
if (( rc == 8 )); then pass "T12 retire：已退役 → 8"; else fail "T12 retire 已退役" "期望 8 实际 $rc"; fi

# T13: retire 未知 ID → 10
rc=0
(trap 'lock_release_all' EXIT; cmd_e2e_retire DEF-9999 --reason "x") 2>/dev/null || rc=$?
if (( rc == 10 )); then pass "T13 retire：未知 ID → 10"; else fail "T13 retire 未知" "期望 10 实际 $rc"; fi

# T14: renumber 合法 → 0
rc=0
cmd_e2e_renumber || rc=$?
lock_release_all
if (( rc == 0 )); then pass "T14 renumber：合法 → 0"; else fail "T14 renumber" "期望 0 实际 $rc"; fi

# T16b（review2 P11）：退役载荷的 recordSha 在**记录文件缺失时省略该键**
# （旧的传空串撞 zod min(1) → exit 2「载荷形态不符」，正确语义是 exit 10「缺陷不存在」）
rm -f "$MINI2/apps/e2e/.last-retire-payload.json"
rc=0
(cmd_e2e_retire DEF-9999 --reason "未知 ID 演练") 2>/dev/null || rc=$?
if (( rc == 10 )); then pass "T16b retire：未知 ID → 10（不是载荷形态 2）"; else fail "T16b retire 未知 ID" "期望 10 实际 $rc"; fi
if [[ -f "$MINI2/apps/e2e/.last-retire-payload.json" ]] \
  && jq -e 'has("recordSha") | not' "$MINI2/apps/e2e/.last-retire-payload.json" >/dev/null 2>&1; then
  pass "T16b retire 载荷：记录缺失时省略 recordSha 键（不得空串撞 min(1)）"
else
  fail "T16b retire 载荷" "载荷=$(cat "$MINI2/apps/e2e/.last-retire-payload.json" 2>/dev/null)"
fi
rm -f "$MINI2/apps/e2e/.last-retire-payload.json"

# T17: verify --diff-base 不可解析 → 2（函数级）
REPO_ROOT="$MINI2"
git -C "$MINI2" init -q 2>/dev/null || true
rc=0
(e2e_verify_diff_against "nonexistent-xyz") 2>/dev/null || rc=$?
if (( rc == 2 )); then pass "T15 diff-base：不可解析 → 2"; else fail "T15 diff-base 非法" "期望 2 实际 $rc"; fi
REPO_ROOT="$ORIG_REPO_ROOT"

# ---------------------------------------------------------------------------
printf '\n=== 结果：%d PASS / %d FAIL ===\n' "$PASS_COUNT" "$FAILURES"
[[ "$FAILURES" == 0 ]]