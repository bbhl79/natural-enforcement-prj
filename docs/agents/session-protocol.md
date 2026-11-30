# 会话首尾协议

本协议**仅文档化**，不新增命令、hook 或自动状态机。GitHub Issue / PR 是工作状态、
验收结论与长期决策的状态事实源；本地证据目录不是事实源。

## 会话开始

1. 用 `./devenv/devenv gh` 读取当前 issue、标签、阻塞关系与已有评论，确认本次边界。
2. 运行 `./devenv/devenv doctor`；退出码决定是否可开工。
3. 运行 `./devenv/devenv status` 读取容器、锁、租约、镜像与 web 实际端口。
4. 阅读 `AGENTS.md`、`devenv/COMMANDS.md`，涉及 worktree 时再读
   `docs/agents/worktree-guide.md` 与 `.worktreeinclude`。
5. 按改动面建立基线：至少 `./devenv/devenv verify`；涉及真实服务/集成时再运行
   `./devenv/devenv test`。不要用旧会话结论代替当前基线。

## 会话收尾

1. 运行 `./devenv/devenv verify`；需要真实服务时补跑 `./devenv/devenv test`。
2. 按任务要求提交；提交信息与 PR 结论对应同一工作单元。未获明确要求时不推送、
   不创建 PR、不关闭 issue。
3. 原始命令输出、日志与验收摘要写入 `.artifacts/<票号>-<slug>/`；e2e 产物按
   `.artifacts/e2e/<run-id>/` 组织。
4. 把验收结论、关键输出摘录与 commit SHA 回链到 GitHub Issue / PR 评论；长期有效的
   设计/路线决策写入 `docs/adr/` 或 `docs/research/`。
5. 如需清理 worktree，先按 `docs/agents/worktree-guide.md` 的双重判断与活跃环境检查
   执行；清理失败时保留现场并记录原因，不强拆。
