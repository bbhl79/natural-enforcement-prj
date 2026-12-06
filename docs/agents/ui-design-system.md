# 前端设计系统（#152）

界面的一致性不靠文档自律，靠代码与测试强制。改样式前先读这一页。

## 事实源

| 层 | 文件 | 作用 |
|---|---|---|
| token | `apps/web/src/theme/tokens.ts` | 色板、字体、间距、圆角、阴影、语义浅色、两种密度 |
| antd 主题 | `apps/web/src/theme/antd.ts` | 由 token 派生 `appTheme`（工作模式）与 `authTheme`（认证模式） |
| CSS 变量 | `apps/web/src/theme/css.ts` | 把 token 注入 `--ne-*`；`index.css` 只消费变量 |
| 结构样式 | `apps/web/src/index.css` | 布局与组件类；色值仅允许出现在 `var(--ne-*, 回退值)` 里 |
| 外壳 | `apps/web/src/ui/AuthLayout.tsx` / `ui/AppShell.tsx` | 认证屏的左右叙事；登录后的顶栏 + 可选侧栏 |
| 基础件 | `apps/web/src/ui/PageHeader.tsx`、`ContentCard.tsx`、`FormField.tsx`、`StatusTag.tsx`、`EmptyState.tsx` | 页面/卡片/表单/状态/空态 |
| 画廊 | `apps/web/src/ui/DesignGallery.tsx` | `/design` 对照页：开发构建免登录，预览/生产构建需先登录 |
| 门禁 | `apps/web/test/design-system.spec.ts` | 下面规则的可执行版本 |

## 规则

1. **色值与字号只从 token 来。** `session/`、`components/` 里禁止十六进制、
   `rgb()/hsl()` 和行内 `color/background/fontSize`；需要新值先加 token，再映射到
   `css.ts` 或 `antd.ts`。内联样式只保留尺寸类（宽度、缩进）。
2. **屏幕必须套外壳。** 认证流程（登录、改密、绑定、二次验证、恢复码）用
   `AuthLayout`；登录后的页面用 `AppShell`。管理端传 `menus` 得到分组侧栏，
   业务端不传 `menus`，保持单列任务工作台；不要把登录页的左右分栏搬进主界面。
3. **新屏幕要登记。** 在 `apps/web/test/design-system.spec.ts` 的
   `AUTH_SCREENS` / `APP_SHELL_SCREENS` / `EMBEDDED_ADMIN_SCREENS` 里归类，
   否则门禁变红。
4. **测试契约优先于视觉重构。** 保留既有 `data-testid`、可访问名与原生表单行为；
   不要为了好看把控件藏进测试打不开的抽屉/气泡，也不要把测试按 ISO 字符串填写的
   时间输入改成会改写值的类型。
5. **两种密度。** 认证页控件高 48px、留白更大；主界面 38px、信息更密。新增组件
   按所处外壳取密度，不另造第三套。

## 验证

- `./devenv/devenv test:unit`：包含设计门禁。
- `./devenv/devenv web`：打开输出端口；开发构建可直接访问 `/design`，预览/生产
  构建登录后再访问。对照 token 与两种外壳。
- 新增/调整屏幕后，至少人工看一眼 1440、1280 与 390 宽度下的断点表现。