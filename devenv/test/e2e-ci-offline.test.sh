#!/usr/bin/env bash
# ============================================================================
# devenv ci / e2e confirm-fix 编排离线测试（#112）——不访问真实引擎（docker 全 mock）
#
# 接缝分工：判定矩阵本身由 apps/e2e vitest 零基础设施单测覆盖（src/judger/、
# src/confirmfix/）；本文件只测**宿主编排**的外部行为：
#   1. ci 起栈 → **只跑复现轨道**（repro 配置，不收集 explore）→ 判定 → 拆栈
#   2. 判定权威在引擎：Playwright rc≠0 但引擎判绿 → exit 0（非裸 expected-fail 语义）
#   3. 判红 = 任务失败 exit 4（与 explore「发现=产出」区分）；基础设施/定位/签名不符/
#      预期失败却通过各支的终值与提示（confirm-fix 触发、「待判断」标记）
#   4. 无结果 JSON = 无证据 → exit 4；基础设施未起 → exit 3；run id 用法 → 2
#   5. 运行期持 stack-<wt> 共享租约（repro 窗口内租约在场）；产物/登记册/ci-verdict.json
#   6. 回收钩子（#113）：缺席时登记事件不阻塞；在场时被调用
#   7. confirm-fix：plan（只读）→ 真跑 verify 形态 → judge（expect=pass + executed）
#      → 写锁内落账（摘注解 + 记录 fixed）；判定不符 exit 9 **零落盘**；未知 ID 10、
#      状态不符 8；落账临界区持 e2e-lifecycle-<wt> 写锁
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX=$(mktemp -d /tmp/devenv-e2e-ci.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# 最小仓库（真实 devenv 库 + 事实源夹具：graduated 记录 + 带预期失败注解的用例）
# ---------------------------------------------------------------------------
MINI="$SANDBOX/mini"
mkdir -p "$MINI"
cp -r "$REPO_ROOT/devenv" "$MINI/devenv"
mkdir -p "$MINI/apps/api" "$MINI/apps/web" "$MINI/apps/e2e/defects" \
         "$MINI/apps/e2e/replay" "$MINI/apps/e2e/tests/repro" \
         "$MINI/packages/contracts" "$MINI/packages/tsconfig"
cp "$REPO_ROOT/.gitignore" "$MINI/.gitignore"
cp "$REPO_ROOT/package.json" "$MINI/package.json"
cp "$REPO_ROOT/pnpm-lock.yaml" "$MINI/pnpm-lock.yaml"
cp "$REPO_ROOT/pnpm-workspace.yaml" "$MINI/pnpm-workspace.yaml"
cp "$REPO_ROOT/apps/api/package.json" "$MINI/apps/api/package.json"
cp "$REPO_ROOT/apps/web/package.json" "$MINI/apps/web/package.json"
cp "$REPO_ROOT/apps/e2e/package.json" "$MINI/apps/e2e/package.json"
cp "$REPO_ROOT/packages/contracts/package.json" "$MINI/packages/contracts/package.json"
cp "$REPO_ROOT/packages/tsconfig/package.json" "$MINI/packages/tsconfig/package.json"
printf '{"compilerOptions":{}}\n' > "$MINI/packages/tsconfig/tsconfig.json"

SPEC_REL="tests/repro/def-0001.spec.ts"
TITLE="DEF-0001 点位名称纯空白被接受入库"
FAIL_LINE='  test.fail() // expected-fail：DEF-0001 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）'
cat > "$MINI/apps/e2e/$SPEC_REL" <<CASE
// defect: DEF-0001
// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）
// replay: node apps/e2e/replay/DEF-0001.mjs
import { expect, test } from '@playwright/test'

test("$TITLE", async ({ request }, testInfo) => {
$FAIL_LINE
  const resp = await request.post("/enforcement-points", { data: {"name":" ","lat":23.1291,"lng":113.2644} })
  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "POST", path: "/enforcement-points", status: resp.status() }), contentType: 'application/json' })
  expect(resp.status(), "point-name-nonblank").toBe(400)
})
CASE
printf 'process.exit(0)\n' > "$MINI/apps/e2e/replay/DEF-0001.mjs"

# graduated 记录（含入库失败签名——ci 判定比对的那份）
cat > "$MINI/apps/e2e/defects/DEF-0001.json" <<'JSON'
{"schemaVersion":1,"id":"DEF-0001","title":"DEF-0001 点位名称纯空白被接受入库","summary":"摘要",
 "status":"graduated","engine":"fast-check","layer":"api","discoveredAt":"2026-11-28T00:00:00Z",
 "discoveredBy":"offline","charter":"point-input-safety","suspectedArea":"packages/contracts",
 "severity":"low","reproducibility":{"kind":"external-state","replayCommand":"node apps/e2e/replay/DEF-0001.mjs",
 "counterexample":{"property":"point-name-nonblank","request":{"method":"POST","path":"/enforcement-points","body":{"name":" "}}},
 "gate":{"attempts":3,"keySpaces":["r1","r2","r3"],"allFailed":true}},
 "graduation":{"at":"2026-11-28T16:42:54Z","by":"offline","specPath":"tests/repro/def-0001.spec.ts",
 "mode":"expected-fail","verifiedRun":{"expect":"fail","outcome":"fail","at":"2026-11-28T16:42:54Z"},
 "failureSignature":{"errorClass":"assertion","assertionId":"tests/repro/def-0001.spec.ts#DEF-0001 点位名称纯空白被接受入库#a1",
 "semanticMarkers":[{"key":"actual","value":"201"},{"key":"expected","value":"400"},{"key":"matcher","value":"toBe"}]}},
 "evidence":[],"sanitized":true}
JSON

git -C "$MINI" init -q
git -C "$MINI" config user.email "offline@test"
git -C "$MINI" config user.name "offline"
git -C "$MINI" add -A
git -C "$MINI" commit -qm init

STATE="$SANDBOX/docker-state"
mkdir -p "$STATE/images" "$STATE/tags" "$SANDBOX/bin"

# ---------------------------------------------------------------------------
# 容器侧决策引擎 mock（真实引擎由 apps/e2e vitest 单测覆盖）：
# ci judge / confirm-fix plan·commit / graduate judge 的协议字节格式与真实 CLI 一致。
# ---------------------------------------------------------------------------
cat > "$SANDBOX/bin/fake-cli" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
ROOT="."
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
unb64() { printf '%s' "$1" | openssl base64 -d -A; }
case "$sub" in
  ci)
    # ci judge：载荷走 stdin（树 tar 成员）；判定结果由夹具注入（矩阵本身有单测）
    payload="$(cat)"
    if ! printf '%s' "$payload" | jq -e '.results' >/dev/null 2>&1; then
      printf 'END\terror\t2\tci judge 载荷形态不符：缺 results\n'; exit 2
    fi
    if [[ -n "${MOCK_CI_VERDICT:-}" && -f "$MOCK_CI_VERDICT" ]]; then
      verdict="$(jq -c . "$MOCK_CI_VERDICT")"
    else
      verdict='{"schemaVersion":1,"green":true,"cases":[],"missingCases":[],"orphanCases":[],"summary":{"cases":0,"green":0,"red":0},"errors":[]}'
    fi
    printf 'VERDICT\t%s\n' "$verdict"
    printf 'END\tok\t0\tCI 判定完成：green=%s\n' "$(printf '%s' "$verdict" | jq -r '.green')"
    exit 0 ;;
  confirm-fix)
    action="${args[1]:-}"
    if [[ "$action" == "plan" ]]; then
      id="${args[2]:-}"
      f="$ROOT/defects/$id.json"
      if [[ ! -f "$f" ]]; then printf 'END\terror\t10\t缺陷不存在：%s\n' "$id"; exit 10; fi
      status="$(jq -r '.status' "$f")"
      if [[ "$status" != "graduated" ]]; then
        printf 'END\terror\t8\t状态不符（%s）：仅 graduated 可确认修复\n' "$status"; exit 8
      fi
      spec="$(jq -r '.graduation.specPath' "$f")"
      if [[ ! -f "$ROOT/$spec" ]]; then printf 'END\terror\t10\t复现用例缺失：%s\n' "$spec"; exit 10; fi
      content="$(cat "$ROOT/$spec")"
      fail_line="$(printf '%s\n' "$content" | grep -m1 'test\.fail()' || true)"
      if [[ -z "$fail_line" ]]; then printf 'END\terror\t8\t预期失败注解纪律不符：0 行 test.fail()\n'; exit 8; fi
      verify="$(printf '%s\n' "$content" | grep -v 'test\.fail()' || true)"
      printf 'SPEC_REL\t%s\n' "$spec"
      printf 'ASSERTION_ID\t%s#%s#a1\n' "$spec" "$(jq -r '.title' "$f")"
      printf 'REQUEST_METHOD\tPOST\n'
      printf 'REQUEST_PATH\t/enforcement-points\n'
      printf 'RECORD_SHA\t%s\n' "$(sha256sum "$f" | awk '{print $1}')"
      printf 'TITLE\t%s\n' "$(jq -r '.title' "$f")"
      printf 'FAIL_LINE\t%s\n' "$fail_line"
      printf 'VERIFY_B64\t%s\n' "$(b64 "$verify")"
      printf 'V\t%s\tpass\t%s\n' "${id:4:4}" "$(b64 "$verify")"
      printf 'END\tok\t0\t修复确认计划：%s\n' "$id"
      exit 0
    fi
    if [[ "$action" == "commit" ]]; then
      payload="$(cat)"
      # 落账临界区证据：写锁必须在场（校验与写入之间无间隙）
      if compgen -G "$DEVENV_LOCK_ROOT/e2e-lifecycle-$MOCK_STACK_SUFFIX.lock" >/dev/null; then
        printf 'lifecycle-lock-held\n' >> "$MOCK_DOCKER_STATE/lifecycle-lock.txt"
      else
        printf 'lifecycle-lock-MISSING\n' >> "$MOCK_DOCKER_STATE/lifecycle-lock.txt"
      fi
      id="$(printf '%s' "$payload" | jq -r '.id')"
      f="$ROOT/defects/$id.json"
      if [[ ! -f "$f" ]]; then printf 'END\terror\t10\t缺陷不存在：%s\n' "$id"; exit 10; fi
      status="$(jq -r '.status' "$f")"
      if [[ "$status" != "graduated" ]]; then printf 'END\terror\t8\t已是 %s；修复确认不可重复\n' "$status"; exit 8; fi
      ok="$(printf '%s' "$payload" | jq -r '.verdict.ok')"
      executed="$(printf '%s' "$payload" | jq -r '.verdict.executed')"
      if [[ "$ok" != "true" || "$executed" != "true" ]]; then
        printf 'END\terror\t9\t真跑判定证据不符（ok=%s executed=%s）——零落盘\n' "$ok" "$executed"; exit 9
      fi
      spec="$(printf '%s' "$payload" | jq -r '.specRel')"
      final="$(unb64 "$(printf '%s' "$payload" | jq -r '.finalB64')")"
      printf 'W\t%s\t%s\n' "$spec" "$(b64 "$final")"
      newrec="$(jq --arg at "$(printf '%s' "$payload" | jq -r '.at')" --arg by "$(printf '%s' "$payload" | jq -r '.by')" \
        '.status="fixed" | .fix={at:$at,by:$by}' "$f")"
      printf 'W\tdefects/%s.json\t%s\n' "$id" "$(b64 "$newrec")"
      printf 'W\t.registry.json\t%s\n' "$(b64 '{"defects":[]}')"
      printf 'END\tok\t0\t已确认修复 %s（fixed）\n' "$id"
      exit 0
    fi
    printf 'END\terror\t2\t未知 confirm-fix 动作：%s\n' "$action"; exit 2 ;;
  graduate)
    # graduate judge（#110 同一判定器）：confirm-fix 真跑判定复用此入口
    payload="$(cat)"
    if [[ -n "${MOCK_CF_VERDICT:-}" && -f "$MOCK_CF_VERDICT" ]]; then
      verdict="$(jq -c . "$MOCK_CF_VERDICT")"
    else
      verdict='{"ok":true,"verdict":"passed","reason":"真通过且断言真实执行","signature":null,"executed":true,"errorClass":null}'
    fi
    printf 'VERDICT\t%s\n' "$verdict"
    printf 'END\tok\t0\t真跑判定：%s\n' "$(printf '%s' "$verdict" | jq -r '.verdict')"
    exit 0 ;;
  *)
    printf 'END\terror\t2\t未知子命令：%s\n' "$sub"; exit 2 ;;
esac
FAKE
chmod +x "$SANDBOX/bin/fake-cli"

# ---------------------------------------------------------------------------
# mock docker（状态化：calls.log / 镜像 / 网络 / up-down 标记 / 产物伪造）
# ---------------------------------------------------------------------------
cat > "$SANDBOX/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
STATE="${MOCK_DOCKER_STATE:?}"
mkdir -p "$STATE/images" "$STATE/tags"
joined="$*"
printf 'docker %s\n' "$*" >> "$STATE/calls.log"
sanitize() { printf '%s' "$1" | tr '/:' '__'; }
cmd="${1:-}"; [[ $# -gt 0 ]] && shift
case "$cmd" in
  version)
    printf '%s\n' '{"Client":{"Version":"29.1.3"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}' ;;
  compose)
    if [[ "${1:-}" == "version" ]]; then printf '2.40.3\n'; exit 0; fi
    project=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -p) project="$2"; shift 2 ;;
        -f) shift 2 ;;
        *) break ;;
      esac
    done
    sub="${1:-}"
    if [[ "$sub" == "run" && "$joined" == *"dist/main.js"* ]]; then
      printf '%s\n' "$*" >> "$STATE/cli-args.log"
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --rm|-T) shift ;;
          tools|bash) shift ;;
          -c) shift 2 ;;
          _) shift; break ;;
          *) shift ;;
        esac
      done
      if [[ "$*" == *"graduate judge"* ]]; then
        exec bash "$MOCK_CLI" "$@"
      fi
      n=$(( $(cat "$STATE/in-count" 2>/dev/null || printf '0') + 1 ))
      printf '%s\n' "$n" > "$STATE/in-count"
      mkdir -p "$STATE/in-$n"
      tar -xf - -C "$STATE/in-$n"
      if [[ "$*" == *"ci judge"* || "$*" == *"confirm-fix commit"* ]]; then
        exec bash "$MOCK_CLI" --root "$STATE/in-$n" "$@" < "$STATE/in-$n/.lifecycle-payload.json"
      fi
      exec bash "$MOCK_CLI" --root "$STATE/in-$n" "$@"
    fi
    if [[ "$sub" == "run" && "$joined" == *"playwright.repro.config.ts"* && "$joined" != *"--list"* ]]; then
      # ci 复现轨道真跑窗口：租约必须在场（#61）
      if [[ "${MOCK_ASSERT_LEASE:-}" == "1" ]]; then
        if compgen -G "$DEVENV_LOCK_ROOT/stack-$MOCK_STACK_SUFFIX.lease/*/owner" >/dev/null; then
          printf 'lease-held\n' >> "$STATE/lease-check.txt"
        else
          printf 'lease-MISSING\n' >> "$STATE/lease-check.txt"
        fi
      fi
      printf 'repro track run project=%s\n' "$project" >> "$STATE/repro.log"
      exit "${MOCK_REPRO_RC:-0}"
    fi
    if [[ "$sub" == "run" && "$joined" == *"playwright.verify.config.ts"* ]]; then
      n=$(( $(cat "$STATE/verify-count" 2>/dev/null || printf '0') + 1 ))
      printf '%s\n' "$n" > "$STATE/verify-count"
      mkdir -p "$STATE/verify-in-$n"
      tar -xf - -C "$STATE/verify-in-$n"
      if [[ "${MOCK_ASSERT_LEASE:-}" == "1" ]]; then
        if compgen -G "$DEVENV_LOCK_ROOT/stack-$MOCK_STACK_SUFFIX.lease/*/owner" >/dev/null; then
          printf 'lease-held\n' >> "$STATE/lease-check.txt"
        else
          printf 'lease-MISSING\n' >> "$STATE/lease-check.txt"
        fi
      fi
      exit "${MOCK_VERIFY_RC:-0}"
    fi
    if [[ "$sub" == "up" ]]; then : > "$STATE/e2e-up-$project"
    elif [[ "$sub" == "down" ]]; then rm -f "$STATE/e2e-up-$project"
    elif [[ "$sub" == "run" && "$joined" == *"playwright test"* ]]; then exit "${MOCK_PLAYWRIGHT_RC:-0}"
    fi
    exit 0 ;;
  build)
    tag=""; snap=""; pw=""; pwver=""; toolshash=""; base=""; bargs=""; file=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -t) tag="$2"; shift 2 ;;
        --label)
          case "$2" in
            devenv.snapshot.hash=*) snap="${2#*=}" ;;
            devenv.playwright.image=*) pw="${2#*=}" ;;
            devenv.playwright.version=*) pwver="${2#*=}" ;;
            devenv.tools.input-hash=*) toolshash="${2#*=}" ;;
            devenv.base.image=*) base="${2#*=}" ;;
          esac
          shift 2 ;;
        --build-arg) bargs="$bargs$2;"; shift 2 ;;
        -f) file="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    id="sha256:$(printf '%s|%s|%s|%s|%s|%s' "$tag" "$snap" "$pw" "$pwver" "$bargs" "$file" | sha256sum | awk '{print $1}')"
    printf 'SNAPSHOT_HASH=%s\nPW=%s\nPWVER=%s\nTOOLS=%s\nBASE=%s\nTAG=%s\nFILE=%s\n' \
      "$snap" "$pw" "$pwver" "$toolshash" "$base" "$tag" "$file" > "$STATE/images/$id"
    [[ -n "$tag" ]] && printf '%s\n' "$id" > "$STATE/tags/$(sanitize "$tag")"
    printf '%s\n' "${id#sha256:}" ;;
  image)
    [[ "${1:-}" == "inspect" ]] || exit 0
    shift
    ref=""; fmt=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --format) fmt="$2"; shift 2 ;;
        *) ref="$1"; shift ;;
      esac
    done
    id="$ref"
    if [[ "$ref" != sha256:* ]]; then
      tf="$STATE/tags/$(sanitize "$ref")"
      [[ -f "$tf" ]] || exit 1
      id="$(cat "$tf")"
    fi
    [[ -f "$STATE/images/$id" ]] || exit 1
    snap="$(awk -F= '/^SNAPSHOT_HASH=/{print $2}' "$STATE/images/$id")"
    pw="$(awk -F= '/^PW=/{print $2}' "$STATE/images/$id")"
    pwver="$(awk -F= '/^PWVER=/{print $2}' "$STATE/images/$id")"
    tools="$(awk -F= '/^TOOLS=/{print $2}' "$STATE/images/$id")"
    base="$(awk -F= '/^BASE=/{print $2}' "$STATE/images/$id")"
    case "$fmt" in
      *Os*Architecture*) printf '%s\n' "${MOCK_IMAGE_PLATFORM:-linux/amd64}" ;;
      *devenv.tools.input-hash*) printf '%s\n' "$tools" ;;
      *devenv.snapshot.hash*devenv.playwright.image*) printf '%s %s\n' "$snap" "$pw" ;;
      *devenv.playwright.version*) printf '%s\n' "$pwver" ;;
      *devenv.snapshot.hash*devenv.base.image*) printf '%s %s\n' "$snap" "$base" ;;
      *devenv.snapshot.hash*) printf '%s\n' "$snap" ;;
      *'{{.Id}}'*) printf '%s\n' "$id" ;;
      *) printf '\n' ;;
    esac ;;
  tag)
    src="$1"; tag="$2"; id="$src"
    if [[ "$src" != sha256:* ]]; then id="$(cat "$STATE/tags/$(sanitize "$src")")"; fi
    printf '%s\n' "$id" > "$STATE/tags/$(sanitize "$tag")" ;;
  ps)
    service=""; project=""; runid=""; fmt=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --filter)
          case "$2" in
            label=com.docker.compose.service=*) service="${2#label=com.docker.compose.service=}" ;;
            label=com.docker.compose.project=*) project="${2#label=com.docker.compose.project=}" ;;
            label=devenv.e2e.run-id=*) runid="${2#label=devenv.e2e.run-id=}" ;;
          esac
          shift 2 ;;
        --format) fmt="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    cid=""
    if [[ -n "$runid" ]]; then
      [[ "${MOCK_LIVE_RUN_ID:-}" == "$runid" ]] && cid="$runid"
    elif [[ -n "$service" ]]; then
      if [[ "$project" == *-e2e-* ]]; then
        if [[ -f "$STATE/e2e-up-$project" && "$service" =~ ^(api|worker|web)$ ]]; then cid="cid-$project-$service"; fi
      else
        [[ "${MOCK_INFRA_DOWN:-}" == "1" ]] || case "$service" in db|redis|rustfs) cid="cid-$service" ;; esac
      fi
    fi
    if [[ "$fmt" == *'{{.Names}}'* ]]; then [[ -n "$cid" ]] && printf '%s-name\n' "$cid"
    else [[ -n "$cid" ]] && printf '%s\n' "$cid"; fi
    exit 0 ;;
  inspect)
    fmt=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --format) fmt="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ "$fmt" == *Health.Status* ]]; then printf 'healthy\n'; fi ;;
  network)
    sub="$1"; shift || true
    case "$sub" in
      inspect) [[ -f "$STATE/net-$1" ]] ;;
      create) : > "$STATE/net-$1" ;;
      rm) rm -f "$STATE/net-$1" ;;
    esac ;;
  create) printf 'cid-artifacts\n' ;;
  cp)
    dest="${!#}"
    mkdir -p "$dest"
    printf 'mock artifacts\n' > "$dest/exported.txt"
    if [[ "${MOCK_NO_RESULTS:-}" != "1" ]]; then
      if [[ -n "${MOCK_RESULTS:-}" && -f "$MOCK_RESULTS" ]]; then
        cp "$MOCK_RESULTS" "$dest/results.json"
      else
        printf '{"suites":[],"stats":{"expected":1,"unexpected":0,"flaky":0,"skipped":0}}\n' > "$dest/results.json"
      fi
    fi
    if [[ -n "${MOCK_VERIFY_RESULTS:-}" && -f "$MOCK_VERIFY_RESULTS" ]]; then
      cp "$MOCK_VERIFY_RESULTS" "$dest/verify-results.json"
    else
      printf '{"suites":[],"stats":{"expected":1,"unexpected":0,"flaky":0,"skipped":0}}\n' > "$dest/verify-results.json"
    fi ;;
  pull|rm|rmi|logs) exit 0 ;;
  *) exit 0 ;;
esac
MOCK
chmod +x "$SANDBOX/bin/docker"

export PATH="$SANDBOX/bin:$PATH"
export MOCK_DOCKER_STATE="$STATE"
export MOCK_CLI="$SANDBOX/bin/fake-cli"
export DEVENV_DOCKER_HOST="unix:///mock.sock"
export DEVENV_LOCK_ROOT="$SANDBOX/locks"
export DEVENV_STATE_DIR="$MINI/.devenv-state"
export DEVENV_E2E_ARTIFACTS_DIR="$SANDBOX/artifacts"
export DEVENV_WORKTREE_ID="wt-ci"
export DEVENV_LOCK_TIMEOUT=3
export MOCK_ASSERT_LEASE=1
MOCK_STACK_SUFFIX="$(printf '%s' "wt-ci" | sha256sum | awk '{print $1}' | cut -c1-8)"
export MOCK_STACK_SUFFIX
DEVENV="$MINI/devenv/devenv"
E2E_DIR="$MINI/apps/e2e"

run_cmd() { # run_cmd <name> <cmd...>
  local name="$1"; shift
  set +e
  "$@" > "$SANDBOX/$name.out" 2> "$SANDBOX/$name.err"
  RC=$?
  set -e
}

# 判定结果夹具（引擎输出的形状；矩阵本身由 vitest 覆盖）
mk_verdict() { # <file> <green> <branch> [extra-jq]
  local f="$1" green="$2" branch="$3" extra="${4:-}"
  jq -cn --argjson green "$green" --arg branch "$branch" \
    '{schemaVersion:1,green:$green,
      cases:[{file:"tests/repro/def-0001.spec.ts",title:"DEF-0001 点位名称纯空白被接受入库",
        defectId:"DEF-0001",expectedFail:true,testStatus:"expected",branch:$branch,green:$green,
        errorClass:"assertion",signatureMatched:$green,needsHumanJudgment:false,confirmFix:false,
        reason:"夹具判定",assertionId:"a1",signature:null,expectedSignature:null,differences:[]}],
      missingCases:[],orphanCases:[],
      summary:{cases:1,green:($green|if . then 1 else 0 end),red:($green|if . then 0 else 1 end),
        expectedFailMatched:0,evergreenPass:0,unexpectedPass:0,infrastructure:0,locator:0,
        signatureMismatch:0,unknown:0,needsHumanJudgment:0,confirmFix:0},
      errors:[]}' > "$f"
}

echo "沙箱 worktree 身份：${DEVENV_WORKTREE_ID}（suffix=${MOCK_STACK_SUFFIX}）"

# ---------------------------------------------------------------------------
# C1 ci 判绿：Playwright rc≠0 但引擎判绿 → exit 0（判定权威在引擎，非裸语义）
# ---------------------------------------------------------------------------
mk_verdict "$STATE/verdict-green.json" true expected-fail-match
: > "$STATE/calls.log"; : > "$STATE/lease-check.txt"; : > "$STATE/repro.log"
run_cmd c1 env MOCK_REPRO_RC=1 MOCK_CI_VERDICT="$STATE/verdict-green.json" \
  "$DEVENV" --json ci --run-id ci-green-a1
if [[ "$RC" == 0 ]] && grep -q 'playwright.repro.config.ts' "$STATE/calls.log" \
  && ! grep -q 'playwright.explore.config.ts' "$STATE/calls.log"; then
  pass "C1 ci 只跑复现轨道；Playwright rc=1 但引擎判绿 → exit 0（判定权在判定引擎）"
else
  fail "C1" "rc=$RC err=$(tail -3 "$SANDBOX/c1.err")"
fi
C1_FINAL="$(jq -s '[.[] | select(.command=="ci")][0]' "$SANDBOX/c1.out" 2>/dev/null || true)"
if [[ "$(jq -r '.status' <<<"$C1_FINAL")" == "ok" ]] && [[ "$(jq -r '.green' <<<"$C1_FINAL")" == "true" ]]; then
  pass "C1 终值事件 status=ok green=true（--json 结果流纯 JSONL）"
else
  fail "C1 终值" "$C1_FINAL"
fi
if grep -q 'lease-held' "$STATE/lease-check.txt" && ! grep -q 'lease-MISSING' "$STATE/lease-check.txt"; then
  pass "C1 复现轨道真跑窗口内持 stack 共享租约（#61）"
else
  fail "C1 租约" "$(cat "$STATE/lease-check.txt")"
fi
if [[ -f "$SANDBOX/artifacts/ci-green-a1/ci-verdict.json" ]] \
  && [[ "$(jq -r '.green' "$SANDBOX/artifacts/ci-green-a1/ci-verdict.json")" == "true" ]]; then
  pass "C1 判定证据落盘 ci-verdict.json（#72/#116 消费同一份）"
else
  fail "C1 判定落盘" "缺 ci-verdict.json"
fi
C1_REG="$DEVENV_STATE_DIR/e2e-runs/ci-green-a1.json"
if [[ "$(jq -r '.track' "$C1_REG")" == "ci" ]] && [[ "$(jq -r '.status' "$C1_REG")" == "ok" ]] \
  && [[ "$(jq -r '.exitCode' "$C1_REG")" == "0" ]]; then
  pass "C1 运行登记册 track=ci status=ok exitCode=0"
else
  fail "C1 登记册" "$(cat "$C1_REG" 2>/dev/null)"
fi
if ! grep -q "e2e-up-" <(ls "$STATE" 2>/dev/null); then
  pass "C1 拆栈完成（per-run up 标记已清除）"
else
  fail "C1 拆栈" "$(ls "$STATE" | grep e2e-up- || true)"
fi
if grep -q '"event":"ci.verdict"' "$SANDBOX/c1.out"; then
  pass "C1 机读判定事件 ci.verdict（嵌套 verdict 对象）"
else
  fail "C1 ci.verdict 事件" "$(head -5 "$SANDBOX/c1.out")"
fi
if grep -q '签名匹配' "$SANDBOX/c1.err"; then
  pass "C1 判绿时输出仍可见失败用例与签名匹配（人读行 stderr）"
else
  fail "C1 可见性" "$(tail -5 "$SANDBOX/c1.err")"
fi

# ---------------------------------------------------------------------------
# C2 ci 判红 = 任务失败 exit 4（基础设施支）
# ---------------------------------------------------------------------------
mk_verdict "$STATE/verdict-infra.json" false infrastructure
run_cmd c2 env MOCK_REPRO_RC=1 MOCK_CI_VERDICT="$STATE/verdict-infra.json" \
  "$DEVENV" --json ci --run-id ci-infra-a1
C2_FINAL="$(jq -s '[.[] | select(.command=="ci")][0]' "$SANDBOX/c2.out" 2>/dev/null || true)"
if [[ "$RC" == 4 ]] && [[ "$(jq -r '.status' <<<"$C2_FINAL")" == "failed" ]] \
  && [[ "$(jq -r '.exitCode' <<<"$C2_FINAL")" == "4" ]]; then
  pass "C2 基础设施判红 → exit 4 任务失败（终值 failed/4）"
else
  fail "C2" "rc=$RC final=$C2_FINAL"
fi
if grep -q '任务失败' "$SANDBOX/c2.err" && grep -q '不是探索发现产出' "$SANDBOX/c2.err"; then
  pass "C2 判红语义与 explore「发现=产出」明确区分（stderr 提示）"
else
  fail "C2 语义" "$(tail -4 "$SANDBOX/c2.err")"
fi
if [[ "$(jq -r '.status' "$DEVENV_STATE_DIR/e2e-runs/ci-infra-a1.json")" == "failed" ]]; then
  pass "C2 判红 run 登记册 status=failed（证据留存）"
else
  fail "C2 登记册" "$(cat "$DEVENV_STATE_DIR/e2e-runs/ci-infra-a1.json" 2>/dev/null)"
fi

# ---------------------------------------------------------------------------
# C3 预期失败却通过 → 红 + confirm-fix 触发提示
# ---------------------------------------------------------------------------
mk_verdict "$STATE/verdict-pass.json" false unexpected-pass
jq '.cases[0].confirmFix=true | .summary.confirmFix=1 | .summary.unexpectedPass=1' \
  "$STATE/verdict-pass.json" > "$STATE/verdict-pass2.json"
run_cmd c3 env MOCK_REPRO_RC=1 MOCK_CI_VERDICT="$STATE/verdict-pass2.json" \
  "$DEVENV" ci --run-id ci-pass-a1
if [[ "$RC" == 4 ]] && grep -q 'confirm-fix' "$SANDBOX/c3.err"; then
  pass "C3 预期失败却通过 → exit 4 + confirm-fix 触发提示"
else
  fail "C3" "rc=$RC err=$(tail -4 "$SANDBOX/c3.err")"
fi

# ---------------------------------------------------------------------------
# C4 定位失败 → 红 +「待判断」标记
# ---------------------------------------------------------------------------
mk_verdict "$STATE/verdict-loc.json" false locator
jq '.cases[0].needsHumanJudgment=true | .cases[0].errorClass="locator" | .summary.locator=1 | .summary.needsHumanJudgment=1' \
  "$STATE/verdict-loc.json" > "$STATE/verdict-loc2.json"
run_cmd c4 env MOCK_REPRO_RC=1 MOCK_CI_VERDICT="$STATE/verdict-loc2.json" \
  "$DEVENV" ci --run-id ci-loc-a1
if [[ "$RC" == 4 ]] && grep -q '需要人判断是 UI 改版还是缺陷' "$SANDBOX/c4.err"; then
  pass "C4 定位失败 → exit 4 +「需要人判断是 UI 改版还是缺陷」标记"
else
  fail "C4" "rc=$RC err=$(tail -4 "$SANDBOX/c4.err")"
fi

# ---------------------------------------------------------------------------
# C5 无结果 JSON = 无证据 → exit 4（不静默判绿）
# ---------------------------------------------------------------------------
run_cmd c5 env MOCK_NO_RESULTS=1 "$DEVENV" ci --run-id ci-nores-a1
if [[ "$RC" == 4 ]] && grep -q '无证据' "$SANDBOX/c5.err"; then
  pass "C5 复现轨道未产出 results.json → exit 4（无证据不得判定）"
else
  fail "C5" "rc=$RC err=$(tail -3 "$SANDBOX/c5.err")"
fi

# ---------------------------------------------------------------------------
# C6 前置：基础设施未运行 → exit 3；C7 run id 用法 → 2
# ---------------------------------------------------------------------------
run_cmd c6 env MOCK_INFRA_DOWN=1 "$DEVENV" ci --run-id ci-prereq-a1
if [[ "$RC" == 3 ]] && grep -q 'devenv up' "$SANDBOX/c6.err"; then
  pass "C6 共享基础设施未起 → exit 3 + 修复命令"
else
  fail "C6" "rc=$RC err=$(tail -3 "$SANDBOX/c6.err")"
fi
run_cmd c7a "$DEVENV" ci --run-id "BAD_ID"
run_cmd c7b "$DEVENV" ci --run-id "ci-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
run_cmd c7c "$DEVENV" ci --nope
if [[ "$RC" == 2 ]]; then pass "C7 未知参数 → exit 2"; else fail "C7c" "rc=$RC"; fi
if grep -q 'run id 非法' "$SANDBOX/c7a.err"; then pass "C7 非法 run id → exit 2"; else fail "C7a" "rc=$(cat "$SANDBOX/c7a.err")"; fi
if grep -q 'run id 非法' "$SANDBOX/c7b.err"; then pass "C7 超长 run id（>40）→ exit 2"; else fail "C7b" "$(tail -2 "$SANDBOX/c7b.err")"; fi

# ---------------------------------------------------------------------------
# C8 回收钩子（#113）：ci 启动登记钩子状态（合入后 invoked；未合入 absent 不阻塞）
# ---------------------------------------------------------------------------
C8_WANT=absent
if grep -q '^e2e_recycle_cleanup()' "$MINI/devenv/lib/e2e-recycle.sh" 2>/dev/null; then C8_WANT=invoked; fi
C8_GOT="$(jq -s '[.[] | select(.event=="ci.recycle")][0].status' "$SANDBOX/c1.out")"
if [[ "$C8_GOT" == "\"$C8_WANT\"" ]]; then
  pass "C8 ci 启动登记回收钩子状态（#113 在场=invoked / 缺席=absent，均不阻塞）"
else
  fail "C8" "want=$C8_WANT got=$C8_GOT"
fi

# ---------------------------------------------------------------------------
# C9 confirm-fix 成功路径：真跑 expect=pass → 写锁内落账（摘注解 + fixed）
# ---------------------------------------------------------------------------
: > "$STATE/calls.log"; : > "$STATE/lease-check.txt"; : > "$STATE/lifecycle-lock.txt"
cp "$E2E_DIR/$SPEC_REL" "$SANDBOX/spec-before.ts"
cp "$E2E_DIR/defects/DEF-0001.json" "$SANDBOX/record-before.json"
run_cmd c9 env MOCK_VERIFY_RC=0 "$DEVENV" --json e2e confirm-fix DEF-0001 --run-id fix-ok-a1 --by offline
C9_FINAL="$(jq -s '[.[] | select(.command=="e2e")][0]' "$SANDBOX/c9.out" 2>/dev/null || true)"
if [[ "$RC" == 0 ]] && [[ "$(jq -r '.defectStatus' <<<"$C9_FINAL")" == "fixed" ]]; then
  pass "C9 confirm-fix 真跑通过 → exit 0，终值 defectStatus=fixed"
else
  fail "C9" "rc=$RC final=$C9_FINAL err=$(tail -3 "$SANDBOX/c9.err")"
fi
if ! grep -q 'test.fail()' "$E2E_DIR/$SPEC_REL"; then
  pass "C9 预期失败注解已摘除（精确行匹配，用例进入常绿回归）"
else
  fail "C9 摘注解" "$(cat "$E2E_DIR/$SPEC_REL")"
fi
if [[ "$(jq -r '.status' "$E2E_DIR/defects/DEF-0001.json")" == "fixed" ]] \
  && [[ "$(jq -r '.fix.by' "$E2E_DIR/defects/DEF-0001.json")" == "offline" ]] \
  && [[ "$(jq -r '.graduation.failureSignature.errorClass' "$E2E_DIR/defects/DEF-0001.json")" == "assertion" ]]; then
  pass "C9 记录转 fixed + fix 落账，毕业签名历史保留"
else
  fail "C9 记录" "$(cat "$E2E_DIR/defects/DEF-0001.json")"
fi
if grep -q 'lifecycle-lock-held' "$STATE/lifecycle-lock.txt" && ! grep -q 'lifecycle-lock-MISSING' "$STATE/lifecycle-lock.txt"; then
  pass "C9 落账临界区持 e2e-lifecycle-<wt> 写锁（校验与写入无间隙）"
else
  fail "C9 写锁" "$(cat "$STATE/lifecycle-lock.txt" 2>/dev/null)"
fi
if grep -q 'lease-held' "$STATE/lease-check.txt" && ! grep -q 'lease-MISSING' "$STATE/lease-check.txt"; then
  pass "C9 真跑窗口持 stack 共享租约"
else
  fail "C9 租约" "$(cat "$STATE/lease-check.txt")"
fi
if grep -q 'playwright.verify.config.ts' "$STATE/calls.log"; then
  pass "C9 真跑用独立 verify 配置（testDir 在 repro/explore 树外）"
else
  fail "C9 verify 配置" "$(grep playwright "$STATE/calls.log" || true)"
fi
if [[ "$(jq -r '.track' "$DEVENV_STATE_DIR/e2e-runs/fix-ok-a1.json")" == "confirm-fix" ]] \
  && [[ "$(jq -r '.defectId' "$DEVENV_STATE_DIR/e2e-runs/fix-ok-a1.json")" == "DEF-0001" ]]; then
  pass "C9 运行登记册 track=confirm-fix + defectId 关联（证据互查）"
else
  fail "C9 登记册" "$(cat "$DEVENV_STATE_DIR/e2e-runs/fix-ok-a1.json" 2>/dev/null)"
fi

# ---------------------------------------------------------------------------
# C10 confirm-fix 判定不符（仍失败 / 空转）→ exit 9 零落盘
# ---------------------------------------------------------------------------
cp "$SANDBOX/spec-before.ts" "$E2E_DIR/$SPEC_REL"
cp "$SANDBOX/record-before.json" "$E2E_DIR/defects/DEF-0001.json"
printf '{"ok":false,"verdict":"still-failing","reason":"expect=pass 却仍失败","signature":null,"executed":false,"errorClass":"assertion"}\n' > "$STATE/cf-still.json"
run_cmd c10 env MOCK_VERIFY_RC=1 MOCK_CF_VERDICT="$STATE/cf-still.json" \
  "$DEVENV" e2e confirm-fix DEF-0001 --run-id fix-still-a1
if [[ "$RC" == 9 ]] && grep -q 'test.fail()' "$E2E_DIR/$SPEC_REL" \
  && [[ "$(jq -r '.status' "$E2E_DIR/defects/DEF-0001.json")" == "graduated" ]]; then
  pass "C10 真跑仍失败 → exit 9，用例与记录零改动（全有或全无）"
else
  fail "C10" "rc=$RC status=$(jq -r '.status' "$E2E_DIR/defects/DEF-0001.json")"
fi
printf '{"ok":false,"verdict":"not-executed","reason":"缺执行回执——空转","signature":null,"executed":false,"errorClass":null}\n' > "$STATE/cf-noexec.json"
run_cmd c10b env MOCK_VERIFY_RC=0 MOCK_CF_VERDICT="$STATE/cf-noexec.json" \
  "$DEVENV" e2e confirm-fix DEF-0001 --run-id fix-noexec-a1
if [[ "$RC" == 9 ]] && grep -q 'test.fail()' "$E2E_DIR/$SPEC_REL"; then
  pass "C10b 空转通过（缺执行回执）→ exit 9 零落盘（断言须真实执行）"
else
  fail "C10b" "rc=$RC err=$(tail -3 "$SANDBOX/c10b.err")"
fi

# ---------------------------------------------------------------------------
# C11 confirm-fix 前置：未知 ID → 10（零资源创建）；已 fixed → 8；用法 → 2
# ---------------------------------------------------------------------------
: > "$STATE/calls.log"
run_cmd c11 "$DEVENV" e2e confirm-fix DEF-9999
if [[ "$RC" == 10 ]] && ! grep -q 'compose.*up' "$STATE/calls.log"; then
  pass "C11 未知 ID → exit 10，零 run 资源创建"
else
  fail "C11" "rc=$RC calls=$(grep -c up "$STATE/calls.log" || true)"
fi
jq '.status="fixed" | .fix={at:"2026-11-29T00:00:00Z",by:"offline"}' "$SANDBOX/record-before.json" > "$E2E_DIR/defects/DEF-0001.json"
run_cmd c11b "$DEVENV" e2e confirm-fix DEF-0001
if [[ "$RC" == 8 ]]; then pass "C11b 已 fixed（重复确认）→ exit 8"; else fail "C11b" "rc=$RC"; fi
cp "$SANDBOX/record-before.json" "$E2E_DIR/defects/DEF-0001.json"
run_cmd c11c "$DEVENV" e2e confirm-fix
run_cmd c11d "$DEVENV" e2e confirm-fix BAD-ID
if [[ "$RC" == 2 ]]; then pass "C11d ID 形态非法 → exit 2"; else fail "C11d" "rc=$RC"; fi
if grep -q '缺 ID' "$SANDBOX/c11c.err"; then pass "C11c 缺 ID → exit 2"; else fail "C11c" "$(tail -2 "$SANDBOX/c11c.err")"; fi

# ---------------------------------------------------------------------------
# C12 回收钩子被调用：注入探针覆盖（追加到**最后 source 的库**，确保覆盖 #113 真实现）
# ---------------------------------------------------------------------------
cat >> "$MINI/devenv/lib/github-app-auth.sh" <<'HOOK'

# 离线测试注入：回收/到期清单探针（覆盖真实现在 lib/e2e-recycle.sh 的同名函数）
e2e_recycle_cleanup() { printf 'recycle-called\n' >> "$MOCK_DOCKER_STATE/recycle.txt"; return 0; }
e2e_pins_due_list() { printf 'pins-due-called\n' >> "$MOCK_DOCKER_STATE/recycle.txt"; return 0; }
HOOK
: > "$STATE/recycle.txt"
run_cmd c12 env MOCK_CI_VERDICT="$STATE/verdict-green.json" "$DEVENV" --json ci --run-id ci-hook-a1
if [[ "$RC" == 0 ]] && grep -q 'recycle-called' "$STATE/recycle.txt" \
  && [[ "$(jq -s '[.[] | select(.event=="ci.recycle")][0].status' "$SANDBOX/c12.out")" == '"invoked"' ]]; then
  pass "C12 #113 钩子在场：ci 启动调用机会式回收（事件 status=invoked）"
else
  fail "C12" "rc=$RC recycle=$(cat "$STATE/recycle.txt" 2>/dev/null)"
fi
if grep -q 'pins-due-called' "$STATE/recycle.txt"; then
  pass "C12b 钉住到期清单钩子被调用（advisory，不阻塞 ci）"
else
  fail "C12b" "$(cat "$STATE/recycle.txt" 2>/dev/null)"
fi

echo "----------------------------------------"
echo "PASS=$PASS_COUNT FAIL=$FAILURES"
[[ "$FAILURES" == 0 ]]