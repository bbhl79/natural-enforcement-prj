#!/usr/bin/env bash
# ============================================================================
# 智能体界面静态门禁离线测试——不访问真实引擎 / 网络 / 容器
#
# 覆盖 devenv/lib/agent-surface.sh 的每个检查项（每项至少一个违规夹具必须被检出）：
#   a) 指针完整性（悬空指针检出；占位符与「子树整体移除」豁免）
#   b) ADR 命名 / 时间戳合法 / 时间戳唯一
#   c) 证据目录约定与 .gitignore 忽略
#   d) compose 无宿主路径 bind 挂载、无 network_mode: host
#   e) 供应链补充声明（minimumReleaseAgeIgnoreMissingTime / 例外精确版本 / 禁用键）
#   f) 版本矩阵 ↔ pnpm-workspace.yaml catalog / devenv/images.lock
#   g) .worktreeinclude 三分类
#   另加 agent_surface_orphans（暂不接入 docs_check）与真实仓库洁净度
#   （含 docs/agents、docs/adr、GLOSSARY.md 被移除的实验态副本）。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"
LIB="$REPO_ROOT/devenv/lib/agent-surface.sh"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

# shellcheck source=../lib/agent-surface.sh
source "$LIB"

SANDBOX="$(mktemp -d /tmp/devenv-agent-surface.XXXXXX)"
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# 夹具：只含检查读取的最小合法树（$BASE），逐用例复制后改一处
# ---------------------------------------------------------------------------
BASE="$SANDBOX/base"

# 证据目录默认值行（拆成函数，避免本文件自身被 EVIDENCE_DIR 扫描误判）
ev_default() { printf 'EVIDENCE_DIR="$REPO_ROOT/%s"\n' "$1"; }

build_base() {
  rm -rf "$BASE"
  mkdir -p "$BASE/devenv/lib" "$BASE/devenv/test" "$BASE/docs/agents" \
    "$BASE/docs/adr" "$BASE/docs/research" "$BASE/apps/web/src" \
    "$BASE/apps/web/test" "$BASE/apps/api/test" \
    "$BASE/apps/e2e/tests/explore" "$BASE/apps/e2e/tests/journey"
  cat > "$BASE/AGENTS.md" <<'MD'
# 入口

命令面权威文档：`devenv/COMMANDS.md`；worktree 分类见 `.worktreeinclude`；
领域文档：根目录 `GLOSSARY.md` + `docs/adr/`；细则见 `docs/agents/guide.md`。
MD
  cat > "$BASE/CLAUDE.md" <<'MD'
遵循 @AGENTS.md —— 细则见 `docs/agents/guide.md`。
MD
  cat > "$BASE/docs/agents/guide.md" <<'MD'
# 指引

另见 `docs/agents/other.md`；调研索引 `docs/research/README.md`；
调研报告按 `docs/research/*.md` 组织；示例 `docs/adr/2026-01-02-03-04-基线决策.md:12`。
MD
  : > "$BASE/docs/agents/other.md"
  : > "$BASE/devenv/COMMANDS.md"
  : > "$BASE/apps/web/src/index.css"
  printf 'GLOSSARY\n' > "$BASE/GLOSSARY.md"
  printf '基线决策\n' > "$BASE/docs/adr/2026-01-02-03-04-基线决策.md"
  ev_default '.artifacts/12-sample' > "$BASE/devenv/test/sample.sh"
  ev_default '.artifacts/e2e/<run-id>' > "$BASE/devenv/lib/sample.sh"
  for f in evidence-panel.spec.tsx nearby-table.spec.tsx evidence-upload.spec.ts \
    form-uniqueness.spec.tsx evidence-ui-flow.spec.tsx; do
    printf '// fixture\n' > "$BASE/apps/web/test/$f"
  done
  for f in evidence.spec.ts point-guard.spec.ts api-flow.spec.ts; do
    printf '// fixture\n' > "$BASE/apps/api/test/$f"
  done
  printf '// fixture: explore charter\n' > "$BASE/apps/e2e/tests/explore/charter-ui-journey.spec.ts"
  printf '#!/usr/bin/env bash\n# fixture smoke references test/evidence-ui-flow.spec.tsx\n' \
    > "$BASE/devenv/test/evidence-ui-smoke.sh"
  cat > "$BASE/devenv/compose.yaml" <<'YAML'
services:
  tools:
    image: ${WORKSPACE_IMAGE}
    volumes:
      - turbo-cache:/workspace/.turbo

volumes:
  turbo-cache:
YAML
  cat > "$BASE/devenv/images.lock" <<'LOCK'
NODE_IMAGE=node:26.13.1-slim@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
DB_IMAGE=postgis/postgis:18-3.6@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
REDIS_IMAGE=redis:8.2.11-alpine@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
RUSTFS_IMAGE=rustfs/rustfs:1.0.6@sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble@sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
LOCK
  cat > "$BASE/devenv/tools.Dockerfile" <<'DOCKER'
FROM node:26.13.1-slim
RUN npm install -g pnpm@12.21.0
DOCKER
  cat > "$BASE/pnpm-workspace.yaml" <<'YAML'
packages:
  - apps/*

minimumReleaseAge: 1440
minimumReleaseAgeStrict: true
minimumReleaseAgeIgnoreMissingTime: false

allowBuilds:
  prisma@7.10.1: true

catalog:
  typescript: "6.0.3"
  "@prisma/client": "7.10.1"
  "@playwright/test": "1.65.1"
YAML
  cat > "$BASE/package.json" <<'JSON'
{
  "name": "fixture",
  "private": true,
  "packageManager": "pnpm@12.21.0",
  "devDependencies": { "turbo": "2.11.11" }
}
JSON
  cat > "$BASE/docs/research/README.md" <<'MD'
# 调研索引

## 一、锁定决策速览

### 版本矩阵（详情：version-matrix.md）

| 组件 | 锁定值 | 备注 |
| --- | --- | --- |
| Node.js | **26 LTS（26.13.1）**，镜像 `node:26.13.1-slim` | 备选 24 |
| TypeScript | **6.0.x**（6.0.3） | TS 7.0 未采用 |
| Prisma | **7.x**（@prisma/client 7.10.1） | 不押 RC |
| PostgreSQL + PostGIS | `postgis/postgis:18-3.6` | 保守回退 `17-3.5` |
| Redis | `redis:8.2.11` | 自托管 |
| rustfs | `rustfs/rustfs:1.0.6` | dev/e2e |
| Playwright | **1.65.1** + `mcr.microsoft.com/playwright:v1.65.1-noble` | npm 与镜像同版本 |
| pnpm / Turborepo | **12.21.0 / 2.11.x** | 见 monorepo 决策 |

镜像锁定策略：完整 tag + digest 双层锁。
MD
  cat > "$BASE/.worktreeinclude" <<'WT'
# worktree 配置分类

## 可复制

- 受版本控制配置。

## 每 worktree 必须重新生成

- 运行身份与凭据。

## 不得复制

- 运行产物与凭据。
WT
  printf '.artifacts/\nnode_modules/\n' > "$BASE/.gitignore"
}

new_case() { # <name> → 回显 $BASE 的副本路径
  local dir="$SANDBOX/case-$1"
  cp -R "$BASE" "$dir"
  printf '%s' "$dir"
}

insert_after() { # <file> <锚点正则> <插入行>
  awk -v anchor="$2" -v ins="$3" '{ print } $0 ~ anchor { print ins }' "$1" > "$1.tmp"
  mv "$1.tmp" "$1"
}

sub_in_file() { # <file> <from> <to>（字面替换，from 不按正则解释）
  awk -v a="$2" -v b="$3" '
    {
      line = $0; out = ""
      while ((i = index(line, a)) > 0) {
        out = out substr(line, 1, i - 1) b
        line = substr(line, i + length(a))
      }
      print out line
    }
  ' "$1" > "$1.tmp"
  mv "$1.tmp" "$1"
}

RC=0
VIOLATIONS=""
run_check() { # <dir>
  RC=0
  agent_surface_check "$1" || RC=$?
  VIOLATIONS="$AGENT_SURFACE_VIOLATIONS"
}

flat() { printf '%s' "$VIOLATIONS" | tr '\n' ';'; }

expect_clean() { # <name> <dir>
  run_check "$2"
  if (( RC == 0 )); then
    pass "$1"
  else
    fail "$1" "期望洁净，实际（rc=${RC}）：$(flat)"
  fi
}

expect_violation() { # <name> <dir> <期望消息片段>
  run_check "$2"
  if (( RC != 1 )); then
    fail "$1" "期望返回 1，实际 ${RC}（${VIOLATIONS:-无违规}）"
    return
  fi
  if printf '%s\n' "$VIOLATIONS" | grep -Fq -- "$3"; then
    pass "$1"
  else
    fail "$1" "违规消息缺「$3」：$(flat)"
  fi
}

build_base

# ---------------------------------------------------------------------------
# 基线夹具必须洁净（否则后续「检出」断言无意义）
# ---------------------------------------------------------------------------
expect_clean "T1 最小合法夹具洁净" "$BASE"

# ---------------------------------------------------------------------------
# a) 指针完整性
# ---------------------------------------------------------------------------
F=$(new_case pointer-dangling)
printf '\n细则见 `docs/agents/missing-guide.md`。\n' >> "$F/AGENTS.md"
expect_violation "T2 悬空指针被检出" "$F" '指针悬空：AGENTS.md 引用 docs/agents/missing-guide.md'

F=$(new_case pointer-placeholder)
printf '\n示例 `docs/research/*.md` 与 `docs/<context>/x.md`、`apps/*/src`。\n' >> "$F/docs/agents/guide.md"
expect_clean "T3 占位符指针不判悬空" "$F"

F=$(new_case pointer-stripped)
rm -rf "$F/docs/agents" "$F/docs/adr" "$F/GLOSSARY.md"
expect_clean "T4 文档子树整体移除不判悬空" "$F"

F=$(new_case pointer-missing-file)
rm -f "$F/docs/agents/other.md"
expect_violation "T5 子树存在而文件缺失判悬空" "$F" '指针悬空：docs/agents/guide.md 引用 docs/agents/other.md'

# ---------------------------------------------------------------------------
# i) 文档内链完整性
# ---------------------------------------------------------------------------
F=$(new_case doc-link-broken)
printf '\n相关：[操作手册](../agents/manual.md)。\n' >> "$F/docs/adr/2026-01-02-03-04-基线决策.md"
expect_violation "T5b 文档内链断裂被检出" "$F" '文档内链断：docs/adr/2026-01-02-03-04-基线决策.md → ../agents/manual.md'

F=$(new_case doc-link-ok)
printf '\n相关：[指引](../agents/guide.md)；外链 [x](https://example.com/a.md)；锚点 [本页](#决策)。\n' >> "$F/docs/adr/2026-01-02-03-04-基线决策.md"
expect_clean "T5c 存在的内链、外链与锚点不误报" "$F"

# ---------------------------------------------------------------------------
# b) ADR 命名与时间戳
# ---------------------------------------------------------------------------
F=$(new_case adr-name)
printf 'x\n' > "$F/docs/adr/notes.md"
expect_violation "T6 ADR 命名违规被检出" "$F" 'ADR 命名违规：docs/adr/notes.md'

F=$(new_case adr-time)
printf 'x\n' > "$F/docs/adr/2026-13-02-25-61-非法时间.md"
expect_violation "T7 ADR 时间戳非法被检出" "$F" 'ADR 时间戳非法'

F=$(new_case adr-dup)
printf 'x\n' > "$F/docs/adr/2026-01-02-03-04-另一决策.md"
expect_violation "T8 ADR 时间戳重复被检出" "$F" 'ADR 时间戳重复：2026-01-02-03-04'

# ---------------------------------------------------------------------------
# c) 证据目录约定
# ---------------------------------------------------------------------------
F=$(new_case evidence-bad)
ev_default '.artifacts/Bad_Slug' > "$F/devenv/test/sample.sh"
expect_violation "T9 证据目录默认值违规被检出" "$F" '证据目录默认值不合约定'

F=$(new_case evidence-ok)
ev_default '.artifacts/12-ok-slug' > "$F/devenv/test/sample.sh"
ev_default '.artifacts/ci/run-1' > "$F/devenv/lib/sample.sh"
ev_default '.artifacts/auth-acceptance/20260101T000000Z' > "$F/devenv/test/extra.sh"
expect_clean "T10 票号-slug 与 e2e/ci/auth-acceptance 目录合规" "$F"

F=$(new_case evidence-gitignore)
printf 'node_modules/\n' > "$F/.gitignore"
expect_violation "T11 .artifacts 未被忽略被检出" "$F" '.gitignore 未忽略 .artifacts/'

# ---------------------------------------------------------------------------
# d) compose 无 bind 挂载 / 无宿主网络
# ---------------------------------------------------------------------------
F=$(new_case compose-bind)
insert_after "$F/devenv/compose.yaml" 'turbo-cache:/workspace' '      - ./src:/workspace/src'
expect_violation "T12 宿主路径 bind 挂载被检出" "$F" '宿主路径 bind 挂载：./src:/workspace/src'

F=$(new_case compose-abs-bind)
insert_after "$F/devenv/compose.yaml" 'turbo-cache:/workspace' '      - /var/run/docker.sock:/var/run/docker.sock'
expect_violation "T13 绝对路径 bind 挂载被检出" "$F" '宿主路径 bind 挂载'

F=$(new_case compose-network)
insert_after "$F/devenv/compose.yaml" 'image: ' '    network_mode: host'
expect_violation "T14 network_mode: host 被检出" "$F" 'network_mode: host'

F=$(new_case compose-named-ok)
insert_after "$F/devenv/compose.yaml" 'turbo-cache:/workspace' '      - e2e-artifacts:/artifacts'
expect_clean "T15 命名卷不算 bind 挂载" "$F"

# ---------------------------------------------------------------------------
# e) 供应链补充声明
# ---------------------------------------------------------------------------
F=$(new_case sc-ignore-missing-true)
sub_in_file "$F/pnpm-workspace.yaml" 'minimumReleaseAgeIgnoreMissingTime: false' 'minimumReleaseAgeIgnoreMissingTime: true'
expect_violation "T16 minimumReleaseAgeIgnoreMissingTime: true 被检出" "$F" 'minimumReleaseAgeIgnoreMissingTime'

F=$(new_case sc-ignore-missing-absent)
sub_in_file "$F/pnpm-workspace.yaml" 'minimumReleaseAgeIgnoreMissingTime: false' 'minimumReleaseAgeStrict: true'
expect_violation "T17 缺 minimumReleaseAgeIgnoreMissingTime 被检出" "$F" 'minimumReleaseAgeIgnoreMissingTime'

F=$(new_case sc-exclude-range)
cat >> "$F/pnpm-workspace.yaml" <<'YAML'
minimumReleaseAgeExclude:
  - zod@^4.6.7
YAML
expect_violation "T18 冷却期例外范围被检出" "$F" 'minimumReleaseAgeExclude 例外必须精确到 pkg@version'

F=$(new_case sc-exclude-bare)
cat >> "$F/pnpm-workspace.yaml" <<'YAML'
minimumReleaseAgeExclude:
  - zod
YAML
expect_violation "T19 冷却期例外裸包名被检出" "$F" 'minimumReleaseAgeExclude 例外必须精确到 pkg@version'

F=$(new_case sc-exclude-exact)
cat >> "$F/pnpm-workspace.yaml" <<'YAML'
minimumReleaseAgeExclude:
  - zod@4.6.7
YAML
expect_clean "T20 精确 pkg@version 例外合规" "$F"

F=$(new_case sc-only-built)
cat >> "$F/pnpm-workspace.yaml" <<'YAML'
onlyBuiltDependencies:
  - prisma
YAML
expect_violation "T21 onlyBuiltDependencies 被检出" "$F" '禁止 onlyBuiltDependencies'

F=$(new_case sc-ignored-built)
cat >> "$F/pnpm-workspace.yaml" <<'YAML'
ignoredBuiltDependencies:
  - prisma
YAML
expect_violation "T22 ignoredBuiltDependencies 被检出" "$F" '禁止 ignoredBuiltDependencies'

# ---------------------------------------------------------------------------
# f) 版本矩阵漂移
# ---------------------------------------------------------------------------
F=$(new_case matrix-image-drift)
sub_in_file "$F/docs/research/README.md" 'node:26.13.1-slim' 'node:26.13.2-slim'
expect_violation "T23 Node 镜像 tag 漂移被检出" "$F" '版本矩阵漂移：README 行「Node.js」'

F=$(new_case matrix-catalog-drift)
sub_in_file "$F/pnpm-workspace.yaml" 'typescript: "6.0.3"' 'typescript: "6.0.4"'
expect_violation "T24 TypeScript catalog 漂移被检出" "$F" '版本矩阵漂移：README 行「TypeScript」'

F=$(new_case matrix-playwright-drift)
sub_in_file "$F/devenv/images.lock" 'playwright:v1.65.1-noble' 'playwright:v1.65.2-noble'
expect_violation "T25 Playwright 镜像与 catalog 不一致被检出" "$F" '版本矩阵漂移：README 行「Playwright」'

F=$(new_case matrix-range-skip)
sub_in_file "$F/docs/research/README.md" '**12.21.0 / 2.11.x**' '**12.21.x / 2.11.x**'
expect_clean "T26 范围值（x）行跳过核对" "$F"

F=$(new_case matrix-table-missing)
printf '# 调研索引\n\n## 一、锁定决策速览\n\n无表格。\n' > "$F/docs/research/README.md"
expect_violation "T27 缺版本矩阵表被检出" "$F" '缺「版本矩阵」表'

# ---------------------------------------------------------------------------
# g) .worktreeinclude 三分类
# ---------------------------------------------------------------------------
F=$(new_case worktree-heading)
sub_in_file "$F/.worktreeinclude" '## 不得复制' '## 其它'
expect_violation "T28 .worktreeinclude 三分类缺失被检出" "$F" '.worktreeinclude 缺可复制'

# ---------------------------------------------------------------------------
# 真实仓库：当前工作树必须洁净
# ---------------------------------------------------------------------------
expect_clean "T29 真实仓库洁净" "$REPO_ROOT"

# 实验态副本（docs/agents、docs/adr、GLOSSARY.md 被移除）也必须洁净
REDUCED="$SANDBOX/reduced"
mkdir -p "$REDUCED"
(
  cd "$REPO_ROOT"
  # 工作树里可能有已删但未暂存的文件（git ls-files 仍会列出），只打包存在的路径
  git ls-files -co --exclude-standard -z |
    while IFS= read -r -d '' f; do
      if [ -e "$f" ]; then printf '%s\0' "$f"; fi
    done | tar --null -T - -cf -
) | ( cd "$REDUCED" && tar -xf - )
rm -rf "$REDUCED/docs/agents" "$REDUCED/docs/adr" "$REDUCED/GLOSSARY.md"
expect_clean "T30 移除 docs/agents、docs/adr、GLOSSARY.md 的副本洁净" "$REDUCED"

# ---------------------------------------------------------------------------
# agent_surface_orphans（暂不接入 docs_check；此处只验夹具语义）
# ---------------------------------------------------------------------------
RC=0
agent_surface_orphans "$BASE" || RC=$?
if (( RC == 0 )); then
  pass "T31 可达文档无孤儿"
else
  fail "T31 可达文档无孤儿" "实际：$(printf '%s' "$AGENT_SURFACE_VIOLATIONS" | tr '\n' ';')"
fi

F=$(new_case orphan)
printf '# 孤儿\n' > "$F/docs/agents/orphan.md"
RC=0
agent_surface_orphans "$F" || RC=$?
if (( RC == 1 )) && printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | grep -Fq 'docs/agents/orphan.md'; then
  pass "T32 不可达文档被判孤儿"
else
  fail "T32 不可达文档被判孤儿" "rc=$RC 违规：$(printf '%s' "$AGENT_SURFACE_VIOLATIONS" | tr '\n' ';')"
fi

# 真实仓库的孤儿清单仅作信息（该函数尚未接入门禁）
RC=0
agent_surface_orphans "$REPO_ROOT" || RC=$?
printf '信息：真实仓库孤儿文档 rc=%s\n' "$RC"
printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | sed '/^$/d; s/^/信息：  /'

# ---------------------------------------------------------------------------
# h) CLAUDE.md 的 @import 语法
# ---------------------------------------------------------------------------
F=$(new_case import-punct)
printf '# Claude Code 项目指引\n\n项目规则见 @AGENTS.md。\n' > "$F/CLAUDE.md"
RC=0
agent_surface_check "$F" || RC=$?
if (( RC == 1 )) && printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | grep -Fq '@import'; then
  pass "T33 @import 后紧跟标点被判违规"
else
  fail "T33 @import 后紧跟标点被判违规" "rc=$RC 违规：$(printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | tr '\n' ';')"
fi

F=$(new_case import-missing)
printf '# Claude Code 项目指引\n\n项目规则见 @MISSING.md\n' > "$F/CLAUDE.md"
RC=0
agent_surface_check "$F" || RC=$?
if (( RC == 1 )) && printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | grep -Fq '@import 目标不存在'; then
  pass "T34 @import 目标不存在被判违规"
else
  fail "T34 @import 目标不存在被判违规" "rc=$RC 违规：$(printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | tr '\n' ';')"
fi

F=$(new_case import-ok)
printf '# Claude Code 项目指引\n\n项目规则见 @AGENTS.md\n' > "$F/CLAUDE.md"
RC=0
agent_surface_check "$F" || RC=$?
if (( RC == 0 )); then
  pass "T35 @import 后为行尾且目标存在时洁净"
else
  fail "T35 @import 后为行尾且目标存在时洁净" "rc=$RC 违规：$(printf '%s\n' "$AGENT_SURFACE_VIOLATIONS" | tr '\n' ';')"
fi

# ---------------------------------------------------------------------------
# a) 可选指针：紧跟「（可选）」的悬空指针不判违规
# ---------------------------------------------------------------------------
F=$(new_case optional-pointer)
printf '\n可选：`docs/agents/not-created-yet.md`（可选）。\n' >> "$F/AGENTS.md"
expect_clean "T36 标为可选的悬空指针不判违规" "$F"

F=$(new_case optional-pointer-control)
printf '\n必读：`docs/agents/not-created-yet.md`。\n' >> "$F/AGENTS.md"
expect_violation "T37 未标可选的悬空指针仍被检出" "$F" '指针悬空：AGENTS.md 引用 docs/agents/not-created-yet.md'

# ---------------------------------------------------------------------------
# j) CI 常规门禁不得调用 journey
# ---------------------------------------------------------------------------
F=$(new_case ci-journey)
mkdir -p "$F/.github/workflows"
cat > "$F/.github/workflows/quality-gate.yml" <<'YAML'
jobs:
  quality-gate:
    steps:
      - name: 显式验收
        run: ./devenv/devenv journey --run-id ci
YAML
expect_violation "T38 CI workflow 调用 journey 被检出" "$F" 'CI 常规门禁不得调用 journey：.github/workflows/quality-gate.yml'

F=$(new_case ci-journey-comment)
mkdir -p "$F/.github/workflows"
cat > "$F/.github/workflows/quality-gate.yml" <<'YAML'
# 说明：journey 不在 CI；不要在 CI 调用 ./devenv/devenv journey
jobs:
  quality-gate:
    steps:
      - name: 常规门禁
        run: ./devenv/devenv verify
YAML
expect_clean "T39 CI workflow 注释提及 journey 且只跑常规门禁不误报" "$F"

# ---------------------------------------------------------------------------
# k) 旧点位/证据 UI 迁移登记一致性
# ---------------------------------------------------------------------------
F=$(new_case migration-missing-test)
rm -f "$F/apps/web/test/evidence-upload.spec.ts"
expect_violation "T40 迁移登记缺组件测试文件被检出" "$F" '旧点位/证据 UI 迁移登记缺测试文件：apps/web/test/evidence-upload.spec.ts'

F=$(new_case migration-api-missing)
rm -f "$F/apps/api/test/point-guard.spec.ts"
expect_violation "T41 迁移登记缺 API 集成文件被检出" "$F" '旧点位/证据 UI 迁移登记缺测试文件：apps/api/test/point-guard.spec.ts'

F=$(new_case migration-smoke-mismatch)
printf '#!/usr/bin/env bash\necho no-flow\n' > "$F/devenv/test/evidence-ui-smoke.sh"
expect_violation "T42 smoke 脚本未引用登记测试被检出" "$F" '旧点位/证据 UI 迁移登记与 smoke 脚本不一致'

F=$(new_case migration-charter-journey)
mv "$F/apps/e2e/tests/explore/charter-ui-journey.spec.ts" \
  "$F/apps/e2e/tests/journey/charter-ui-journey.spec.ts"
expect_violation "T43 explore charter 落入 journey 目录被检出" "$F" '旧点位/证据 UI 迁移登记不一致：apps/e2e/tests/journey/charter-ui-journey.spec.ts'

printf '\n智能体界面离线测试：%d 通过，%d 失败\n' "$PASS_COUNT" "$FAILURES"
(( FAILURES == 0 ))
