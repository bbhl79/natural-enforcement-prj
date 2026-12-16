# devenv 命令面（工程基座唯一入口）

调用形态：`./devenv/devenv [--json] <子命令> [参数]`。
宿主工具链零安装：本命令面只使用白名单宿主工具（bash、docker CLI + compose v2、git、
coreutils、tar、find、jq、openssl、curl、gh；macOS 自带 bsdtar/BSD find 兼容所用法）；
一切 node/pnpm/prisma 执行都在容器内。

本文件是命令面的**唯一权威**（Action | Command | 期望退出码 | 用途 + 输出协议 + 并发语义）；
AGENTS.md 只放关键入口与指针。命令帮助（`devenv --help`）与本表保持一致。
命令描述只在命令表「用途」列手写一份；下方「命令速查」与 `devenv --help` 的描述都是
它的生成视图，勿手改。

## 命令速查（生成区：`devenv docs --write` 从下方命令表生成，勿手改）

<!-- BEGIN 命令速查 -->
| 命令 | 用途 | 退出码 |
|---|---|---|
| `devenv help` | 显示命令帮助（等价 --help） | 0 |
| `devenv doctor` | 一键体检；退出码=可开工与否 | 0 或 3 |
| `devenv prefetch` | 预取镜像锁中的上游镜像（分阶段、可中断续跑） | 0 或 3/4/5/6 |
| `devenv build [--lockgen]` | 固定快照构建（tools + install + turbo build；幂等） | 0 或 3/4/6 |
| `devenv up` | 启动 db/redis/rustfs/api/worker 并等待真实健康终态（幂等） | 0 或 3/4/5/6 |
| `devenv down [--volumes] [--force\|--ignore-pins]` | 停止本 worktree 栈（--volumes 清数据卷；钉住时须 --force/--ignore-pins；不含 web） | 0 或 2/3/4/6 |
| `devenv restart [svc...]` | 重启（默认全部） | 0 或 3/6 |
| `devenv web [--port N] [--down]` | 启动前端并发布宿主端口（零端口不变量唯一例外；与栈命令互斥） | 0 或 2/3/4/5/6 |
| `devenv ps [-a]` | 容器状态（含发布端口；--json 输出 JSONL） | 0 或 3 |
| `devenv logs [svc] [-f] [--tail N]` | 跟随日志（透传原始流） | 0 或 3 或子进程码 |
| `devenv exec [svc] -- cmd...` | 在容器内执行（默认 tools；透传原始流；不刷新 workspace 镜像，跑的是上一次 `devenv build` 的代码，改过源码先 build） | 0 或 2/3 或子进程码 |
| `devenv shell [svc]` | 交互 shell（默认 tools；透传原始流） | 0 或 3 或子进程码 |
| `devenv test [pattern...]` | 单元+集成测试（需先 up；连真实 PostGIS/Redis/rustfs） | 0 或 3/4/6 |
| `devenv test:unit` | 仅单元测试（零数据库基础设施） | 0 或 3/4/6 |
| `devenv lint` | ESLint | 0 或 3/4/6 |
| `devenv typecheck` | tsc --noEmit | 0 或 3/4/6 |
| `devenv verify [--diff-base <git-ref>]` | 文档一致性 + lint + typecheck + test:unit + 生命周期（可选 --diff-base） | 0 或 2/3/4/6/7 |
| `devenv docs [--write]` | 文档一致性自检（不触引擎）；--write 重写命令速查 | 0 或 2/4 |
| `devenv ci [--run-id BASE]` | CI 同构复现轨道质量门：起隔离栈 → 只跑复现轨道 → 失败签名逐条判定 → 拆栈 | 0 或 2/3/4/5/6 |
| `devenv gen <package\|app> <kebab-case 名>` | 生成 workspace 包/应用、Nest 模块或自动注册页面（来源路径+树哈希可核） | 0 或 2/3/4/6 |
| `devenv gen nest-module <kebab-case 名> --http\|--internal --spec <仓库相对路径>` | 生成 workspace 包/应用、Nest 模块或自动注册页面（来源路径+树哈希可核） | 0 或 2/3/4/6 |
| `devenv gen page <kebab-case 名> --spec <仓库相对路径> [--contract <契约名>]` | 生成 workspace 包/应用、Nest 模块或自动注册页面（来源路径+树哈希可核） | 0 或 2/3/4/6 |
| `devenv gen evidence` | 读取绑定 workspace 镜像内的 pnpm 下载证据（需 DEVENV_PNPM_EVIDENCE=1） | 0 或 3/4 |
| `devenv migrate` | 应用全部 pending 迁移到 dev 库 | 0 或 3/4/6 |
| `devenv migrate:create --name N` | 生成空迁移待编辑（prisma migrate dev --create-only） | 0 或 2/3/4/6 |
| `devenv seed` | 幂等种子数据 | 0 或 3/4/6 |
| `devenv wait <db\|redis\|rustfs\|api\|worker\|web> [--timeout N]` | 等待服务健康终态（默认 60s） | 0 或 2/3/5 |
| `devenv status` | 人读总览（容器+锁+租约+镜像+web 实际端口） | 0 或 3 |
| `devenv images [--verify]` | 查看镜像锁与生效 DB 镜像 / 校验运行态 digest 漂移 | 0 或 1/2/3 |
| `devenv reclaim-images [--apply] [--min-age N]` | 保守回收无主的项目构建产物镜像（默认 dry-run，--apply 才执行） | 0 或 2/3/4/6 |
| `devenv supply-chain [--container]` | 供应链门禁：catalog/allowBuilds/冷却期/锁文件漂移静态核对（--container 加审包内脚本） | 0 或 2/3/4/6 |
| `devenv e2e build` | 构建 e2e 执行器镜像（与 npm 包严格同版本） | 0 或 3/4/6 |
| `devenv e2e runs` | 运行登记册（run id / status / live / db/bucket/queue；只读） | 0 或 3/4 |
| `devenv e2e defect show <DEF-NNNN>` | 缺陷记录查询（show 摘要 + 证据 URI / list 清单；只读） | 0 或 2/3/4/10 |
| `devenv e2e defect list` | 缺陷记录查询（show 摘要 + 证据 URI / list 清单；只读） | 0 或 2/3/4/10 |
| `devenv e2e defect next-id [--remote] [--remote-ref REF]` | DEF-NNNN 取号（本地 max+1；--remote 叠读远端） | 0 或 2/3/4/10 |
| `devenv e2e registry rebuild` | 重建缺陷注册表（派生缓存，不入库；始终重建） | 0 或 2/3/4/6/10 |
| `devenv e2e replay <DEF-NNNN> [--attempts N] [--run-id BASE]` | 重放已登记缺陷：起隔离栈真跑 replayCommand（0=复现、4=未复现） | 0 或 2/3/4/5/6/10 |
| `devenv e2e logs --run-id ID [svc] [-f] [--tail N]` | 观察 per-run 容器日志（api\|rker\|b，默认 api） | 0 或 2/3 或子进程码 |
| `devenv e2e report --finding <file.json> [--from-results <results.json>] [--property NAME] [--attempts N] [--run-id BASE] [--by WHO] [--remote] [--remote-ref REF]` | 登记探索发现：门禁由命令实测回填；不过 exit 8 零登记 | 0 或 2/3/4/5/6/8/10 |
| `devenv journey [--run-id ID]` | 阶段 3 浏览器旅程：一次 run 跑完 tests/journey 全部旅程（非 CI 常规门禁） | 0 或 2/3/4/5/6 |
| `devenv explore [--run-id ID] [--charter <issue#>]` | 探索轨道：每 run 独立库/bucket/队列键空间；发现失败=产出（exit 4） | 0 或 2/3/4/5/6/8 |
| `devenv e2e graduate <DEF-NNNN> [--fixed] [--run-id BASE] [--by WHO]` | 毕业（两段式）：预检→转写→真跑→确认令牌；第二段 --confirm 落账 | 0 或 2/3/4/5/6/8/9/10 |
| `devenv e2e graduate <DEF-NNNN> --confirm <令牌> [--by WHO]` | 毕业（两段式）：预检→转写→真跑→确认令牌；第二段 --confirm 落账 | 0 或 2/3/4/5/6/8/9/10 |
| `devenv e2e confirm-fix <DEF-NNNN> [--run-id BASE] [--by WHO]` | 修复确认闭环：graduated 缺陷经真跑验证转入常绿回归 | 0 或 2/3/4/5/6/8/9/10 |
| `devenv e2e retire <DEF-NNNN> --reason <r> [--by WHO] [--issue N]` | 退役：reason 必填；同事务删用例 + 记录永久留档 | 0 或 2/3/4/6/8/10 |
| `devenv e2e renumber` | 编号机械重排：撞号/断号收敛为 DEF-0001..n | 0 或 2/3/4/6/10 |
| `devenv e2e triage <DEF-NNNN> [--by WHO]` | triage 衔接：过门禁缺陷 → needs-triage issue；证据不全 → needs-info | 0 或 2/3/4/6/8/10/20–23 |
| `devenv e2e triage --needs-info --finding <file.json> --missing "<缺证描述>" [--owner WHO]` | triage 衔接：过门禁缺陷 → needs-triage issue；证据不全 → needs-info | 0 或 2/3/4/6/8/10/20–23 |
| `devenv e2e pins` | 钉住清单查询（原因 + 时长 + 到期标记；只读） | 0 或 2 |
| `devenv e2e pin <rid> --reason R [--by WHO]` | 续钉 / 重新钉住（记原因） | 0 或 2/6/8 |
| `devenv e2e unpin <rid> [--abandon --reason R] [--by WHO]` | 解钉：默认核对发现全部过门禁登记；--abandon 显式放弃 | 0 或 2/6/8 |
| `devenv e2e recycle` | 显式机会式回收（到期未钉住 run 的资源 + 产物） | 0 或 2/3/6 |
| `devenv gh <args...>` | 以 App 身份执行 gh（拒绝 gh auth；拒绝 -R 指向未授权仓库） | 0 或 2/20/21/22/23 或 gh 自身退出码 |
| `devenv git-push <remote> <refspec...>` | 以 App 身份经 HTTPS 推送（只接受已配置 remote 名；目标必须授权） | 0 或 2/20/21/22/23 或 git 自身退出码 |
| `devenv charter validate <issue#>` | 探索任务书五要素校验（缺一 exit 8 并点名缺哪项） | 0 或 2/4/8/20–23 |
| `devenv charter claim <issue#> [--by WHO]` | 认领探索任务书：五要素校验 + 评论留痕 + charter:claimed 标签 | 0 或 2/4/8/20–23 |
| `devenv test:auth` | 认证入口离线测试（不访问 GitHub） | 0 或 1 |
| `devenv test:auth:integration [旗标]` | 认证入口真实集成测试（默认只读；写操作需显式旗标） | 0 或 1 或 2 |
| `devenv test:devenv` | 命令面离线测试（mock docker/gh，不触真实引擎） | 0 或 1 |
| `devenv branch-protection` | Git 保护配置漂移核对（保存配置 ↔ GitHub 实时；漂移或无法核查即非零） | 0 或 1（漂移）或 3（无法核查） |
| `devenv branch-protection --require-bypass-actors` | 管理员强校验绕过名单（须 BP_GITHUB_TOKEN，否则用法错误） | 0 或 1 或 2 或 3 |
| `devenv branch-cleanup <branch> [--apply]` | PR 合入后清理本地分支与其 worktree（默认 dry-run，--apply 才删除） | 0 或 2（用法）或 3（无法判定）或 4（拒绝）或 6（活跃锁/租约） |
| `devenv test:branch-protection [阶段] [--pr N] [--evidence-dir PATH]` | 分支保护受控验收 harness（真实 GitHub；分阶段，需与指挥者 UI 操作交错） | 0 或 1 或 2 |
| `devenv test:branch-cleanup [阶段] [--evidence-dir PATH]` | 分支清理与归档保护受控验收 harness（真实 GitHub；分阶段） | 0 或 1 或 2 |
| `devenv diff-base` | GHA 事件 → 真实 diff 基线 commit SHA（fail-closed；本地 verify 默认不跑） | 0 或 2/4 |
<!-- END 命令速查 -->

## 命令表（Action | Command | 期望退出码 | 用途）

### 工程栈

| Action | Command | 期望退出码 | 用途 |
|---|---|---|---|
| 显示命令帮助（等价 `--help`；命令字段以本表为权威） | `devenv help` | 0 | 显示命令帮助（等价 --help） |
| 一键体检（端点/引擎/矩阵/锁文件/worktree 身份与凭据状态/供应链门禁/CI workflow 静态门禁/镜像/快照状态/服务；退出码=可开工与否） | `devenv doctor` | 0 或 3 | 一键体检；退出码=可开工与否 |
| 预取镜像锁中的上游镜像（分阶段、有进度/超时、可中断续跑；机器级拉取锁） | `devenv prefetch` | 0 或 3/4/5/6 | 预取镜像锁中的上游镜像（分阶段、可中断续跑） |
| 固定快照构建工具镜像 + 安装依赖 + turbo build（幂等；构建前跑供应链静态门禁；记录快照哈希与不可变镜像标识） | `devenv build [--lockgen]` | 0 或 3/4/6 | 固定快照构建（tools + install + turbo build；幂等） |
| 启动 db/redis/rustfs → 迁移幂等应用 → api/worker，等待真实健康终态（幂等） | `devenv up` | 0 或 3/4/5/6 | 启动 db/redis/rustfs/api/worker 并等待真实健康终态（幂等） |
| 停止（连带清掉不在 compose 文件中的本项目容器；拆栈前先摘掉本项目里「运行时记录已丢失」的悬空容器——compose 列举容器时每条都要 inspect，一条悬空就整条列举失败，栈拆不掉；--volumes 再清数据卷——**命名卷含全部 per-run 库，钉住 run 的取证数据环境随之消失**：有钉住（或登记册不可判定）时先 WARN 再拒绝，须显式 `--force`/`--ignore-pins`；仅本 worktree 项目范围；不含 profile 隔离的 web——用 `web --down`） | `devenv down [--volumes] [--force\|--ignore-pins]` | 0 或 2/3/4/6 | 停止本 worktree 栈（--volumes 清数据卷；钉住时须 --force/--ignore-pins；不含 web） |
| 重启 | `devenv restart [svc...]` | 0 或 3/6 | 重启（默认全部） |
| 启动前端并发布宿主端口（零端口不变量的唯一例外；省略 --port 由引擎运行时分配空闲端口并回读实际端口进终值/status，--port N 显式固定发布；up 与 --down 路径均持栈排他锁） | `devenv web [--port N] [--down]` | 0 或 2/3/4/5/6 | 启动前端并发布宿主端口（零端口不变量唯一例外；与栈命令互斥） |
| 容器状态（人读表含发布端口） | `devenv ps [-a]` | 0 或 3 | 容器状态（含发布端口；--json 输出 JSONL） |
| 跟随日志（透传原始流） | `devenv logs [svc] [-f] [--tail N]` | 0 或 3 或子进程码 | 跟随日志（透传原始流） |
| 容器内执行（默认 tools；透传原始流） | `devenv exec [svc] -- cmd...` | 0 或 2/3 或子进程码 | 在容器内执行（默认 tools；透传原始流；不刷新 workspace 镜像，跑的是上一次 `devenv build` 的代码，改过源码先 build） |
| 交互 shell（默认 tools；透传原始流） | `devenv shell [svc]` | 0 或 3 或子进程码 | 交互 shell（默认 tools；透传原始流） |
| 单元+集成测试（需先 up；连真实 PostGIS/Redis/rustfs；worker 由测试进程内独立上下文启动；运行期持共享栈使用租约） | `devenv test [pattern...]` | 0 或 3/4/6 | 单元+集成测试（需先 up；连真实 PostGIS/Redis/rustfs） |
| 仅单元测试（零数据库基础设施；仍使用 tools 容器/项目网络，运行期持共享栈使用租约） | `devenv test:unit` | 0 或 3/4/6 | 仅单元测试（零数据库基础设施） |
| ESLint（运行期持共享栈使用租约） | `devenv lint` | 0 或 3/4/6 | ESLint |
| tsc --noEmit（运行期持共享栈使用租约） | `devenv typecheck` | 0 或 3/4/6 | tsc --noEmit |
| 文档一致性 + 聚合质量门 + 生命周期防降级校验（#76/#116；本地与 CI **同一入口同一校验器**）：① 帮助模板与本表命令路径/选项、逐命令期望退出码、全局退出码、输出协议/JSON schema、「命令速查」生成区、帮助渲染诊断标记、入口指针字段级核对（漂移 → **4** + `categories=docs`）② lint + typecheck + test:unit（任一失败 → 4）③ 生命周期校验（索引一致性/注解纪律/编号唯一连续/门禁/状态；违规 → **7** + 类别输出 index/annotation/numbering/…）④ 可选 diff 级（`--diff-base <ref>`：删缺陷记录**无条件红**/删用例须伴随退役；本地默认不跑，CI 必须带基线参数；基线不可解析 → 2）。文档门先于快照/构建，失败不消费混合构建输入；运行期持共享栈使用租约；生命周期校验段另取 `e2e-lifecycle-<wt>` 写锁（注册表始终重建，漂移仅 WARN） | `devenv verify [--diff-base <git-ref>]` | 0 或 2/3/4/6/7 | 文档一致性 + lint + typecheck + test:unit + 生命周期（可选 --diff-base） |
| 文档一致性自检（#76）：只跑文档门禁与智能体界面静态门禁，不触引擎、不取栈租约；`--write` 按下方命令表重写「命令速查」生成区（速查区与命令表不同步时门禁报漂移） | `devenv docs [--write]` | 0 或 2/4 | 文档一致性自检（不触引擎）；--write 重写命令速查 |
| CI 同构复现轨道质量门（#112）：起隔离栈 → **只跑复现轨道**（`playwright.repro.config.ts`，探索轨道不进 CI）→ **失败签名逐条判定** → 拆栈。判定权收归判定引擎（`apps/e2e/src/judger/`，纯函数库；读结果 JSON 逐条比对入库 `graduation.failureSignature`——毕业 verify-run 经人确认的那份证据），**不依赖裸 expected-fail 语义**；`devenv ci` 与 GHA CI（#72 接线）同一判定器。判绿含「预期失败且签名匹配」（输出仍可见失败用例与其签名匹配）；基础设施错误→红、定位失败→红+「需要人判断是 UI 改版还是缺陷」、其他签名不符→红、预期失败却通过→红（触发 confirm-fix）、`errorClass=unknown` 永不判绿。**判红=任务失败 exit 4**（质量门未过，与 explore「发现=产出」语义区分）；运行期持共享栈租约，只读事实源不取生命周期写锁；启动调用 #113 机会式回收钩子（缺席则登记事件不阻塞） | `devenv ci [--run-id BASE]` | 0 或 2/3/4/5/6 | CI 同构复现轨道质量门：起隔离栈 → 只跑复现轨道 → 失败签名逐条判定 → 拆栈 |
| 从当前工作树生成器生成新 workspace 包/应用、契约完整的 Nest 模块或自动注册页面：package/app 自动补 workspace.Dockerfile 两靶 manifest 并触发机器级 lockgen；nest-module `--http` 生成契约/schema/校验/集成测试并整行锚点登记 OpenAPI 清单，`--internal` 仅生成 module/service（不强制 HTTP 契约）；page 经 RTK Query + `validated` 消费既有 HTTP 契约并整行锚点注册到 `App.tsx`，表单使用 React `useId`（多 React 根带根级前缀）；来源路径+子树哈希+整集哈希可核；目标已存在/锚点已注入即拒绝，全有或全无；缺业务信息或契约 exit 2；非预期 lockfile diff 停止并保留现场 | `devenv gen <package\|app> <kebab-case 名>`、`devenv gen nest-module <kebab-case 名> --http\|--internal --spec <仓库相对路径>` 或 `devenv gen page <kebab-case 名> --spec <仓库相对路径> [--contract <契约名>]` | 0 或 2/3/4/6 | 生成 workspace 包/应用、Nest 模块或自动注册页面（来源路径+树哈希可核） |
| 读取当前绑定 workspace 镜像内的 pnpm 下载证据（构建须 `DEVENV_PNPM_EVIDENCE=1`；证据缺失/流不完整 exit 4，不默认通过） | `devenv gen evidence` | 0 或 3/4 | 读取绑定 workspace 镜像内的 pnpm 下载证据（需 DEVENV_PNPM_EVIDENCE=1） |
| 应用全部 pending 迁移（prisma migrate deploy；与活跃租约互斥） | `devenv migrate` | 0 或 3/4/6 | 应用全部 pending 迁移到 dev 库 |
| 生成空迁移待编辑（prisma migrate dev --create-only；与活跃租约互斥） | `devenv migrate:create --name N` | 0 或 2/3/4/6 | 生成空迁移待编辑（prisma migrate dev --create-only） |
| 幂等种子数据（运行期持共享栈使用租约） | `devenv seed` | 0 或 3/4/6 | 幂等种子数据 |
| 等待服务健康终态（默认 60s） | `devenv wait <db\|redis\|rustfs\|api\|worker\|web> [--timeout N]` | 0 或 2/3/5 | 等待服务健康终态（默认 60s） |
| 人读/机读总览（容器+锁+租约+镜像+web 实际端口；web 未运行如实报 none） | `devenv status` | 0 或 3 | 人读总览（容器+锁+租约+镜像+web 实际端口） |
| 查看镜像锁与生效 DB 镜像 / 校验运行态 digest 漂移 | `devenv images [--verify]` | 0 或 1/2/3 | 查看镜像锁与生效 DB 镜像 / 校验运行态 digest 漂移 |
| 保守回收无主的项目构建产物镜像（#75）：仅项目标签镜像在范围；核对全部 worktree 登记 + 容器引用（含已停止）；无法确定标待确认不删；默认 dry-run 只列不删，`--apply` 才执行（无 -f、不动容器/卷/网络，非默认 prune）；`--min-age N` 宽限期分钟数（默认 1440，0=关闭）；机器级 reclaim 锁互斥 | `devenv reclaim-images [--apply] [--min-age N]` | 0 或 2/3/4/6 | 保守回收无主的项目构建产物镜像（默认 dry-run，--apply 才执行） |
| 供应链门禁：catalog 精确 pin / allowBuilds 版本化 / 冷却期 / 锁文件漂移 / 镜像锁类型静态核对；`--container` 追加核对待审批构建脚本与包内 agent skills（默认拒绝） | `devenv supply-chain [--container]` | 0 或 2/3/4/6 | 供应链门禁：catalog/allowBuilds/冷却期/锁文件漂移静态核对（--container 加审包内脚本） |
| 构建 e2e 执行器镜像（官方 Playwright 基座 + 项目运行时；Playwright npm 包与镜像 tag 严格同版本，版本不符即停止；幂等，命中复用） | `devenv e2e build` | 0 或 3/4/6 | 构建 e2e 执行器镜像（与 npm 包严格同版本） |
| e2e 运行登记册（run id / status / live / 数据库 / bucket / 队列；只读） | `devenv e2e runs` | 0 或 3/4 | 运行登记册（run id / status / live / db/bucket/queue；只读） |
| 缺陷记录查询（事实源 `apps/e2e/defects/<ID>.json`，经 stdin tar 只读进容器由纯决策引擎解析；show 输出摘要 + 证据 URI，list 输出清单；`--json` 终值含 `defect`/`defects`；未知 ID 或记录 schema 不符 exit 10，零落盘） | `devenv e2e defect show <DEF-NNNN>`、`devenv e2e defect list` | 0 或 2/3/4/10 | 缺陷记录查询（show 摘要 + 证据 URI / list 清单；只读） |
| DEF-NNNN 取号（本地 max+1，不填洞；`--remote` 经 `devenv gh` 叠读远端 `defects/` 已有编号取 max(本地,远端)+1，best-effort：远端不可用只 WARN 并回退本地；`--remote-ref` 覆盖远端 ref，默认 `dev`，亦可用 `DEVENV_E2E_NUMBER_REMOTE_REF`） | `devenv e2e defect next-id [--remote] [--remote-ref REF]` | 0 或 2/3/4/10 | DEF-NNNN 取号（本地 max+1；--remote 叠读远端） |
| 重建缺陷注册表（派生缓存 `apps/e2e/.registry.json`，不入库；**始终重建**，与事实源漂移仅 WARN 不硬门禁；持生命周期写锁 `e2e-lifecycle-<wt>`，写盘经 op 协议宿主侧原子应用） | `devenv e2e registry rebuild` | 0 或 2/3/4/6/10 | 重建缺陷注册表（派生缓存，不入库；始终重建） |
| 重放已登记缺陷（诊断与修复确认共用同一命令）：起隔离栈真跑记录内 `replayCommand`，复用 #70 per-run 机制（命名/准入/所有权锁/登记册/回收）+ #61 共享栈租约；**每轮 attempt 独立 run id → 独立库/bucket/队列键空间**（replay 写数据，同库重复 attempt 撞唯一约束会伪装成未复现）；`--attempts N` 多轮经失败签名比对判「同一断言处因同一原因失败」；**只读事实源**（门禁回填归 #109、修复确认归 #111）。0=复现、4=未复现（含「环境漂移或已修复？」语义反转提示）或多轮签名不一致、3=基础设施错误、10=缺陷不存在/非法记录/复现脚本缺失 | `devenv e2e replay <DEF-NNNN> [--attempts N] [--run-id BASE]` | 0 或 2/3/4/5/6/10 | 重放已登记缺陷：起隔离栈真跑 replayCommand（0=复现、4=未复现） |
| 观察 per-run 容器日志（透传原始流；api\|worker\|web，默认 api） | `devenv e2e logs --run-id ID [svc] [-f] [--tail N]` | 0 或 2/3 或子进程码 | 观察 per-run 容器日志（api\|worker\|web，默认 api） |
| 登记探索发现为标准缺陷报告（**复现门禁由命令实测回填，非自查申报**）：起隔离栈跑发现载荷内 `replayCommand`，按**被测路径**分类——`kind=pure` 1 轮 / `kind=external-state` ≥3 轮，**每轮独立 run id → 独立库/bucket/队列键空间**且从明确前置状态开始（空库 DROP FORCE+CREATE → migrate deploy → 空桶/空队列）；逐轮失败签名经 #108 同一原语比对判「同一断言处因同一原因失败」。任一轮不符 / `errorClass=unknown`\|`infrastructure` / 未复现 → **门禁不过 exit 8、零登记**；过则缺陷 JSON（`status=reported`）+ 零依赖复现脚本经 op 协议**同一事务原子入库**，gate 证据（轮次/键空间/逐轮比对/前置状态声明）回填 `reproducibility.gate`，`defectId` 写回运行登记册；`issue` 回链位留空（写入归 #114）。`--from-results` 从 Playwright `results.json` 提取 #107 `property-finding` 附件；`--attempts` 只可上调不可低于路径下限；`--remote` 编号叠读 best-effort | `devenv e2e report --finding <file.json> [--from-results <results.json>] [--property NAME] [--attempts N] [--run-id BASE] [--by WHO] [--remote] [--remote-ref REF]` | 0 或 2/3/4/5/6/8/10 | 登记探索发现：门禁由命令实测回填；不过 exit 8 零登记 |
| 阶段 3 浏览器旅程（#180/#217）：一次 static-internet run 跑完 `tests/journey` 全部浏览器旅程（认证/管理端、移动端布局、工作台验收与回归）。只有这次 run 的 `AUTH_ENTRY_MODE` 是 `static-internet`（经 `E2E_AUTH_ENTRY_MODE` 注入，不改默认入口）。失败是任务失败（exit 4），结束回收数据，不钉住。产物导出宿主 `.artifacts/e2e/<run-id>/`。运行期持共享栈使用租约。**不是 CI 常规门禁**：`verify` 不包含 journey，`.github/workflows/quality-gate.yml` 只调用 `verify`/`test`，未调用 journey；实施验收需显式执行并留存原始输出 | `devenv journey [--run-id ID]` | 0 或 2/3/4/5/6 | 阶段 3 浏览器旅程：一次 run 跑完 tests/journey 全部旅程（非 CI 常规门禁） |
| 探索轨道：共享基础设施容器 + 每 run 独立数据库/bucket/队列键空间；per-run API/worker 绑定本 run 资源；运行期持共享栈使用租约；产物导出宿主 `.artifacts/e2e/<run-id>/`；探索发现=产出（exit 4，不提示误修测试栈）。`--charter <issue#>` 绑定已认领探索任务书（#114）：五要素 + 认领态复核在任何 run 资源创建之前（不符 exit 8 零资源）；charter 标识入 run 登记册与 `run.json`，执行器注入 `E2E_CHARTER=#<n>`（#107 harness 预留位机械回填 finding.charter）；会话产出结构化 session sheet（`session-sheet.json`/`.md`，回答「被检验的规则是否被违反」）。**run 默认钉住**（#113）：数据环境+产物豁免保留窗口，run 结束停 per-run 计算容器但不删数据；**启动机会式回收**到期未钉住 run + **钉住门**（超期强制复核 / 达上限 → exit 6 + 待复核清单，零资源创建） | `devenv explore [--run-id ID] [--charter <issue#>]` | 0 或 2/3/4/5/6/8 | 探索轨道：每 run 独立库/bucket/队列键空间；发现失败=产出（exit 4） |
| 毕业（**两段式 + 确认令牌**，#111）：把 `reported` 缺陷转写为复现轨道用例。**第一段**（无 `--confirm`）预检→转写→verify 真跑→产**证据摘要 + 确认令牌**，**不落账**（记录保持 reported、无用例落盘）；机械引擎（fast-check/schemathesis）直通转写，非机械（agent 会话/monkey）→ `_drafts/` 草稿骨架（CI 不收集、无令牌、状态保持 reported，补完断言后重跑转正）。转写产 final（带预期失败行）/verify（去该行）两形态，**verify 形态在独立 verify 配置真跑一次**（per-run 隔离栈，testDir 在 repro/explore 树外）：未修必须失败、`--fixed`（fixImmediate）必须通过，**两方向都核对证据真实执行**（失败=预期断言失败 `errorClass=assertion` 非环境错误 + 执行回执证请求真发出；通过=断言真跑非空转）。判定不符 → **exit 9 零落盘**；前置健康检查失败按环境错误报（3/5）。起栈时 **docker inspect 实查**运行容器镜像 digest（api/worker/web `.Image` 一致=workspace 绑定）+ 执行器镜像 `.Id`（非 tag）+ **迁移表实查** `_prisma_migrations` 已应用校验和聚合 + 源码树哈希，连同证据内容哈希写入 run 登记册/run.json `runtime`/`evidenceHash` 扩展字段（树哈希→digest 对应）。**令牌绑定六元组**：verify-run 编号 + 证据内容哈希 + 源码树哈希 + 应用镜像 digest + 执行器镜像 digest + 迁移版本校验和（`grd1.<base64url>`）。**第二段** `--confirm <令牌>` 在 **per-worktree 生命周期写锁单一临界区**内重验令牌（树哈希/证据/无更新运行/登记册一致，**任一不符 exit 8 要求重跑**）并重转写+重判定后落账——**校验与写入之间无间隙**；确认记录（确认者/时间/证据快照/六元组）写入 `graduation.confirmation`，与 run 登记册互查（记录→登记册 via `verifiedRun.runId`；登记册→记录 via `defectId`/`graduatedDefectId`）。失败签名 rebased 到复现轨道身份写入 `graduation.failureSignature`（CI #112 比对同一份）；核对用例被复现配置收集。状态机 reported→graduated（fixImmediate 生来绿→fixed）；重复毕业/退役后毕业 8、未知 ID/非法记录 10、草稿不可转正 8。**任一步失败工作区全量还原**；**不改任何 CI 文件**；**不自动 commit**（用例+记录同一 commit 由人合入）。「确认者须为人类」是制度约定（PR review + 审计追责），CLI 不鉴别操作者身份；措辞口径：记录被测镜像及构建来源供**审计追溯**，不声称可证明构建内容。跨 worktree 并发由合入时校验兜底（#116） | `devenv e2e graduate <DEF-NNNN> [--fixed] [--run-id BASE] [--by WHO]`（第一段）；`devenv e2e graduate <DEF-NNNN> --confirm <令牌> [--by WHO]`（第二段） | 0 或 2/3/4/5/6/8/9/10 | 毕业（两段式）：预检→转写→真跑→确认令牌；第二段 --confirm 落账 |
| 修复确认闭环（#112，Spec-e2e §7）：`graduated`（预期失败在监控中）缺陷经**真跑验证**转入常绿回归。摘注解后的 verify 形态在独立 verify 配置真跑一次（`expect=pass`，复用 #110 同一判定器**核对断言真实执行**：真通过 `unexpected=0` + 执行回执在场，空转通过不算）→ **精确行匹配**摘除预期失败注解行 → 缺陷 `status=fixed` + `fix{at,by}`，用例进入常绿回归（此后 `devenv ci` 必须真绿）。判定不符 → **exit 9 零落盘**；仅 graduated 可确认（reported/fixed/retired → 8）、注解行数非 1 → 8、记录绑定哈希/真跑字节不符 → 8；未知 ID/用例缺失 → 10。**任一步失败工作区全量还原**；**不自动 commit**（用例+记录同一 commit 由人合入）；修复本体（应用代码+单测）不在本命令内 | `devenv e2e confirm-fix <DEF-NNNN> [--run-id BASE] [--by WHO]` | 0 或 2/3/4/5/6/8/9/10 | 修复确认闭环：graduated 缺陷经真跑验证转入常绿回归 |
| 退役（#116；Spec-e2e §9）：缺陷生命周期的**合法出口**——`reason` 必填（误报/spec 债务/功能下线共用此出口），**同事务删用例**（正式 + 草稿）+ 记录 `status=retired` **永久留档**（graduation/fix 保留为历史）+ 派生缓存重建。**不设审批门**——PR review 即控制点。退役后毕业被拒（exit 8）；已退役不可重复（8）；缺 reason → 2；未知 ID → 10。写锁临界区（`e2e-lifecycle-<wt>`）内原子应用；**不自动 commit**（记录与用例删除同一 commit 由人合入） | `devenv e2e retire <DEF-NNNN> --reason <r> [--by WHO] [--issue N]` | 0 或 2/3/4/6/8/10 | 退役：reason 必填；同事务删用例 + 记录永久留档 |
| 编号机械重排（#116；Spec-e2e §4「撞号由后合入方机械重排」）：按 `defects/` 文件名编号升序收敛为 `DEF-0001..n`（唯一 + 连续无洞）；连带 spec/draft/replay **改名改引用** + 记录 `id` 字段同步 + 派生缓存重建。多 agent 并发取号撞号后由**后合入方**执行；仅机械改名改引用（内容不变）；非法记录不可重排 → 10。写锁临界区原子应用；**不自动 commit** | `devenv e2e renumber` | 0 或 2/3/4/6/10 | 编号机械重排：撞号/断号收敛为 DEF-0001..n |
| triage 衔接（#114；Spec-e2e §16）：**过门禁缺陷**（reported + gate 实测通过；**graduated 存量补登同路**——毕业先于回链的缺口经本命令补登，fixed/retired 豁免：修复/退役后无待裁决业务决策，DEF-0001 先例）→ 经 `devenv gh` 以 App 身份创建 `needs-triage` issue + 缺陷 JSON `issue` 字段回链（op 协议原子应用，生命周期写锁临界区内重核前置）；门禁未过/状态不符/已回链 → exit 8 零写入。**证据不全的发现**（`--needs-info`）→ `needs-info` issue（补证责任人 + 缺失证据明确，**零缺陷登记**）；缺 `--missing` → exit 2 | `devenv e2e triage <DEF-NNNN> [--by WHO]`、`devenv e2e triage --needs-info --finding <file.json> --missing "<缺证描述>" [--owner WHO]` | 0 或 2/3/4/6/8/10/20–23 | triage 衔接：过门禁缺陷 → needs-triage issue；证据不全 → needs-info |
| 钉住清单查询（#113；原因 + 时长 + 到期标记；只读；`--json` 终值含 `pins`/`cap`/`pinnedCount`/`dueCount`，人读表走 stderr） | `devenv e2e pins` | 0 或 2 | 钉住清单查询（原因 + 时长 + 到期标记；只读） |
| 续钉 / 重新钉住（#113；超期复核出口之一，**记原因**；保留原始 since 计总时长，expires 顺延；已回收 run 拒绝 exit 8；与回收者串行化 `e2e-recycle-<wt>`，不触引擎） | `devenv e2e pin <rid> --reason R [--by WHO]` | 0 或 2/6/8 | 续钉 / 重新钉住（记原因） |
| 解钉（#113）：默认核对**发现全部过门禁登记**（缺陷记录 evidence/gate 关联本 run 且 gate 实测达标；有发现未登记 → exit 8）；`--abandon --reason R` **显式放弃**（记原因，总是可用）；绿跑无发现可直接解钉；解钉后数据+产物转入保留窗口（非立即删除）；已解钉/已回收 → exit 8 | `devenv e2e unpin <rid> [--abandon --reason R] [--by WHO]` | 0 或 2/6/8 | 解钉：默认核对发现全部过门禁登记；--abandon 显式放弃 |
| 显式机会式回收（#113；与 explore/ci 启动钩子**同一函数** `e2e_recycle_cleanup`）：清理到期且未钉住 run 的库/bucket/队列键空间+产物；删除双条件（e2e 前缀 AND 登记册记录，缺一 WARN 不删）；持栈共享租约 + `e2e-recycle-<wt>` + 每候选所有权锁 | `devenv e2e recycle` | 0 或 2/3/6 | 显式机会式回收（到期未钉住 run 的资源 + 产物） |

### GitHub App 认证入口（不触引擎；身份模型、退出码与安全边界见本节与 `devenv help gh`）

| Action | Command | 期望退出码 | 用途 |
|---|---|---|---|
| 以 App 身份执行 gh（拒绝 `gh auth`；拒绝 `-R` 指向未授权仓库） | `devenv gh <args...>` | 0 或 2/20/21/22/23 或 gh 自身退出码 | 以 App 身份执行 gh（拒绝 gh auth；拒绝 -R 指向未授权仓库） |
| 以 App 身份 HTTPS 推送 | `devenv git-push <remote> <refspec...>` | 0 或 2/20/21/22/23 或 git 自身退出码 | 以 App 身份经 HTTPS 推送（只接受已配置 remote 名；目标必须授权） |
| 探索任务书五要素校验（#114；业务场景/操作角色/被检验的规则/高风险边界/预期结论，缺一 exit 8 并**逐项点名**；tracker 操作，bash 解析 + gh 读取，不触引擎/容器/栈） | `devenv charter validate <issue#>` | 0 或 2/4/8/20–23 | 探索任务书五要素校验（缺一 exit 8 并点名缺哪项） |
| 认领探索任务书（#114；五要素 + OPEN + 未认领复核 → **评论留痕 + `charter:claimed` 标签**代替指派——App installation token 不能 assign issue 的平台偏差；重复认领/缺要素/已关闭 exit 8 **零 gh 写入**） | `devenv charter claim <issue#> [--by WHO]` | 0 或 2/4/8/20–23 | 认领探索任务书：五要素校验 + 评论留痕 + charter:claimed 标签 |
| 认证入口离线测试（不访问 GitHub） | `devenv test:auth` | 0 或 1 | 认证入口离线测试（不访问 GitHub） |
| 认证入口真实集成测试（默认只读；写操作需显式旗标） | `devenv test:auth:integration [旗标]` | 0 或 1 或 2 | 认证入口真实集成测试（默认只读；写操作需显式旗标） |
| 命令面离线测试（引擎解析/锁与栈使用租约/输出协议/快照与不可变绑定/per-worktree 隔离/供应链门禁/CI workflow 静态门禁/分支保护漂移核对/分支清理与归档/脚手架生成/e2e 隔离编排/e2e 生命周期决策引擎/e2e charter 认领与 triage 衔接/e2e ci 判定编排与 confirm-fix 闭环/文档一致性/宿主残留检查，mock docker/gh） | `devenv test:devenv` | 0 或 1 | 命令面离线测试（mock docker/gh，不触真实引擎） |

### 分支保护与清理（#73/#74；不触引擎；保存配置 `devenv/rulesets/*.json`，漂移核对 `devenv branch-protection`）

| Action | Command | 期望退出码 | 用途 |
|---|---|---|---|
| Git 保护配置漂移核对（dev 两层规则集 + archive 标签规则集 + 合入后自动删除设置；保存配置 `devenv/rulesets/` ↔ GitHub 实时，逐字段；匿名只读，`BP_GITHUB_TOKEN`/`GITHUB_TOKEN` 存在时优先；覆盖公开可见面，`bypass_actors`/`delete_branch_on_merge` 不可见时跳过并 NOTE；额外 tag 规则集覆盖 archive/* 判漂移；漂移/无法核查 fail closed；CI quality-gate 常驻步骤） | `devenv branch-protection` | 0 或 1（漂移）或 3（无法核查） | Git 保护配置漂移核对（保存配置 ↔ GitHub 实时；漂移或无法核查即非零） |
| 同上但管理员强校验绕过名单（响应缺失 `bypass_actors`/`delete_branch_on_merge` 即判漂移；须 `BP_GITHUB_TOKEN=<管理员令牌>`，否则用法错误） | `devenv branch-protection --require-bypass-actors` | 0 或 1 或 2 或 3 | 管理员强校验绕过名单（须 BP_GITHUB_TOKEN，否则用法错误） |
| PR 合入后清理本地分支与其 worktree（窄用途，非通用 worktree 管理器；双重判断 = PR 已 squash 合入 且 本地无未保存内容；未提交文件/未推送提交/合入后本地新增提交分别拒绝并列出原因；prototype/* 豁免、dev/main/当前检出恒拒；目标 worktree 持活跃栈锁/租约即拒（绝不强拆）；无强制删除路径；默认 dry-run，`--apply` 才删除（原子 compare-and-delete，判定后并发改动即拒）；PR 查询失败 fail closed） | `devenv branch-cleanup <branch> [--apply]` | 0 或 2（用法）或 3（无法判定）或 4（拒绝）或 6（活跃锁/租约） | PR 合入后清理本地分支与其 worktree（默认 dry-run，--apply 才删除） |
| 分支保护受控验收 harness（真实 GitHub，App 身份，分阶段与指挥者 UI 操作交错；阶段：status/prepare/verify-config/negatives/negatives-dev/g/probe-audit/cleanup-test/summary；证据 `.artifacts/73-branch-protection/`） | `devenv test:branch-protection [阶段] [--pr N] [--evidence-dir PATH]` | 0 或 1 或 2 | 分支保护受控验收 harness（真实 GitHub；分阶段，需与指挥者 UI 操作交错） |
| 分支清理与归档保护受控验收 harness（真实 GitHub，App 身份，分阶段与指挥者 UI 操作交错；阶段：status/prepare/verify-config/negatives/cleanup-positive/cleanup-test/summary；记录提交哈希；archive 反例前置断言保护 active；证据 `.artifacts/74-branch-cleanup/`） | `devenv test:branch-cleanup [阶段] [--evidence-dir PATH]` | 0 或 1 或 2 | 分支清理与归档保护受控验收 harness（真实 GitHub；分阶段） |

#### 分支清理双重判断与归档保护（#74，Spec-工程基座 §7 / 验收清单项 11）

- **双重判断**：squash 合入判定 = 远端 PR 已合入（`merged_at` 非空）**且**本地无未推送
  内容。squash 后原分支提交非 dev 祖先，故以 PR 的 `head.sha` 为合入基准，
  `git rev-list <head>..<branch>` 非空即「合入后本地新增提交」拒绝；worktree
  `git status --porcelain` 非空即「未提交文件」拒绝；无合入 PR 且本地有远端不存在
  的提交即「未推送提交」拒绝。原因逐条列出（`--json` 终值含 `reasons` 计数）。
- **无强制路径**：`--force` 即 exit 2；判定通过后内部 `git worktree remove` +
  `git update-ref -d refs/heads/<branch> <判定基准tip>`（原子 compare-and-delete，
  git `-d` 不识别 squash 故不用 `branch -d`；ref 在判定后变动即删除失败，不强删）。
  默认 dry-run，`--apply` 才删除。`prototype/*` 豁免、`dev`/`main`/当前检出分支恒拒（exit 4）。
- **并发语义**：branch-cleanup 不触引擎/运行栈，不持栈锁；但清理是写者——目标
  worktree 持任一活跃 per-worktree 锁/租约（stack/migrate/gen/e2e-image/e2e-admit/
  e2e-owner-*/stack.lease；gitignored `.devenv-state` 对
  `git status` 不可见，独立按锁/租约持有者存活判定）即拒绝（exit 6，绝不强拆）。
  删除前再核 tip 仍为判定基准，关闭判定→删除 TOCTOU。
- **fail closed**：PR 查询失败 / 合入 head 不在本地对象库 → exit 3，不删除。
- **archive 标签保护**：`devenv/rulesets/protect-archive-tags.json`（`target: tag`、
  `include: refs/tags/archive/*`、`update`+`deletion`、无绕过；禁更新/删除允许创建），
  durable 进 CI 常驻核对。归档以标签 + 提交哈希定位，保证源码可追溯，**不承诺**
  旧环境永远可重建。**创建归档标签**（允许，无 creation 规则）：`git tag
  archive/<名> <提交哈希>` 后 `devenv git-push origin archive/<名>`（App 身份）；
  创建后不可更新/删除（受保护），验收记录写入该提交哈希。
- **自动删除**：`delete_branch_on_merge=true`（指挥者管理员开启，App 无 Administration）；
  匿名/`contents:read` 令牌读不到该字段（公开面 NOTE 跳过）；生效闭环 = harness
  `verify-config`（App 身份）+ 指挥者管理员核对——CI 不授写权限读此开关（评审裁决）。
- **离线反例**：`devenv/test/branch-cleanup-offline.test.sh`（真实 git 沙箱 + mock
  GitHub，`devenv test:devenv` 组成部分）覆盖三类拒绝反例、prototype 豁免、无强制
  路径、dry-run/--apply 落盘、fail-closed、archive 规则集与自动删除漂移核对。

### CI diff 基线解析（#72；不触引擎；Spec-e2e §8/§13，详见「CI 同构质量门」节）

| Action | Command | 期望退出码 | 用途 |
|---|---|---|---|
| GHA 事件 → 真实 diff 基线 commit SHA（stdout 单行；`--json` 终值 `base`/`event` 字段）：pull_request = `GITHUB_BASE_REF` 显式 fetch 后 `origin/<base>` tip / push = 事件载荷 `.before` 真实前一提交 / workflow_dispatch = 载荷 `repository.default_branch` 同 PR 路径解析。初始推送/force-push 边缘、缺载荷/缺输入、非 GHA 上下文、未知事件一律显式失败（fail-closed，**绝不静默跳过防降级**）；`git fetch` 失败 = 任务失败。quality-gate 的 verify 步消费（见「CI 同构质量门」节）；本地 `devenv verify` 默认不变（不跑 diff 级）。纯 git 只读，不取锁不触引擎 | `devenv diff-base` | 0 或 2/4 | GHA 事件 → 真实 diff 基线 commit SHA（fail-closed；本地 verify 默认不跑） |

## 退出码枚举（总表归 Spec-工程基座；7–10 e2e 专用码段由 Spec-e2e 登记：9/10 已登记（#106）、8 已登记（#109/#114）、8/9 毕业场景扩展（#110）、8 确认令牌场景扩展（#111）、8/9/10 修复确认场景扩展 + ci 判红归 4（#112）、7 生命周期校验 + 8 退役场景（#116））

| 码 | 含义 | 典型修复 |
|---|---|---|
| 0 | 成功 | — |
| 1 | 测试或验收 harness 失败（`test:auth` / `test:auth:integration` / `test:branch-protection` / `test:branch-cleanup`；工程栈质量门失败归 4） | 查看对应测试输出，修正失败项后重跑 |
| 2 | 用法错误（未知子命令/缺参数/非法覆盖格式；`gen nest-module` / `gen page` 缺必要业务信息、spec 非法、basePath 与既有契约路由冲突，或 `gen page` 缺少/不兼容 create/list HTTP 契约——含容器内生成器拒绝的字段类型/约束/字段不匹配错误，其退出码 2 原样透传，不降级为 4；e2e 生命周期用法错误：`e2e defect` 缺动作、`e2e defect show` 缺 ID 或 ID 非 `DEF-NNNN` 形态、未知 defect/registry 动作、`next-id --remote-max` 非整数、`e2e replay` 缺 ID/ID 形态非法/`--attempts` 非正整数/`--run-id` 追加 `-a<k>` 后超 40 字符/多余参数、签名引擎 `--source` 非 replay\|playwright 或载荷 JSON 非法、尚未实现的子命令、`e2e graduate` 缺 ID/ID 形态非法/未知 graduate 动作/多余参数/`--run-id` 超 40 字符/judge·commit 载荷 JSON 非法或形态不符；**#116**：`verify --diff-base` 缺值或基线不可解析、`e2e retire` 缺 ID/ID 形态非法/缺 `--reason`/reason 空白/`--issue` 非正整数/未知参数/多余参数/载荷 JSON 非法或形态不符、`e2e renumber` 多余参数；**#112**：`ci` 未知参数/`--run-id` 非法或超 40 字符、`ci judge` 载荷 JSON 非法或缺 `results`、`e2e confirm-fix` 缺 ID/ID 形态非法/多余参数/未知参数/`--run-id` 超 40 字符、`confirm-fix plan·commit` 载荷 JSON 非法或形态不符；**`e2e report` 输入契约违规**：缺 `--finding`/载荷文件不存在/载荷非合法 JSON/发现载荷 schema 不符（给字段路径）/`source=property-finding` 缺 finding 或形状不符/缺 charter 且无法从属性发现派生/缺 `reproducibility.precondition` 或 `replayScript`/`concurrency` 在场却 `kind=pure`/`--attempts` 非正整数或**低于被测路径下限**/`--run-id` 追加 `-a<k>` 后超 40 字符/`replayCommand` 含 tab 或换行/`gate.rounds` 形态不符/`--from-results` 内无 `property-finding` 附件或多发现未以 `--property` 选定；**charter/triage 用法错误（#114）**：`charter` 缺动作/未知动作、issue 编号非正整数、`explore --charter` 非正整数、`e2e triage` 缺 ID 且非 `--needs-info`、两模式互斥（ID 与 `--needs-info` 同给）、`--needs-info` 缺 `--finding`/文件不存在/载荷非合法 JSON/缺 `--missing`、needs-info 载荷缺 title/summary/missing 或 missing 纯空白、triage ID 非 `DEF-NNNN` 形态、回链载荷 issue 非正整数；**#72 diff-base**：非 GHA 上下文/未知事件类型/缺 GITHUB_BASE_REF/缺事件载荷/载荷缺 `.before` 或 `repository.default_branch`/push before 全零（初始推送/新分支边缘）/基线 ref 或前一提交不可解析（force-push 旧 tip 不在检出历史——checkout 需 fetch-depth: 0）/多余参数——fail-closed 显式失败，绝不静默跳过防降级） | 按 Usage 与 COMMANDS.md；spec/契约问题按错误消息修正 `--spec` 或先生成 HTTP 契约；report 载荷按「e2e report」节的输入契约修正；charter/triage 按「e2e charter 认领与 triage 衔接」节修正 |
| 3 | 环境未就绪（引擎不在矩阵、端点解析失败、服务未起、锁文件缺失、web 显式端口被占用；**replay 基础设施错误**——脚本 exit 2 或签名 errorClass=infrastructure：连接失败/超时/服务不健康，**不是「未复现」**） | 按错误内嵌修复命令（多为 `devenv up`/`devenv build`；端口占用时报占用者并给替代命令）；replay 基础设施错误先按证据（logs/ 与 run.json）修运行环境再重放；**report 的环境档同此**——共享基础设施未起/镜像未绑定/健康等待失败属 3；注意区分：门禁**轮次内**脚本自述基础设施错误（exit 2 或 `errorClass=infrastructure`）归 **8**（那一轮没有缺陷复现证据，门禁不过），不是 3 |
| 4 | 任务失败（test/lint/typecheck/build/verify 非零；**文档一致性门禁漂移**——终值 `categories=docs`，stderr 逐条 `[docs]` 指出帮助/手册字段差异；拉取失败；快照采集期工作树持续变化——明确拒绝，不出混合内容；生命周期 CLI 无 END 行的异常退出（容器/构建问题，子进程码入终值 `taskRc`）；op 路径越界/载荷非 base64/应用中途失败——工作区全量还原；**replay 未复现**——含「环境漂移或已修复？」语义反转提示；**replay 多轮失败签名不一致或缺失**——不是同一断言处因同一原因失败；replay 已复现但产物导出失败；**`devenv ci` 判红（#112）= 质量门任务失败**——基础设施错误/定位失败（带「待判断」标记）/失败签名与入库证据不符/预期失败却通过（触发 confirm-fix）/常绿回归失败/`errorClass=unknown`/graduated·fixed 记录无对应用例结果（回归保障缺失）/复现轨道未产出 `results.json`（无证据不得判定）/判定引擎拒绝/CI 产物导出失败。**与 explore 的 exit 4 语义区分**：explore 失败=探索发现产出（先判读再动手，不修测试栈）；ci 判红=质量门未过（先读 `ci-verdict.json` 与 `results.json` 判读是环境故障、断言弱化、缺陷漂移还是缺陷已修待确认）；**#72 diff-base**：`git fetch` 基线分支失败（网络/权限/分支不存在）= 任务失败，不静默跳过防降级） | 看 stderr 完整输出；采集拒绝时暂停文件修改后重试；replay 未复现先判读是环境漂移还是已修复（修复确认走 #111 confirm-fix），签名不一致核对各轮 `replay.json` 的 signature 与脚本约定标记；**report 任务失败**——引擎无 END 行的异常退出（容器/构建问题，子进程码入 `taskRc`）、op 路径越界/载荷非 base64/应用中途失败（工作区全量还原）、计划协议不完整（缺 ID/replayCommand/脚本字节）、载荷暂存或树 tar 打包失败） |
| 5 | 超时（健康等待/镜像拉取） | `devenv logs <svc>` 排查；prefetch 重跑续跑 |
| 6 | 独占锁或栈使用租约冲突（另一会话持锁 / 测试运行中；含生命周期写锁 `e2e-lifecycle-<wt>`、回收锁 `e2e-recycle-<wt>`）；**钉住防失控（#113）**：每 worktree 钉住达上限（`E2E_MAX_PINNED_RUNS`，默认 8）拒绝新 explore，或钉住超期（`E2E_PIN_EXPIRY_DAYS`，默认 14 天）强制显式复核——两者均 exit 6 + 待复核/到期清单（JSONL 事件），零资源创建；复用已钉住 run id 亦 exit 6（防重建库摧毁取证现场） | 等待或确认持有者已死（失效锁与失效租约会自动清理）；错误消息列出持有者与修复线索；钉住上限/超期：`devenv e2e pins` 查清单，`e2e unpin <rid>`（发现已登记 / `--abandon --reason` 放弃）或 `e2e pin <rid> --reason R` 续钉后重试 |
| 7 | 生命周期校验失败（#116；`devenv verify` 第③④段）：**索引**（graduated/fixed ⇔ 唯一用例双向匹配；reported 仅草稿；retired 无残留；无记录背书的用例/草稿 → 红；文件头 defect 链接双向匹配；**意外用例面**（review 整改 R2）：`tests/repro/` 下任意深度的非顶层 `def-NNNN.spec.ts` 但属 Playwright testMatch 形态（`*.spec|test.?(c|m)[jt]s?(x)`）的文件一律违规——repro 配置递归收集执行它们而索引层看不见，是绕过毕业/退役/注解纪律的静默通道；`_drafts/` 豁免，非 spec 辅助文件（.ts/.tsx/.gitkeep/README 等）不违规因 CI 不收集）；**注解**（skip/fixme/only 全禁；test.fail() 当且仅当 graduated 恰一行；expected-fail 毕业记录必含 failureSignature；graduated/fixed 必含 confirmation——两段式唯一毕业路径）；**编号**（唯一 duplicate + 连续无洞 hole）；**门禁**（attempts ≥ 被测路径下限且 allFailed）；**状态**（条件字段）；**replay**（脚本存在）；**transcribe**（机械引擎 counterexample）；**diff 级**（`--diff-base`：删缺陷记录**无条件红**——「删账+重排编号」洗白路径唯有此闸能抓；删用例/移出须伴随退役，扫描与索引层同口径覆盖 `tests/repro/` **任意深度**的 spec 文件、编号从 basename 提取，review 整改 R2/R6；git diff 扫描失败 **fail-closed exit 4**，绝不静默放行）。违规类别输出（终值 `categories` 字段 + stderr 逐条 `[rule] detail`）；注册表漂移**不**在此码（WARN only，始终重建） | 读 stderr 违规明细与终值 `categories`（index/annotation/numbering/gate/status/replay/transcribe/diff）；**索引违规**核对用例是否在位（毕业是唯一合法写入路径，退役是唯一合法移除出口）；**注解违规**移除 skip/fixme/only、恢复 test.fail() 行（graduated）或摘除（fixed）；**编号违规**跑 `devenv e2e renumber` 收敛；**diff 级违规**缺陷记录永不删除（退役仍留档），删用例须先 `devenv e2e retire`；CI 必须带 `--diff-base`（#72 接线） |
| 8 | 状态转移/前置条件不合法（**#109 已登记：`e2e report` 复现门禁未过或前置不符——零登记**）：① 轮次低于被测路径下限（pure 1 / external-state ≥3）；② 任一轮未复现（`replayCommand` exit≠0）；③ 任一轮 `errorClass=infrastructure`（环境故障不是缺陷复现）或脚本 exit 2；④ 任一轮 `errorClass=unknown`（证据不足档**永不过门禁**，不得伪装成确定分类）；⑤ 任一轮无失败签名（脚本未按约定打 `NE-E2E-SIGNATURE` 哨兵行）；⑥ 多轮签名比对不符（不是同一断言处因同一原因失败）；⑦ 键空间不独立（各轮 run id / 库 / bucket / 队列须互异）**或 external-state 任一轮缺键空间坐标**（`missing-keyspace`——同库重复重放会撞唯一约束伪装成未复现，坐标缺席的机器判决不得通过；review 整改 R7 收紧，此前坐标缺席时回落只比 run id；pure 路径可无外部状态，坐标缺席不违规）；⑧ 前置状态声明为空白（字段**缺失**属输入契约违规，归 2）；⑨ 实测脚本与登记脚本 sha256 不符（门禁证的不是入库那份复现面）；⑩ 编号或脚本位已被占用（重跑取号）。**#110 毕业同码（零落盘）**：⑪ 重复毕业（记录已 graduated/fixed）或退役后毕业（retired 终态）；⑫ 复现脚本缺失（毕业前置）；⑬ 正式用例位已被占用（毕业是唯一合法写入路径）；⑭ 草稿不可转正（占位断言未替换/缺锚行）；⑮ 记录绑定哈希不符（transcribe 后记录被改，重跑 graduate）；⑯ expected-fail 毕业缺失败签名（verify-run 未产出证据）。**#114 已登记（charter/triage 前置不符，零写入）**：⑰ charter 五要素缺失（认领/绑定被拒，拒绝原因**逐项点名**缺哪项；内容为空/纯空白视同缺失）；⑱ charter 已被认领（`charter:claimed` 标签在场，并发探索互不重复）/已关闭（非 OPEN）/未认领即绑定（先 `charter claim`）；⑲ triage 门禁未过（`allFailed=false` 或轮次低于路径下限——证据不全走 needs-info，不冒充过门禁）/状态非 reported/graduated（fixed/retired 豁免——修复/退役后无待裁决业务决策）/已回链（不重复建 issue）。**#111 两段式确认令牌同码（零落盘）**：⑳ 令牌形态非法（非 `grd1.<base64url>` 或六元组 schema 不符）；㉑ 源码树哈希不符（第一段后代码变更，旧令牌失效）；㉒ 证据内容哈希不符（证据变更/缺失）；㉓ 存在更新 verify-run（旧令牌失效）；㉔ 登记册不一致（缺失/状态非 ok/应用镜像 digest/执行器镜像 digest/迁移校验和/树哈希/证据哈希与令牌不符）；㉕ 呈现令牌与第一段签发令牌不符，或第一段提案缺失/损坏；㉖ 正式用例位被占且非本缺陷转写产物（幂等重毕业仅允许字节一致）；㉗ 草稿无 verify-run/令牌不可 confirm。**#113 钉住状态转移/前置不符**：解钉时关联缺陷未过门禁登记 / 有失败发现但无已登记关联缺陷（先 report 或 `--abandon`）、对未钉住/已回收 run 解钉或续钉、run 不在登记册。**#112 confirm-fix 同码（零落盘）**：㉘ 状态不符（仅 `graduated` 可确认修复；reported 尚未毕业 / fixed 不可重复 / retired 终态）；㉙ 预期失败注解纪律不符（用例 `test.fail()` 行数非 1：0 行=已被摘除或模板被改，多行=违规）；㉚ 记录绑定哈希不符（plan 后记录被改）或真跑字节与当前用例摘注解后字节不符（用例在真跑后被改动）——重跑 confirm-fix；㉛ 用例路径与记录 `graduation.specPath` 不符。**#116 退役同码（零落盘）**：㉜ 已退役（retired 终态，退役不可重复）；㉝ 记录绑定哈希不符（退役采集后记录被改，重跑 retire）。退役后毕业被拒归 ⑪（retired 终态） | **工作区零改动**（全有或全无）。读 stderr 拒绝原因与终值 `gate.reason`（机器可消费）；核对各轮 `.artifacts/e2e/<run-id>/replay.json` 的 `signature`/`verdict`/`keySpace`；基础设施档先按证据修运行环境再重报；签名不符核对脚本约定标记与断言是否被弱化；编号被占用重跑 `report` 重新取号（跨 worktree 撞号由 `e2e renumber` 收敛）；**毕业被拒**核对记录状态（重复毕业/退役）与草稿补完度，重跑 `graduate`；**令牌被拒**读终值 `reason` 定位六元组元素（sourceTreeHash/evidenceHash/verifyRunId/registry/appImageDigest/executorImageDigest/migrationVersion），重跑 `graduate` 第一段产新令牌再 `--confirm`（代码/证据/运行已变，旧确认自动失效）；**charter 缺要素**按点名补全 issue 正文五要素小节再认领；**已认领**另选 charter 或待会话结束；**triage 门禁未过**先补证（needs-info）或重跑 report；**钉住解钉被拒**先 `report` 登记发现或 `--abandon --reason` 显式放弃；**退役被拒**核对状态（已退役不可重复）与记录绑定 |
| 9 | 毕业校验运行判定不符（宿主编排驱动的 verify 真跑：expect=fail 却通过 / expect=pass 却失败）——**工作区零落盘**（全有或全无）。**#110 毕业真跑两方向证据核对不符同码**：expect=fail 却 `did-not-fail`（缺陷已修/环境漂移）、`wrong-error-class`（失败属 infrastructure/locator/unknown 而非预期断言失败）、`not-executed`（缺执行回执——断言未真实行使被测路径，空转/标记伪过盲区兜底）、`execution-mismatch`（回执观测值与签名 actual 不符）、`assertion-mismatch`（不在预期断言处失败/断言被弱化）；expect=pass 却 `still-failing` 或 `not-executed`（通过可能是空转）。**#112 confirm-fix 同码**：修复确认真跑 `expect=pass` 判定不符（`still-failing` 修复未生效/环境漂移、`not-executed` 缺执行回执——空转通过不得摘注解），或落账阶段判定证据 `ok`/`executed` 非真 | 读 stderr 拒绝原因与 `verdict` 事件（did-not-fail/still-failing/wrong-error-class/not-executed/execution-mismatch/assertion-mismatch）；核对 `.artifacts/e2e/<run-id>/verify-results.json` 的失败签名与执行回执（`execution-receipt` 附件）；缺陷已修走 confirm-fix（#111），环境漂移先修栈，断言弱化核对模板派生期望值 |
| 10 | 缺陷不存在或 schema 不符（未知 `DEF-NNNN`、记录 JSON 解析失败、zod 判别联合校验失败、ID 形态非法；**replay 复现脚本缺失** `apps/e2e/replay/<ID>.mjs`、`replayCommand` 含 tab/换行——脚本随记录入库是长期重建依据，事实源完整性同档拒绝） | 核对 `apps/e2e/defects/` 下记录与 `apps/e2e/replay/` 下脚本；按 stderr 给出的字段路径修正记录（schema 见 `apps/e2e/src/defect/schema.ts`）；**report 同档**——事实源树内有非法记录（取号/编号占用核对前即拒，零资源创建）、DEF 编号容量耗尽（DEF-0001..DEF-9999）；**#112 confirm-fix 同档**——未知 ID、`graduated` 记录的复现用例缺失（`apps/e2e/tests/repro/def-NNNN.spec.ts` 不在场；索引一致性权威校验归 #116）、事实源树内有非法记录 |
| 20 | 配置/授权不符（认证入口） | 核对 `devenv/github-app.json` 与本机授权 |
| 21 | 私钥缺失/权限/JWT 签名失败（认证入口） | 检查私钥路径与权限 |
| 22 | installation token 换取失败（认证入口） | 检查网络与 App 安装状态 |
| 23 | 目标仓库或推送 URL 未授权（认证入口） | 核对授权仓库清单 |

## 输出协议与 JSON schema（Spec-工程基座 §4 三类）

1. **结构化命令**（build/up/test/verify/prefetch/doctor 等）`--json`：stdout 只放
   JSON/JSONL——长命令为 JSONL 事件流（`{"event":"engine",...}`、
   `{"event":"step.started",...}`、`{"event":"snapshot.captured",...}`、
   `{"event":"workspace.fresh|built",...}`、`{"event":"image.verified",...}`、
   `{"event":"gate.completed",...}` 等），终值事件
   `{"command":"<cmd>","status":"ok|failed","exitCode":N,...}`；短命令为单 JSON。
   `verify` 终值始终含 `docs`、`lint`、`typecheck`、`test_unit`、`lifecycle`、`diff`
   六个阶段字段；未到达阶段显式 `not-run`，未请求的可选 diff 为 `skipped`，成功为
   `ok`，失败为 `fail(<code>)`。失败时 `categories` 指出 `docs` 或生命周期类别。
   人类可读进度一律走 stderr，
   子进程原始输出捕获分流，**不得混入结果流**。
   `gen package` / `gen app` / `gen nest-module` / `gen page` 的 JSONL 含 `{"event":"gen.source",...}`
   （宿主来源路径/子树哈希/整集哈希/文件数/快照）、`{"event":"gen.applied",...}`
   （落盘文件数与补丁数）；package/app 另有 `{"event":"gen.lockfile","result":"expected",...}`。
   nest-module 的终值另含 `variant=http|internal`、`spec=<路径>`、`patches=<补丁数>`、
   `lockgen=not-required`（不新增 workspace 包/依赖）；page 的终值含 `contract=<契约名>`、
   `spec=<路径>`、`patches=1`、`lockgen=not-required`。生成器容器的 stdout tar
   由 devenv 内部捕获到事务目录（**不经 devenv 的 stdout**），与结果流严格分离；
   `--json` 的 stdout 只有 JSONL。`gen evidence` 是短命令：非 `--json` 时 stdout
   为单行紧凑证据 JSON，`--json` 时为 engine 事件 + 同一证据 JSON（JSONL）。
2. **透传命令**（exec/shell/logs）：默认输出为子进程原始流（stdout/stderr 原通道
   透传，可管道消费），不承诺其输出本身是 JSON，退出码 = 子进程码。`--json`
   仅包装终值元数据：子进程原始流整体分流到 stderr（独立通道），stdout 只放
   引擎事件与终值（`{"command":"exec|shell|logs","status":"ok|failed","exitCode":<子进程码>}`），
   进度与子进程输出不污染结构化结果流。
3. **引擎报告**：每条工程栈命令执行前解析并报告实际端点 + 引擎身份/版本/架构
   （stderr 人类行 + `--json` 时 `{"event":"engine",...}` JSONL 事件）。

> 硬错误路径（die：锁冲突 6、快照采集拒绝 4、启动核对失败 4、环境未就绪 3——含
> web 显式端口被占用等）以 stderr `ERROR` 行 + 退出码收尾，不发终值事件——与既有
> 锁冲突路径同口径。结构化命令的**步骤/任务失败**（run_step/run_task 路径，exit 4）
> 例外：先补发终值事件 `status:"failed"`（exitCode=4、taskRc=子进程码）再以退出码收尾。

## 文档一致性门禁（#76）

`devenv verify` 的第①段与 `devenv docs` 独立解析本手册与 `devenv --help`，核对命令路径、
选项集合、逐命令期望退出码、全局退出码、输出协议/JSON schema 章节、「命令速查」生成区
与命令表的同源、帮助渲染诊断标记，以及 AGENTS 入口指针与 worktree/会话文档。
本手册是唯一权威；门禁只读比较。生成物只有两个视图：「命令速查」（`devenv docs --write`
重写）与 `devenv --help` 的命令描述（模板 `devenv/usage.tmpl` 只列语法，描述取自「用途」
列）。任一视图不同步即判漂移。漂移时 exit 4、终值
`categories=docs`，stderr 逐条给出 `[docs]` 字段差异；文档门先于源码快照/构建，避免
用混合输入继续执行。worktree 配置三分类见
[`.worktreeinclude`](../.worktreeinclude)。

## 引擎端点解析（Spec-工程基座 支持环境节）

解析顺序（选定即定，连接失败即报错，**绝不偷换下一个候选**）：

1. `DEVENV_DOCKER_HOST` 显式覆盖——优先并报告覆盖关系（覆盖与默认不同正是目的，不报错）；
2. `DOCKER_HOST` 环境变量；
3. `~/.rd/docker-env.sh` 安全提取（只 grep 赋值行，**绝不 source 整文件**）；
4. 平台文档化默认发现：WSL2 = Rancher podman machine rootful socket
   （`/mnt/wsl/podman-sockets/podman-machine-default/podman-root.sock`）；
   macOS = podman machine socket（`~/.local/share/containers/podman/machine/podman.sock`）
   与 `/var/run/docker.sock`；裸 Linux = `/var/run/docker.sock`。
   候选先按规范化路径（`realpath`）去重：同一 socket 的别名折叠为一个；去重后
   候选唯一才采用，仍多于一个即歧义失败（exit 3）并列候选；无候选即失败。

**macOS 宿主前置（2026-11-27 #53 实测）**：podman machine 已启动；宿主需有 `docker`
CLI 与 compose v2 插件（`~/.docker/cli-plugins/docker-compose` 可指向已有
`docker-compose`），以及 coreutils（快照用 `gstat`）。本机 `/var/run/docker.sock`
可能是指向 podman machine socket 的符号链接（`realpath` 相同），默认发现会把两者
折叠为一个候选，无需显式覆盖；仅当两个候选指向不同 socket 时按歧义失败，才须显式设置
`DEVENV_DOCKER_HOST=unix://$HOME/.local/share/containers/podman/machine/podman.sock`。

矩阵校验：Podman Engine（开发机：Windows WSL2 / macOS）与 Docker Engine/moby
（仅 `GITHUB_ACTIONS=true` 的 CI 托管上下文）在矩阵内；CI 上下文的 moby 还须
**amd64**（CI 矩阵条目：Docker Engine/moby + compose v2 + amd64——架构不符
exit 3，compose v2 由 doctor `compose-plugin` 检查项校验）；裸 Linux + moby
开发环境未验证、不声称支持（exit 3）；未识别引擎 exit 3。doctor 与每条命令
报告实际端点 + 引擎身份/版本/架构，不特判跳过。

## 镜像引用与可配置 DB 镜像

- `devenv/images.lock` 是上游镜像 **tag + digest 双层锁**的唯一事实源
  （`NODE_IMAGE` / `DB_IMAGE` / `DB_IMAGE_MACOS` / `REDIS_IMAGE` / `RUSTFS_IMAGE` /
  `PLAYWRIGHT_IMAGE`）；升级只改锁文件，一律走 PR + 验证。`PLAYWRIGHT_IMAGE`
  的 tag 版本必须与 `pnpm-workspace.yaml` catalog 的 `@playwright/test` 严格一致
  （静态门禁交叉核对；不一致即停止构建）。
- **digest 类型必须与镜像形态一致**（#63）：
  - 多架构镜像锁 **manifest-list digest**（跨架构成立）→ `*_KIND=manifest-list`；
  - 单架构镜像锁**该平台 digest** → `*_KIND=single-arch` 且声明
    `*_PLATFORM=<os>/<arch>`（如 `linux/amd64`）。
  - 官方 `postgis/postgis` 仅 amd64，故 `DB_IMAGE_KIND=single-arch`、
    `DB_IMAGE_PLATFORM=linux/amd64`；锁值取 registry index 中该平台的 **manifest
    digest**（`sha256:530b81…`），不是 index 自身的 digest。`NODE_IMAGE`、
    `DB_IMAGE_MACOS`、`REDIS_IMAGE`、`RUSTFS_IMAGE` 为 manifest-list。
  - 静态门禁拒绝缺 digest、缺 kind/platform、字段格式非法的锁文件；镜像实际形态
    （index vs 平台 manifest）需在登记时经 registry/`docker pull` 核对，静态检查
    不联网。
- **PostGIS 镜像引用是可配置输入**（不写死单一平台路线）：
  `DEVENV_DB_IMAGE=repo:tag[@sha256:<64hex>]` 环境变量覆盖锁定的 `DB_IMAGE`
  （#53 macOS ARM 路线实验的切换点：Rosetta 仿真沿用锁定值 / kartoza multiarch /
  自建 arm64）。**引擎架构为 arm64 时自动采用 `DB_IMAGE_MACOS`**（kartoza
  multiarch，macOS Apple Silicon 路线 B），其余（Windows/WSL2/CI amd64）使用
  `DB_IMAGE`。`DEVENV_DB_IMAGE` 始终最高优先。生效值与来源（images.lock /
  macOS 路线 / DEVENV_DB_IMAGE 显式覆盖）在 doctor / status / images 输出中报告；
  生效 `kind` 取 `manifest-list|single-arch`，显式覆盖无锁元数据时报告 `unknown`；
  格式非法 exit 2。
- `devenv images --verify` 校验运行中 db 容器镜像 digest 与**生效引用**一致
  （`RepoDigests` 命中锁值；未运行、无 digest 或漂移均 exit 1），并核对 tools
  镜像 label `devenv.node.image` 与 `NODE_IMAGE` 一致（未构建/漂移 exit 1）。

## 供应链门禁（#63）

规则与例外流程：本节与 `devenv supply-chain` 的逐条输出。命令面只做执行与报告：

- `devenv supply-chain`：宿主侧静态核对（jq/awk，不触引擎）——
  - `pnpm-workspace.yaml` 存在；`catalog` 非空且每个值都是**精确版本**
    （拒绝 `^ ~ * latest`/URL）；
  - `allowBuilds` 键必须带版本（`pkg@1.2.3` / `@scope/pkg@1.2.3`），值仅 true/false
    （升级即新的显式审批点）；
  - `minimumReleaseAge` 为**正整数分钟**（本仓库 1440 = 1 天），
    `minimumReleaseAgeStrict: true`，`minimumReleaseAgeIgnoreMissingTime` 不得开启，
    `dangerouslyAllowAllBuilds` 不得开启，`minimumReleaseAgeExclude` 只允许精确
    `pkg@version`；
  - 各 manifest 的第三方依赖必须走 `catalog:`（catalog 中的包不得写死版本），
    `workspace:*` 仅用于内部包；
  - `pnpm-lock.yaml` 与声明一致：catalog specifier/version、importer 直接依赖集合、
    解析版本任一漂移都停止并提示 `devenv build --lockgen` 后审查 diff；
  - `devenv/images.lock` digest/kind/platform 完整（含 `DB_IMAGE_MACOS` 登记）。
  失败 **exit 4**，并输出逐条 `supply_chain.error` 事件。
- `devenv supply-chain --container`：静态门禁通过后，确保当前快照 workspace 已
  构建，再在 tools 容器内运行 `pnpm permissions list`：任何**待审批**的构建脚本或
  包内 agent skills 都使门禁失败（**默认拒绝**，exit 4），须显式审查后
  `pnpm approve` / `permissions.*` 落地；检查本身失败按 fail-closed 处理。
- `devenv build`（非 `--lockgen`）在取得构建锁、进入引擎构建前跑同一静态门禁；
  失败 exit 4 且**不调用引擎**。`--lockgen` 与首次引导（无 lockfile）跳过静态门禁，
  用于生成待审查的锁文件。workspace 镜像 deps 层在 `pnpm install --frozen-lockfile`
  之后运行权限门禁，任何新出现的待审批项都会中断镜像构建。
- 依赖包自带的 agent skills **不自动采纳**；只有显式批准的才链接到
  `.claude/skills`。当前 `@reduxjs/toolkit@2.15.0` 携带的 13 个技能已审查并显式
  拒绝（`permissions."@reduxjs/toolkit".skills: false`）。

## CI 同构质量门（#71 基础门 + #72 e2e 复现轨道接入，Spec-工程基座 §6 / Spec-e2e §13）

- **同一入口同一校验器同一判定器**：本地与 CI 经同一 `devenv verify`（lint +
  typecheck + test:unit + 生命周期校验，#116 聚合）、同一 `devenv test`（集成，
  需先 up）与同一 `devenv ci`（e2e 复现轨道 + 失败签名逐条判定，#112）——
  CI 不自带第二套校验器/判定器；预期失败只有签名匹配才判绿的判定权在引擎，
  workflow 只消费 `devenv ci` 退出码，不在 YAML 重新实现判定语义。
- **workflow**：`.github/workflows/quality-gate.yml`；触发 pull_request /
  push(dev) / workflow_dispatch；`runs-on` 固定 `ubuntu-24.04`（升级须重新验收，
  doctor 步骤每次运行记录 `/etc/os-release` 实际系统版本）；执行段预算
  `timeout-minutes: 30`。
- **CI 顺序（先快后慢，#72 定型）**：doctor（CI 矩阵条目校验 + 实际运行时报告
  + workflow 静态门禁自检）→ 分支保护漂移核对（#73）→ **verify（带 `--diff-base`
  真实基线）**→ up → test（集成）→ **ci（e2e 复现轨道）**→ 取证 → e2e 产物上传 →
  拆栈（down）。**探索轨道不进常规 CI 门禁**（Spec-e2e §1：探索发现=产出，
  非门禁信号；发现登记→毕业→复现轨道后自然进入 ci 步）。
- **diff 级防降级基线（#72，Spec-e2e §8「CI 必须带基线参数」）**：verify 步先跑
  `devenv diff-base` 解析真实基线——pull_request 取 `GITHUB_BASE_REF` 显式 fetch
  后的 `origin/<base>` tip（**真实 base ref**，不是 checkout 给的浅合入点）；
  push(dev) 取事件载荷 `.before` **真实前一提交**（初始推送/force-push 边缘
  before 全零或不可解析 → 显式失败）；workflow_dispatch 取载荷默认分支 tip。
  基线解析失败 → 该步即红，**绝不静默跳过防降级**（verify 不带 `--diff-base`
  就不跑 diff 级——CI 路径禁止该形态）。前置：`actions/checkout` 须
  `fetch-depth: 0`（diff 级 merge-base 需要连通历史；浅克隆下不可解析会显式
  报错——fail-closed 不放过，但属配置缺陷，workflow 直接修配置）。
  **扫描期 fail-closed（review 整改 R6）**：`git diff` 本身失败（对象库故障/工作树
  异常等）→ **exit 4 显式收口**——绝不把「扫描零路径」伪装成全绿（原进程替换
  `|| true` 形态的 fail-open 已修复）。
- **失败/取消分层（如实）**：普通失败先取证再拆栈——取证步骤 `!cancelled()`
  （含取证失败不掩盖原失败：`continue-on-error`），拆栈步骤 `always()`；
  取消（cancelled）拆栈尽力收尾、不保证完成；运行器强制终止（含超时被杀）
  无保证，临时资源随 VM 消亡，不写绝对保证。
- **取证产物**：`ps -a` / `status` / 全部服务 `logs`（不带服务名，带前缀、
  拓扑演进不漏采）/ `doctor` 输出（全部经 devenv 采集）落
  `.artifacts/ci/<run-id>-<attempt>/`（与 e2e run 产物同规的 per-run 证据区），
  经 upload-artifact 留存（30 天），供普通失败路径的现场诊断与验收归档；
  取证步另收 e2e 复现轨道的 `ci-verdict.json`（判定引擎逐条判定——预期失败
  签名匹配判绿的权威证据）与 `run.json` 副本 + run 索引（#72）。
- **e2e 产物上传（#72，Spec-e2e §12）**：`.artifacts/e2e/`（复现轨道 run 的
  results.json / ci-verdict.json / trace / html-report / 录屏 / run.json）
  单独 upload-artifact，**retention 14 天**（与本地回收窗口分层：CI 产物
  14 天、取证材料 30 天）。
- **workflow 静态门禁**（doctor `ci-workflows` 检查项）：`.github/workflows/`
  中直接调用 compose（docker compose / docker-compose / podman compose /
  podman-compose）即拒绝（exit 3），指明文件+行号；本地与 CI 同一校验器。
  离线反例测试：`devenv/test/ci-offline.test.sh`（`devenv test:devenv` 的
  组成部分；含 #72 diff-base 解析的 13 组零网络夹具）。**诚实口径**：这是
  workflow 文件内的静态反例拦截，不阻止人在终端手动绕过 devenv，不声称已
  阻止（Spec §6 同款声明）。
- **缓存策略（v1 决策，ADR docs/adr/2026-11-29-08-00-CI复现轨道门禁拓扑.md）**：
  不引入持久化缓存——每个 run 是全新 runner VM，镜像层缓存不跨 VM 保留；
  pnpm 依赖在镜像构建内安装，宿主侧 actions/cache 无消费场景；dockercache
  （cache-to/from GHA backend）会放大供应链面且 v1 收益未经实测，等真实
  摩擦（超时逼近预算）再议。计时研究（#72 AC5）据此把全部 run 如实归类为冷跑。

## 并发语义（幂等 ≠ 并发安全）

- 锁实现：宿主侧 **POSIX mkdir 原子目录锁**（不依赖 flock，macOS 可用）；
  锁目录含持有者 pid + 启动时间；失效判定以持有进程存活为准（kill -0），
  不按单纯超时删锁；持有者死亡留下的失效锁会被清理后可取得。
- 锁命名空间 `/tmp/natural-enforcement-locks`（机器级目录；锁名分派见下表）。
- **跨 worktree**：栈/数据/网络已按 worktree 隔离（见下节），stack/migrate 锁
  随之 per-worktree——不同 worktree 的 build/up/down/migrate **互不阻塞**；
  机器级仅 lockgen（共享 ne-lockgen:tmp 标签与遗留容器清理）与 prefetch
  （基础镜像拉取）。
- **复合过程整体持锁**：build/up/down/restart/web 的"检查新鲜度 → 构建 →
  启动/停止"从入口到退出持同一把排他锁（单步锁保护不了全过程）；`gen package` /
  `gen app` 从采集货源到 lockgen 结束持 `gen-<wt>`；`gen nest-module` / `gen page` 从采集货源
  到落盘结束持同一把（不触发 lockgen）。build 在栈锁之后也取同一把（gen/build
  互斥），进程被 kill 留下的失效锁由下一次取得识别并清理，不永久阻塞环境。

| 命令 | 持有锁/租约 | 互斥对象 |
|---|---|---|
| build / up / down / restart / web（up 与 --down 路径）/ supply-chain --container | stack-<wt>（排他，per-worktree）；build 另取 gen-<wt> | 本 worktree 内彼此两两互斥；有活跃共享租约时等待，超时 exit 6。web 端口分配不持锁：省略 --port 时引擎原子分配（#62），跨 worktree 无端口互斥 |
| gen package / gen app / gen nest-module / gen page | gen-<wt>（排他，per-worktree）；package/app 触发时另取 lockgen（机器级） | 与其它 gen、与 build 互斥（build 也取得 gen-<wt>，保证生成期源码/锁文件不被并发**构建**读取）；lockgen 跨 worktree 互斥；冲突等待或 exit 6。nest-module/page 不新增 workspace 包，不触发 lockgen。其余只读消费命令不取 gen 锁，靠快照采集的 stat 括号/双读检出混合状态并明确拒绝（exit 4），不与 gen 串行。gen 不做栈变更，不取栈使用租约 |
| migrate / migrate:create | stack-<wt> + migrate-<wt>（排他，按此顺序取得） | 本 worktree 内互斥；与活跃共享租约互斥（等待/exit 6）；与其它 worktree 互不阻塞 |
| test / test:unit / verify / lint / typecheck / seed / explore（运行期） | stack-<wt> 共享租约（per-worktree） | 多个租约可并行；与上述排他命令双向互斥（读者遇排他锁等待/exit 6）。explore 从起 per-run 资源到回收全程持租约，`down`/`migrate` 等不会中途拆掉 run 的共享基础设施 |
| prefetch | prefetch（机器级） | 跨 worktree 互斥（基础镜像拉取）；冲突等待或 exit 6（重跑续跑） |
| reclaim-images | reclaim（机器级） | 两个回收进程互斥（删除清单基于扫描快照）；与 build/gen 等不加锁——宽限期 + 删除前复核 + 引擎 in-use 原子拒绝兜底；冲突等待或 exit 6 |
| e2e build / explore 的执行器镜像构建 | e2e-image-<wt>（排他，per-worktree；仅构建/核对窗口） | 与其它 e2e 执行器镜像构建互斥（状态文件/可变 tag 读改写串行化）；不取栈锁/租约，无锁序环；冲突等待/exit 6 |
| e2e 生命周期写命令（#106：e2e registry rebuild；#109：e2e report 的**登记阶段**；#110：e2e graduate 的**落账阶段**；#112：e2e confirm-fix 的**落账阶段**；#114：e2e triage 的**回链阶段**；#116：e2e retire / e2e renumber / verify 的**生命周期校验段**） | e2e-lifecycle-<wt>（排他，per-worktree，**mkdir 目录锁**，从取锁到 op 应用结束持同一把） | 本 worktree 内生命周期写命令彼此互斥（校验与写入之间无间隙）；与栈锁/租约正交（决策命令不做栈变更），无锁序环；跨 worktree 互不阻塞（合入时校验兜底：撞号 renumber/索引一致性/diff 级）；冲突等待 60s 或 exit 6。V 校验载荷所在的 per-run 运行另持 stack-<wt> 共享租约与 run 所有权锁 |
| charter validate / claim（#114；tracker 操作，不触引擎/容器/栈） | 无 | 任意并发（bash 五要素解析 + `devenv gh` 读写）。**认领竞态窗口（v1 接受）**：两进程同时 claim 同一 charter 都读到「未认领」→ 都写评论/标签（GitHub 标签幂等，评论留两条痕迹）；机器可读标记最终一致（标签在场），审计以评论时间序为准。跨 worktree 并发探索靠 charter 选题分工 + 标签复核（explore 绑定再验认领态）兜底，不设分布式认领锁 |
| e2e triage（#114；needs-triage 回链 / needs-info） | stack-<wt> 共享租约（引擎新鲜度窗口，与 verify 同口径）；**回链阶段**另取 e2e-lifecycle-<wt> 排他写锁（取锁 → 引擎重核前置 → op 原子应用结束持同一把） | 与 explore/replay/report 共享租约可并行；回链阶段与同 worktree 其它生命周期写命令互斥（等待 60s 或 exit 6，零落盘）。**锁序：stack 共享租约 → lifecycle 排他写锁**（无反向持有者，故无环）。issue 创建在回链之前（gh 网络操作，不持写锁）；创建成功但回链失败的崩溃窗口 → 孤儿 issue，命令提示人工关闭后重试（v1 接受，不自动回收 issue）。needs-info 模式零缺陷登记、不取写锁 |
| explore 启动/运行所有权 | e2e-owner-<wt>-<runid>（排他，per-run-id，创建资源前取得 → 回收结束释放）；e2e-admit-<wt>（短临界区） | 同 run id 的第二个进程在启动窗口等待/exit 6，绝不进入清理路径破坏对方尚未启动的资源；admission 锁串行化「取得所有权 → 计数 → 登记」，并发计数含启动中预留名额；锁名与容器 worktree 标签含 worktree 后缀，跨 worktree 同名显式 run id 互不误判 |
| e2e replay（#108，运行期；每轮 attempt 一个独立 run） | stack-<wt> 共享租约（从起 per-run 资源到最后一轮回收全程）；每轮 e2e-owner-<wt>-<runid> + e2e-admit-<wt>（与 explore 同一准入/所有权机制）；e2e-image-<wt>（仅镜像构建/核对窗口） | 与 explore 同口径：多个 run 可并行（受 `E2E_MAX_CONCURRENT_RUNS` 硬上限，含启动预留），与 down/restart/migrate 等排他意图双向互斥（等待/exit 6）；同 run id 第二个进程启动窗口即拒，绝不进入清理路径；**不取生命周期写锁 `e2e-lifecycle-<wt>`**——replay 只读事实源（门禁回填归 #109 report、修复确认归 #111 confirm-fix），与生命周期写命令无互斥；轮次间串行（上一轮回收结束才起下一轮键空间） |
| e2e report（#109；门禁轮次运行期 + 登记临界区） | **门禁轮次**：stack-<wt> 共享租约（从起 per-run 资源到最后一轮回收全程）+ 每轮 e2e-owner-<wt>-<runid> / e2e-admit-<wt>（与 explore/replay 同一准入与所有权机制）+ e2e-image-<wt>（仅镜像构建/核对窗口）；**登记阶段**：e2e-lifecycle-<wt> 排他写锁（取锁 → 引擎判定 → op 原子应用结束持同一把） | 门禁轮次与 explore/replay 同口径：多 run 可并行（受 `E2E_MAX_CONCURRENT_RUNS` 硬上限，含启动预留），与 down/restart/migrate 双向互斥（等待/exit 6）；同 run id 第二个进程启动窗口即拒；轮次间串行（上一轮回收结束才起下一轮键空间——**独立键空间是门禁的硬要求**，同库重复重放会撞唯一约束伪装成未复现）。**锁序：stack 共享租约 → lifecycle 排他写锁**（无反向持有者：registry rebuild 只取 lifecycle 锁不取栈锁，故无环）；登记阶段与同 worktree 其它生命周期写命令互斥（冲突等待 60s 或 exit 6，零落盘）。取号在 plan 阶段（只读，不持写锁），登记阶段重核编号占用——被占用即 exit 8 要求重跑，跨 worktree 撞号由合入时 renumber 收敛 |
| e2e graduate（#110 真跑；#111 两段式确认落账） | **第一段真跑运行期**：stack-<wt> 共享租约（从起 per-run 资源到回收全程）+ e2e-owner-<wt>-<runid> / e2e-admit-<wt>（与 explore/replay/report 同一准入与所有权机制）+ e2e-image-<wt>（仅镜像构建/核对窗口）；**第二段 --confirm 落账**：e2e-lifecycle-<wt> 排他写锁（**单一临界区**：取锁 → 采集现场事实（树哈希/证据哈希/登记册/无更新运行）→ 引擎重验令牌六元组 → op 原子应用结束持同一把，**校验与写入之间无间隙**） | 真跑与 explore/replay/report 同口径：多 run 可并行（受 `E2E_MAX_CONCURRENT_RUNS` 硬上限，含启动预留），与 down/restart/migrate 双向互斥（等待/exit 6）；同 run id 第二个进程启动窗口即拒。**锁序：stack 共享租约 → lifecycle 排他写锁**（无反向持有者，故无环）；第二段确认与同 worktree 其它生命周期写命令互斥（冲突等待 60s 或 exit 6，零落盘）。**两进程携同一令牌并发 --confirm：写锁串行化 → 恰好一个落账，另一个重验时记录已 graduated/树哈希已变 → exit 8（或锁等待超时 exit 6）**。第一段转写/真跑不持写锁（只产令牌不落账）；第二段重验树哈希/证据/无更新运行/登记册一致——任一不符 exit 8 要求重跑。跨 worktree 并发由合入时校验兜底（撞号 renumber/索引一致性/diff 级，#116）。**毕业不改 CI 文件**，复现轨道收集由独立配置自动生效 |
| ci（#112，复现轨道运行期） | stack-<wt> 共享租约（从起 per-run 资源到回收全程）；e2e-owner-<wt>-<runid> + e2e-admit-<wt>（与 explore/replay/report/graduate 同一准入与所有权机制）；e2e-image-<wt>（仅镜像构建/核对窗口）；启动机会式回收另取 e2e-recycle-<wt>（#113，best-effort） | 与 explore 同口径：多 run 可并行（受 `E2E_MAX_CONCURRENT_RUNS` 硬上限，含启动预留），与 down/restart/migrate 双向互斥（等待/exit 6）；同 run id 第二个进程启动窗口即拒。**只读事实源**（判定不改记录）——**不取生命周期写锁 `e2e-lifecycle-<wt>`**，与 graduate/report/confirm-fix/triage 的落账临界区无互斥；判定引擎经 dev 栈 tools 容器运行（不另起 run） |
| e2e confirm-fix（#112；真跑运行期 + 落账临界区） | **真跑运行期**：stack-<wt> 共享租约（从起 per-run 资源到回收全程）+ e2e-owner-<wt>-<runid> / e2e-admit-<wt> + e2e-image-<wt>（仅镜像构建/核对窗口）；**落账阶段**：e2e-lifecycle-<wt> 排他写锁（取锁 → 引擎重预检 → op 原子应用结束持同一把） | 真跑与 explore/replay/report/graduate 同口径（多 run 可并行、与排他意图双向互斥、同 run id 启动窗口即拒）。**锁序：stack 共享租约 → lifecycle 排他写锁**（无反向持有者，故无环）；落账阶段与同 worktree 其它生命周期写命令互斥（冲突等待 60s 或 exit 6，零落盘）。plan 在只读阶段（不持写锁），落账阶段重核状态/记录绑定哈希/真跑字节一致——不符即 8/9 零落盘 |
| e2e 回收（#113：explore/ci 启动机会式清理 + `e2e recycle`） | stack-<wt> 共享租约（调用方持有或自取）→ e2e-recycle-<wt>（排他，串行化回收者）→ 每候选 e2e-owner-<wt>-<rid>（排他，带 `recycle-held` 标记） | 锁序 stack 租约 → recycle → owner（无反向持有者，无环）。回收者持有的所有权锁带标记，**不计入 `E2E_MAX_CONCURRENT_RUNS` 并发上限**（不是活动 run）；同 run id 新 run 在回收窗口被所有权锁拒绝（exit 6），绝不与回收者竞态删建。best-effort：单候选失败/锁占用只 WARN 跳过，不阻塞启动；到期不自动删钉住 run |
| e2e pin / unpin（#113 钉住状态写） | e2e-recycle-<wt>（排他，与回收者串行化） | 防解钉/续钉写登记册时回收者并发删除同一 run；**不取栈锁/租约**（纯登记册写，不触引擎），与生命周期写锁正交；冲突等待 60s 或 exit 6。`e2e pins` 只读不持锁 |
| build / gen 触发的 lockgen | lockgen（机器级） | 跨 worktree 互斥（共享标签/容器清理）；冲突等待或 exit 6（重跑即续） |
| 只读（ps/logs/status/images/doctor/gen evidence/e2e runs/e2e logs/e2e pins/e2e defect show·list·next-id/branch-protection） | 无 | 任意并发（gen evidence 只读绑定镜像内的证据文件，不重建、不触栈；e2e logs 只读容器日志；e2e pins 只读登记册钉住状态；e2e defect 查询只读事实源，经 stdin tar 进容器，零落盘；branch-protection 只读 GitHub） |
| branch-cleanup（本地 git 写：删 worktree/分支） | 无（不持栈锁） | 不触引擎/运行栈；但目标 worktree 持任一活跃 per-worktree 锁/租约（stack/migrate/gen/e2e-image/e2e-admit/e2e-owner-*/stack.lease）即拒（exit 6，绝不强拆）；删除前再核 busy+tip + 原子 compare-and-delete 关闭判定→删除 TOCTOU；与同分支并发写互斥由原子删除兜底 |
| exec / shell（透传调试） | 无 | 交互时长无界，不持租约；需要稳定环境时先结束调试再拆栈 |

### 栈使用租约（#61）

- **语义**：读者（test/test:unit/verify/lint/typecheck/seed/explore）在运行期持
  `stack-<wt>.lease/<pid>.<epoch>.<rand>/owner`（共享，可并行）；写者
  （build/up/down/restart/web/migrate*）持 `stack-<wt>.lock`（排他）。
  "启动不被打断 ≠ 测试不被打断"：测试运行期间 `down`/`restart`/`migrate`/
  替换服务不得执行——写者须等待活跃租约释放，超时 **exit 6**，绝不强拆。
- **读写进入决策**：短临界区门 `stack-<wt>.gate` 用 mkdir 原子取得，把"检查
  对方是否在场 + 登记自己"串行化；门只持毫秒级，持有者死亡按 pid 存活判定
  失效（与锁同口径）。
- **失效处理**：租约槽 owner 记录 pid + 启动时间 + 槽名；持有进程被 kill 后，
  下一次写者取得或读者登记时清理失效槽（kill -0 判定），不永久阻塞环境。
  **不按超时清除**：慢构建/慢测试仍存活时锁与租约都有效，第二个进程不得闯入。
- **等待上限**：读者等排他锁 120s；写者等租约沿用各自的锁等待（build 120s、
  up/down/restart/web 60s、migrate/migrate:create 10s）；超时 exit 6，错误消息
  列出持有者 pid/启动时间/槽与修复线索。`DEVENV_LOCK_TIMEOUT=<秒>` 显式覆盖
  等待上限（测试/故障演练用；日常不设）。
- **机器级锁不参与租约**：prefetch/lockgen 只协调跨 worktree 的共享资源，
  不取栈使用租约；租约仅协调 per-worktree 栈。prefetch 锁覆盖 `devenv prefetch`
  的显式拉取；构建期 Dockerfile `FROM` 触发的隐式拉取由引擎按内容寻址去重，
  不在本锁范围内（构建仍受 per-worktree 栈锁与 #58 不可变绑定保护）。
- **可见性**：`devenv status` 报告锁目录条目与租约槽（`--json` 终值含
  `leases` 字段；stale 只标注，不清理——status 保持只读）。

> Windows 实机冲突矩阵与故障演练证据摘要见 Issue #61（历史原始输出留存于合并提交
> `d15712a` 的 `docs/evidence/61-lock-lease/`）；锁原语
> 与失效演练起于 #58 验收（T13–T15），本票扩展 T16–T21。另：凡加载 images.lock
> 的命令（prefetch/build/up/images/status/doctor 等）在锁文件缺失或
> `DEVENV_DB_IMAGE` 格式非法时可退出 2（用法错误），上表不逐行重复。

## 脚手架生成（#64 package / #65 app / #67 nest-module / #68 page，Spec-工程基座 §5）

- **来源可核，无烘焙 fallback**：生成器 = 当前工作树的完整 `devenv/gen/` 集合，
  经固定快照（#58）采集；报告宿主来源路径、git 子树哈希（`treeHash`）与整集内容
  哈希（`setHash`）。输入经 **stdin tar** 进入一次性容器（`--network none
  --read-only`），容器侧重算整集哈希并与宿主比对——不一致即退出 4，未执行生成。
  nest-module 的业务 spec 与锚点文件（`apps/api/src/app.module.ts`、
  `packages/contracts/src/api-registry.ts`），以及 page 的业务 spec、契约文件与
  `apps/web/src/App.tsx` 同经该 tar 传入，不读镜像内烘焙副本。
  `.dockerignore` 排除 `devenv/gen`，容器入口另断言 `/workspace/devenv/gen`
  不存在：镜像内没有可静默 fallback 的生成器副本。
- **文件通道隔离**：生成器容器的 stdout tar 由 devenv 内部捕获到事务目录，不经
  devenv 的 stdout；`--json` 的 stdout 只有 JSONL 事件/终值。tar 内含
  `.ne-gen-manifest.json`（每个文件的 sha256/mode + 补丁的旧/新哈希/新增整行 +
  nest-module spec 路径/哈希）。
- **全有或全无**：宿主先列 tar 成员做路径/链接安全校验（拒绝绝对路径、`..`、
  反斜杠、符号/硬链接），再解包到 `.devenv-state/gen-txn.*`（gitignored，同文件
  系统），校验清单、文件集合精确相等与全部哈希；再以原子 `rename` 提交。补丁
  只允许**整行追加**：宿主按清单声明的 `addedLines` 核对旧/新文件的整行出现次数，
  去掉新增行后必须与快照锚点逐字节一致（非预期修改 → exit 4）。任何失败都回滚
  本次新文件（含新建空目录）与补丁备份；package/app 另回滚 Dockerfile 与 lockfile。
  **lockgen 成功之后**的锁文件审查或供应链门禁失败则保留现场供审查（不自动
  接受、也不回滚——与「非预期 diff 停止并请求审查」一致）。目标目录已存在、
  同 `@ne/<name>` 包名已在 `packages/`/`apps/` 占用、模块/契约锚点已注入同名行、
  或 Dockerfile 已注入同名 COPY 行 → exit 4，且不写入任何文件（幂等保护）。
- **workspace 清单联动**：`devenv/workspace.Dockerfile` 的 lockgen-base 与 deps
  两靶各有一个 `# @gen:pkg-copy` 标记；生成器要求恰好两处命中并各追加一行
  `COPY <packages|apps>/<name>/package.json ...`，否则拒绝。落盘后采集新快照并触发
  **机器级 `lockgen` 锁**保护的 lockgen（与 build 触发的 lockgen 同一把）。
- **lockfile diff 审查规则**：只接受新增 `<packages|apps>/<name>` importer 的预期 diff
  （去掉该 importer 后规范化比对新旧锁文件必须一致）；其它任何差异 → exit 4，
  停止并要求审查，生成物与新锁文件**保留**（不自动接受、不回滚），修正生成器/
  依赖后重新 gen。
- **nest-module 契约联动（#67）**：`devenv gen nest-module <name> --http|--internal
  --spec <仓库相对路径>`。`--spec` 是必要业务信息（非空 `fields`；可选
  `description`/`basePath`），字段支持 string/integer/number/boolean 与
  minLength/maxLength/minimum/maximum/optional；缺失、空 fields、被 gitignore
  忽略、路径不安全（`..`/`.` 段、符号链接）、字段类型/约束非法，或 HTTP 的
  basePath 与既有契约路由冲突（OpenAPI 会出现重复 operation；预检扫描
  `packages/contracts/src` 的路由字面量，排除本模块自己的契约文件）→ exit 2，
  生成前停止（不产生部分写入）。同名模块/契约文件已存在仍是 exit 4（幂等拒绝）。
  - HTTP：在 `packages/contracts/src/<name>.ts` 生成路由常量、请求/响应 zod
    schema 与端点清单；`apps/api/src/<name>/` 生成 module/controller/service 及
    集成测试（真实 HTTP 装配：请求校验 → service → 响应校验 → #66 OpenAPI
    完整性检查）。controller 用 `@Body({ schema, pipes: [ZodValidationPipe] })`
    做请求校验、`ApiContractResponse` 做响应校验；契约文件经
    `packages/contracts/src/api-registry.ts` 的 `// @gen:endpoint-import` /
    `// @gen:endpoint-spread` 整行锚点进入 `API_CONTRACT_ENDPOINTS`。
  - internal：只生成 module/service/单测，不生成 controller、契约文件或 OpenAPI
    登记（Spec §5：internal kind 不强制 HTTP 契约）。
  - 两种 variant 都经 `apps/api/src/app.module.ts` 的 `// @gen:module-import` /
    `// @gen:module-entry` 整行锚点自动注册；锚点缺失或已注入同名行 → exit 4。
  - 不新增 workspace 包（无 package.json/lockfile 变化）→ 不触发 lockgen；
    仍执行静态供应链门禁。示例 service 是可直接调用/测试的内存实现，接入真实
    持久化时替换（契约、校验、文档与测试是生成物的稳定部分）。
- **生成物开箱质量**：package 模板（`packages/<name>`）与 app 模板（`apps/<name>`，
  含 `start` 入口脚本、`@ne/tsconfig/node.json` 与 `@types/node`）均含
  build/typecheck/test/test:unit 脚本与 `@ne/tsconfig`/catalog devDependencies；
  nest-module 生成物直接复用 `@ne/api` 的 Nest/zod/契约依赖（无需改依赖清单）。
  闭环验收为 `devenv verify`（lint + typecheck + test:unit）及 `test` 全绿、
  普通构建 frozen install 成功；HTTP 生成物另经 `node apps/api/dist/scripts/
  emit-openapi.js` 导出并强制 #66 完整性检查。生成器执行与 build 读取源码/锁文件
  互斥（`gen-<wt>`），lockgen 与其它 worktree 互斥（机器级）。
- **page 自动注册与表单实例唯一（#68）**：`devenv gen page <name> --spec <仓库相对路径>
  [--contract <kebab-case 契约名>]`。`--spec` 复用 nest-module 的字段模型（新增可选顶层
  `title` 与字段级 `label`），`--contract` 默认与 `<name>` 同名，必须指向 `@ne/contracts`
  中已导出、且**已登记到 `API_CONTRACT_ENDPOINTS`** 的 create/list HTTP 契约（如
  `#67 gen nest-module --http` 生成物；`api-registry.ts` 需有整行
  `import { <UPPER>_ENDPOINTS } from './<contract>.js'` 与 `...<UPPER>_ENDPOINTS,`）。
  仅从 `index.ts` 再导出而未登记端点 → exit 2：vite preview 代理由端点清单派生，未登记时
  页面能过类型检查但真实 API 无代理路由。缺失 spec、空 fields、缺失/不兼容契约、spec 字段
  与契约（字段集合与 zod 表达式）不符、或 label **规范化空白（换行/制表/NBSP/U+2028/U+2029
  折叠为空格）后重名** → exit 2，生成前停止（零写入）。同名页面目录或 `App.tsx` 已注入
  同名 key/import → exit 4。
  - 生成物落 `apps/web/src/pages/<name>/`（`<name>.api.ts`、`<Pascal>Form.tsx`、
    `<Pascal>Page.tsx`、`<Pascal>Page.spec.tsx`），按 `apps/web/src/App.tsx` 的
    `// @gen:page-import` / `// @gen:page-item` 整行锚点自动注册为标签页；不新增
    workspace 包/依赖 → 不触发 lockgen，仍执行静态供应链门禁。
  - 契约与代理同源：`<name>.api.ts` 经 `neApi.enhanceEndpoints({ addTagTypes }).injectEndpoints`
    消费 `@ne/contracts` 路由常量与推断类型，响应全部经 `validated(...)` 统一校验封装；
    `apps/web/vite.config.ts` 的 `apiProxy` 直接从 `API_CONTRACT_ENDPOINTS` 派生并配置
    `preview.allowedHosts: ['web', 'localhost']`，生成页面通过 `devenv web` 即可立即调用真实 API。
  - UI 规则与 zod 语义一致：字符串未声明 `minLength`（或 `minLength: 0`，含 `maxLength: 0`
    的空串契约）时不加 `required`，未触碰的输入序列化为 `''` 而非 `undefined`；仅当必填且
    `minLength > 0` 才加 `required`。可选字符串的长度规则对空值放行（空值由 payload 构建器省略）。
  - 表单实例唯一与多 React 根：`apps/web/src/lib/root.tsx`（`createWebRoot`）为
    `createRoot` 统一传入 `identifierPrefix`（主入口默认 `ne-web-`，省略时自动分配递增前缀）；
    `<Pascal>Form` 与既有 `CreatePointForm` / `NearbyPanel` 均使用 React `useId` 作为 Ant Design
    `<Form name={formId}>`。生成的 `<Pascal>Page.spec.tsx` 与基线 `apps/web/test/form-uniqueness.spec.tsx`
    在真实渲染 DOM 上断言双相同 Form 与多 React 根的 DOM id 唯一、根级前缀生效及 `<label for>` 关联。
  - `eslint-plugin-react` 最小正确性规则面（13 条 error 规则）在根级 `eslint.config.js`
    flat config 下生效（显式 `settings.react.version: '19.3'` 兼容 ESLint 10）。
- **page 真实引擎冒烟（#68 AC1–AC5）**：`devenv/test/gen-page-smoke.sh [--timeout S]`
  在真实引擎上依次验证：① `eslint-plugin-react` 13 条规则反例探针；② `gen nest-module --http`
  + `gen page`（同名与 `--contract` 异名）→ 整行锚点核对 → `verify` → `up` + `web` → `test`
  → 真实栈 UI 旅程（`VITE_LIVE_WEB_URL=http://web:4173` 下挂载真实 `<App />` 自动注册标签，
  表单提交经 `vite preview` proxy 到真实 NestJS API 并回显在表格）→ 宿主 `curl` 独立核对
  实时 API 状态；③ 未登记端点契约（仅 `index.ts` 导出）拒绝 exit 2、`maxLength: 0` 空串字段
  不与 `required` 冲突（生成物源码 + 提交回显双重断言）、规范化后重复 label 拒绝 exit 2；
  ④ 重复生成拒绝（exit 4）与其它容器/宿主反例（exit 2）；⑤ 全程工作树签名核对无部分写入
  与基线复原。原始证据与 `SUMMARY.md` 写入 `.artifacts/68-gen-page/`。
- **nest-module 真实引擎冒烟（#67 AC5）**：`devenv/test/gen-nest-module-smoke.sh
  [--timeout S]` 在真实引擎上对 HTTP 与 internal 各走 gen → 清单/整行锚点核对 →
  verify → test → [HTTP] OpenAPI 导出与端点断言 → 重复生成拒绝（exit 4）→ 复原
  基线，另跑 5 条反例（缺 `--spec`/空 fields/字段类型非法/basePath 冲突/缺 variant，
  均期望 exit 2）。每步校验工作树签名（临时索引 `add -A` + `write-tree`，与 #58
  快照同口径）证明「无部分写入」与「基线完整复原」；任一不符即失败，不默认通过。
  原始证据与 SUMMARY.md 写入 `.artifacts/67-gen-nest-module/`（记录 HEAD 与工作树
  是否干净，脏树证据不绑定单一 commit）。
- **下载证据与基准**：`DEVENV_PNPM_EVIDENCE=1`（只接受空/0/1，拼写错误 exit 2）
  构建时，deps 层以 pnpm ndjson 结构化事件摘要写入镜像
  `/workspace/.devenv/pnpm-install.json`；`devenv gen evidence` 从绑定镜像读取
  （缺失/流不完整/`errors>0` → exit 4「无法验收」，stdout 为单行紧凑 JSON）。
  `devenv/test/gen-loop.sh [--loops N] [--timeout S]` 从同一基线 + 共享缓存重复
  gen → build（证据）→ verify，报告 gen 到 verify 的中位数/最差值；只有
  `complete=true`、`fetchedPackages=0` 且 `errors=0`（未变更依赖零包内容下载）
  才算通过，证据缺失/超时不默认通过。原始证据写入 `.artifacts/64-gen-loop/`。
  Windows 5 轮实机证据需在 WSL2 bash 内执行该脚本（本仓开发机为 macOS，
  Windows 数字未在本环境取得，不得以 macOS 结果冒充）。

## per-worktree 运行资源隔离（#59，Spec-工程基座 硬不变量 4）

配置可复制/必须重建/不得复制三分类见 `.worktreeinclude`。
本节只描述命令行为，不重复配置清单。

- **worktree 身份**：git 目录路径（`git rev-parse --absolute-git-dir`；主工作树
  `<root>/.git`，链接 worktree `.git/worktrees/<id>`）——per-worktree 唯一且对
  worktree 目录改名/移动稳定。非 git 上下文（离线测试沙箱等）回退工作树根路径
  哈希，source 期不 die。`DEVENV_WORKTREE_ID` 仅供离线测试注入确定性身份。
- **派生命名**：compose 项目名 `natural-enforcement-<8hex>`（容器/卷/网络的隔离根；
  compose.yaml 不写死 name，devenv 一律 `-p` 注入）；本地构建镜像 tag
  `natural-enforcement/{tools,workspace}:wt-<8hex>`（归属可辨）。
- **镜像共享**：镜像内容按不可变产物共享（同快照+同 tools 输入 → 同 image ID，
  存储层内容寻址去重）；运行正确性由不可变 image ID 绑定保证（#58），
  per-worktree tag 不替代绑定。
- **数据库凭据 per-worktree**：首调用 `openssl rand -hex 16`（32 hex，URI 安全）
  生成随机口令，持久化 `.devenv-state/db-credentials.env`（0600，gitignored，
  per-worktree 私有）；db `POSTGRES_PASSWORD` 与 api/tools `DATABASE_URL` 同源
  注入。口令随 worktree 状态保留：down/up 周期稳定（数据卷按初始口令初始化，
  换装必炸）；`down --volumes` 重建空库仍用同一口令（凭据是 worktree 身份不是数据）。
  凭据文件损坏（非 32 hex）→ exit 3 并内嵌修复命令。
- **锁分派**：stack-<wt>/migrate-<wt> per-worktree；机器级 lockgen 与 prefetch
  （跨 worktree 共享的 lockgen 靶容器/标签与基础镜像拉取；栈使用租约只协调
  per-worktree 栈）。migrate:create 容器名 `ne-migrate-create-<wt>`（机器级唯一）。
- **遗留共享项目**：#59 前所有 worktree 共用 compose 项目 `natural-enforcement`
  （容器/卷/网络）。#59 后该项目不被任何 worktree 管理：down 不触碰，doctor
  发现遗留容器报 warn（exit 仍 0）；遗留卷/镜像回收归 #75（宁多留勿误删）。
- **web 宿主端口（#62 已落地）**：web 是零宿主端口不变量的唯一 opt-in 例外。
  省略 `--port` 时注入裸容器端口（`4173`），由引擎在绑定时**原子分配**空闲宿主
  端口——不做"探测时空闲 → 再绑定"式预占（TOCTOU），两个 worktree 并发
  `devenv web` 实际成功且天然不同端口（Windows 实机证据摘要见 Issue #62，
  历史原始输出留存于 `d84142c`）；`--port N` 显式固定发布，冲突在引擎
  绑定时真实失败后诊断占用者（容器占用者经 `docker ps` Ports 文本识别，非容器
  监听者经 TCP 探测区分），exit 3 且错误含服务/端口/占用者/内嵌修复命令。
  实际端口一律经 `docker port` 回读（不预测），进 `--json` 终值与 `status`
  （`web_port`/`web_url`，按本 worktree 项目标签过滤；未运行如实报 none）。
- **对象存储凭据 per-worktree（#69 已落地）**：`openssl rand` 生成 S3 access key
  （16-32 位小写字母数字）与 secret（32 hex），持久化
  `.devenv-state/storage-credentials.env`（0600，gitignored，per-worktree 私有）；
  rustfs `RUSTFS_ACCESS_KEY/SECRET_KEY` 与 api/worker/tools 的 `S3_ACCESS_KEY/SECRET_KEY`
  同源注入。凭据文件损坏（格式不符）→ exit 3 并内嵌修复命令；凭据随 worktree 状态
  保留，换凭据需 `down --volumes` 重建 rustfs 数据卷。

## 保守回收无主镜像（#75，Spec-工程基座 §10；机制细节 ADR 2026-11-29-01-30）

`devenv reclaim-images [--apply] [--min-age N]`：回收**确定无主**的项目构建产物
镜像。宁多留勿误删——任何引用存在都保留，无法确定一律「待确认」。
钉住判据与退出码以本节为准；反例由 `devenv/test/reclaim-offline.test.sh` 覆盖。

- **范围（仅项目标签镜像）**：`natural-enforcement/*` 任意 tag（`wt-*` /
  内容寻址别名 `imm-*` / #59 前 `:local`）+ 无 tag 但带 `devenv.*` 产物 label
  的悬空镜像（tag 被覆盖后的历史构建）——后者另需**项目身份相符**
  （`devenv.project` label 存在且 ≠ 本项目者不在范围；无该 label 的历史产物
  按 legacy 接受，残余风险=一次重建）。仅存 `imm-*` 别名而无任何 `wt-*` 归属
  标记者 → 待确认（别名只表达内容等价、不表达归属）。排除：上游镜像（拉取物不是构建产物）、
  `ne-lockgen:tmp`（自建自清）、构建中间层（无产物 label）。**不提供默认
  prune**——范围外镜像（含普通悬空中间层）一律不碰。
- **默认 dry-run 只列不删**（全程零 `rmi`）；`--apply` 才执行。删除流程：
  删除前复核容器引用（**全容器 `.Image` 扫描比对**——实测 podman 的
  `ancestor` 过滤器对全长度 image ID 不匹配容器，短 hex 才命中，故不依赖
  过滤器；删除前重扫一次快照，扫描失败 fail-closed 整轮不删）与 tag 集未变 →
  逐 tag 摘除 → 复核本体是否仍在（**摘除最后一个 tag 时 podman 连带删除本体**
  ——此时 `rmi <ID>` 会以 image not known 失败，不可据此判「保留」）→ 仍在才
  `docker rmi <ID>`（**不用 -f**；引擎对容器引用的 in-use 拒绝是最终原子兜底）。
  三类结局：已回收（deleted/gone）／引擎拒绝（kept）／复核异常（kept，fail
  closed）。逐项失败即保留并报告，应用轮有失败 exit 4。
- **worktree 登记核对**：engine 命令执行前把本 worktree 登记到机器级登记册
  `~/.local/state/natural-enforcement/worktree-registry/`（XDG state；
  `DEVENV_REGISTRY_ROOT` 测试覆盖；`DEVENV_WORKTREE_ID` 注入时跳过——离线
  合成身份不污染真实登记册）。登记**永不自动注销**（评审裁决：注销会使
  suffix 落入未登记=待确认，镜像成为永久垃圾；gitDir 消失自然判 dead 才是
  回收依据）。回收时逐条核对：gitDir 消失 = dead（git 层面确定死亡）；gitDir 在而
  worktreeRoot 缺失 = **待确认**（登记与目录不一致且无法确定——不自动清登记、
  不删除）；tag suffix 无登记 = 待确认。登记册不是唯一事实源：本克隆
  `git worktree list` 中的存活 worktree 即使未登记也按 live 钉住。
- **钉住判据（任一成立即保留）**：① 任一容器（**含已停止**）的 `.Image`
  引用该镜像 ID；② 任一 live worktree 的状态文件绑定（`workspace-image.env`
  / `e2e-image.env`）——**共享镜像反例（验收项）**：一个 worktree 消失后，
  其 tag 的共享镜像仍被另一 worktree 状态文件需要 → 不回收；③ live worktree
  的 `e2e-runs` 中 status=running/aborted 的 run 绑定（终态 run 不钉住——
  资源已回收，重建成本可接受）；④ live / 待确认 suffix 的 `wt-*` tag；
  ⑤ `natural-enforcement/` 之外的 tag（人工存档）→ 待确认；⑤' **仅存内容寻址别名 `imm-<ID>` 而无任何 `wt-*` 归属标记 → 待确认**（别名只表达
  内容等价、不表达归属，无从判定所有者）；⑤" **登记/状态无法核实 → fail closed**
  （登记条目损坏、live 状态文件不可读或无可识别镜像 ID、gitDir 消失但 worktreeRoot
  尚存 → 判待确认）——「无法确定」绝不转换为「没有引用」；⑥ 宽限期
  `--min-age`（默认 **1440 分钟**）内不回收——近期悬空镜像是其它 worktree
  构建的层缓存，`--min-age 0` 显式关闭。
- **与 `down --volumes` 严格分离**：本命令只操作镜像——不动容器、卷、网络、
  e2e 登记册、`.devenv-state`。legacy 共享项目（#59 前 `natural-enforcement`）
  的容器由人工确认后 `docker rm`（doctor warn 指引）；容器移除后其 `:local`
  镜像自然满足无主、进入可回收。
- **诚实口径**：最坏代价是误清一个「确定 dead 但其实被非常规途径引用」的
  镜像——代价是一次重建（受等待预算约束），不是正确性损坏：消费路径一律经
  ensure_fresh_workspace，缺失即重建；容器引用由引擎 in-use 原子保护。扫描
  千级候选约 1–2 分钟（引擎侧 inspect/标签过滤成本，podman 实测）；机器级
  `reclaim` 锁互斥两个并发回收进程。多用户共享引擎 / 远端 DOCKER_HOST 的
  跨机消费方不可见（未在支持矩阵，已声明残余）。
- **离线反例**：`devenv/test/reclaim-offline.test.sh`（`devenv test:devenv`
  组成部分）覆盖全部验收维度（范围/dry-run/钉住五判据/待确认/AC4 共享反例/
  宽限期/删除顺序/rmi 失败保留/锁冲突/登记注销/git-list 补充）。

## 架构不变量（Spec-工程基座 硬不变量，本命令面执行）

- **无 bind 烘焙镜像**：源码经 `devenv/workspace.Dockerfile` COPY 进镜像；compose
  只挂命名卷（pgdata、rustfs-data、turbo-cache）；零宿主端口（web 唯一显式例外，profile 隔离
  opt-in，端口默认引擎运行时分配、实际端口回读入 status——#62）。调试访问一律经
  `devenv exec/shell/logs`，不开放调试端口（API/数据库等调试同此入口）。
- **宿主工具链零安装**：node/pnpm/prisma 只在容器内执行；源码消费型命令
  （up/test/lint/typecheck/verify/migrate*/seed/web）前置 `ensure_fresh_workspace`
  新鲜度核对（快照一致时亚秒级跳过，不一致时层缓存命中秒级重建），保证容器内
  即当前工作树代码。（固定输入快照与不可变绑定机制见下节；per-worktree 隔离
  已落地，见「per-worktree 运行资源隔离」节。）
- **devenv 唯一入口**：禁止直接操作 compose；静态检查拦截归 #76。

## 固定输入快照与不可变绑定（#58 落地，Spec-工程基座 §3）

- **固定输入快照**：凡消费当前源码的命令（up/test/lint/typecheck/verify/migrate*/seed/web）
  前置 `ensure_fresh_workspace`——用 git 临时索引 `add -A` + `write-tree` 采集工作树
  快照（内容寻址树哈希），覆盖未提交修改、新增、删除，以及 Dockerfile、构建脚本、
  锁文件等构建输入（gitignored 内容不进快照）；构建上下文 = 快照物化目录
  （git archive 自对象库），**采集后不再读取活工作树**。
- **采集一致性（stat 括号 + 内容双读）**：枚举/端点 stat（mtime,size,inode,mode）
  括号 + 两遍全量读取的 (mode,blob) 清单比对 + 文件清单复核——窗口内任何未完美
  复原的写入（含 mtime 恢复型等长覆写、chmod、增删）都被检出 → 重试 3 次后
  **明确拒绝**（exit 4），不产生混合内容却报告来源一致；枚举/读取/stat 失败
  显式重试或报错，不静默成功。机制、三命题区分（镜像忠实于快照 / 快照对应真实
  完整状态 / 业务更新边界——第三者任何文件系统机制都不保证）、成立条件与原理性
  残余（完美往返 ABA，经裁决接受为已声明局限）见
  `docs/adr/2026-11-25-21-19-快照采集一致性机制.md`。构建期间工作树再变不影响
  本次（构建只读快照）。
- **新鲜度核对**：无状态 / 状态镜像不存在 / label 缺失或不符 = 未命中 → 重建；
  引擎故障（无法列出本地镜像）→ exit 3 明确报错，不吞。命中条件：快照哈希 ↔
  镜像 `devenv.snapshot.hash` label ↔ 状态文件一致，且镜像 `devenv.base.image`
  label == 本次绑定的 tools ID。`devenv.snapshot.inputs` 构建输入清单随镜像记录
  （审计用，不参与比对）。
- **不可变绑定链**：固定快照 → tools 不可变镜像 ID → workspace 不可变镜像 ID。
  tools 输入哈希（tools.Dockerfile blob + 快照内 NODE_IMAGE）↔ tools image ID、
  快照哈希 ↔ workspace image ID 均记入状态文件
  `.devenv-state/workspace-image.env`（gitignored，每 worktree 私有）；workspace
  与 lockgen 构建经 `--build-arg TOOLS_IMAGE=<内容寻址别名 tag>` 绑定基础镜像
  （`natural-enforcement/tools:imm-<64hex>`——tag 名内嵌 tools 镜像自身 ID，
  不可变语义与 ID 等价；#71：BuildKit 不支持 FROM 裸 ID，见 lib/stack.sh）；workspace 镜像 label `devenv.base.image` 记录
  其基础镜像 ID（可核对）。image ID 取自 `docker build -q` 输出（免 tag 二次解析
  竞态；podman 兼容层输出无前缀 64hex，已归一）；compose 注入 image ID 而非可变
  tag；up/web 启动后核对运行容器 `.Image` == 本次绑定 ID——同 worktree 可变 tag
  被覆盖，原构建仍按自己的不可变标识启动。restart 只重启既有容器（不重新解析
  镜像、无新绑定产生），绑定核对在容器创建路径（up/web）完成。
- **构建输入 vs 运行时输入**：构建上下文（含 Dockerfile、构建脚本、锁文件、
  `NODE_IMAGE`）一律取自快照物化目录，采集后不读活工作树；`compose.yaml` 与
  `DB_IMAGE` 生效值是运行时输入（compose 注入），其变更经快照哈希在下次消费
  命令触发重建。
- **deps 层缓存（#54 结论采纳）**：pnpm store 与 registry 元数据走引擎原生
  cache mount（`sharing=locked`），普通构建保持 `--frozen-lockfile`；store 是
  缓存不是信任根，干净重建换 cache id（`--build-arg PNPM_STORE_CACHE_ID=<新 id>`）。
- **诚实口径**：本机制检查来源一致性、减少运行旧代码，**不声称完整构建证明**；
  锁与栈使用租约已落地（见「并发语义」节，Windows 证据摘要见 Issue #61），
  per-worktree 隔离已落地（见「per-worktree 运行资源隔离」节）。

## 同源文件证据往返（#69）

**服务拓扑**：`devenv up` 额外启动 `redis`（队列）与 `rustfs`（对象存储，单节点、
`mem_limit: 1g`、仅容器内网），迁移后启动 `api` 与独立 `worker` 进程；`worker` 的
compose 健康检查读 Redis 心跳（证明已进入消费循环），不发布任何宿主端口。
`web` 的 preview proxy 仍由 `@ne/contracts` 的端点清单派生，因此 `/evidence*` 自动
同源代理到 `api:3000`。

**凭据与隔离**：rustfs 的 `S3_ACCESS_KEY` / `S3_SECRET_KEY` 每 worktree 随机生成，
持久化 `.devenv-state/storage-credentials.env`（0600，gitignored）；与数据库口令同口径
（凭据随 worktree 状态保留，换凭据需 `down --volumes` 重建数据卷）。对象数据卷
`rustfs-data` per-worktree 独立。

**HTTP 契约（`@ne/contracts` → OpenAPI，#66 完整性门禁）**：

| 端点 | 请求 | 响应 |
|---|---|---|
| `POST /evidence` | `Authorization: Bearer`；`application/octet-stream` 原始字节；`x-original-name: encodeURIComponent(name)`（必需）；`x-point-id` 正整数（可选）；`x-scope-kind`（只接受 `orgAffiliation`）、`x-scope-id`、`x-org-id`（必需） | 201 `EvidenceRecordDto`（pending）；400/401/403/413/415/503；挂接时点位不存在或范围/标记不符为 404 |
| `GET /evidence/:id` | `Authorization: Bearer`；路径参数 `id` | 200 `EvidenceRecordDto`；401/403；404（不存在，或范围/标记不符） |
| `GET /evidence/:id/content` | `Authorization: Bearer`（查询串里的令牌不算）；路径参数 `id` | 200 `application/octet-stream`（同源字节，`Content-Disposition` RFC 5987）；401/403；404/503 |

- 上传上限 10 MiB（`MAX_EVIDENCE_BYTES`；body parser 上限 +1 字节用于应用层返回契约
  声明的 413）。文件名解码失败、wire 超长（>4096）、解码后超 200 码点、路径分隔符/
  穿越名、控制字符/双向控制符/纯空白一律 400；**文件名只作展示元数据，对象键只由
  服务端生成的记录 id 构成**（`evidence/<id>`）。
- 浏览器响应（上传/记录/下载）不含 bucket、对象键、presigned URL 或内部存储地址；
  记录 DTO 只给同源相对路径 `contentPath`。presigned GET 仅服务间使用：worker
  经 presigned GET 读取对象并回写 sha256/字节数，失败的浏览器可见文案固定且不含
  内部地址（完整异常只进服务端日志）。
- 后台处理：`POST /evidence` 建 pending 记录并投递 BullMQ；worker 回写
  `ready`（sha256/bytes）。**重试期间状态保持 `pending`**（前端继续轮询），
  仅 BullMQ 最后一次尝试失败才写 `failed`——避免“首次失败、重试成功”造成
  `failed → ready` 而 UI 停在 failed。队列名可用 `EVIDENCE_QUEUE_NAME` 注入
  （#70 每 run 键空间的前置能力）。

**证据与验证入口**：

- `devenv test`：`apps/api/test/evidence.spec.ts` 连真实 PostGIS + Redis + rustfs，
  覆盖 unicode/emoji、恶意/解码失败/长度、同源上传下载字节一致、服务间 presigned
  与浏览器响应不泄漏内部地址；worker 以测试进程内独立 Nest 上下文启动并使用随机
  队列名，测试自清理记录/对象/点位。
- `devenv/test/evidence-ui-smoke.sh`（需先 `devenv up` + `devenv web`）：在 tools
  容器内以 `EVIDENCE_UI_BASE_URL=http://web:4173` 渲染真实 `EvidencePanel`，经
  preview proxy 完成 选择 unicode 文件 → 上传 → worker ready → 同源下载字节一致 →
  UI 展示；结束按记录 id 自清理。
- **旧点位/证据 UI 步骤迁移登记（#195/#217，不随 `devenv journey`）**：
  - 组件测试：`devenv test:unit`（覆盖 `apps/web/test/evidence-panel.spec.tsx`、
    `nearby-table.spec.tsx`、`evidence-upload.spec.ts`、`form-uniqueness.spec.tsx`；
    `labels.spec.tsx` 只作显示名回归）；
  - 证据 UI 同源 smoke（jsdom，非真实浏览器）：`devenv up && devenv web` 后执行
    `./devenv/test/evidence-ui-smoke.sh`；
  - 既有 API 集成：`devenv up` 后执行 `devenv test`（含
    `apps/api/test/evidence.spec.ts`、`point-guard.spec.ts`、`api-flow.spec.ts` 等）。
  - `apps/e2e/tests/explore/charter-ui-journey.spec.ts` 只保留同源通道与隔离自检，
    由 `devenv explore` 运行，不进 `devenv journey`；旧点位/证据 UI 不再有真实浏览器
    覆盖（作为 #195/#217 取舍登记）。
  - `devenv journey` 当前不在 CI 常规门禁：`verify` 不包含它，
    `.github/workflows/quality-gate.yml` 只调用 `verify`/`test`；实施验收需显式执行
    `devenv journey` 并把原始输出写入 `.artifacts/<票号>-<slug>/`。

## e2e 隔离并行 run（#70）

**目标**：两条（或多条）e2e run 共享基础设施容器，但数据环境与后台处理完全隔离；
被测 API/worker 自身绑定本 run 资源，而不是只给测试脚本换名字。

**拓扑与数据级隔离**：

- 基础设施共享：`db` / `redis` / `rustfs` 由 dev 栈提供（`devenv up` 后，
  基础设施容器跨 run 共享）。`explore` 运行期持 **共享栈使用租约**（#61）——
  `down`/`restart`/`migrate` 等排他意图等待或 exit 6，不会中途拆栈/迁移。
- 每 run 独立数据环境（命名按各存储系统规则分别净化，超长截断 + 短哈希保唯一）：
  - 数据库：`e2e_<run-id>`（`[A-Za-z0-9_]`，≤63 字节；`DROP ... WITH (FORCE)`
    幂等重建 + `prisma migrate deploy`）；
  - bucket：`e2e-<run-id>`（小写字母数字+连字符，3–63，首尾字母数字）；
  - 队列键空间：`e2e-<run-id>-evidence-processing`（BullMQ 6 队列名禁 `:`，
    前缀用 `-`；worker 只消费本 run 队列名）。
- **服务绑定**：per-run 的 `api` / `worker` / `web` 容器经 `devenv/compose.e2e.yaml`
  启动（独立 compose 项目 `<worktree-project>-e2e-<run-id>` + per-run external
  网络），启动时注入本 run 的 `DATABASE_URL` / `S3_BUCKET` / `EVIDENCE_QUEUE_NAME`；
  基础设施容器以别名 `db`/`redis`/`rustfs` 接入该网络，不复制基础设施。
- **连接池与并发上限**：per-run API/worker 注入 `DATABASE_POOL_MAX`（默认 2/进程），
  满足"池 × 并发 < max_connections"；`E2E_MAX_CONCURRENT_RUNS`（默认 4）为硬上限，
  计数 = 本 worktree 存活的活动所有权锁（**含已登记但尚未起容器的启动预留**），
  超限在启动窗口拒绝（exit 6）。两个参数均可用同名环境变量显式覆盖。
- 零宿主端口保持：浏览器/执行器都在容器内网访问本 run 的 `web`/`api`。

**执行器镜像**：

- `devenv/e2e.Dockerfile` 基于 `images.lock` 的 `PLAYWRIGHT_IMAGE`（tag+digest，
  manifest-list）；`devenv e2e build` 从固定输入快照构建并登记不可变 image ID
  （**独立状态文件 `.devenv-state/e2e-image.env`**：`E2E_SNAPSHOT_HASH`/`E2E_IMAGE_ID`/
  `E2E_PLAYWRIGHT_IMAGE`；与 workspace 的 `workspace-image.env` 分离，#70），
  命中快照/版本时复用。
- **版本严格一致**：`PLAYWRIGHT_IMAGE` tag 版本必须等于 catalog 的
  `@playwright/test`（静态门禁交叉核对）；构建期再核对实际安装版本（不一致即停止）。
- 运行参数：`--init` + `ipc: host`（Chromium /dev/shm）+ 官方镜像浏览器。

**产物与登记册**：

- 执行器产物（Playwright JSON/HTML/trace/video）落 per-run 命名卷，运行结束经
  `docker cp` 导出宿主 `.artifacts/e2e/<run-id>/`；`run.json` 记录本 run 的
  数据库/bucket/队列、per-run 容器清单、workspace/执行器/Playwright 镜像绑定与统计。
- `.devenv-state/e2e-runs/<run-id>.json` 是运行登记册（status/live/资源坐标），
  `devenv e2e runs` 可读；异常退出标记 `aborted`。
- 回收：只清理带 e2e 前缀且属于本 run 命名空间的资源（库/桶/队列键空间）；
  开发库与开发 bucket 永不进入候选集（`delete-bucket` 脚本再次强制 `e2e-` 前缀）。

**探索语义**：`devenv explore` 的测试失败按**产出/任务失败**处理（退出码 4 +
产物路径 + 日志），提示**先读证据判读是「探索发现」还是「环境/服务绑定故障」，
不要未经判读就改测试栈**；不是把测试栈当故障直接修。
基础前置（基础设施未起、镜像构建失败、健康超时）仍按 3/4/5 报错。

**P0 属性探索（#107）**：fast-check 属性引擎在探索轨道内运行
（`apps/e2e/tests/explore/properties/`，不新增轨道），失败语义不变（exit 4 = 发现，
retries 0，不掩盖）。属性命名口径 `P0/<RULE-ID>/<slug>`（规则标识 EV-STATE/EV-NAME/
EV-BYTES/PT-GEO/PT-BOUND/PT-NAME；`charter` 字段为探索任务书联动预留位，认领机制归
#114）。属性违规时结构化反例以附件进入 `results.json` 该用例 `results[].attachments[]`
（`name=property-finding`，`body=base64(JSON)`：property/rule/charter/seed/counterexample/
counterexamplePath/numRuns/numShrinks[/request]），report（#109）可机械提取 seed+反例
登记与重放；绿跑时每个属性用例另带 `property-run` 摘要附件（seed/numRuns）。
`E2E_FORCE_FINDING=1` 同时触发故意反例属性夹具（properties/harness-selfcheck）；
`E2E_CHARTER_GAPS=1` 启用非默认「规则缺席」缺口探针（charter 发现素材，编码缺席规则，
不参与默认绿跑；本票不修 api 规则）。

**并行演练入口**：`E2E_PARALLEL_GROUP=<组标记> E2E_PARALLEL_SOAK_MS=<毫秒> devenv explore --run-id ...`
把共享组标记与等待窗口传入执行器；两个 run 用同组标记并行运行，隔离 charter 会在
等待窗口内反复读本 run 数据面并断言同组其它 run 的数据不出现（默认 0 = 单 run 不等待）。
失败语义验收钩子：`E2E_FORCE_FINDING=1 devenv explore --run-id ...` 让自检用例故意
失败，用于复现「失败=产出/任务失败 + 先判读再动手」的报告与产物路径。

## e2e 生命周期事实源与决策引擎（#106）

**事实源分层（Spec-e2e §3）**：

- 每缺陷一个**入库** JSON 记录 `apps/e2e/defects/DEF-NNNN.json` 是生命周期唯一事实源，
  永不删除（退役也留档）；完整性锚在入库记录与 git 历史。schema 归 e2e 包
  （`apps/e2e/src/defect/schema.ts`，zod 按引擎判别联合），不入共享契约包。
- 目录表达轨道归属：`defects/` 事实源、`replay/DEF-NNNN.mjs` 零第三方依赖复现脚本
  （exit 0 = 复现）、`tests/repro/` 复现轨道、`tests/repro/_drafts/` 草稿区（CI 不收集）。
- **注册表是派生缓存**：`apps/e2e/.registry.json`（`.gitignore` 排除，不入库）。
  `devenv e2e registry rebuild` **始终重建**；与事实源漂移只 `WARN` + `registry.rebuilt`
  事件（`drift=yes|no`），**不作硬门禁**——原型实证「漂移即红」会死锁（校验失败时
  不重写缓存 → 下次必报漂移 → 永远红）。后续票的校验器（#116）沿用同一语义。
- `DEF-NNNN` 取号：本地 max+1（按 `defects/` 文件名集合，坏记录仍占号），不填洞
  （断号是校验器违规项）；`--remote` 经 `devenv gh` 叠读远端已有编号（best-effort，
  失败只 WARN 回退本地）。撞号由后合入方机械重排（#116）。

**纯决策引擎 + op 行协议（Spec-e2e §10）**：

生命周期 CLI（`apps/e2e/src/cli.ts`，容器内 `node apps/e2e/dist/main.js`）**不落盘**：

1. 宿主树（`apps/e2e/{defects,replay,tests}` + 既有 `.registry.json`）经 **stdin tar**
   只读进容器 `/tmp/in`（无 bind 架构的读取通道；容器侧无宿主写通道）。
2. CLI stdout = 协议行，stderr = 人类可读摘要：
   - `W\t<relpath>\t<base64(utf8)>` 写文件（relpath 相对 `apps/e2e`）
   - `D\t<relpath>` 删文件
   - `V\t<id数字段>\t<expect:fail|pass>\t<base64>` 校验运行载荷
   - `END\t<status:ok|error>\t<code>\t<message>` 终值（每次调用恰一行，最后输出）
   查询命令（`defect show|list`、`next-id`）的数据行直接走 stdout（非协议行），
   宿主转发/包装为终值 JSON（`defect`/`defects`/`id` 字段）。
3. devenv **宿主侧原子应用**（`lib/e2e-lifecycle.sh`）：先 END（`status=error` →
   透传引擎声明的码，**零落盘**）→ 再 W/D（路径守卫 + 载荷预解码 + 既有文件备份；
   任一步失败**全量还原**）。**V 行的诚实口径（review 整改 R5）**：V 载荷只由**只读
   计划命令**（graduate transcribe / confirm-fix plan）发射，宿主编排从查询输出直接
   解析并驱动 per-run 真跑（`e2e_verdict_verify_run` + `graduate judge` 判定，
   expect=fail|pass 判定不符 → exit 9 零落盘），**不经 op 应用**；落账流（commit/
   confirm）从不含 V 行——V 行出现在落账流是协议异常，fail-closed 拒绝（exit 4
   零落盘）。原 op 应用内的一段式弱判定（空转可伪过）是死代码，已删除。
   真跑时 V 载荷经宿主 `apps/e2e/.verify-run/` 生成后 tar 注入执行器，用
   `playwright.verify.config.ts`（testDir 在 repro/explore 树之外）真跑。
4. 原型坑收口：`set -e` + 命令替换会吞掉 END 行诊断——**先捕获 rc 再判协议**：
   有 END 行按协议拒绝（透传码 + 消息透出 stderr/终值 `reason`）；无 END 行 =
   容器/构建问题（映射 exit 4，子进程码入终值 `taskRc`，不外逸枚举）。

**输出与退出码**：查询/重建均为结构化命令（`--json` 时 stdout 只有 JSONL：引擎/
新鲜度事件 + `registry.rebuilt` 等 + 终值）。生命周期**拒绝**（END error / V 判定
不符）先发终值事件 `status:"failed"`（`exitCode` = 9/10/引擎声明码，`reason` = 拒绝
原因）再以该码退出（与 explore 发现同口径）；用法/环境/锁冲突走 `die`（无终值事件，
见输出协议节）。退出码 9/10 已登记；7/8 由 #116/#109 登记。

**并发**：写命令持 per-worktree `e2e-lifecycle-<wt>`（mkdir 目录锁，**非 flock**）
从取锁到应用结束；查询只读不取锁。跨 worktree 并发由合入时校验兜底（撞号 renumber、
索引一致性、diff 级）。详见并发语义表。

## e2e replay 重放与失败签名原语（#108）

**命令语义（Spec-e2e §4）**：`devenv e2e replay <ID>` 是**诊断与修复确认共用**的
重放命令——任何时点可用，起隔离栈真跑记录内 `replayCommand`：

- **exit 0 = 复现**（全部轮次脚本 exit 0）；
- **exit 4 = 未复现** + 语义反转提示「环境漂移或已修复？」（修复后重放语义自动反转；
  修复确认摘注解走 #111 `confirm-fix`，记录与脚本永不删除）；
- **exit 4 = 多轮失败签名不一致或缺失**（各轮都复现但不是「同一断言处因同一原因失败」）；
- **exit 3 = 基础设施错误**（脚本 exit 2 或签名 `errorClass=infrastructure`）——
  环境故障**不是**「未复现」，先按证据修运行环境；
- **exit 10 = 缺陷不存在 / 记录 schema 不符 / 复现脚本缺失**（计划阶段即拒，零资源创建）。

**per-run 编排复用（不复活原型单项目 compose/profile）**：`e2e_derive_names` →
`lease_acquire stack-<wt>` → `require_services db redis rustfs` → `ensure_fresh_workspace`
→ `e2e_build_image` → 每轮 `e2e_admission_begin`（所有权 + 并发上限）→ `e2e_connect_infra`
→ `e2e_db_purge` + `e2e_migrate` → `e2e_stack_start` → 执行器内跑脚本 → 签名提取 →
产物导出 + `run.json` → `e2e_teardown` → 登记册终态 → 释放所有权锁。

**每轮独立键空间（强制）**：run id = `<base>-a<k>`（base 默认 `rep-<wt>-<epoch>-<rand>`，
可 `--run-id` 覆盖；追加后缀后仍须 ≤40 字符）。replay **会写数据**：同库重复 attempt
撞 `name` 唯一约束（409）会伪装成「未复现」，故每轮独立库/bucket/队列 + 幂等
`DROP FORCE` 重建 + `migrate deploy`，保证「每次从明确前置状态开始」（Spec-e2e §5）。

**轮次预算**：默认 1 轮（诊断/修复确认）；`--attempts N` 显式多轮。门禁下限由
`replay-plan` 按被测路径输出（`pure`=1 / `external-state`=3），**门禁实测与回填归
#109 report**，本命令只读事实源、不改记录。

### replayCommand 约定（脚本随记录入库，长期重建依据）

- **零第三方依赖**：只用 node 内建（`fetch`/`process`），`node apps/e2e/replay/<ID>.mjs`；
  执行器注入 `E2E_API_BASE_URL=http://api:3000`（per-run 服务绑定）。
- **退出码**：`0` = 复现（缺陷在场）；`1` = 未复现（语义反转）；`2` = 基础设施错误
  （连接失败/超时/服务不健康，路径根本没被行使）。
- **失败输出约定（签名可机械提取）**：无论复现与否，在 stdout 打**一行**

  ```
  NE-E2E-SIGNATURE {"schemaVersion":1,"assertionId":"<稳定断言标识>","errorClass":"assertion|infrastructure|locator|unknown","outcome":"reproduced|not-reproduced|unknown","semanticMarkers":[{"key":"<语义维度>","value":"<规范化取值>"}]}
  ```

  - `assertionId`：脚本作者选定的**稳定结构标识**（如 `post-enforcement-points.whitespace-name`），
    不含消息措辞、不含行号；
  - `semanticMarkers`：只放**关键语义维度**（`http.status.expected` / `http.status.actual` /
    `body.id` / `error.code` …），**不放完整响应体或错误消息文本**；
  - 复现时标记承载缺陷的语义取值（供门禁逐轮比对）；未复现时承载**实际观测值**
    （比对不符即语义反转）；基础设施档 `outcome` 可为 `unknown`；
  - 多条标记取**最后一条**（脚本终态）；无标记 → 签名为 `null`（**不编造**），
    单轮仍按退出码判定，多轮则无法机器判「同一原因」→ exit 4。

### 失败签名模型与比对原语（#109 门禁 / #112 CI 共用）

签名 = **错误类别 + 断言标识 + 关键语义标记**，**不绑定完整消息文本**
（`apps/e2e/src/signature/`，纯函数库、零基础设施；入库形态见
`apps/e2e/src/defect/schema.ts` 的 `graduation.failureSignature`）：

```json
{"errorClass":"assertion","assertionId":"tests/repro/def-0001.spec.ts#DEF-0001 NUL 名引发 500#a1","semanticMarkers":[{"key":"actual","value":"500"},{"key":"expected","value":"< 500"},{"key":"matcher","value":"toBeLessThan"}]}
```

- **错误类别**（Spec-e2e §7「只把有证据支持的分类当确定事实」）：
  `infrastructure`（连接失败/超时/服务不健康）→ 判定引擎直接红；
  `locator`（找不到元素/多命中）→ 红 + 标明「需人判断是 UI 改版还是缺陷」；
  `assertion`（expect 结构可解析）→ 普通断言失败；
  `unknown`（证据不足以分类，如测试自身 throw 的自由文本）→ **保守档，不得据此判绿**。
- **断言标识**：Playwright 来源 = `file#describe路径 > 测试标题#断言序号`（取最后一次
  失败 result，重试终态为准）；replay 来源 = 脚本自述的稳定标识。两来源各自命名空间，
  比对在**同来源内**进行（门禁比 replay 轮次，CI 比毕业 verify-run 证据与本次结果）。
- **语义标记**：`{key,value}` 结构，按 key→value **集合**比对（书写顺序无关，
  `canonicalizeSignature` 规范化）。Playwright 来源取 `matcher` 链与 `Expected:`/`Received:`
  结构化取值（**先剥 ANSI 颜色码**——JSON reporter 的 message 带码，真实证据实证），
  自定义消息措辞一律丢弃。
- **语义敏感性**：合法重构改错误消息措辞 → 三要素不变 → 仍判同一失败（不红）；
  断言弱化（预期状态码 500→400）→ `expected` 标记不符 → 红。
- **比对原语**：`compareSignatures(a,b)` → `{matched,reason,differences[]}`；
  `compareSignatureSet(baseline,candidates)` → `{allMatched,reason,results[]}`。
  任一侧签名缺失 → 不匹配（无证据不得当同一失败）；零轮次 → `allMatched=false`。
  判定矩阵（绿/红/待判断）归判定引擎（#112），本原语只回答「是否同一失败」。
- **引擎入口**（容器内 `node apps/e2e/dist/main.js`，载荷走 **stdin**，不是 #106 的树
  tar 通道）：`signature extract --source replay|playwright`、`signature compare`
  （stdin `{baseline,candidates}`）；结果恒为**单行紧凑 JSON** 数据行 + `END` 终值。
  宿主桥 `devenv/lib/e2e-replay.sh` 复用 #106 的 END/数据行解析与「先捕获 rc 再判协议」
  收口（无 END = 容器/构建问题 → 4，子进程码不外逸枚举）。

**产物**：每轮 `.artifacts/e2e/<run-id>/`（`replay.out` 脚本 stdout = 签名载荷、
`replay.err`、`replay.json` 本轮判定/退出码/签名、`run.json` 运行清单、`logs/` 服务日志）
+ 运行登记册 `.devenv-state/e2e-runs/<run-id>.json`（`track=replay`）。
`run.json.playwrightExitCode` 字段名沿用既有清单形状，对 `track=replay` 承载的是
**replayCommand 退出码**（权威逐轮记录在 `replay.json.scriptExitCode`）。

**输出协议**：长命令 JSONL（`step.started/completed target="e2e database"|"replay"`、
`replay.signatures`）+ 终值单行 JSON（`command/subcommand/status/exitCode/defectId/
replayCommand/kind/gateMinAttempts/attempts/reproduced/signatureMatched/compareReason/
hint/runs[]`）。脚本原始输出与人类诊断走 **stderr**，结果流纯 JSONL。
**接受的协议偏差（review 整改 R8 明记）**：终值单行 JSON **无条件**打印到 stdout——
非 `--json` 模式亦然（此时 stdout 只有这一行终值；`--json` 模式为 JSONL 事件流 + 同一终值），
重放结果是诊断与修复确认共用的机器可读事实，恒可管道消费，不以人类模式省略。

## e2e report 实测复现门禁与缺陷登记（#109）

**命令语义（Spec-e2e §5）**：`devenv e2e report` 把探索发现
登记为标准缺陷报告，**门禁由命令实测回填而非自查申报**：起隔离栈跑发现载荷内的
`replayCommand` N 次，逐轮采集失败签名并比对，过门禁才登记。
**次数是检查预算不是证明**——跑够 N 次不等于过门禁，每轮都须从明确前置状态开始、
真的复现、且在**同一断言处因同一原因**失败。

### 输入契约（发现载荷 finding payload）

`--finding <file.json>` 是唯一必填输入。两个来源同一契约（`source` 区分 provenance）：

```jsonc
{
  "schemaVersion": 1,
  "source": "property-finding" | "agent-session" | "manual",
  "title": "…", "summary": "…",            // 必填
  "charter": "point-input-safety",          // 可省：property-finding 从 finding.charter 派生
  "suspectedArea": "packages/contracts/src/enforcement-point.ts",
  "layer": "api" | "ui" | "package",
  "severity": "low" | "medium" | "high" | "critical",
  "engine": "fast-check" | "schemathesis" | "visual" | "model-journey" | "monkey" | "agent-session",
                                            // 可省：property-finding 默认 fast-check，其余默认 agent-session
  "discoveredAt": "ISO8601Z", "discoveredBy": "who",   // 可省：宿主填实测时刻 / --by（NE_AGENT→USER→unknown）
  "finding": { … },                         // 来源载荷；source=property-finding 时**必填**且强校验
  "reproducibility": {
    "kind": "pure" | "external-state",      // **按被测路径**分类，不是按引擎
    "precondition": "每轮开始前的明确前置状态声明",   // 必填（缺失 → exit 8）
    "replayScript": "<零第三方依赖脚本源码>",        // 必填：源码而非路径（门禁在登记前实测）
    "replayCommand": "node apps/e2e/replay/{ID}.mjs", // 可省；{ID} 由取号结果替换
    "concurrency": { "triggerOrder": ["…","…"], "timing": "…", "preservedBy": "…" }  // 可省
  },
  "evidence": [{ "type": "json-report", "uri": ".artifacts/e2e/<run-id>/results.json" }],  // 可省，只存 URI
  "sanitized": true                         // 可省，默认 true
}
```

- **属性发现**（`source=property-finding`）：`finding` 即 #107 harness 写入 Playwright
  `results.json` 的 `property-finding` 附件载荷（`property/rule/charter/seed/counterexample/
  counterexamplePath/numRuns/numShrinks[/request]`）。`seed`/`counterexamplePath` 无损进
  `reproducibility.seed`/`path`，`counterexample`（收缩后最小反例）+ `request`（方法大写进
  契约枚举，二进制走 `bodyBase64`）进 `reproducibility.counterexample`——毕业机械转写的输入。
  `--from-results <results.json>` 由命令自己提取该附件（多发现须 `--property NAME` 选定，
  **不静默取第一个**），并把 `source` 定型为 `property-finding`。
- **agent 会话 / 手工发现**（`source=agent-session|manual`）：`finding` 为自由 JSON 证据
  载荷（session sheet 摘录等），不强制属性形状。机械引擎（`fast-check`/`schemathesis`）
  仍须携带反例，否则拒绝登记（判别联合的判别载荷）。
- 载荷 schema 不符 → **exit 2** 并给字段路径（输入契约违规，不是事实源损坏）。

### 门禁分类与每轮前置状态

| kind | 轮次下限 | 键空间要求 | 判据 |
|---|---|---|---|
| `pure`（纯函数/无外部状态） | **1** | 单轮（无从跨轮比对 → `signatureMatched=null`，**不是 true**） | 该轮复现 + 签名属证据承载档 |
| `external-state`（依赖外部状态/并发） | **≥3** | **每轮独立 run id → 独立库/bucket/队列**（run id / 库 / 桶 / 队列名各维度均须互异） | 每轮复现 + 逐轮签名与基线（首轮）比对全一致 |

每轮前置状态由 #70 机制**实测建立**：`DROP DATABASE … WITH (FORCE)` + `CREATE` →
`prisma migrate deploy` 至最新 → 空 bucket → 空队列键空间，**无种子数据**。
载荷的 `precondition` 是**声明**，`gate.rounds[].precondition` 是宿主实测建立的状态，
二者互为证据。轮次间**串行**（上一轮回收结束才起下一轮键空间）。

`--attempts N` 只可**上调**预算；低于路径下限 → exit 2（不得下调检查预算）。

### 失败签名与保守档

脚本须按 #108 约定在 stdout 打**一行** `NE-E2E-SIGNATURE <compact JSON>`
（`schemaVersion/assertionId/errorClass[/outcome]/semanticMarkers`，只放语义维度，
**不放完整消息文本**）。退出码约定：**0=复现 / 1=未复现 / 2=基础设施错误**。
逐轮经 `apps/e2e/src/signature/` 同一原语比对（本地与 CI 同一判定器）：

- `errorClass=assertion`：证据承载档（语义标记来自 matcher/expected/actual）。
- `errorClass=locator`：可承载证据，但 `gate.needsHumanJudgment=true` 留痕——
  **需人判断是 UI 改版还是缺陷**（Spec §7；判定矩阵的红/绿归 #112 CI 判定器）。
- `errorClass=infrastructure`：**门禁不过**（环境故障不是缺陷复现）→ exit 8。
- `errorClass=unknown`：**永不过门禁**（证据不足以分类，不得伪装成确定事实）→ exit 8。
- 无哨兵行 → `signature=null` → 门禁不过（无证据不得判同一失败）→ exit 8。

### 并发缺陷：保留触发顺序与时序（约定）

并发缺陷的 `replayCommand` **必须保留触发它的操作顺序与时序条件**，使第三个会话能
独立复验。约定：

1. 载荷声明 `reproducibility.concurrency`：`triggerOrder`（逐步操作顺序，脚本须按此序
   执行）、`timing`（并发窗口/延迟/soak 时长等**可复验**描述）、`preservedBy`（脚本如何
   保留，可选）。声明在场 ⇒ `kind` 必为 `external-state`（并发必然依赖外部状态），
   否则 exit 2。
2. 脚本内**不得**把有序触发改写为无序并发或省略等待：顺序与延迟是反例的一部分，
   不是实现细节。时序参数经 env 注入时须把实际取值打进签名语义标记（如
   `concurrency.soakMs`），使「时序条件变了」表现为签名不符而非静默通过。
3. 每轮仍在**独立键空间**重放同一触发序列——并发缺陷的门禁不是「同库反复触发」，
   而是「互不影响的数据环境里重复同一时序触发」。
4. 声明与脚本随记录入库（`reproducibility.concurrency` + `replay/<ID>.mjs`），
   长期可重建。

### 登记产物与落账事务

过门禁 → **同一事务**经 op 行协议宿主侧原子应用（全有或全无）：

- `apps/e2e/defects/<ID>.json`：`status=reported`，`reproducibility.gate` 回填
  `attempts/keySpaces/allFailed/signatureMatched/rounds[]/precondition/baselineSignature/
  compareReason/measuredAt/scriptSha256[/needsHumanJudgment]`；`evidence` 逐轮指向
  `.artifacts/e2e/<run-id>/replay.json` 与 `logs/api.log`（**只存 URI**，证据本体不入库）。
- `apps/e2e/replay/<ID>.mjs`：零第三方依赖复现脚本，**与实测所用字节同一份**
  （`gate.scriptSha256` 绑定；不符 → exit 8）。脚本随记录入库，是长期重建依据。
- `apps/e2e/.registry.json`：派生缓存同事务重建（不入库，漂移仅 WARN）。
- 运行登记册 `.devenv-state/e2e-runs/<run-id>.json`：登记成功后写回 `defectId` +
  `gateRole=report-gate-round`（记录 ↔ run 可互查；`track=report`）。
  **门禁不过零登记，亦不留缺陷关联。**
- `issue` 字段**留空**作 tracker 回链位（过门禁 → needs-triage 的写入归 #114）。
- 编号：`defect next-id` 同口径（本地 max+1，`--remote` 经 `devenv gh` 叠读远端 best-effort，
  失败只 WARN 回退本地）；登记阶段重核编号/脚本位占用，被占用 → exit 8 要求重跑。
- **不自动 commit**：记录与脚本需要同一 commit 入库（由实施者/PR 落）。
- **登记前置（review2 P8）**：任一轮**必需**证据导出失败（`e2e_export_artifacts` 非零）
  → 登记前置不成立 → **零登记**（缺陷记录/脚本零落盘）+ exit 4。旧口径只 WARN、登记照走、
  终值 `registered=true` + exit 0（登记了却拿不到证据 URI）。

### 引擎桥与三段式

决策引擎（`apps/e2e/src/cli.ts` 的 `report plan|register|finding-from-results`）在容器内
运行、**不落盘**。report 既需事实源树（取号/编号占用核对/缓存重建）又需发现载荷，故
`lib/e2e-report.sh` 把**树 tar 与载荷同一 stdin 通道**送进容器：载荷作为 tar 成员
`.report-payload.json`，容器内解包到 `/tmp/in` 后以该成员为 stdin exec 引擎
（`--root /tmp/in`）。#108 的无状态签名桥（只送载荷）不足以承载 report。

实测轮次的脚本注入：脚本此时**尚未入库**，宿主把计划输出的脚本字节（base64 数据线）
解码到临时暂存目录，经 stdin tar 注入执行器 overlay 的**入库路径**
`/workspace/apps/e2e/replay/<ID>.mjs`，再行使同一条 `replayCommand`——无 bind 架构下
「实测的就是登记后那条命令」。

**输出协议**：长命令 JSONL（`step.started/completed target="report gate"|"e2e database"|
"report gate round"|"report register"`，逐轮 `verdict=reproduced|not-reproduced|
infrastructure`，登记 `verdict=registered|gate-failed|refused`）+ `--json` 终值单行 JSON
（`command/subcommand:"report"/status/exitCode/defectId/kind/attempts/minAttempts/
registered/recordPath/replayPath/remoteNumbering/gate{…}/runs[]/reason/hint`）。
非 `--json` 模式 stdout 为空，人类摘要走 stderr。脚本原始输出与诊断走 **stderr**。

**退出码**：0 登记成功 | 2 用法/输入契约 | 3 环境未就绪 | 4 任务失败（容器/落盘）|
5 超时 | 6 锁/租约冲突 | **8 门禁未过或前置不符（零登记）** | 10 事实源损坏。

## e2e 回收窗口与钉住（#113，Spec-e2e §12）

**目标**：run 资源与产物按保留窗口机会式清理，探索取证现场默认钉住豁免；删除宁漏勿误
（开发库/桶永不进候选集）；钉住有上限与超期强制复核，不变成无限堆积。编排在
`devenv/lib/e2e-recycle.sh`；设计决策见 `docs/adr/2026-11-29-00-48-e2e回收窗口与钉住.md`。

**保留窗口与机会式清理**：

- 窗口默认 **7 天**（`E2E_RETENTION_WINDOW_DAYS` 覆盖；实测单 run 占用校准，见 ADR）。
  清理在 **explore 启动时**顺手执行（`e2e_recycle_cleanup`）；**同一函数供 #112 `cmd_ci`
  钩入**（ci 启动同口径调用 `e2e_recycle_cleanup` + `e2e_pins_due_list`；本票不建 ci 命令）。
  `devenv e2e recycle` 是显式手动入口（同一函数）。
- 候选 = 登记册中**到期**（`updatedAt` 距今 ≥ 窗口）且**未钉住**的 run；清理其库/bucket/
  队列键空间（`e2e_teardown`）+ 产物目录，登记册标 `recycled`（保留审计，不删记录）。
  SIGKILL 残留的 `running` 记录（无活动容器 + 超窗）先标 `aborted` 再回收。`recycled`
  记录的残留资源由孤儿扫描幂等重试。
- **ci/replay/report run 不钉住**：run 结束即时回收数据环境（replayCommand 可重建），
  产物按同一窗口老化清理。

**删除双条件（宁漏勿误）**：资源被删当且仅当 ① 带 e2e 专属前缀（`e2e_` 库 / `e2e-` bucket /
`e2e-…-evidence-processing` 队列）**且与 run id 派生名一致**（db/bucket/queue/**project/
network**——network 须等于 `${PROJECT}-e2e-<rid>-net`，防篡改记录指向开发资源或开发栈
网络，见 review2 P9），② 有 run 登记册记录。缺一不删只 WARN。孤儿扫描枚举引擎内 e2e 前缀资源（库/bucket/队列）
+ 产物目录，**无登记册记录 → WARN 不删**。最坏情况：开发库 `natural_enforcement_dev` /
开发 bucket `ne-dev-evidence` 无 e2e 前缀，**永不进候选集**（离线 R2/R3 实证）。

**explore 默认钉住**：

- explore run 结束**停 per-run 计算容器**（compose down + 拆 per-run 网络；连接池预算 +
  基础设施重启鲁棒），但**保留数据环境（库/bucket/队列键空间）+ 产物**，豁免窗口。
  pin 块增量入登记册与 run.json（`pinned/reason/since/expires/by/history/unpinnedAt/
  unpinReason/registeredDefects/abandoned`；向后兼容 #70/#109 读者）。异常退出的 explore
  run 同样默认钉住（取证现场可能含部分证据）。
- **解钉**（`e2e unpin`）：① 发现全部过门禁登记——缺陷记录 evidence URI / gate.keySpaces /
  gate.rounds 关联本 run 且 gate 实测达标（`allFailed` + attempts ≥ 1，状态 reported/
  graduated/fixed/retired）；**「全部登记」必须可证明**：发现数（run.json
  `stats.unexpected`）≤ 已登记缺陷数，否则 exit 8（旧口径只要有一条登记就放行，发现数
  多于登记数只 WARN）；run.json 缺失/损坏 → **不可判定** → 保持钉住（不得以「无发现」
  解钉）。② `--abandon --reason R` 显式放弃（记原因，总是可用——证据不可判定时的唯一
  出口）。绿跑（run.json 完好且无失败发现）可直接解钉。
  解钉后数据+产物**转入保留窗口**（非立即删除；`updatedAt` 重置起算）。
- **续钉**（`e2e pin --reason R`）：超期复核出口之一；保留原始 `since`（总时长可见），
  `expires` 顺延，原因入 history。已回收 run 拒绝（exit 8）。
- 复用已钉住 run id 被 admission 拒绝（exit 6）：防 `DROP FORCE` 重建库摧毁取证现场。

**钉住防失控**：

- 每 worktree 上限 `E2E_MAX_PINNED_RUNS`（默认 **8**，ADR 论证）：达上限拒绝新 explore
  （exit 6）+ 待复核清单（JSONL `e2e_pins.pending_review` + stderr 表）。
- 超期 `E2E_PIN_EXPIRY_DAYS`（默认 **14 天**）：explore 启动输出机器可解析 JSONL 到期清单
  （`e2e_pins.due`，含 runId/reason/since/expires/durationSeconds/overdue/overdueDays），
  **强制显式复核**——超期未复核拒绝新 explore（exit 6）；**到期不自动删除**。ci 启动
  同输出到期清单但 **advisory 不阻塞**（复现质量门不被探索复核 backlog 阻塞）。
- 钉住清单查询 `e2e pins`（原因 + 时长 + 到期标记；`--json` 含 cap/pinnedCount/dueCount）；
  `e2e runs` 人读行含 pin 列、JSON 含 pin 块。

**并发**：回收持 stack-<wt> 共享租约（调用方持有或自取）→ e2e-recycle-<wt> 排他 →
每候选 e2e-owner-<wt>-<rid>（带 `recycle-held` 标记，**不计入并发上限**）。pin/unpin 持
e2e-recycle-<wt>（与回收者串行化），不触引擎不取栈租约。锁序无环（见并发语义表）。

**沙箱时间**：`DEVENV_E2E_NOW=<epoch 秒>` 覆盖「现在」（离线测试注入老化时间；日常不设）。

**输出协议**：回收/钉住门为长命令 JSONL 事件（`e2e_recycle.candidate/recycled/skipped/
orphan`、`e2e_pins.due/pending_review/list`、`e2e_pin.renewed/unpinned`）；`e2e pins` 终值
单行 JSON（`subcommand:"pins"`）；`e2e pin/unpin/recycle` 走 `final`。人读表/进度走 stderr。
die 硬错误路径（exit 6 上限/超期、exit 8 状态不符）不发终值事件，但**清单 JSONL 事件在
die 前已发出**（机器可消费）。

## e2e graduate 毕业转写与真跑校验落账（#110 三段式；#111 两段式确认令牌）

**命令语义（Spec-e2e §6）**：`devenv e2e graduate <ID>` 把
`reported` 缺陷转写为复现轨道用例——复现轨道用例的**唯一合法写入路径**。**两段式**（#111）：
第一段（无 `--confirm`）预检→转写→verify 真跑→产**证据摘要 + 确认令牌**，**不落账**（记录保持
reported、无用例落盘）；人类指挥者核对证据摘要后执行第二段 `--confirm <令牌>`，在 per-worktree
生命周期写锁**单一临界区**内重验令牌并落账（校验与写入之间无间隙）。**毕业不改任何 CI 文件**：
目录约定（`tests/repro/`）+ 独立 Playwright 配置使双轨自动生效，毕业只**验证用例被复现配置收集**。
草稿区骨架（非机械引擎）无真跑/无令牌，直接落骨架（状态保持 reported），补完断言后重跑转正走两段式。

### 转写模板（机械直通 vs 草稿区）

| 引擎 | 反例形态 | 路径 |
|---|---|---|
| `fast-check`（P0 属性） | `counterexample.request`（收缩后最小反例）+ `seed`/`path` 溯源 | 机械直通：属性 seed → 反例重放（API 黑盒用例） |
| `schemathesis`（P1 契约） | `counterexample.request` 或 `reproducibility.curl`（重现器） | 机械直通：契约 curl → API 用例（curl 最小解析） |
| `visual`/`model-journey`/`monkey`/`agent-session` | 无机械反例 | **草稿区** `tests/repro/_drafts/def-NNNN.draft.spec.ts` |
| 机械引擎但只有 `input`（纯函数反例，无 request） | 黑盒 API 不可机械转写 | 草稿区（补完断言后转正） |

- **断言机械派生**：门禁基线签名（`gate.baselineSignature`）的 `http.status.expected`
  标记 → `expect(resp.status(), property).toBe(N)`（规则要求的取值，#109 实测回填）；
  无该标记回落契约安全断言 `.toBeLessThan(500)`。断言消息 = `property`（措辞不进签名）。
- **两形态**：final（带 `test.fail()` 预期失败行）与 verify（去掉该行）。毕业用 **verify
  形态**真跑；落账写 **final 形态**（fixImmediate 生来绿，final 无 fail 行）。
- **执行回执**：用例把真实请求事实（`requestSent`/`method`/`path`/观测 `status`）经
  `testInfo.attach('execution-receipt', …)` 写入 results JSON——真跑判定据此核对断言
  **真实行使了被测路径**（兜底 #109 ADR 盲区：签名比对 alone 不能证明断言真跑过路径）。
- **草稿纪律**：骨架含自毁式占位断言（`expect(true,…).toBe(false)`，误收集必失败）+
  注释态锚行 `// test.fail()`；文件头链 reported 缺陷。补完断言（替换占位、保留锚行、
  附执行回执）后重跑 `graduate` 转正（占位未替换/缺锚行 → exit 8）。**CI 不收集草稿**
  （repro 配置 `testIgnore /_drafts\//`）。

### 真跑校验（两方向核对证据真实执行）

verify 形态在**独立 verify 配置**（`playwright.verify.config.ts`，testDir `.verify-run/`
**在 repro/explore 树外**）真跑一次（per-run 隔离栈，#70 机制；前置健康检查 + 空库
migrate deploy）。判定经 `graduate judge`（纯引擎 `judgeVerifyRun`，消费 #108 同一提取原语）：

- **expect=fail（未修）**：必须 `errorClass=assertion`（**非** infrastructure/locator/unknown）、
  断言标识匹配预期、执行回执证请求真发出且观测 `status` 与签名 `actual` 标记一致、期望值
  与派生期望一致（防断言弱化）。任一不符 → **exit 9 零落盘**（verdict：did-not-fail /
  wrong-error-class / not-executed / execution-mismatch / assertion-mismatch）。
- **expect=pass（fixImmediate）**：必须真通过（unexpected=0）且**执行回执在场**（断言真实
  执行而非空转）。不符 → exit 9（still-failing / not-executed）。
- **前置健康检查失败** → 环境错误（3/5），**不是**判定不符（v1 归因盲区接受，Spec-e2e 风险节）。
- **收集核对**：final 用例注入执行器复现轨道位 → `playwright.repro.config.ts --list` 验证
  被收集（未收集 → exit 4，零落盘）。

### 失败签名落账（CI 比对同一份）

verify-run 产出的失败签名经 **rebased 到复现轨道身份**（`tests/repro/def-NNNN.spec.ts#标题#a1`，
verify-run 的 `.verify-run/…` file 分量替换为 repro 路径）后写入 `graduation.failureSignature`。
CI（#112）对复现轨道真跑提取的签名与入库这份**比对同一份**（同一判定器、同一来源命名空间）。
fixImmediate（通过）无失败签名（`graduation.mode=fixImmediate`，`status=fixed` + `fix`）。

### 两段式确认令牌（#111）

**第一段（产令牌，不落账）**：过判定 + 收集核对后，采集**六元组**并产确认令牌
`grd1.<base64url(JSON 六元组)>`，持久化第一段提案 `.devenv-state/e2e-graduate/<ID>.json`
（gitignored 派生状态：令牌/证据摘要/六元组/记录绑定哈希）。终值 `stage="stage1" landed="false"
token=… evidenceHash=… runId=…`；stderr 打印证据摘要路径与令牌。**记录保持 reported，无用例落盘**。

**草稿骨架的第一段写入——接受的解释偏差（Spec-e2e §6，review 整改 R8 明记）**：非机械
引擎（agent 会话/monkey）的毕业第一段会直接落 `_drafts/` 草稿骨架（mode=draft，无真跑、
无令牌、状态保持 reported），严格说这是「第一段即写入」对两段式的形式偏离。作为**接受的
解释**予以记录：草稿骨架是**惰性工件**——CI 不收集（repro 配置 `testIgnore /_drafts/`）、
不提供回归保障、不改变缺陷状态机（reported）、占位断言自毁（误收集必失败）——因此不产生
「已毕业」的任何证据语义，不在两段式令牌纪律的保护对象内；真正的毕业落账只在转正
（promote）路径走完整两段式。该解释与 ADR《确认令牌两段式毕业与并发落账》决策 1 一致。

**六元组采集（起栈时实查，非 tag）**：
- **应用镜像 digest**：`docker inspect` 实际运行的 api/worker/web 容器 `.Image`（三者须一致，
  且 == workspace 绑定镜像 `WS_IMAGE_EFFECTIVE`——服务绑定核对）；逐容器明细入 `runtime.appContainers`。
- **执行器镜像 digest**：`docker image inspect` 按不可变 ID 实查 `.Id`（compose 注入的执行器镜像）。
- **迁移版本校验和**：e2e 库 `_prisma_migrations` 已应用行实查（`finished_at IS NOT NULL`，
  按 name 排序）→ 逐条 `{name,checksum}` 入 `runtime.migrations`，聚合 sha256 入 `runtime.migrationChecksum`。
- **源码树哈希**：构建镜像所用快照哈希（`ENSURE_SNAPSHOT_HASH`）入 `runtime.sourceTreeHash`
  ——**树哈希→digest 对应关系**（镜像 label `devenv.snapshot.hash` + 状态文件绑定 + 登记册同记录）。
- **证据内容哈希**：`verify-results.json` 字节 sha256 入 `evidenceHash`。
- 以上写入 run 登记册 `.devenv-state/e2e-runs/<run-id>.json` 与 `run.json` 的 `runtime`/`evidenceHash`
  扩展字段（**additive**，既有读者 #70/#108/#109/#110 只读 `images`/`resources` 等，向后兼容）。

**第二段（`--confirm <令牌>`，写锁单一临界区落账）**：`ensure_fresh_workspace`（锁外镜像刷新）→
取 `e2e-lifecycle-<wt>` 排他写锁 → **锁内**采集现场事实（`snapshot_capture` 当前树哈希、证据文件
sha256、令牌 verify-run 登记册条目、本缺陷更新 verify-run 扫描）→ 装载荷（提案投影 + 现场事实）→
引擎 `graduate confirm` **逐元重验**（树哈希/证据哈希/无更新运行/登记册一致 + 记录绑定 + 呈现令牌==
签发令牌）→ **重转写 final + 重判定证据派生签名**（落账内容派生自已验证的记录与证据，不信任提案字节）
→ op 原子应用 → 登记册回写 `graduatedDefectId`/`confirmedAt`。**校验与写入之间无间隙**。

**确认记录**写入 `graduation.confirmation{at,by,evidenceSnapshot,token}`（token 为六元组对象）；
`graduation.verifiedRun.runId` = 令牌 verifyRunId。**互查**：记录→登记册 via runId；登记册→记录 via
`defectId`（第一段）/`graduatedDefectId`（第二段）。**幂等重毕业**：正式位被占且字节 == 重转写 final
（同一缺陷先前毕业产物，如夹具 retrofit 重置后重跑）→ 允许覆盖；否则 8。

**令牌失效**：代码变更（树哈希）/证据变更/缺失/更新 verify-run/登记册不一致 → 旧令牌 `--confirm`
**exit 8 零落账**，要求重跑第一段。**并发确认**：两进程携同一令牌同时 `--confirm`，写锁串行化 →
恰好一个落账，另一个重验时记录已 graduated/树哈希已变 → exit 8（或锁等待超时 exit 6）。

**措辞口径（Spec-e2e §6）**：记录被测镜像及其构建来源用于**审计与追溯**，**不声称可证明测的就是
这份代码**（构建缓存/未锁定依赖/未被哈希覆盖的 Dockerfile 输入都可能使同源码产出不同构建；可复现
构建是后续增强）。「确认者须为人类」是**制度约定**（PR review + 审计追责保障），CLI 不鉴别本地操作者
身份；agent 侧 GitHub 操作以 App 身份出现，合入者可在 PR 记录中区分。跨 worktree 并发由合入时校验
兜底（撞号 renumber/索引一致性/diff 级，#116）。

### 落账事务与状态机

第二段重验过 → **同一事务**经 op 行协议宿主侧原子应用（全有或全无）：
- `apps/e2e/tests/repro/def-NNNN.spec.ts`（final 形态；转正另 `D` 草稿）；
- `apps/e2e/defects/<ID>.json`（`status=graduated` + `graduation{mode,verifiedRun,failureSignature,confirmation}`；
  fixImmediate → `status=fixed` + `fix`）；
- `apps/e2e/.registry.json`（派生缓存同事务重建）；
- 运行登记册 `.devenv-state/e2e-runs/<run-id>.json`：第一段写回 `defectId`/`graduateRole=verify-run`/
  `graduateStage=stage1`；第二段写回 `graduatedDefectId`/`confirmedAt`/`graduateStage=stage2-confirmed`。

状态机：`reported → graduated`（expected-fail）；fixImmediate 生来绿 `→ fixed`。
**重复毕业**（graduated/fixed）/退役后毕业 → 8；未知 ID/非法记录 → 10；草稿不可转正 → 8；
记录绑定哈希不符/令牌六元组任一不符 → 8。**任一步失败工作区全量还原**（op 原子应用）。
**不自动 commit**：用例与缺陷记录同一 commit 由人合入（修复 PR 顺带毕业走 `--fixed`）。

### 引擎桥与三段式

决策引擎（`apps/e2e/src/graduate/command.ts` 的 `transcribe|judge|commit|confirm`）容器内运行、不落盘。
`lib/e2e-graduate.sh` 编排：① transcribe（#106 树 tar 桥，数据线 + V 载荷）→ ② 宿主 per-run
真跑 + 导出 `verify-results.json` + judge（#108 stdin 载荷桥）+ 收集核对 + 六元组采集 → 第一段产
令牌/提案（不落账）；第二段 confirm（树 tar + 载荷 `.graduate-payload.json` 同一 stdin 通道，镜像
#109 report 桥；**写锁单一临界区**内采集现场事实 + 引擎重验 + 重转写/重判定 + op 原子应用）。
令牌纯引擎 `apps/e2e/src/graduate/token.ts`（构造/解析/逐元重验，零基础设施单测）。

**输出协议**：长命令 JSONL（`step.started/completed target="e2e database"|"graduate verify-run"|
"graduate collection"|"graduate confirm"|"graduate"`，verdict=reproduced/passed/did-not-fail/
still-failing/wrong-error-class/not-executed/token-issued/graduated/refused…）+ `--json` 终值单行 JSON
（`command:"e2e"/status/exitCode/defectId/mode/stage/landed/runId/token/evidenceHash/specPath/recordPath/reason/hint`）。
非 `--json` 模式 stdout 为空，人类摘要走 stderr。

**退出码**：0 成功 | 2 用法 | 3 环境未就绪 | 4 任务失败（容器/落盘/收集）| 5 超时 |
6 锁/租约冲突 | **8 状态转移/前置不符/令牌重验不符（零落盘）** | **9 真跑判定不符（零落盘）** | 10 缺陷不存在/schema。

## devenv ci 复现轨道质量门与失败签名判定（#112）

**命令语义（Spec-e2e §7/§13）**：`devenv ci` 是与 GHA CI **同构**的本地入口——起隔离栈 →
**只跑复现轨道**（`playwright.repro.config.ts`；探索轨道不进 CI）→ 失败签名逐条判定 → 拆栈。
GHA 接线归 #72（同一入口、同一判定器）；本命令不改任何 workflow 文件。

**判定权收归判定引擎**（`apps/e2e/src/judger/matrix.ts`，纯函数、零基础设施）：读复现轨道
结果 JSON **逐条**比对入库 `graduation.failureSignature`——那份签名来自毕业第一段 verify-run、
经人确认的失败证据（**人核对的证据与 CI 比对的签名是同一份**）。**不依赖裸 expected-fail
语义**：Playwright 把「预期失败且失败」计为 passed，环境故障/断言弱化都会伪装成「已知缺陷
仍在监控」；判定引擎按证据类别与签名三要素裁决，Playwright 退出码只作诊断（`run.json`）。

### 判定矩阵（引擎输出 `branch`，宿主只翻译退出码）

| 情形 | branch | 判定 |
|---|---|---|
| 预期失败注解在场、在预期断言处因预期原因失败（错误类别/断言标识/语义标记全同） | `expected-fail-match` | **绿**（输出仍可见该失败用例与签名匹配） |
| 无注解用例通过（常绿回归） | `evergreen-pass` | 绿 |
| 基础设施错误（连接失败/超时/服务不健康） | `infrastructure` | **红**（注解不得洗白环境故障） |
| 测试定位失败（元素找不到/多命中） | `locator` | **红 + 「需要人判断是 UI 改版还是缺陷」**（`needsHumanJudgment=true`） |
| 其他签名不符（断言弱化/断言标识漂移/类别不符） | `signature-mismatch` | 红（`differences[]` 给出逐维差异） |
| 预期失败却通过 | `unexpected-pass` | **红 + 触发 confirm-fix**（`confirmFix=true`） |
| 证据不足档 `errorClass=unknown` | `unknown-class` | 红（**永不判绿**，#108 保守档） |
| 入库签名缺失（graduated 记录无 `failureSignature`） | `missing-signature` | 红（无证据不得判绿） |
| 常绿用例失败 | `regression-fail` | 红 |
| flaky / skipped / 无执行结果 | `flaky`/`skipped`/`no-result` | 红（非确定终态不给绿；注解纪律权威校验归 #116） |
| graduated/fixed 记录无对应用例结果 | `missingCases[]` | 红（回归保障缺失；索引一致性权威校验归 #116） |

**签名语义敏感性**：合法重构只改错误消息**措辞** → 三要素不变 → 仍判绿；断言弱化（预期
状态码 400→500）→ `expected` 语义标记不符 → 红。比对复用 #108 同一原语
（`compareSignatures`，按 key→value 集合比对，书写顺序无关）。

### 编排与产物

`lib/e2e-ci.sh`：`lease_acquire stack-<wt>` → `require_services db redis rustfs` →
**#113 回收钩子**（`e2e_recycle_cleanup` 在场则调用，缺席登记 `ci.recycle status=absent` 事件
不阻塞；`e2e_pins_due_list` 到期清单 advisory，ci 不被探索钉住复核 backlog 阻塞）→
`ensure_fresh_workspace` → `e2e_build_image` → `e2e_derive_names <rid> ci` → `e2e_admission_begin`
→ `e2e_connect_infra` → `e2e_db_purge` + `e2e_migrate` → `e2e_stack_start` → repro 配置真跑 →
产物导出 → **判定**（树 tar + 载荷 `.lifecycle-payload.json` 同一 stdin 通道，引擎 `ci judge`）
→ `run.json` → `e2e_teardown` → 登记册终态 → 释放所有权锁。

产物：`.artifacts/e2e/<run-id>/`（`results.json` 全量结果、**`ci-verdict.json` 逐条判定**、
`html-report/`、`test-results/` trace/video、`logs/` 服务日志、`run.json`）+ 运行登记册
`.devenv-state/e2e-runs/<run-id>.json`（`track=ci`）。

**输出协议**：长命令 JSONL（`step.started/completed target="e2e database"|"repro suite"|
"ci signature judgment"`、逐条 `ci.case`、`ci.verdict`（嵌套判定对象，#72/#116 消费）、
`ci.recycle`、`ci.missing_cases`/`ci.orphan_cases`）+ `--json` 终值单行 JSON
（`command:"ci"/status/exitCode/runId/track/green/reason/redCases/needsHumanJudgment/
confirmFix/artifacts/summary`）。**判绿时逐条人读行仍输出到 stderr**（可见失败用例与其
签名匹配，判绿不是静默通过）；Playwright 原始输出走 stderr，结果流纯 JSONL。

**退出码**：0 判绿（含预期失败且签名匹配）| 2 用法 | 3 环境未就绪 | **4 判红=任务失败** |
5 超时 | 6 锁/租约冲突。**与 explore 的 exit 4 语义区分**：explore 失败=探索发现产出
（先判读再动手，不修测试栈）；ci 判红=质量门未过（先读 `ci-verdict.json`/`results.json`
判读是环境故障、断言弱化、缺陷漂移还是缺陷已修待确认）。

### 判定引擎入口（本地与 CI 同一判定器）

容器内 `node apps/e2e/dist/main.js --root /tmp/in ci judge`，stdin 载荷 `{results, runId?}`
（结果 JSON）+ 事实源树（入库签名）；输出 `VERDICT\t<单行紧凑 JSON>` 数据线 + `END` 终值。
**判红是数据不是引擎错误**：`VERDICT.green=false` 时 `END` 仍 `ok 0`，宿主据此翻译 exit 4；
载荷非法 → 2，事实源损坏 → 10。判定结果形状（`schemaVersion:1`）：

```json
{"schemaVersion":1,"green":true,"cases":[{"file":"tests/repro/def-0001.spec.ts","title":"DEF-0001 …","defectId":"DEF-0001","expectedFail":true,"testStatus":"expected","branch":"expected-fail-match","green":true,"errorClass":"assertion","signatureMatched":true,"needsHumanJudgment":false,"confirmFix":false,"reason":"…","assertionId":"tests/repro/def-0001.spec.ts#DEF-0001 …#a1","signature":{"errorClass":"assertion","assertionId":"…#a1","semanticMarkers":[{"key":"actual","value":"201"},{"key":"expected","value":"400"},{"key":"matcher","value":"toBe"}]},"expectedSignature":{"…":"入库那份"},"differences":[]}],"missingCases":[],"orphanCases":[],"summary":{"cases":1,"green":1,"red":0,"expectedFailMatched":1,"evergreenPass":0,"unexpectedPass":0,"infrastructure":0,"locator":0,"signatureMismatch":0,"unknown":0,"needsHumanJudgment":0,"confirmFix":0},"errors":[]}
```

## e2e confirm-fix 修复确认闭环（#112）

**命令语义（Spec-e2e §7）**：`devenv e2e confirm-fix <ID>` 真跑验证修复 → 摘除预期失败注解
→ 缺陷转 `fixed`，用例进入**常绿回归**（此后 `devenv ci` 必须真绿，失败即红，不再有豁免）。

三段式（`lib/e2e-confirm-fix.sh`，镜像 #110 graduate）：
1. **plan**（只读事实源，零落盘）：仅 `graduated` 可确认；用例在场且 `test.fail()` 恰一行 →
   **精确行匹配**摘除该行（首个 trimStart 后以 `test.fail()` 起始的行整行删除，非正则改写）
   产 verify 形态 + V 载荷（`expect=pass`）+ 数据线（`SPEC_REL/ASSERTION_ID/REQUEST_METHOD/
   REQUEST_PATH/RECORD_SHA/TITLE/FAIL_LINE/VERIFY_B64`）。
2. **真跑**：per-run 隔离栈（`track=confirm-fix`）内注入 `.verify-run/` 用独立 verify 配置跑一次
   → 导出 `verify-results.json` → **复用 #110 同一判定器**（`graduate judge` → `judgeVerifyRun`
   `expect=pass`）：必须真通过（`unexpected=0`）且**执行回执在场**（断言真实行使被测路径，
   空转通过不算）。判定不符 → **exit 9 零落盘**。
3. **commit**（`e2e-lifecycle-<wt>` 写锁单一临界区）：重预检状态/记录绑定哈希/用例路径/
   注解行数/**真跑字节与摘注解后字节一致**/判定证据 `ok`+`executed` → 同一事务原子应用
   `W` 用例（摘注解）+ `W` 记录（`status=fixed` + `fix{at,by}`，保留 `graduation` 与失败签名
   历史）+ `W` 派生缓存；运行登记册写回 `defectId` + `confirmFixRole=verify-run`。

**修复本体不在本命令内**：应用代码修复 + 单测由修复 PR 承载（#117 项 8）；本命令只验证修复
并摘注解。**不自动 commit**：用例与缺陷记录同一 commit 由人合入。

**退出码**：0 确认成功 | 2 用法 | 3 环境未就绪 | 4 任务失败（容器/落盘/导出）| 5 超时 |
6 锁/租约冲突 | 8 状态/前置不符（零落盘）| **9 真跑判定不符（零落盘）** | 10 缺陷不存在/用例缺失。

**输出协议**：长命令 JSONL（`step.started/completed target="e2e database"|"confirm-fix
verify-run"|"confirm-fix commit"|"confirm-fix"`，verdict=passed/still-failing/not-executed）
+ `--json` 终值（`command:"e2e"/status/exitCode/defectId/defectStatus/runId/specPath/
recordPath/reason/hint`）；人类摘要走 stderr。

## e2e 防降级校验聚合与退役/重排出口（#116，Spec-e2e §8/§9/§4）

**verify 聚合（本地与 CI 同一校验器）**：`devenv verify [--diff-base <ref>]` 三段：

1. **质量门**（lint + typecheck + test:unit）：任一失败 → exit 4（既有行为不变）。
2. **生命周期校验**（`e2e_verify_lifecycle`，写锁内跑引擎 `verify`）：
   - 索引一致性：graduated/fixed ⇔ 唯一用例文件双向匹配；reported 仅允许草稿；
     retired 无残留；反向：无记录背书的用例/草稿 → 红；文件头 defect 链接双向匹配。
   - 注解纪律：skip/fixme/only 全禁（复现轨道降级后门）；test.fail() 当且仅当
     graduated 恰一行；expected-fail 毕业记录必含 failureSignature；graduated/fixed
     必含 confirmation（两段式是唯一毕业路径，#111；required-ness 由 #106 deferred 至本票）。
   - 编号唯一 + 连续无洞（按 defects/ **文件名集合**查重；另按 **record.id** 查重——
     不同文件名持有同一 id 是撞号，文件名查重看不见它，见 review2 P2）。
   - 门禁证据（attempts ≥ 被测路径下限且 allFailed）；状态条件字段；replay 脚本存在；
     机械引擎 counterexample。
   - 违规 → **exit 7** + 类别输出（终值 `categories` + stderr 逐条 `[rule] detail`）；
     VIOLATION 数据线供机器消费。注册表漂移**不**在此码（WARN only，始终重建）。
3. **可选 diff 级**（`--diff-base <ref>`；本地默认不跑，CI 必须带基线参数，#72 接线）：
   - 路径白名单：`apps/e2e/defects` + `apps/e2e/tests/repro`。
   - `git diff --name-status merge-base(HEAD,base) HEAD`：D 按删处理；**R* 解析新路径**
     ——新路径在 HEAD 存在、落在白名单**规范形态**且**自洽**（记录 id == 新文件名编号；
     用例文件头 id == 新文件名编号）→ 判为改名放行（机械重排合法，见 review2 P3）；
     否则回落按旧路径删除判定。
   - **删缺陷记录无条件红**——「删账+重排编号」洗白路径唯有此闸能抓（生命周期校验
     被洗白后仍绿，diff 级是第二道闸）。
   - 删用例/移出须伴随退役（对应记录 status 必须 retired **且 record.id 与文件名编号
     一致**，否则红——同名巧合不等于这条用例的退役，见 review2 P16）。
   - 基线不可解析 → **exit 2**（显式错误，绝不静默跳过）。

**退役（`devenv e2e retire <ID> --reason <r>`）**：缺陷生命周期的合法出口（Spec-e2e §9）。
reason 必填（误报/spec 债务/功能下线共用此出口）；**不设审批门**——PR review 即控制点。
同事务删用例（正式 + 草稿）+ 记录 `status=retired` **永久留档**（graduation/fix 保留为
历史）+ 派生缓存重建。退役后毕业被拒（exit 8，graduate precheck retired 终态）。
写锁临界区（`e2e-lifecycle-<wt>`）内原子应用；记录绑定哈希重核（采集后被改即拒；
记录文件缺失时载荷**省略** `recordSha` 键——空串会撞 schema `min(1)` 把「缺陷不存在」
误报成「载荷形态不符」，见 review2 P11）。

**编号机械重排（`devenv e2e renumber`）**：撞号/断号收敛为 DEF-0001..n（唯一连续）。
按 defects/ 文件名编号升序遍历，只向下改名（目标位必空）；连带 spec/draft/replay
改名改引用（`split(oldId).join(newId)` + 文件头正则替换）+ 记录 id 字段同步 + 缓存重建；
改写**同时覆盖小写形态**（`def-NNNN`）——`graduation.specPath` 与失败签名 assertionId 的
file 分量因此同步更新（否则判定器按旧 specPath 归属 → 签名永不匹配，见 review2 P4）。
W 新名在前、D 旧名在后（路径不变时只 W 不 D）；多 agent 并发取号由**后合入方**执行。
非法记录不可机械重排 → exit 10。

**并发**：retire/renumber/verify 生命周期段持 `e2e-lifecycle-<wt>` 排他写锁（取锁到
op 应用结束同一临界区）；verify 整体另持 `stack-<wt>` 共享租约（质量门运行期）。
锁序：stack 租约 → lifecycle 写锁（无反向持有者，故无环）。diff 级是纯 git 只读，不取锁。
跨 worktree 并发由合入时校验兜底（撞号 renumber、索引一致性、diff 级）。

**退出码**：0 成功 | 2 用法/基线不可解析 | 3 环境未就绪 | 4 任务失败（质量门/容器/落盘）|
6 锁冲突 | **7 生命周期校验失败**（索引/注解/编号/门禁/状态/diff 级）| 8 状态转移/前置不符
（已退役/记录绑定不符）| 10 缺陷不存在/schema 不符。

**内容哈希 v1 不做**（绊倒合法重构，Spec-e2e §8 口径）；残余风险靠 PR review 与探索再发现兜底。

### review2 整改（PR #121 两轴评审 P1–P16；语义变更以本小节为准）

**P1 op 协议严格化**：落账流契约 = `END` **恰一行** + `END` 是最后一条有效行 +
status=ok。缺 END（截断流，即便引擎 rc=0）/ END 之后仍有数据行 / 两行 END / END 字段
不全 → **exit 4 且零落盘**。校验下沉在 `e2e_ops_apply`（不依赖各调用方兜底）。

**P2 编号绑定（文件名 ↔ record.id）**：编号的唯一锚是**文件名**。loadTree 记
`idMismatches`（文件名编号 ≠ record.id）与 `duplicateIds`（不同文件名同一 record.id，
双方都留档），Map **先读先得**不覆盖；写者一律按 loadTree 给出的**实际文件路径**落盘。
绑定损坏 → 命令面 **exit 10**（零落盘）；校验器另报 `index:id-mismatch` +
`numbering:duplicate`。绑定哈希在目标文件缺失时判**不符**（不得退化为 sha256("") 恒真）。

**P3 diff 级与机械重排互斥**：R* 分支解析**新路径**——新路径在 HEAD 存在、落在白名单
**规范形态**（`defects/DEF-NNNN.json` / 顶层 `tests/repro/def-NNNN.spec.ts`）且**自洽**
（记录 id == 新文件名编号；用例文件头 id == 新文件名编号）→ 判为改名放行；否则回落按
删除判定（移出白名单 / 挪进嵌套目录 / 改名不同步改 id 仍红）。旧口径「R* 一律按删处理」
会让任何真实重排在 CI 必红，堵死 Spec §4「撞号由后合入方机械重排」。

**P4 renumber 改写小写路径 + `index:spec-path`**：见上节 renumber 段；校验器新增
`index:spec-path`（`graduation.specPath` 必须等于唯一用例路径）。

**P5 门禁「无更新运行」扫描 fail-closed**：登记册 JSON 解析失败 → **exit 8**
「无法判定更新运行状态」，**不回退 `[]`**（旧口径把「无法判定」当「没有更新运行」，
令牌重验据此放行）。

**P6 原子落账**：全量暂存 → 统一切换（预检全过才动工作树；落位用同目录临时文件 +
rename）；中途失败按记录回滚并**逐字节校验**；还原不完整时明确报「还原不完整，请人工
核对」并保留备份与操作日志（`.devenv-state/e2e-op/run.XXXXXX/ops.log`）——**禁止把失败
宣称成成功**。

**P7 解钉的「全部发现已登记」必须可证明**：发现数（run.json `stats.unexpected`）≤ 已过
门禁登记的关联缺陷数，方可解钉；run.json 缺失/损坏 → **不可判定** → 保持钉住（不得以
「无发现」解钉）；释放只剩 `--abandon --reason`（显式人工放弃，记原因入登记册）。

**P8 report 登记前置**：任一轮**必需**证据导出失败 → 登记前置不成立 → **零登记**
（缺陷记录/脚本零落盘）+ exit 4（旧口径只 WARN，登记照走、`registered=true`、exit 0）。

**P9 回收双条件含 network**：登记册 `network` 须等于 `${PROJECT}-e2e-<rid>-net`
（per-run 派生名），否则双条件不满足 → 不删 + WARN；`e2e_disconnect_infra` 另设网络名
守卫——非派生名只 WARN，绝不 disconnect/rm 开发栈网络（「开发资源永不进候选集」）。

**P10 退出码枚举**：`devenv help` 与本文件一致登记 7（生命周期校验失败）| 8（状态转移/
前置不符）。

**P11 retire 载荷**：`recordSha` 可选，记录文件缺失时**省略该键**（空串撞 `min(1)` →
exit 2；正确语义是 exit 10「缺陷不存在」）。

**P12 路径守卫禁 glob**：op 路径含 `*`/`?`/`[`/`]` 一律拒绝；分量切分 `set -f`（非 glob
展开）——通配符会让守卫在**另一条路径**上生效（符号链接分量检查失效）。

**P13 生命周期校验 fail-closed**：引擎 rc=0 但缺 END 终值行 → exit 4（协议截断、零落盘），
不得判全绿。

**P14 `down --volumes` 与钉住**：见命令表 `down` 行（先 WARN 再拒绝，须 `--force`/
`--ignore-pins`）。

**P15 参数缺值收口**：全部 `--flag` 缺值一律 `die 2`（exit 2 + `[devenv] ERROR:` 前缀）；
旧 `${2:?}` 口径掉出退出码枚举（报 exit 1）。

**P16 接受偏差（部分实现 + 登记）**：diff 级「用例删除须伴随退役」现已**核对退役记录
与被删用例的 id 对应**（记录文件 `defects/<id>.json` 且 `record.id == <id>`，编号锚=
文件名，见 P2）；**未**强校验「该退役由本 diff 引入」——按 Spec-e2e §9，退役**不设审批
门、PR review 即控制点**（记录与用例删除同一 commit 由人合入），跨 PR 的历史退役无法
由 diff 级区分。**接受偏差**，控制点 = PR review（ADR `2026-11-19-16-48-e2e双轨生命周期机制.md`
§9）；残余风险：绕过 PR review 的本地提交不受此闸约束（与「不设审批门」教义一致）。

## e2e charter 认领与 triage 衔接（#114）

**目标（Spec-e2e §15/§16）**：探索以**探索任务书（charter）**为认领单位，多 agent
并发探索互不重复；charter 写明五要素，缺一不得认领；explore 绑定 charter 运行，
会话产出结构化 session sheet **回答「被检验的规则是否被违反」**（业务规则正确性
优先于技术噪声）；过门禁缺陷以 needs-triage 进 issue tracker（缺陷 JSON issue 回链），
证据不全以 needs-info 标记（补证责任明确）。

### charter issue 正文约定（五要素；解析器唯一口径）

charter 以 GitHub issue 承载，标题建议 `Charter-<简体中文描述>`（charter 是探索组织
单位，非 Spec/Task 工单）。正文
**必须**含五个要素小节（`devenv/lib/e2e-charter.sh` 的 `e2e_charter_parse_body` 解析）：

```markdown
## 业务场景
<执法业务场景描述>
## 操作角色
<行使操作的角色；当前域面无认证/角色体系时如实写明>
## 被检验的规则
<本轮探索要检验的业务规则（高价值清单优先）>
## 高风险边界
<高风险边界/反例域>
## 预期结论
<规则被违反/在场的判定标准与后续动作>
```

- 标题级 1–6 均可（`#`…`######`）；要素名后可带冒号内联内容（`## 业务场景：……`）。
- 小节内容 = 该标题至下一个**同级或更高级**标题之间的正文（子标题算内容）。
- 要素名**精确匹配**——「## 被检验的规则补充」不算「被检验的规则」。
- 内容为空/纯空白（含全角空格）**视同缺失**；同名要素多次出现取首个。
- 缺任一要素 → 认领/绑定被拒（**exit 8**），拒绝原因**逐项点名**缺哪项。

### 认领机制（平台偏差，票面核实）

既有认领语义是「指派给自己」（`gh issue edit --add-assignee @me`）。**GitHub App
installation token 不能 assign issue**（平台限制，`--add-assignee` 被拒绝）。本票以
**评论留痕 + `charter:claimed` 标签**代替：

- `devenv charter claim <issue#>`：复核 OPEN + 五要素完整 + 未认领 → 发认领评论
  （操作者/时间/五要素校验结论/绑定运行命令）→ 加 `charter:claimed` 标签（不存在
  则创建）。评论是审计痕迹，标签是机器可读认领标记。
- 重复认领（标签在场）→ exit 8 零 gh 写入；已关闭/缺要素同拒。
- **认领竞态窗口（v1 接受）**：两进程同时 claim 都读到「未认领」→ 都写评论/标签
  （标签幂等，评论留两条痕迹）；最终一致（标签在场），审计以评论时间序为准。
- 会话结束（session sheet 产出、发现登记或显式放弃）后关闭 charter issue（tracker
  语义）；重开需新 charter 或移除标签（人工）。

### explore 绑定与 session sheet

`devenv explore --charter <issue#>`：

1. **绑定前置复核**（任何 run 资源创建之前）：OPEN + 五要素完整 + 已认领
   （`charter:claimed`）。任一不符 exit 8 **零资源**（认领后编辑正文也复核）。
2. charter 标识入 **run 登记册**（`.devenv-state/e2e-runs/<rid>.json` 的 `charter`
   字段：`{issue,title,url}`）与 **run.json**（`charter` + `sessionSheet` 指针）；
   执行器注入 `E2E_CHARTER=#<n>`——#107 harness 预留位机械回填 `finding.charter`
   （report 据此派生缺陷记录 charter 字段）。
3. 运行结束导出产物后，决策引擎 `charter session-sheet`（stdin 载荷：charter 标识 +
   run 坐标 + results.json）产出 **session-sheet.json / session-sheet.md**：
   - `question` = 「被检验的规则是否被违反」；`verdict` ∈ `violated`（有
     property-finding 附件）/ `not-violated`（规则属性全绿）/ `inconclusive`
     （无规则证据——规则属性未行使/仅技术异常/空结果，**不得宣称规则在场**）；
   - `ruleVerdicts[]` 逐规则（RULE-ID）归因：seed/反例/证据指针；`greenProperties[]`
     绿跑留档；`technicalAnomalies[]` 无规则附件的失败**单列**（经 #108 错误分类原语
     判档），不作规则判定依据；`skipped[]` 未行使清单；`nextActions[]` 指向
     report/triage 或 needs-info 补证路径。
   - 产物缺失/引擎拒绝 → 宿主落 `inconclusive` 兜底 sheet（不编造规则证据），
     探索判定（exit 0/4）不受影响。
4. 终值携带 `charter` / `sessionSheetVerdict` / `sessionSheet`（机器可消费）。

### triage 衔接（过门禁 → needs-triage；证据不全 → needs-info）

- `devenv e2e triage <DEF-NNNN>`：决策引擎 `triage plan` 复核 **reported + 门禁实测
  通过**（`gate.allFailed=true` 且轮次 ≥ 路径下限）+ 未回链 → 宿主经 `devenv gh` 以
  App 身份创建 `needs-triage` issue（正文含记录路径/复现命令/门禁摘要/证据 URI/
  charter 回链）→ `triage link` 在**生命周期写锁临界区**重核前置 → 缺陷 JSON `issue`
  字段回链 + 派生缓存同事务原子应用。门禁未过/状态不符/已回链 → exit 8 零写入。
  **崩溃窗口（v1 接受）**：issue 创建成功但回链失败 → 孤儿 issue，命令提示人工关闭
  后重试（不自动回收 issue）。**不自动 commit**：回链后的记录随下一 commit 入库。
- `devenv e2e triage --needs-info --finding <file.json> --missing "<缺证描述>"
  [--owner WHO]`：证据不全的发现（门禁未过/无公开探测路径等）→ `needs-info` issue
  （补证责任人 + 缺失证据 + 补证完成后 report→triage 正路），**零缺陷登记**。
  载荷需 title/summary/missing（missing 纯空白 → exit 2，补证责任必须明确）；
  owner 缺省回退 discoveredBy/报告人。不要求完整 report 契约（缺证正是其本质）。

### charter 选题（高价值清单取舍，当前域面）

Spec-e2e §15 高价值清单：越权可见 / 管辖与分派 / 流程绕过 / 记录完整性。当前域面
（点位 + 证据，**无认证/角色/管辖/流程体系**）下取**可检验子集**：

- **记录完整性（可检验，本票选题）**：点位名称查重失效（GAP-PT-NAME-02：首尾空白
  填充名绕过唯一约束，视觉同名重复记录）；名称非空白契约缺席（GAP-PT-NAME-01，
  DEF-0001 已登记）；证据终态吸收性缺口（markReady/markFailed 无 WHERE status 守卫，
  **无公开 API 再触发路径** → 证据不全，needs-info 补证）。
- **越权可见 / 管辖与分派 / 流程绕过（暂不可检验）**：无角色/权限模型、无管辖判定、
  无状态机/审批流程——编码这些规则会检验「不存在的规则」，违反「只把有证据支持的
  分类当确定事实」。待域面扩展（后续 spec）后按高价值清单优先补 charter。

取舍如实记录于 charter issue 正文（业务场景/被检验的规则/高风险边界小节）与本节。

**输出协议**：charter validate/claim 与 e2e triage 均为结构化命令（`--json` 终值单行
JSON）；explore --charter 长命令 JSONL 增 `charter.session_sheet` 事件。拒绝先发终值
`status:"failed"`（exitCode=8，reason 点名）再退出（与生命周期拒绝同口径）。

**退出码**：0 成功 | 2 用法/输入契约 | 3 环境未就绪 | 4 gh 读写失败/任务失败 |
6 锁/租约冲突 | **8 五要素缺失/认领态不符/门禁未过/已回链（零写入）** |
10 缺陷不存在/schema 不符 | 20–23 认证入口（透传）。
