#!/usr/bin/env bash
# 认证密钥与种子变量的分发（#155，规格 §19 / §24）。不访问真实引擎。
# 四枚固定登录名只允许出现在 devenv/lib/stack.sh，本测试不写这四枚字面量。
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX=$(mktemp -d /tmp/devenv-auth-dist.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT

service_body() { # <file> <service>
  awk -v svc="$2" '
    $0 ~ "^  " svc ":$" { on = 1; next }
    on && /^  [a-z0-9-]+:$/ { exit }
    on { print }
  ' "$1"
}

# ---------------------------------------------------------------------------
# 登录名字面量只在私有状态写入处
# ---------------------------------------------------------------------------
DIGIT_RE='1380000000[1-4]'
HITS="$(grep -R -n -E "$DIGIT_RE" "$REPO_ROOT" \
  --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist \
  --exclude-dir=.devenv-state --exclude-dir=.artifacts --exclude-dir=generated \
  --exclude-dir=.turbo \
  | grep -v '/devenv/lib/stack.sh:' || true)"
[[ -z "$HITS" ]] && pass "登录名字面量只出现在 devenv/lib/stack.sh" \
  || fail "literals" "还出现在：$HITS"

# ---------------------------------------------------------------------------
# 凭据文件：0600、稳定、跨目录不同、登录名与写入处一致
# ---------------------------------------------------------------------------
(
  set -Eeuo pipefail
  REPO_ROOT="$REPO_ROOT"
  DEVENV_STATE_DIR="$SANDBOX/state-a"
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/stack.sh"
  auth_credentials_ensure
  printf 'jwt=%s\n' "$JWT_SECRET_EFFECTIVE"
  printf 'totp=%s\n' "$TOTP_ENCRYPTION_KEY_EFFECTIVE"
  printf 'field=%s\n' "$NE_SEED_FIELD_LOGIN_EFFECTIVE"
  printf 'sys=%s\n' "$NE_SEED_SYSADMIN_LOGIN_EFFECTIVE"
  printf 'sec=%s\n' "$NE_SEED_SECADMIN_LOGIN_EFFECTIVE"
  printf 'audit=%s\n' "$NE_SEED_AUDITADMIN_LOGIN_EFFECTIVE"
  printf 'fpw=%s\n' "$NE_SEED_FIELD_PASSWORD_EFFECTIVE"
  printf 'stot=%s\n' "$NE_SEED_SYSADMIN_TOTP_EFFECTIVE"
  printf 'zeros=%s\n' "$(auth_base32_from_hex "$(printf '%040d' 0)")"
  AUTH_CREDENTIALS_LOADED=0
  auth_credentials_ensure
  printf 'jwt2=%s\n' "$JWT_SECRET_EFFECTIVE"
  mode="$(stat -c '%a' "$DEVENV_STATE_DIR/auth-credentials.env" 2>/dev/null || stat -f '%Lp' "$DEVENV_STATE_DIR/auth-credentials.env")"
  printf 'mode=%s\n' "$mode"
  AUTH_ALLOWED_ORIGINS_FOR_INJECT="" \
    captured="$(auth_inject bash -c 'printf "mark=%s prefix=%s run=%s\n" "$NE_SEED_MARK" "$AUTH_REDIS_PREFIX" "$AUTH_RUN_ID"')"
  printf 'inject=%s\n' "$captured"
) > "$SANDBOX/a.out" 2> "$SANDBOX/a.err" || { printf 'ensure A failed:\n' >&2; cat "$SANDBOX/a.err" >&2; exit 1; }

(
  set -Eeuo pipefail
  REPO_ROOT="$REPO_ROOT"
  DEVENV_STATE_DIR="$SANDBOX/state-b"
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/stack.sh"
  auth_credentials_ensure
  printf 'jwt=%s\n' "$JWT_SECRET_EFFECTIVE"
  printf 'totp=%s\n' "$TOTP_ENCRYPTION_KEY_EFFECTIVE"
  printf 'field=%s\n' "$NE_SEED_FIELD_LOGIN_EFFECTIVE"
  printf 'fpw=%s\n' "$NE_SEED_FIELD_PASSWORD_EFFECTIVE"
) > "$SANDBOX/b.out" 2> "$SANDBOX/b.err" || { printf 'ensure B failed:\n' >&2; cat "$SANDBOX/b.err" >&2; exit 1; }

get() { awk -F= -v k="$2" '$1 == k { print substr($0, index($0, "=") + 1); exit }' "$1"; }
A_JWT="$(get "$SANDBOX/a.out" jwt)"
A_JWT2="$(get "$SANDBOX/a.out" jwt2)"
B_JWT="$(get "$SANDBOX/b.out" jwt)"
A_TOTP="$(get "$SANDBOX/a.out" totp)"
B_TOTP="$(get "$SANDBOX/b.out" totp)"
A_FIELD="$(get "$SANDBOX/a.out" field)"
B_FIELD="$(get "$SANDBOX/b.out" field)"
A_SYS="$(get "$SANDBOX/a.out" sys)"
A_SEC="$(get "$SANDBOX/a.out" sec)"
A_AUDIT="$(get "$SANDBOX/a.out" audit)"
A_FPW="$(get "$SANDBOX/a.out" fpw)"
B_FPW="$(get "$SANDBOX/b.out" fpw)"
A_STOT="$(get "$SANDBOX/a.out" stot)"
A_ZEROS="$(get "$SANDBOX/a.out" zeros)"
A_MODE="$(get "$SANDBOX/a.out" mode)"
A_INJECT="$(get "$SANDBOX/a.out" inject)"

[[ "$A_JWT" =~ ^[0-9a-f]{64}$ && "$A_TOTP" =~ ^[0-9a-f]{64}$ && "$A_JWT" != "$A_TOTP" ]] \
  && pass "JWT_SECRET 与 TOTP_ENCRYPTION_KEY 各是 64 hex" || fail "secrets" "jwt=$A_JWT totp=$A_TOTP"
[[ "$A_JWT" == "$A_JWT2" ]] && pass "同一状态目录再次生成保持稳定" || fail "stable" "jwt 变了"
[[ "$A_JWT" != "$B_JWT" && "$A_TOTP" != "$B_TOTP" && "$A_FPW" != "$B_FPW" ]] \
  && pass "不同 worktree 状态目录的密钥与口令不同" || fail "dirs" "两个目录撞了"
[[ "$A_FIELD" == "$B_FIELD" && "$A_FIELD" != "$A_SYS" && "$A_SYS" != "$A_SEC" && "$A_SEC" != "$A_AUDIT" ]] \
  && pass "四个登录名固定且互不相同" || fail "logins" "$A_FIELD $A_SYS $A_SEC $A_AUDIT"
for login in "$A_FIELD" "$A_SYS" "$A_SEC" "$A_AUDIT"; do
  grep -q "$login" "$REPO_ROOT/devenv/lib/stack.sh" || fail "login-source" "$login 不在写入处"
done
[[ "$A_FPW" =~ ^Aa1@[0-9a-f]{16}$ && "$A_STOT" =~ ^[A-Z2-7]{32}$ ]] \
  && pass "口令与动态口令密钥的字符集可进 compose" || fail "charset" "pw=$A_FPW totp=$A_STOT"
[[ "$A_ZEROS" == "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" ]] \
  && pass "Base32 零向量" || fail "base32" "$A_ZEROS"
[[ "$A_MODE" == "600" ]] && pass "凭据文件权限 0600" || fail "mode" "$A_MODE"
[[ "$A_INJECT" == mark=dev\ prefix=wt-* ]] && [[ "$A_INJECT" == *"run="* ]] \
  && pass "开发栈注入 dev 标记与 worktree 前缀" || fail "inject" "$A_INJECT"

(
  set -Eeuo pipefail
  REPO_ROOT="$REPO_ROOT"
  DEVENV_STATE_DIR="$SANDBOX/state-bad"
  mkdir -p "$DEVENV_STATE_DIR"
  printf 'JWT_SECRET=nope\nNE_SEED_MARK=dev\n' > "$DEVENV_STATE_DIR/auth-credentials.env"
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/stack.sh"
  auth_credentials_ensure
) > "$SANDBOX/bad.out" 2> "$SANDBOX/bad.err" && BAD_RC=0 || BAD_RC=$?
[[ "$BAD_RC" == 3 ]] && grep -q '删除该文件' "$SANDBOX/bad.err" \
  && pass "损坏的凭据文件 exit 3 并提示删除后重跑" || fail "corrupt" "rc=$BAD_RC $(tail -2 "$SANDBOX/bad.err")"

# ---------------------------------------------------------------------------
# compose 静态分发
# ---------------------------------------------------------------------------
DEV="$REPO_ROOT/devenv/compose.yaml"
E2E="$REPO_ROOT/devenv/compose.e2e.yaml"
APP_ENV="$(awk 'BEGIN{p=0} /^x-app-env:/{p=1} /^x-app-base:/{exit} p' "$DEV")"
RUN_ENV="$(awk 'BEGIN{p=0} /^x-run-env:/{p=1} /^x-run-labels:/{exit} p' "$E2E")"
API="$(service_body "$DEV" api)"
WORKER="$(service_body "$DEV" worker)"
TOOLS="$(service_body "$DEV" tools)"
E2E_API="$(service_body "$E2E" api)"
E2E_WORKER="$(service_body "$E2E" worker)"
E2E_EXEC="$(service_body "$E2E" e2e)"

[[ "$APP_ENV" != *JWT_SECRET* && "$APP_ENV" != *TOTP_ENCRYPTION_KEY* ]] \
  && pass "共享 app 环境不含两把密钥" || fail "app-env" "密钥进了共享锚点"
[[ "$API" == *'AUTH_ENTRY_MODE: static-intranet'* && "$API" == *'COOKIE_SECURE: "false"'* \
  && "$API" == *JWT_SECRET:* && "$API" == *TOTP_ENCRYPTION_KEY:* \
  && "$API" == *'TRUSTED_PROXIES: ""'* && "$API" == *AUTH_REDIS_PREFIX:* ]] \
  && pass "dev api 拿到入口、Cookie、两把密钥与 Redis 前缀" || fail "dev-api" "api 环境不符"
[[ "$WORKER" != *JWT_SECRET* && "$WORKER" != *TOTP_ENCRYPTION_KEY* ]] \
  && pass "dev worker 没有两把密钥" || fail "dev-worker" "worker 拿到了密钥"
[[ "$TOOLS" == *'AUTH_ENTRY_MODE: static-intranet'* && "$TOOLS" == *'COOKIE_SECURE: "false"'* \
  && "$TOOLS" == *TOTP_ENCRYPTION_KEY:* && "$TOOLS" == *NE_SEED_FIELD_LOGIN:* \
  && "$TOOLS" == *JWT_SECRET:* ]] \
  && pass "tools 拿到种子变量、入口与 JWT_SECRET（集成测试在 tools 里签发）" \
  || fail "tools" "tools 环境不符"
[[ "$RUN_ENV" != *JWT_SECRET* && "$RUN_ENV" != *TOTP_ENCRYPTION_KEY* ]] \
  && pass "e2e 共享环境不含两把密钥" || fail "run-env" "密钥进了 run 锚点"
[[ "$E2E_WORKER" != *JWT_SECRET* && "$E2E_WORKER" != *TOTP_ENCRYPTION_KEY* ]] \
  && pass "e2e worker 没有两把密钥" || fail "e2e-worker" "worker 拿到了密钥"
[[ "$E2E_API" == *'AUTH_ENTRY_MODE: ${E2E_AUTH_ENTRY_MODE:-static-intranet}'* \
  && "$E2E_API" == *'AUTH_ALLOWED_ORIGINS: http://web:4173'* \
  && "$E2E_API" == *JWT_SECRET:* && "$E2E_API" == *'COOKIE_SECURE: "false"'* ]] \
  && pass "e2e api 默认为 static-intranet，合法源只有 web:4173" || fail "e2e-api" "api 环境不符"
[[ "$E2E_EXEC" == *NE_SEED_FIELD_LOGIN:* && "$E2E_EXEC" == *E2E_RUN_ID:* \
  && "$E2E_EXEC" != *JWT_SECRET* && "$E2E_EXEC" != *TOTP_ENCRYPTION_KEY* \
  && "$E2E_EXEC" != *DATABASE_URL* ]] \
  && pass "e2e 执行器只有 NE_SEED_* 与既有 E2E_*，没有密钥和数据库连接" \
  || fail "executor" "执行器环境不符"

# ---------------------------------------------------------------------------
# 单次 run 可把入口覆盖成 static-internet，另一次仍是默认
# ---------------------------------------------------------------------------
mkdir -p "$SANDBOX/stubbin"
cat > "$SANDBOX/stubbin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "compose" ]]; then
  printf 'mode=%s\n' "${E2E_AUTH_ENTRY_MODE:-unset}" >> "${MOCK_LOG:?}"
fi
exit 0
MOCK
chmod +x "$SANDBOX/stubbin/docker"
(
  set -Eeuo pipefail
  export PATH="$SANDBOX/stubbin:$PATH"
  export MOCK_LOG="$SANDBOX/compose.log"
  export REPO_ROOT DEVENV_STATE_DIR="$SANDBOX/state-e2e"
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/stack.sh"
  source "$REPO_ROOT/devenv/lib/e2e.sh"
  E2E_IMAGE_EFFECTIVE="sha256:$(printf 'ab%.0s' {1..32})"
  WS_IMAGE_EFFECTIVE="$E2E_IMAGE_EFFECTIVE"
  e2e_derive_names t155a explore
  E2E_AUTH_ENTRY_MODE=static-internet e2e_compose config
  unset E2E_AUTH_ENTRY_MODE
  e2e_derive_names t155b explore
  e2e_compose config
) > "$SANDBOX/e2e.out" 2> "$SANDBOX/e2e.err" || { printf 'e2e_compose failed:\n' >&2; cat "$SANDBOX/e2e.err" >&2; exit 1; }
MODE1="$(sed -n '1p' "$SANDBOX/compose.log")"
MODE2="$(sed -n '2p' "$SANDBOX/compose.log")"
[[ "$MODE1" == "mode=static-internet" && "$MODE2" == "mode=static-intranet" ]] \
  && pass "一次 run 可覆盖 static-internet，另一次保持 static-intranet" \
  || fail "override" "modes=${MODE1:-空} / ${MODE2:-空}"

# ---------------------------------------------------------------------------
# web 未运行时合法源为空；运行中的 web 只贡献当前端口这对源。
# up 走 compose；restart 不重新加载环境，要靠 refresh_api_auth_env 按当前源重建 api。
# ---------------------------------------------------------------------------
mkdir -p "$SANDBOX/originbin"
cat > "$SANDBOX/originbin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
cmd="${1:-}"
[[ $# -gt 0 ]] && shift
if [[ "$cmd" == "ps" ]]; then
  want_web=0
  want_api=0
  for a in "$@"; do
    [[ "$a" == *service=web* ]] && want_web=1
    [[ "$a" == *service=api* ]] && want_api=1
  done
  if (( want_web )) && [[ "${MOCK_WEB_RUNNING:-}" == "1" ]]; then
    printf 'webcid-mock\n'
  fi
  if (( want_api )) && [[ "${MOCK_API_RUNNING:-}" == "1" ]]; then
    printf 'apicid-mock\n'
  fi
  exit 0
fi
if [[ "$cmd" == "port" ]]; then
  [[ "${MOCK_WEB_RUNNING:-}" == "1" ]] || exit 1
  printf '0.0.0.0:%s\n' "${MOCK_WEB_PORT:?}"
  exit 0
fi
if [[ "$cmd" == "inspect" ]]; then
  printf 'healthy\n'
  exit 0
fi
if [[ "$cmd" == "compose" ]]; then
  sub=""
  recreate=0
  for a in "$@"; do
    [[ "$a" == "up" || "$a" == "restart" ]] && sub="$a"
    [[ "$a" == "--force-recreate" ]] && recreate=1
  done
  if [[ -n "$sub" ]]; then
    printf 'sub=%s recreate=%s origins=%s\n' "$sub" "$recreate" "${AUTH_ALLOWED_ORIGINS-}" >> "${MOCK_LOG:?}"
  fi
fi
exit 0
MOCK
chmod +x "$SANDBOX/originbin/docker"
PAIR_A='http://localhost:49152,http://127.0.0.1:49152'
PAIR_B='http://localhost:18080,http://127.0.0.1:18080'
(
  set -Eeuo pipefail
  export PATH="$SANDBOX/originbin:$PATH"
  export MOCK_LOG="$SANDBOX/origins.log"
  export REPO_ROOT DEVENV_STATE_DIR="$SANDBOX/state-origins"
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/stack.sh"
  printf 'stopped=%s\n' "$(auth_allowed_origins)"
  export MOCK_WEB_RUNNING=1 MOCK_WEB_PORT=49152
  printf 'running=%s\n' "$(auth_allowed_origins)"
  export MOCK_WEB_PORT=18080
  printf 'changed=%s\n' "$(auth_allowed_origins)"
  unset MOCK_WEB_RUNNING
  printf 'down=%s\n' "$(auth_allowed_origins)"
  export MOCK_WEB_RUNNING=1 MOCK_WEB_PORT=49152
  compose up -d api worker
  export MOCK_WEB_PORT=18080
  compose up -d api worker
  export MOCK_API_RUNNING=1 MOCK_WEB_PORT=49152
  refresh_api_auth_env
  unset MOCK_WEB_RUNNING
  refresh_api_auth_env
) > "$SANDBOX/origins.out" 2> "$SANDBOX/origins.err" || { printf 'origins failed:\n' >&2; cat "$SANDBOX/origins.err" >&2; exit 1; }
STOPPED="$(get "$SANDBOX/origins.out" stopped)"
RUNNING="$(get "$SANDBOX/origins.out" running)"
CHANGED="$(get "$SANDBOX/origins.out" changed)"
DOWN="$(get "$SANDBOX/origins.out" down)"
UP_A="$(sed -n '1p' "$SANDBOX/origins.log")"
UP_B="$(sed -n '2p' "$SANDBOX/origins.log")"
RESTART_ON="$(sed -n '3p' "$SANDBOX/origins.log")"
RESTART_OFF="$(sed -n '4p' "$SANDBOX/origins.log")"
[[ -z "$STOPPED" && -z "$DOWN" ]] \
  && pass "web 未运行或已 down 时合法源为空" || fail "origins-empty" "stopped=$STOPPED down=$DOWN"
[[ "$RUNNING" == "$PAIR_A" && "$CHANGED" == "$PAIR_B" ]] \
  && pass "运行中的 web 只贡献当前端口这对源，换端口后旧源不在" \
  || fail "origins-pair" "running=$RUNNING changed=$CHANGED"
[[ "$UP_A" == "sub=up recreate=0 origins=$PAIR_A" \
  && "$UP_B" == "sub=up recreate=0 origins=$PAIR_B" ]] \
  && pass "up 在 web 已运行时带上当前这对源，不带上一个端口" \
  || fail "origins-up" "first=$UP_A second=$UP_B"
[[ "$RESTART_ON" == "sub=up recreate=1 origins=$PAIR_A" \
  && "$RESTART_OFF" == "sub=up recreate=1 origins=" ]] \
  && pass "restart 按当前源重建 api；web 已 down 后不再带上一对源" \
  || fail "origins-restart" "on=$RESTART_ON off=$RESTART_OFF"

if (( FAILURES )); then
  printf '%s 失败 / %s 通过\n' "$FAILURES" "$PASS_COUNT" >&2
  exit 1
fi
printf '%s 通过\n' "$PASS_COUNT"
exit 0
