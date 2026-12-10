# Issue tracker：GitHub

本仓库的 issue 与 spec 以 GitHub Issues 形式存放。所有操作经 `./devenv/devenv gh`（App 身份）；
不要直接用宿主 `gh` 或系统 git 凭据。

## 约定

- **创建 issue**：`./devenv/devenv gh issue create --title "..." --body "..."`。多行 body 用 heredoc。
- **读取 issue**：`./devenv/devenv gh issue view <编号> --json number,title,body,labels,comments`。
- **列出 issues**：`./devenv/devenv gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需加 `--label` 与 `--state`。
- **设为子 issue**：`./devenv/devenv gh issue create --parent <父编号> ...`，或事后 `./devenv/devenv gh issue edit <父编号> --add-sub-issue <子编号>`（`gh` 2.94+）。旧版 `gh`：`./devenv/devenv gh api --method POST repos/<owner>/<repo>/issues/<父编号>/sub_issues -F sub_issue_id=<子 issue 的数据库 id>`（数据库 id 见下「阻塞」）。不支持子 issue 时，在子 issue 正文顶部写 `Part of #<父编号>`。
- **阻塞**：用 GitHub 原生的 issue 依赖关系（UI 可见，是规范表示）。加边：`./devenv/devenv gh issue create --blocked-by <n>,<n> ...` 或 `./devenv/devenv gh issue edit <子编号> --add-blocked-by <阻塞编号>`（`gh` 2.94+）。旧版 `gh`：`./devenv/devenv gh api --method POST repos/<owner>/<repo>/issues/<子编号>/dependencies/blocked_by -F issue_id=<阻塞 issue 的数据库 id>`；数据库 id 取自 `./devenv/devenv gh api repos/<owner>/<repo>/issues/<n> --jq .id`，不是 `#编号`，也不是 `node_id`。依赖不可用时，在正文顶部写 `Blocked by: #<n>, #<n>`。所有阻塞项关闭后工单才算可开工。
- **统计未关闭的阻塞项**：`./devenv/devenv gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（只算未关闭的，0 表示可开工）。`./devenv/devenv gh issue view <n> --json blockedBy` 也会列出已关闭的，要过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论**：`./devenv/devenv gh issue comment <编号> --body "..."`
- **加 / 移除标签**：`./devenv/devenv gh issue edit <编号> --add-label "..."` / `--remove-label "..."`
- **关闭**：先用 `./devenv/devenv gh issue comment` 贴出结论，再 `./devenv/devenv gh issue close <编号>`。对已关闭的 issue，`gh issue close --comment` 会丢掉评论且仍退出 0。

仓库从 `git remote -v` 推断；在 clone 内运行时 `devenv gh` 自动识别。

只向用户自己的仓库提 issue，绝不提到 `mattpocock/skills`。在 fork 里 `gh` 可能默认指向上游，所以每个会话第一次 `gh issue create` 之前，先 `./devenv/devenv gh repo view --json nameWithOwner` 确认目标；不是用户的仓库就停下来问。

## 标题前缀约定

技能体系创建的 issue，标题一律使用 `<前缀>-<简体中文描述>` 格式，前缀标识 issue 类型：

| 前缀         | issue 类型                     | 对应标签              |
| ------------ | ------------------------------ | --------------------- |
| `Spec-`      | spec（`/to-spec` 产出）        | `ready-for-agent`     |
| `Map-`       | wayfinder 地图                 | `wayfinder:map`       |
| `Research-`  | 调研子票                       | `wayfinder:research`  |
| `Prototype-` | 原型子票                       | `wayfinder:prototype` |
| `Grilling-`  | 访谈子票                       | `wayfinder:grilling`  |
| `Task-`      | 实现工单（`/to-tickets` 拆出） | `wayfinder:task`      |

- 描述部分用简体中文，简明扼要。示例：`Spec-手工单位签收确认闭环`、`Map-e2e 探索体系落地`。
- 前缀与标签同时打，互为校验。
- 外部流入的原始 issue（如 bug 报告、外部请求）不加前缀；triage 收敛为可执行工单时，标题改为 `Task-` 前缀。

## PR 作为 triage 入口

**PR 作为请求入口：否。**（若本仓库把外部 PR 视为功能请求，改为 `yes`；`/triage` 读取此开关。）

设为 `yes` 时，PR 走与 issue 相同的标签与状态流程，使用 `gh pr` 对应命令：

- **读取 PR**：`./devenv/devenv gh pr view <编号>`，再 `./devenv/devenv gh pr view <编号> --comments`（非 TTY 下 `--comments` 只打印评论，不含正文）；diff 用 `./devenv/devenv gh pr diff <编号>`。
- **列出待 triage 的外部 PR**：`./devenv/devenv gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`
- **评论 / 标签 / 关闭**：`./devenv/devenv gh pr comment`、`./devenv/devenv gh pr edit --add-label` / `--remove-label`、`./devenv/devenv gh pr close`。

GitHub 的 issue 与 PR 共用一个编号空间，裸 `#42` 可能指两者之一：先 `./devenv/devenv gh pr view 42`，失败再 `./devenv/devenv gh issue view 42`。

## 当技能说「发布到 issue tracker」

创建一个 GitHub issue。

## 当技能说「取相关工单」

按上面「读取 issue」执行。

## Wayfinding 操作

供 `/wayfinder` 使用。地图是一个 issue，它的子 issue 是工单。

- **地图**：一个带 `wayfinder:map` 标签的 issue，正文承载 Notes / Decisions-so-far / Fog。`./devenv/devenv gh issue create --label wayfinder:map`。
- **子工单**：作为地图的 GitHub 子 issue 关联（见「设为子 issue」）。子 issue 不可用时，在地图正文的任务清单里列出，并在子工单正文顶部写 `Part of #<地图编号>`。标签 `wayfinder:<类型>`（`research` / `prototype` / `grilling` / `task`）。认领后把工单指派给驱动者。
- **阻塞**：见「约定」里的「阻塞」。
- **前沿查询**：列出地图下未关闭的子工单（`./devenv/devenv gh issue list --state open`，限定在地图的子 issue 或任务清单内），去掉有未关闭阻塞项的（见「统计未关闭的阻塞项」，或正文里的 `Blocked by` 行）和已有指派人的；按地图顺序取第一个。
- **认领**：`./devenv/devenv gh issue edit <n> --add-assignee @me`，是本会话的第一次写操作。
- **解决**：`./devenv/devenv gh issue comment <n> --body "<答案>"`，再 `./devenv/devenv gh issue close <n>`，然后在地图的 Decisions-so-far 末尾追加一条上下文指针（gist 加链接）。
