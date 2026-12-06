# 项目智能体指令

## 唯一入口

构建、启停、测试、校验、GitHub 操作一律经 `./devenv/devenv`；命令与退出码见
`devenv/COMMANDS.md`（或 `devenv help`）。宿主不装工具链，node/pnpm/prisma 只在容器内跑。

- 开工前 `./devenv/devenv doctor`；退出码非 0 不开工。
- 收尾前 `./devenv/devenv verify`；涉及真实服务时补 `./devenv/devenv test`。
- GitHub：`./devenv/devenv gh <args...>`；推送 `./devenv/devenv git-push <remote> <refspec...>`。
  命令面不提供 fetch。

## 证据与结论

- 原始运行输出写进 `.artifacts/<票号>-<slug>/`（已 gitignore）。
- 验收结论、关键输出摘录与 commit SHA 回链到 GitHub Issue / PR 评论；Issue 是工作状态的事实源。
- 长期有效的设计决策写 `docs/adr/`，调研写 `docs/research/`。

## 写规则的方式

新增或变更工程规则时，先写成门禁、测试或类型，再删掉对应散文；根目录只留指针。
