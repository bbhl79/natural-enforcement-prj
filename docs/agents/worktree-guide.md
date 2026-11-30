# worktree 使用指引

本页回答两类问题：新 worktree 哪些配置可复制、必须重建或不得复制；人类与 agent
如何不依赖通用 worktree 管理命令完成手工新建、启动与收尾检查。命令细节只引用权威手册
[`devenv/COMMANDS.md`](../../devenv/COMMANDS.md)，不在本页维护第二份命令表。

## 配置分类

分类事实源是仓库根目录 [`.worktreeinclude`](../../.worktreeinclude)：

| 分类 | 处理方式 | 例子 |
|---|---|---|
| 可复制 | 随分支正常检出；不要手工复制运行状态 | 源码、锁文件、`devenv/`、非敏感身份声明 |
| 每 worktree 必须重新生成 | 不复制旧值，让 devenv 按当前 gitDir 初始化 | DB/对象存储凭据、镜像绑定、run 登记、端口 |
| 不得复制 | 同机只在原位置复用或根本不可搬移 | 私钥/授权、token、卷/容器/网络、锁/租约、证据 |

worktree 共享 git 对象库、refs、stash 与部分 git 配置，但项目运行资源、数据库/对象
存储凭据、锁与栈使用租约按 worktree 隔离；共享同一容器引擎与机器资源，不声称完全
不可见。镜像内容可按不可变产物共享，per-worktree tag 只表示归属。

## 手工新建与启动

以下步骤直接使用 git 与 devenv，不依赖通用 worktree 管理命令：

```bash
# 1. 从本地已有 origin/dev 建一工作单元一分支（本地 git 操作，不访问 GitHub）
#    当前命令面不提供 fetch；不要直接 git fetch，以免继承个人凭据。
git worktree add -b task/<票号>-<slug> ../<worktree-dir> origin/dev
cd ../<worktree-dir>

# 2. 先体检，再按需构建/起栈；不要复制旧 .devenv-state
./devenv/devenv doctor
./devenv/devenv build
./devenv/devenv up
./devenv/devenv status

# 3. 建立本 worktree 基线
./devenv/devenv verify
./devenv/devenv test
```

若本地 `origin/dev` 需要更新，由指挥者使用已批准的 App 认证同步流程；当前命令面
不提供 fetch，本指南不直接访问 GitHub。数据库与对象存储凭据由首次 compose 调用随机
生成并持久化在当前 worktree 的 `.devenv-state/`；镜像绑定由当前源码快照重新核对。需要前端时显式运行
`./devenv/devenv web`，实际端口以命令终值或 `devenv status` 为准。

GitHub App 的本机授权与私钥位于仓库外，同机 worktree 在原位置复用；不要把授权目录、
私钥或 token 复制进新 worktree。认证边界见
[`docs/agents/github-app-auth.md`](github-app-auth.md)。

## 收尾检查与移除

手工步骤只做只读核验和停栈；**删除 worktree/分支统一由窄用途
`./devenv/devenv branch-cleanup <branch> --apply` 完成**。该命令会 fail-closed 查询
PR 合入状态与 head SHA、检查额外提交/dirty/全部 per-worktree 锁与租约，并在删除前
复核 tip；不要用裸 `git worktree remove`、`git branch -d` 或 `--force` 绕过这些检查。

```bash
# 1. 用 App 入口只读核对 PR 已合入，并记录 head.sha 与当前 HEAD 比对
./devenv/devenv gh pr view <PR编号> --json state,mergedAt,headRefOid
git status --porcelain
git rev-parse HEAD
git worktree list

# 2. 结束本 worktree 的栈资源；若启动过 web，必须显式停 web（down 不含 web）
./devenv/devenv down
./devenv/devenv web --down

# 3. 切到主工作树后执行唯一受支持的删除路径；不能在目标分支当前检出的 worktree 内运行
cd <主工作树>
./devenv/devenv branch-cleanup <branch>
./devenv/devenv branch-cleanup <branch> --apply
```

`prototype/*` 分支留档豁免；归档标签与提交哈希是源码追溯依据，不承诺旧环境永远可
重建。机器级 worktree 登记条目不手工注销：gitDir 消失后由登记册自然判为 dead，供
镜像回收核对。

## 保证边界

- **生成器新鲜度 ≠ 应用镜像新鲜度**：生成器证明本次执行来源可核；应用镜像新鲜度由
  固定源码快照与不可变镜像绑定保证，二者互不替代。
- **快照/哈希 ≠ 完整构建证明**：它们证明来源一致性与传输完整性，减少运行旧代码，
  不证明代码正确或构建可复现。
- **幂等 ≠ 并发安全**：重复执行同结果不表示两个命令可同时改同一资源；锁与栈使用
  租约的准确范围见权威手册「并发语义」。
- **启动不被打断 ≠ 测试不被打断**：运行期共享租约保护 test/verify 等读者，交互
  `exec/shell` 不持租约，需要稳定环境时先结束调试再拆栈。
- **清理 ≠ 回收**：`down --volumes` 删除数据卷；e2e recycle 清理到期 run 数据环境与
  产物；`reclaim-images` 只回收确定无主的镜像。三者范围不同，不能互相替代。
- **issue tracker 是状态事实源**：本地 `.artifacts/` 与 `.devenv-state/` 是运行证据/状态，
  不替代 issue 的验收结论与长期决策；原始证据按票号归档，结论回链 issue/PR。
