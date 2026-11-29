# 保守回收无主镜像：范围、钉住判据与验收

本文件覆盖 Spec-工程基座 §10「镜像回收」（[#75](https://github.com/bbhl79/natural-enforcement-prj/issues/75)，
验收清单项 15；机制决策细节见 [ADR 2026-11-29-01-30](../adr/2026-11-29-01-30-保守回收无主镜像.md)）。
命令面权威参数表归 [devenv/COMMANDS.md](../../devenv/COMMANDS.md)；本文件给使用口径与设计理由。

## 命令

```bash
./devenv/devenv reclaim-images             # dry-run：只列不删（默认）
./devenv/devenv reclaim-images --apply     # 执行回收
./devenv/devenv reclaim-images --min-age 0 # 关闭宽限期（慎用，见下）
```

退出码：0 成功 | 2 用法 | 3 环境/扫描失败（fail closed，不删） | 4 应用轮有删除失败
（失败项保留并逐条报告） | 6 机器级 reclaim 锁冲突。

## 什么会被回收

候选 = ① `natural-enforcement/*` 任意 tag（`wt-*` / `imm-*` / #59 前 `:local`）；
② 无 tag 但带 `devenv.*` 产物 label 的悬空镜像（tag 被覆盖后的历史构建）。
上游镜像（node/postgis/redis/rustfs/playwright）、`ne-lockgen:tmp`、构建中间层
**不在范围**——本命令不是 prune，范围外一律不碰。

候选中只有**确定无主**的才被回收。任一钉住判据成立即保留：

| 判据 | 机制 |
|---|---|
| 容器引用（**含已停止**） | 全部容器 `.Image`（创建时固化的不可变 ID）比对；删除前重扫一次快照比对（扫描失败 fail-closed 整轮不删），引擎 in-use 拒绝为最终原子兜底（**绝不用 -f**） |
| live worktree 状态文件绑定 | `.devenv-state/workspace-image.env` / `e2e-image.env`——**共享镜像反例**：A 消失后其 tag 的共享镜像仍被 B 需要 → 不回收 |
| 活动 run 绑定 | `e2e-runs/*.json` 中 status=running/aborted 的 run（终态 run 不钉住） |
| live / 待确认 suffix 的 `wt-*` tag | 归属可辨且不属确定无主 |
| 非项目形态 tag | 人工存档（`ne-archive:*`、非 `wt/imm/local` 形态）→ 待确认 |
| 仅 `imm-<ID>` 内容寻址别名、无 `wt-*` 归属标记 | 别名只表达内容等价、不表达归属 → 待确认（无从判定所有者） |
| 外项目产物（无 tag，`devenv.project` ≠ 本项目） | 不在范围（既不列出也不删除）——通用 `devenv.*` label 不带项目身份时的过宽范围收敛 |
| 登记/状态无法核实（登记损坏、状态文件不可读、gitDir 消失但 root 尚存） | fail closed：扫描整体失败 exit 3，或判待确认——绝不转成「没有引用」 |
| 宽限期 | 默认 **1440 分钟**——近期悬空镜像是其它 worktree 构建的层缓存，删了等于逼人全量重建 |

## worktree 登记（机器级）

engine 命令执行前自动登记本 worktree 到
`~/.local/state/natural-enforcement/worktree-registry/<suffix>.json`（XDG state，
持久；`DEVENV_WORKTREE_ID` 注入时跳过——离线测试身份不污染真实登记册）。
登记**永不自动注销**（评审裁决）：worktree 被 `git worktree remove` / branch-cleanup
删除后 gitDir 消失，条目自然判定 dead——这正是回收其镜像的依据；注销会使
suffix 落入「未登记=待确认」，镜像成为永久垃圾。

回收时逐条只读核对：

- gitDir 消失 = **dead**（git 层面确定死亡：`git worktree remove` / branch-cleanup
  必删 admin 目录）——其 `wt-*` tag 不再钉住。注意仅 `rm -rf <worktree-root>`
  时 gitDir（主克隆 `.git/worktrees/` 内）仍在，落入下一条；
- gitDir 在而 worktreeRoot 缺失 = **待确认**（移动窗口 / 损坏的删除，无法确定）——
  不自动清登记、不删除其镜像；
- tag suffix 无登记 = 待确认（登记前时代 / 登记丢失，宁多留）。

登记册**不是唯一事实源**：本克隆 `git worktree list` 中存活的 worktree 即使
从未登记也按 live 钉住（同克隆永远可核对）。

## 典型用法

```bash
# 1. 审查（机器级 reclaim 锁互斥并发回收进程；扫描约 1–2 分钟/千级候选）
./devenv/devenv reclaim-images 2>&1 | less  # 人读分类全清单（输出走 stderr，管道须并入）
./devenv/devenv --json reclaim-images       # 机读 JSONL（CI/脚本消费）

# 2. 执行
./devenv/devenv reclaim-images --apply

# 3. 磁盘压力极大时才考虑收紧宽限期（会动其它 worktree 在飞构建的层缓存——
#    宽限期正是它们的保护，默认不要关）
./devenv/devenv reclaim-images --apply --min-age 60
```

回收后某 worktree 的状态文件可能指向已删镜像：下次消费命令经
`ensure_fresh_workspace` 新鲜度核对未命中自动重建（秒级层缓存或受预算约束的
重建）——最坏代价是重建时间，不是正确性损坏。

## 与 down --volumes 的边界（验收项）

本命令**只操作镜像**：不动容器、卷、网络、e2e 登记册、`.devenv-state`。
#59 前 legacy 共享项目 `natural-enforcement` 的容器由人工确认后 `docker rm`
（doctor 的 legacy-project warn 指引）；容器移除后其 `:local` 镜像不再被钉住，
自然进入可回收——容器移除本身不是本命令的职责。

## 验收证据

- 离线反例（逻辑全维度）：`devenv/test/reclaim-offline.test.sh`（66 项，
  `devenv test:devenv` 组成部分）。
- 真实引擎受控验收：`devenv/test/image-reclaim-acceptance.sh`——两 worktree
  共享镜像反例（AC4）、dry-run/--apply 前后容器与卷清单逐字节不变（AC5）、
  上游镜像不进候选与 dry-run 零删除（AC1）、登记核对与待确认（AC2/AC3）、
  正向回收与幂等复核。证据 `.artifacts/75-image-reclaim/`（gitignored）。
