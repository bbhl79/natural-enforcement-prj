# workspace 镜像：代码烘焙进镜像（无 bind mount，Spec-工程基座 硬不变量 3）。
# 动因：开发机运行时是 podman machine（独立虚拟机），bind mount 的宿主路径会
# 解析进 machine 自身文件系统（静默挂错内容，原型 #11 实测）；代码只经 COPY
# 入镜像 → 架构不依赖各虚拟机文件共享实现。构建上下文 = devenv 采集的固定
# 输入快照（#58，lib/snapshot.sh），构建期不读取活工作树。
#
# 分层：manifest 层（显式 COPY 各包 package.json）→ deps 层（pnpm install
# --frozen-lockfile）→ 源码层（turbo build）。新增 workspace 包必须同步
# lockgen-base 与 deps 两靶的 manifest COPY 清单，否则 lockfile 解析不到该包
# （静默）且 deps 靶断。
#
# deps 层缓存（#54 结论采纳）：pnpm 内容寻址 store 走引擎原生 cache mount，
# 跨构建、跨 worktree 复用——新增包/lockfile 变化重建 deps 层时，未变更依赖
# 包内容命中本地 store、零网络下载（#54 B4/B6/B7 实测）；普通构建保持
# --frozen-lockfile。store 是缓存不是信任根（#54 §六.1）：需要干净重建时换
# cache id（--build-arg PNPM_STORE_CACHE_ID=<新 id>）。

# 基础镜像经 build-arg 注入不可变标识（#58：固定快照 → tools 不可变 ID →
# workspace 不可变 ID；不依赖 per-worktree 可变标签 wt-<suffix>，#59）。devenv
# 构建传内容寻址别名 tag natural-enforcement/tools:imm-<64hex>（tag 名内嵌
# tools 自身 ID，不可变语义与 ID 等价；#71：BuildKit 不支持 FROM 裸 ID）。
# 默认值是不存在 tag 的显式失败占位——手工/调试构建若忘传会在 FROM 处明确
# 报错，而非静默引用旧产物。
ARG TOOLS_IMAGE=natural-enforcement/tools:wt-arg-missing

# lockgen 公共靶：manifest 层（lockfile 可选——首引导无 lockfile 走 lockgen-fresh）
FROM ${TOOLS_IMAGE} AS lockgen-base
WORKDIR /workspace
COPY pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/e2e/package.json apps/e2e/package.json
COPY packages/contracts/package.json packages/contracts/package.json
# @gen:pkg-copy（devenv gen package/app 在此行后追加两靶共用的 manifest COPY；
COPY packages/auth-testkit/package.json packages/auth-testkit/package.json
# 生成器要求本标记恰好两处——lockgen-base 与 deps 各一）
COPY packages/tsconfig packages/tsconfig

# registry 元数据（packument）缓存走引擎原生 cache mount：lockgen 的耗时是元数据
# 往返，不是包内容下载（#54 A3 实测：0 包下载、331s 全在元数据）。--prefer-offline：
# 已缓存元数据不再联网复验；catalog 一律精确 pin，解析结果由 lockfile + 精确版本
# 决定，不依赖元数据新鲜度。
ARG PNPM_META_CACHE_ID=ne-pnpm-meta-v12

# lockgen 靶（有既有 lockfile：增量解析，#54 B3 口径 128s vs 全量 331s）
FROM lockgen-base AS lockgen
COPY pnpm-lock.yaml ./
RUN --mount=type=cache,id=${PNPM_META_CACHE_ID},target=/root/.cache/pnpm,sharing=locked \
    pnpm install --lockfile-only --prefer-offline

# lockgen-fresh 靶（首引导无 lockfile：全量解析；#54 §六.2 实施期处理）
FROM lockgen-base AS lockgen-fresh
RUN --mount=type=cache,id=${PNPM_META_CACHE_ID},target=/root/.cache/pnpm,sharing=locked \
    pnpm install --lockfile-only --prefer-offline

# deps 靶：依赖已装、源码已入、未构建——调试/工具用（docker build --target deps）
# 注意：COPY 一律取自构建上下文（lockfile 已由 devenv 经 lockgen 导出并提交），
# 换 COPY --from 来源会改变层缓存链导致 install 全量重跑（原型 #11 实测）。
FROM ${TOOLS_IMAGE} AS deps
WORKDIR /workspace
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/e2e/package.json apps/e2e/package.json
COPY packages/contracts/package.json packages/contracts/package.json
# @gen:pkg-copy（与 lockgen-base 靶同源：生成器在此追加同一行，保证 lockfile
COPY packages/auth-testkit/package.json packages/auth-testkit/package.json
# 解析与 frozen install 的 manifest 集合一致）
COPY packages/tsconfig packages/tsconfig
# 供应链门禁（#63）：install 后核对待审批的构建脚本/包内 agent skills。脚本先于
# install COPY（不纳入源码层缓存链），默认拒绝：任何待审批项都停止构建并要求审查。
COPY devenv/supply-chain/check-permissions.sh /usr/local/bin/ne-check-permissions
COPY devenv/supply-chain/pnpm-evidence.mjs /usr/local/bin/ne-pnpm-evidence
RUN chmod +x /usr/local/bin/ne-check-permissions
ARG PNPM_STORE_CACHE_ID=ne-pnpm-store-v11
# 元数据缓存 mount：minimumReleaseAge 严格校验需读取 589 条发布元数据；缓存发布
# 时间元数据只影响性能，不改变 lockfile integrity 与解析结果（缓存非信任根）。
ARG PNPM_META_CACHE_ID=ne-pnpm-meta-v12
# 下载证据（#64 新增包闭环；默认关闭，普通构建零额外开销）：PNPM_EVIDENCE=1 时
# 以 --reporter=ndjson 结构化事件摘要未变更依赖的下载包数，写入镜像内
# /workspace/.devenv/pnpm-install.json，供 devenv/test/gen-loop.sh 判定
# 「零包内容下载」。只有流完整且零下载才可判通过；证据缺失判「无法验收」。
ARG PNPM_EVIDENCE=0
RUN --mount=type=cache,id=${PNPM_STORE_CACHE_ID},target=/pnpm/store,sharing=locked \
    --mount=type=cache,id=${PNPM_META_CACHE_ID},target=/root/.cache/pnpm,sharing=locked \
    bash -euo pipefail -c '\
      if [ "${PNPM_EVIDENCE}" = "1" ]; then \
        mkdir -p /workspace/.devenv; \
        pnpm install --frozen-lockfile --store-dir=/pnpm/store --reporter=ndjson 2>&1 \
          | tee /tmp/pnpm-install.ndjson >/dev/null; \
        node /usr/local/bin/ne-pnpm-evidence < /tmp/pnpm-install.ndjson \
          > /workspace/.devenv/pnpm-install.json; \
      else \
        pnpm install --frozen-lockfile --store-dir=/pnpm/store; \
      fi; \
      ne-check-permissions'
COPY . .

# 终靶：构建产物入镜像
FROM deps AS workspace
RUN pnpm exec turbo run build
