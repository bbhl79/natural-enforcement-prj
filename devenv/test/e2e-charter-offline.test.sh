#!/usr/bin/env bash
# ============================================================================
# e2e charter 认领与 triage 衔接离线测试（#114）——不访问真实引擎/GitHub
#
# 覆盖（Spec-e2e §15 五要素 / §16 triage 衔接；票面 AC）：
#   1. charter 五要素校验：完整 → 0；缺任一要素 → 8 且**明确指出缺哪项**；
#      空内容/纯空白内容视同缺失；内联冒号形态合法（真实 bash 解析逻辑，非 mock）
#   2. 认领（评论留痕 + charter:claimed 标签；App 不能 assign 的平台偏差）：
#      合法 → gh comment + label 写入；已认领/已关闭/缺要素 → 8 且零 gh 写入
#   3. explore --charter 绑定：charter 入 run 登记册与 run.json；session sheet
#      结构化产出并回答「被检验的规则是否被违反」；未认领/缺要素 → 8 零资源
#   4. triage：过门禁缺陷 → needs-triage issue（mock gh）+ 缺陷 JSON issue 回链
#      （真实 op 应用）；门禁未过/已回链 → 8 零落盘；证据不全 → needs-info
#
# 接缝：devenv 命令面（charter / explore / e2e triage）+ 宿主桥；容器侧决策引擎
# 由 apps/e2e vitest 单测覆盖（session-sheet/triage 真实逻辑），mock 只复刻协议
# 字节格式（与 e2e-lifecycle-offline 同口径）。gh/curl 经 PATH mock + 一次性
# RSA 测试密钥（与 offline.test.sh 认证离线测试同口径）。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX=$(mktemp -d /tmp/devenv-e2e-charter.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# 最小仓库（真实 devenv 库 + 真实供应链声明）+ 一次性 RSA 测试密钥 + mock gh/curl
# ---------------------------------------------------------------------------
MINI="$SANDBOX/mini"
mkdir -p "$MINI"
cp -r "$REPO_ROOT/devenv" "$MINI/devenv"
mkdir -p "$MINI/apps/api" "$MINI/apps/web" "$MINI/apps/e2e/defects" \
         "$MINI/apps/e2e/replay" "$MINI/apps/e2e/tests" \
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
git -C "$MINI" init -q
git -C "$MINI" config user.email "offline@test"
git -C "$MINI" config user.name "offline"
git -C "$MINI" remote add origin "https://github.com/bbhl79/natural-enforcement-prj.git"
git -C "$MINI" add -A
git -C "$MINI" commit -qm init

mkdir -p "$SANDBOX/stubbin" "$SANDBOX/ghstate"
openssl genrsa -out "$SANDBOX/test-key.pem" 2048 2>/dev/null
chmod 600 "$SANDBOX/test-key.pem"
cat > "$SANDBOX/authorization.json" <<EOF
{"app_id":5899686,"app_slug":"bbhl79-agent","installation_id":185275262,
 "private_key_path":"$SANDBOX/test-key.pem","allowed_repositories":["bbhl79/natural-enforcement-prj"]}
EOF

# mock curl：只服务 token 换取（与 offline.test.sh 同形）
cat > "$SANDBOX/stubbin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '{"token":"FAKETOKEN_CHARTER","expires_at":"2026-11-29T16:00:00Z","permissions":{"issues":"write"}}\n'
EOF

# mock gh：有状态 issue/label 存储；一切写操作留痕（args + body）供断言
cat > "$SANDBOX/stubbin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
S="${MOCK_GH_STATE:?}"
mkdir -p "$S"
log() { printf '%s\n' "$*" >> "$S/calls.log"; }
cmd="${1:-}"; shift || true
case "$cmd" in
  issue)
    sub="${1:-}"; shift || true
    case "$sub" in
      view)
        n="${1:-}"; shift || true
        f="$S/issue-$n.json"
        if [[ ! -f "$f" ]]; then echo "Could not find issue #$n" >&2; exit 1; fi
        log "issue view $n"
        cat "$f" ;;
      comment)
        n="${1:-}"; shift || true
        body=""
        while [[ $# -gt 0 ]]; do case "$1" in --body-file) body="$(cat "$2")"; shift 2 ;; *) shift ;; esac; done
        log "issue comment $n"
        printf '%s\n' "$body" >> "$S/comments-$n.log"
        printf 'https://github.com/bbhl79/natural-enforcement-prj/issues/%s#issuecomment-1\n' "$n" ;;
      edit)
        n="${1:-}"; shift || true
        add=""
        while [[ $# -gt 0 ]]; do case "$1" in --add-label) add="$2"; shift 2 ;; *) shift ;; esac; done
        log "issue edit $n --add-label $add"
        f="$S/issue-$n.json"
        [[ -f "$f" ]] || exit 1
        jq --arg l "$add" '.labels += [{"name":$l}]' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
      create)
        title=""; body=""; label=""
        while [[ $# -gt 0 ]]; do
          case "$1" in
            --title) title="$2"; shift 2 ;;
            --body-file) body="$(cat "$2")"; shift 2 ;;
            --label) label="$2"; shift 2 ;;
            *) shift ;;
          esac
        done
        n=$(( $(cat "$S/next-number" 2>/dev/null || printf '200') + 1 ))
        printf '%s\n' "$n" > "$S/next-number"
        log "issue create --label $label --title $title"
        printf '%s\n' "$body" > "$S/created-body-$n.md"
        jq -n --argjson n "$n" --arg t "$title" --arg l "$label" \
          '{number:$n,title:$t,body:"",state:"OPEN",url:("https://github.com/bbhl79/natural-enforcement-prj/issues/"+($n|tostring)),labels:[{name:$l}]}' \
          > "$S/issue-$n.json"
        printf 'https://github.com/bbhl79/natural-enforcement-prj/issues/%s\n' "$n" ;;
      *) echo "mock gh: unsupported issue subcommand $sub" >&2; exit 1 ;;
    esac ;;
  label)
    sub="${1:-}"; shift || true
    case "$sub" in
      list)
        log "label list"
        if [[ -f "$S/labels.json" ]]; then jq -r '.[].name' "$S/labels.json"; else printf 'needs-triage\nneeds-info\nready-for-agent\n'; fi ;;
      create)
        name="${1:-}"
        log "label create $name"
        [[ -f "$S/labels.json" ]] || printf '[]' > "$S/labels.json"
        jq --arg n "$name" '. += [{"name":$n}]' "$S/labels.json" > "$S/labels.json.tmp" && mv "$S/labels.json.tmp" "$S/labels.json" ;;
      *) echo "mock gh: unsupported label subcommand $sub" >&2; exit 1 ;;
    esac ;;
  api)
    log "api $*"
    exit 1 ;;
  *) echo "mock gh: unsupported $cmd" >&2; exit 1 ;;
esac
EOF
chmod +x "$SANDBOX/stubbin/"*

export PATH="$SANDBOX/stubbin:$PATH"
export GHA_AUTHZ_FILE="$SANDBOX/authorization.json"
export MOCK_GH_STATE="$SANDBOX/ghstate"
export DEVENV_LOCK_ROOT="$SANDBOX/locks"
export DEVENV_STATE_DIR="$MINI/.devenv-state"
export DEVENV_E2E_ARTIFACTS_DIR="$SANDBOX/artifacts"
export DEVENV_WORKTREE_ID="wt-charter"
export DEVENV_LOCK_TIMEOUT=5
DEVENV="$MINI/devenv/devenv"

run_cmd() { # run_cmd <name> <cmd...>
  local name="$1"; shift
  set +e
  "$@" > "$SANDBOX/$name.out" 2> "$SANDBOX/$name.err"
  RC=$?
  set -e
}

# issue 夹具写入器：五要素完整 body（可删节/清空指定要素）
write_issue() { # <n> <state> <labels-csv> <body-file>
  local n="$1" state="$2" labels="$3" bodyfile="$4"
  jq -n --argjson n "$n" --arg s "$state" --arg l "$labels" --rawfile b "$bodyfile" \
    '{number:$n,title:("Charter-记录完整性-点位名称查重与唯一性"),body:$b,state:$s,
      url:("https://github.com/bbhl79/natural-enforcement-prj/issues/"+($n|tostring)),
      labels:($l | split(",") | map(select(length>0) | {name:.}))}' \
    > "$MOCK_GH_STATE/issue-$n.json"
}

FULL_BODY="$SANDBOX/full-body.md"
cat > "$FULL_BODY" <<'MD'
# Charter-记录完整性-点位名称查重与唯一性

## 业务场景
广州市自然资源执法点位登记：巡查人员登记新点位，系统按名称查重防止重复建档。

## 操作角色
执法巡查人员（点位登记操作者）；无认证/角色体系，当前域面以 API 操作者身份行使。

## 被检验的规则
记录完整性——点位名称查重：首尾空白填充的名称应与基准名视为同一点位（409 拒绝），
不得绕过唯一约束产生视觉同名重复记录（GAP-PT-NAME-02）。

## 高风险边界
空白填充变体（空格/制表/换行/全角空格）× 唯一约束边界；重复提交故意复用业务标识。

## 预期结论
若填充名被接受入库（201）则规则被违反（查重失效），登记缺陷并 needs-triage；
若 409 拒绝则规则在场。
MD

echo "=== 1. charter 五要素校验（真实 bash 解析逻辑） ==="

write_issue 101 OPEN "ready-for-agent" "$FULL_BODY"
run_cmd validate-ok bash "$DEVENV" --json charter validate 101
if [[ "$RC" == 0 ]] && jq -e '.valid == true and (.missing | length == 0)' "$SANDBOX/validate-ok.out" >/dev/null 2>&1; then
  pass "五要素完整 → validate exit 0，valid=true"
else
  fail "五要素完整 → validate exit 0" "rc=$RC out=$(head -c 300 "$SANDBOX/validate-ok.out")"
fi

# 逐要素缺失：删节该要素的整个小节 → 8 且拒绝原因**只**点名该要素
for elem in 业务场景 操作角色 被检验的规则 高风险边界 预期结论; do
  awk -v e="$elem" '
    /^## / { skip = ($0 == "## " e) }
    !skip { print }
  ' "$FULL_BODY" > "$SANDBOX/missing-body.md"
  write_issue 102 OPEN "ready-for-agent" "$SANDBOX/missing-body.md"
  run_cmd "validate-missing" bash "$DEVENV" --json charter validate 102
  reason="$(jq -r '.reason // ""' "$SANDBOX/validate-missing.out" 2>/dev/null || true)"
  if [[ "$RC" == 8 ]] && [[ "$reason" == *"$elem"* ]]; then
    # 其余四要素不应被点名（明确指出缺哪项，不是笼统拒绝）
    others_ok=1
    for other in 业务场景 操作角色 被检验的规则 高风险边界 预期结论; do
      [[ "$other" == "$elem" ]] && continue
      [[ "$reason" == *"$other"* ]] && others_ok=0
    done
    if (( others_ok )); then
      pass "缺「${elem}」→ exit 8 且只点名该要素"
    else
      fail "缺「${elem}」→ 只点名该要素" "reason=$reason"
    fi
  else
    fail "缺「${elem}」→ exit 8 且点名该要素" "rc=$RC reason=$reason"
  fi
done

# 空内容视同缺失：保留标题但小节内容为空白
sed 's/^广州市自然资源执法点位登记.*$/   /' "$FULL_BODY" > "$SANDBOX/empty-body.md"
write_issue 103 OPEN "ready-for-agent" "$SANDBOX/empty-body.md"
run_cmd validate-empty bash "$DEVENV" --json charter validate 103
if [[ "$RC" == 8 ]] && jq -e '.reason | test("业务场景")' "$SANDBOX/validate-empty.out" >/dev/null 2>&1; then
  pass "小节内容纯空白 → 视同缺失（业务场景）"
else
  fail "小节内容纯空白 → 视同缺失" "rc=$RC"
fi

# 内联冒号形态合法（## 业务场景：……）
cat > "$SANDBOX/inline-body.md" <<'MD'
## 业务场景：广州执法点位登记查重
## 操作角色：巡查人员
## 被检验的规则：名称查重应规范化首尾空白
## 高风险边界：空白填充变体绕过唯一约束
## 预期结论：填充名 201 即规则被违反
MD
write_issue 104 OPEN "ready-for-agent" "$SANDBOX/inline-body.md"
run_cmd validate-inline bash "$DEVENV" --json charter validate 104
if [[ "$RC" == 0 ]] && jq -e '.valid == true' "$SANDBOX/validate-inline.out" >/dev/null 2>&1; then
  pass "内联冒号形态（## 要素：内容）合法"
else
  fail "内联冒号形态合法" "rc=$RC out=$(head -c 200 "$SANDBOX/validate-inline.out")"
fi

# 非要素标题不误判：「## 被检验的规则补充」不算「被检验的规则」
cat > "$SANDBOX/prefix-body.md" <<'MD'
## 业务场景：广州执法点位登记
## 操作角色：巡查人员
## 被检验的规则补充：这里不是要素本体
## 高风险边界：空白填充
## 预期结论：填充名 201 即违反
MD
write_issue 105 OPEN "ready-for-agent" "$SANDBOX/prefix-body.md"
run_cmd validate-prefix bash "$DEVENV" --json charter validate 105
if [[ "$RC" == 8 ]] && jq -e '.reason | test("被检验的规则")' "$SANDBOX/validate-prefix.out" >/dev/null 2>&1; then
  pass "要素名前缀标题（被检验的规则补充）不误判为要素在场"
else
  fail "要素名前缀标题不误判" "rc=$RC"
fi

echo "=== 2. 认领（评论留痕 + 标签；App 不能 assign 的平台偏差） ==="

: > "$MOCK_GH_STATE/calls.log"
write_issue 110 OPEN "ready-for-agent" "$FULL_BODY"
run_cmd claim-ok bash "$DEVENV" --json charter claim 110 --by offline-agent
if [[ "$RC" == 0 ]] \
  && grep -q "issue comment 110" "$MOCK_GH_STATE/calls.log" \
  && grep -q "issue edit 110 --add-label charter:claimed" "$MOCK_GH_STATE/calls.log" \
  && grep -q "offline-agent" "$MOCK_GH_STATE/comments-110.log"; then
  pass "合法认领 → 评论留痕（操作者）+ charter:claimed 标签"
else
  fail "合法认领 → 评论 + 标签" "rc=$RC calls=$(cat "$MOCK_GH_STATE/calls.log")"
fi
if jq -e '.labels | map(.name) | index("charter:claimed")' "$MOCK_GH_STATE/issue-110.json" >/dev/null 2>&1; then
  pass "认领后 issue 携带 charter:claimed 标签（机器可读认领标记）"
else
  fail "认领后标签在场" "labels=$(jq -c '.labels' "$MOCK_GH_STATE/issue-110.json")"
fi

# 已认领 → 8，零 gh 写入
: > "$MOCK_GH_STATE/calls.log"
run_cmd claim-dup bash "$DEVENV" --json charter claim 110
if [[ "$RC" == 8 ]] && ! grep -q "issue comment\|issue edit" "$MOCK_GH_STATE/calls.log"; then
  pass "重复认领 → exit 8，零 gh 写入（并发探索互不重复）"
else
  fail "重复认领 → 8 零写入" "rc=$RC calls=$(cat "$MOCK_GH_STATE/calls.log")"
fi

# 缺要素 → 8 点名，零 gh 写入
awk '/^## 高风险边界/{skip=1;next} /^## /{skip=0} !skip{print}' "$FULL_BODY" > "$SANDBOX/no-risk-body.md"
write_issue 111 OPEN "ready-for-agent" "$SANDBOX/no-risk-body.md"
: > "$MOCK_GH_STATE/calls.log"
run_cmd claim-missing bash "$DEVENV" --json charter claim 111
if [[ "$RC" == 8 ]] && jq -e '.reason | test("高风险边界")' "$SANDBOX/claim-missing.out" >/dev/null 2>&1 \
  && ! grep -q "issue comment\|issue edit" "$MOCK_GH_STATE/calls.log"; then
  pass "缺要素认领 → exit 8 点名「高风险边界」，零 gh 写入"
else
  fail "缺要素认领 → 8 点名零写入" "rc=$RC"
fi

# 已关闭 → 8
write_issue 112 CLOSED "ready-for-agent" "$FULL_BODY"
run_cmd claim-closed bash "$DEVENV" --json charter claim 112
if [[ "$RC" == 8 ]]; then
  pass "已关闭 charter 认领 → exit 8"
else
  fail "已关闭 charter 认领 → 8" "rc=$RC"
fi

# issue 不存在 → 4（gh 读取失败，不是五要素问题）
run_cmd claim-noissue bash "$DEVENV" --json charter claim 999
if [[ "$RC" == 4 ]]; then
  pass "charter issue 不存在 → exit 4（读取失败）"
else
  fail "charter issue 不存在 → 4" "rc=$RC"
fi

# 用法错误：非正整数编号 → 2
run_cmd claim-usage bash "$DEVENV" charter claim abc
if [[ "$RC" == 2 ]]; then
  pass "非正整数 issue 编号 → exit 2"
else
  fail "非正整数编号 → 2" "rc=$RC"
fi

echo "=== 3. explore --charter 绑定（charter 入登记册/产物 + session sheet） ==="

# --- mock docker（与 e2e-offline/e2e-lifecycle-offline 同口径：状态化 mock）---
STATE="$SANDBOX/docker-state"
mkdir -p "$STATE/images" "$STATE/tags"
cat > "$SANDBOX/stubbin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
STATE="${MOCK_DOCKER_STATE:?}"
mkdir -p "$STATE/images" "$STATE/tags"
joined="$*"
{
  printf 'docker %s' "$*"
  printf ' | E2E_RUN_ID=%s E2E_TRACK=%s E2E_CHARTER=%s E2E_CHARTER_GAPS=%s\n' \
    "${E2E_RUN_ID:-}" "${E2E_TRACK:-}" "${E2E_CHARTER:-}" "${E2E_CHARTER_GAPS:-}"
} >> "$STATE/calls.log"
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
      # stdin 载荷通道（签名/session-sheet/needs-info-plan）：原样透传，不解 tar
      if [[ "$*" == *signature* || "$*" == *session-sheet* || "$*" == *needs-info-plan* ]]; then
        exec bash "$MOCK_CLI" "$@"
      fi
      n=$(( $(cat "$STATE/in-count" 2>/dev/null || printf '0') + 1 ))
      printf '%s\n' "$n" > "$STATE/in-count"
      mkdir -p "$STATE/in-$n"
      tar -xf - -C "$STATE/in-$n"
      # 树+载荷同通道（report / triage link）：载荷成员作 stdin
      if [[ "$*" == *report* || "$*" == *"triage link"* ]]; then
        exec bash "$MOCK_CLI" --root "$STATE/in-$n" "$@" < "$STATE/in-$n/.report-payload.json"
      fi
      exec bash "$MOCK_CLI" --root "$STATE/in-$n" "$@"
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
    id="sha256:$(printf '%s|%s|%s|%s|%s|%s|%s' "$tag" "$snap" "$pw" "$pwver" "$bargs" "$file" "$RANDOM" | sha256sum | awk '{print $1}')"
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
  pull) exit 0 ;;
  ps)
    project=""; service=""; runid=""; fmt=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --filter)
          f="$2"; shift 2
          case "$f" in
            label=com.docker.compose.project=*) project="${f#label=com.docker.compose.project=}" ;;
            label=com.docker.compose.service=*) service="${f#label=com.docker.compose.service=}" ;;
            label=devenv.e2e.run-id=*) runid="${f#label=devenv.e2e.run-id=}" ;;
            *) : ;;
          esac ;;
        --format) fmt="$2"; shift 2 ;;
        -a) shift ;;
        *) shift ;;
      esac
    done
    if [[ -n "$runid" ]]; then exit 0; fi
    cid=""
    if [[ -n "$project" && "$project" == *-e2e-* ]]; then
      if [[ -f "$STATE/e2e-up-$project" && "$service" =~ ^(api|worker|web)$ ]]; then cid="cid-$project-$service"; fi
    elif [[ -n "$service" ]]; then
      case "$service" in db|redis|rustfs) cid="cid-$service" ;; esac
    fi
    if [[ "$fmt" == *'{{.Names}}'* ]]; then
      [[ -n "$cid" ]] && printf '%s-name\n' "$cid"
    else
      [[ -n "$cid" ]] && printf '%s\n' "$cid"
    fi
    exit 0 ;;
  inspect)
    fmt=""
    while [[ $# -gt 0 ]]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) shift ;; esac; done
    if [[ "$fmt" == *Health.Status* ]]; then printf 'healthy\n'; fi ;;
  network)
    sub="$1"; shift || true
    case "$sub" in
      inspect) [[ -f "$STATE/net-$1" ]] ;;
      create) : > "$STATE/net-$1" ;;
      connect) : ;;
      disconnect) : ;;
      rm) rm -f "$STATE/net-$1" ;;
    esac ;;
  create) printf 'cid-artifacts\n' ;;
  cp)
    dest="${!#}"
    mkdir -p "$dest/test-results"
    if [[ -f "$STATE/results-fixture.json" ]]; then
      cp "$STATE/results-fixture.json" "$dest/results.json"
    else
      printf '{"stats":{"expected":1,"unexpected":0,"flaky":0,"skipped":0},"suites":[]}\n' > "$dest/results.json"
    fi
    printf 'trace\n' > "$dest/test-results/trace.zip" ;;
  rm|rmi) exit 0 ;;
  logs) printf 'mock logs\n' ;;
  *) exit 0 ;;
esac
MOCK
chmod +x "$SANDBOX/stubbin/docker"
export MOCK_DOCKER_STATE="$STATE"
export DEVENV_DOCKER_HOST="unix:///mock.sock"
export MOCK_STACK_SUFFIX="$(printf '%s' "wt-charter" | sha256sum | awk '{print $1}' | cut -c1-8)"

# --- 容器侧决策引擎 mock（真实逻辑由 apps/e2e vitest 覆盖；此处复刻协议字节格式）---
cat > "$SANDBOX/stubbin/fake-cli" <<'FAKE'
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
case "$sub" in
  charter)
    payload="$(cat)"
    printf '%s' "$payload" > "$MOCK_DOCKER_STATE/session-payload.json"
    findings="$(printf '%s' "$payload" | jq '[.. | objects | select(.name? == "property-finding")] | length')"
    greens="$(printf '%s' "$payload" | jq '[.. | objects | select(.name? == "property-run")] | length')"
    if (( findings > 0 )); then verdict="violated"; answer="是——被检验规则被违反（协议复刻；真实判定见 vitest）"
    elif (( greens > 0 )); then verdict="not-violated"; answer="否——规则属性全绿（协议复刻）"
    else verdict="inconclusive"; answer="证据不足（协议复刻）"; fi
    sheet="$(printf '%s' "$payload" | jq -c --arg v "$verdict" --arg a "$answer" \
      '{schemaVersion:1,charter:.charter,runId:.runId,question:"被检验的规则是否被违反",
        verdict:$v,answer:$a,ruleVerdicts:[],greenProperties:[],technicalAnomalies:[],skipped:[],
        evidencePointers:[(".artifacts/e2e/"+.runId+"/results.json")],nextActions:[]}')"
    printf 'SHEET\t%s\n' "$sheet"
    md="$(printf '# 探索会话记录（协议复刻）\n\n## 被检验的规则是否被违反\n\n**%s**\n' "$answer")"
    printf 'SHEET_MD\t%s\n' "$(b64 "$md")"
    printf 'END\tok\t0\tsession sheet：%s\n' "$verdict"
    exit 0 ;;
  triage)
    action="${args[1]:-}"
    if [[ "$action" == "needs-info-plan" ]]; then
      payload="$(cat)"
      printf '%s' "$payload" > "$MOCK_DOCKER_STATE/needs-info-payload.json"
      ok="$(printf '%s' "$payload" | jq -r '(.title|length>0) and (.summary|length>0) and ((.missing|gsub("^\\s+|\\s+$";"")|length)>0)')"
      if [[ "$ok" != "true" ]]; then
        printf 'END\terror\t2\tneeds-info 载荷 schema 不符（title/summary/missing 必填）\n'; exit 2
      fi
      title="$(printf '%s' "$payload" | jq -r '"证据不全待补：" + .title')"
      body="$(printf '%s' "$payload" | jq -r '"## 证据不全 → needs-info\n\n- 补证责任人：**" + (.owner // .discoveredBy // "报告人") + "**\n- 缺失证据：" + .missing + "\n\n补证完成后：devenv e2e report → devenv e2e triage"')"
      printf 'TITLE\t%s\n' "$title"
      printf 'BODY_B64\t%s\n' "$(b64 "$body")"
      printf 'END\tok\t0\tneeds-info issue 计划已输出\n'
      exit 0
    fi
    id="${args[2]:-}"
    f="$ROOT/defects/$id.json"
    if [[ ! -f "$f" ]]; then printf 'END\terror\t10\t缺陷不存在：%s\n' "$id"; exit 10; fi
    if ! jq -e . "$f" >/dev/null 2>&1; then printf 'END\terror\t10\tschema 不符：defects/%s.json\n' "$id"; exit 10; fi
    pre="$(jq -r '
      if (.status != "reported" and .status != "graduated") then "状态不符：当前 " + .status
      elif (.reproducibility.gate.allFailed != true) or (.reproducibility.gate.attempts < (if .reproducibility.kind == "pure" then 1 else 3 end)) then "门禁未过"
      elif .issue != null then "已回链 issue #" + (.issue|tostring)
      else "ok" end' "$f")"
    if [[ "$pre" != "ok" ]]; then printf 'END\terror\t8\t%s\n' "$pre"; exit 8; fi
    if [[ "$action" == "plan" ]]; then
      title="$(jq -r '.title' "$f")"
      body="$(jq -r '"## 过门禁缺陷 → needs-triage\n\n- 缺陷记录：apps/e2e/defects/" + .id + ".json\n- 复现：" + .reproducibility.replayCommand + "\n- 探索任务书：" + .charter' "$f")"
      printf 'TITLE\t%s\n' "$title"
      printf 'BODY_B64\t%s\n' "$(b64 "$body")"
      printf 'END\tok\t0\tneeds-triage issue 计划已输出（%s）\n' "$id"
      exit 0
    fi
    if [[ "$action" == "link" ]]; then
      payload="$(cat)"
      issue="$(printf '%s' "$payload" | jq -r '.issue')"
      rec="$(jq --argjson i "$issue" '.issue = $i' "$f")"
      printf 'W\tdefects/%s.json\t%s\n' "$id" "$(b64 "$rec")"
      printf 'W\t.registry.json\t%s\n' "$(b64 '{"defects":[]}')"
      printf 'END\tok\t0\t已回链 %s → issue #%s\n' "$id" "$issue"
      exit 0
    fi
    printf 'END\terror\t2\t未知 triage 动作：%s\n' "$action"; exit 2 ;;
  *)
    printf 'END\terror\t2\t未知子命令：%s\n' "$sub"; exit 2 ;;
esac
FAKE
chmod +x "$SANDBOX/stubbin/fake-cli"
export MOCK_CLI="$SANDBOX/stubbin/fake-cli"

# results.json 夹具：属性违反（property-finding 附件）
FINDING_B64="$(jq -cn '{schemaVersion:1,engine:"fast-check",property:"P0/GAP-PT-NAME-02/point-name-dedup-normalization",rule:"GAP-PT-NAME-02",charter:"#120",seed:1590727704,counterexample:["000000"," "],counterexamplePath:"0:0",numRuns:10,numShrinks:3,request:{method:"post",path:"/enforcement-points",body:{name:"点位查重-000000 ",lat:23.1291,lng:113.2644}}}' | openssl base64 -e -A)"
jq -cn --arg b "$FINDING_B64" '{stats:{expected:0,unexpected:1,flaky:0,skipped:0},suites:[{title:"properties/charter-gap-probes.spec.ts",file:"properties/charter-gap-probes.spec.ts",suites:[],specs:[{title:"GAP-PT-NAME-02",ok:false,tests:[{results:[{status:"failed",attachments:[{name:"property-finding",body:$b,contentType:"application/json"}]}]}]}]}]}' > "$STATE/results-fixture.json"

# 已认领 charter 夹具（#120）
write_issue 120 OPEN "ready-for-agent,charter:claimed" "$FULL_BODY"

: > "$STATE/calls.log"
export MOCK_PLAYWRIGHT_RC=1
run_cmd explore-bound bash "$DEVENV" --json explore --run-id exp114-bound --charter 120
export MOCK_PLAYWRIGHT_RC=0
REG="$MINI/.devenv-state/e2e-runs/exp114-bound.json"
RUNJSON="$SANDBOX/artifacts/exp114-bound/run.json"
SHEET="$SANDBOX/artifacts/exp114-bound/session-sheet.json"
if [[ "$RC" == 4 ]] \
  && jq -e '.charter.issue == 120' "$REG" >/dev/null 2>&1 \
  && jq -e '.charter.issue == 120 and .sessionSheet.verdict == "violated"' "$RUNJSON" >/dev/null 2>&1 \
  && jq -e '.verdict == "violated" and .question == "被检验的规则是否被违反"' "$SHEET" >/dev/null 2>&1 \
  && [[ -f "$SANDBOX/artifacts/exp114-bound/session-sheet.md" ]]; then
  pass "explore --charter：发现 run（exit 4）charter 入登记册 + run.json + session sheet（violated）"
else
  fail "explore --charter 绑定" "rc=$RC reg=$(jq -c '.charter // null' "$REG" 2>/dev/null) runjson=$(jq -c '.charter // null' "$RUNJSON" 2>/dev/null)"
fi
if grep -q "E2E_CHARTER=#120" "$STATE/calls.log"; then
  pass "执行器注入 E2E_CHARTER=#120（harness 预留位机械回填）"
else
  fail "执行器注入 E2E_CHARTER" "calls.log 无 E2E_CHARTER=#120"
fi
if grep -q "被检验的规则是否被违反" "$SANDBOX/artifacts/exp114-bound/session-sheet.md"; then
  pass "session-sheet.md 以「被检验的规则是否被违反」设问"
else
  fail "session-sheet.md 设问" "内容缺失"
fi
if jq -e '.sessionSheetVerdict == "violated" and .charter == "#120"' "$SANDBOX/explore-bound.out" >/dev/null 2>&1; then
  pass "explore 终值携带 charter + sessionSheetVerdict（机器可消费）"
else
  fail "explore 终值 charter 字段" "out=$(tail -1 "$SANDBOX/explore-bound.out")"
fi

# 未认领 charter → 8，零 run 资源（无 compose up / 无登记册）
write_issue 121 OPEN "ready-for-agent" "$FULL_BODY"
run_cmd explore-unclaimed bash "$DEVENV" --json explore --run-id exp114-unclaimed --charter 121
if [[ "$RC" == 8 ]] && [[ ! -f "$MINI/.devenv-state/e2e-runs/exp114-unclaimed.json" ]] \
  && ! grep -q "e2e-up-.*exp114-unclaimed" "$STATE/calls.log"; then
  pass "未认领 charter 绑定 → exit 8，零 run 资源（先认领后探索）"
else
  fail "未认领 charter → 8 零资源" "rc=$RC"
fi

# 缺要素 charter（即使已认领）→ 8 点名，零资源
awk '/^## 预期结论/{skip=1;next} /^## /{skip=0} !skip{print}' "$FULL_BODY" > "$SANDBOX/no-conclusion-body.md"
write_issue 122 OPEN "ready-for-agent,charter:claimed" "$SANDBOX/no-conclusion-body.md"
run_cmd explore-missing bash "$DEVENV" --json explore --run-id exp114-missing --charter 122
if [[ "$RC" == 8 ]] && jq -e '.reason | test("预期结论")' "$SANDBOX/explore-missing.out" >/dev/null 2>&1 \
  && [[ ! -f "$MINI/.devenv-state/e2e-runs/exp114-missing.json" ]]; then
  pass "缺要素 charter 绑定 → exit 8 点名「预期结论」，零资源（认领后编辑也复核）"
else
  fail "缺要素 charter 绑定 → 8 点名零资源" "rc=$RC"
fi

# 无 --charter 的 explore：不携带 charter 字段（向后兼容）
run_cmd explore-plain bash "$DEVENV" --json explore --run-id exp114-plain
if [[ "$RC" == 0 ]] && jq -e '.charter == null' "$MINI/.devenv-state/e2e-runs/exp114-plain.json" >/dev/null 2>&1; then
  pass "无 --charter 探索：登记册不携带 charter（既有行为不变）"
else
  fail "无 --charter 向后兼容" "rc=$RC"
fi

echo "=== 4. triage 衔接（needs-triage 回链 / needs-info 补证） ==="

# 过门禁缺陷夹具（reported + external-state 3 轮 allFailed）
cat > "$MINI/apps/e2e/defects/DEF-0002.json" <<'JSON'
{"schemaVersion":1,"id":"DEF-0002","title":"点位名称首尾空白填充绕过查重","summary":"填充名 201 入库，视觉同名重复记录",
 "status":"reported","engine":"fast-check","layer":"api","discoveredAt":"2026-11-29T00:00:00Z",
 "discoveredBy":"offline","charter":"#120 Charter-记录完整性","suspectedArea":"packages/contracts",
 "severity":"medium","reproducibility":{"kind":"external-state","replayCommand":"node apps/e2e/replay/DEF-0002.mjs",
 "counterexample":{"property":"P0/GAP-PT-NAME-02/point-name-dedup-normalization","request":{"method":"POST","path":"/enforcement-points","body":{"name":"点位查重-000000 "}}},
 "gate":{"attempts":3,"keySpaces":["rpt-a1","rpt-a2","rpt-a3"],"allFailed":true,"signatureMatched":true}},
 "evidence":[{"type":"json-report","uri":".artifacts/e2e/rpt-a1/replay.json"}],"sanitized":true}
JSON
printf 'process.exit(0)\n' > "$MINI/apps/e2e/replay/DEF-0002.mjs"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "defect fixture"

: > "$MOCK_GH_STATE/calls.log"
run_cmd triage-ok bash "$DEVENV" --json e2e triage DEF-0002
if [[ "$RC" == 0 ]] \
  && grep -q "issue create --label needs-triage" "$MOCK_GH_STATE/calls.log" \
  && jq -e '.issue == 201' "$MINI/apps/e2e/defects/DEF-0002.json" >/dev/null 2>&1 \
  && jq -e '.mode == "needs-triage" and .issue == 201 and .label == "needs-triage"' "$SANDBOX/triage-ok.out" >/dev/null 2>&1; then
  pass "过门禁缺陷 → needs-triage issue（App 身份）+ 缺陷 JSON issue 回链（op 原子应用）"
else
  fail "needs-triage + 回链" "rc=$RC calls=$(cat "$MOCK_GH_STATE/calls.log") issue=$(jq -r '.issue // "无"' "$MINI/apps/e2e/defects/DEF-0002.json")"
fi
if grep -q "apps/e2e/defects/DEF-0002.json" "$MOCK_GH_STATE/created-body-201.md" \
  && grep -q "node apps/e2e/replay/DEF-0002.mjs" "$MOCK_GH_STATE/created-body-201.md"; then
  pass "needs-triage issue 正文含记录路径与复现命令（可追溯）"
else
  fail "issue 正文回链内容" "body=$(head -c 200 "$MOCK_GH_STATE/created-body-201.md")"
fi

# 已回链 → 8，零 gh 写入（不重复建 issue）
: > "$MOCK_GH_STATE/calls.log"
run_cmd triage-dup bash "$DEVENV" --json e2e triage DEF-0002
if [[ "$RC" == 8 ]] && ! grep -q "issue create" "$MOCK_GH_STATE/calls.log"; then
  pass "已回链缺陷再 triage → exit 8，零 issue 创建"
else
  fail "已回链 → 8 零创建" "rc=$RC"
fi

# 门禁未过 → 8，零 gh 写入、零记录改动
jq 'del(.issue) | .reproducibility.gate.allFailed = false' "$MINI/apps/e2e/defects/DEF-0002.json" > "$SANDBOX/gate-failed.json"
cp "$SANDBOX/gate-failed.json" "$MINI/apps/e2e/defects/DEF-0002.json"
: > "$MOCK_GH_STATE/calls.log"
run_cmd triage-gate bash "$DEVENV" --json e2e triage DEF-0002
if [[ "$RC" == 8 ]] && ! grep -q "issue create" "$MOCK_GH_STATE/calls.log" \
  && jq -e '.issue == null' "$MINI/apps/e2e/defects/DEF-0002.json" >/dev/null 2>&1; then
  pass "门禁未过缺陷 triage → exit 8，零 issue、零回链（证据不全走 needs-info）"
else
  fail "门禁未过 → 8 零写入" "rc=$RC"
fi
git -C "$MINI" checkout -- apps/e2e/defects/DEF-0002.json

# needs-info：证据不全发现 → needs-info issue（补证责任明确），零缺陷登记
cat > "$SANDBOX/incomplete-finding.json" <<'JSON'
{"title":"证据终态吸收性缺口","summary":"markReady/markFailed 无 WHERE status 守卫，公开 API 无再触发路径",
 "charter":"#120 Charter-记录完整性","discoveredBy":"offline-agent",
 "evidence":[{"type":"log","uri":".artifacts/e2e/exp114-bound/logs/api.log"}]}
JSON
: > "$MOCK_GH_STATE/calls.log"
run_cmd triage-needsinfo bash "$DEVENV" --json e2e triage --needs-info --finding "$SANDBOX/incomplete-finding.json" \
  --missing "无公开 API 再触发处理路径：需队列级访问构造重复/乱序 job 的独立键空间重放证据" --owner charter-120-claimant
if [[ "$RC" == 0 ]] \
  && grep -q "issue create --label needs-info" "$MOCK_GH_STATE/calls.log" \
  && grep -q "charter-120-claimant" "$MOCK_GH_STATE/created-body-202.md" \
  && grep -q "无公开 API 再触发处理路径" "$MOCK_GH_STATE/created-body-202.md" \
  && jq -e '.mode == "needs-info" and .registered == false and .label == "needs-info"' "$SANDBOX/triage-needsinfo.out" >/dev/null 2>&1; then
  pass "证据不全 → needs-info issue（补证责任人 + 缺失证据明确），零缺陷登记"
else
  fail "needs-info 路径" "rc=$RC calls=$(cat "$MOCK_GH_STATE/calls.log")"
fi

# needs-info 缺 --missing → 2（补证责任必须明确）
run_cmd triage-nomissing bash "$DEVENV" e2e triage --needs-info --finding "$SANDBOX/incomplete-finding.json"
if [[ "$RC" == 2 ]]; then
  pass "needs-info 缺 --missing → exit 2"
else
  fail "needs-info 缺 --missing → 2" "rc=$RC"
fi

# 模式互斥 → 2
run_cmd triage-mutex bash "$DEVENV" e2e triage DEF-0002 --needs-info --finding "$SANDBOX/incomplete-finding.json" --missing x
if [[ "$RC" == 2 ]]; then
  pass "两种 triage 模式互斥 → exit 2"
else
  fail "模式互斥 → 2" "rc=$RC"
fi

echo
echo "PASS=$PASS_COUNT FAIL=$FAILURES"
[[ "$FAILURES" == 0 ]]