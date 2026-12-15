import { createWebRoot, DEFAULT_ROOT_ID_PREFIX } from './lib/root.js'
import { BusinessApp } from './session/BusinessApp.js'
import { setApiFetch } from './api.js'
import { createWorkbenchDemoFetch } from './workbench/demo-fetch.js'
import { WORKBENCH_DEMO_MARKER } from './workbench/demo-mode.js'
import { applyDesignVariables } from './theme/css.js'
import './index.css'

// 首帧之前注入 token，避免结构 CSS 在 effect 之前取不到色值。
applyDesignVariables()

// 工作台演示装配（#199/#201）：显式注入只接管 /api/workbench/*、内建会话确认与
// 401 回登录兜底的带守卫 demo fetch；其它请求（/auth/*、/api/admin/*、/health 等）
// 由它在边界原样透传给真实 fetch（不修改管理端共用 dynamicBaseQuery）。
// 业务端显式演示标记（顶栏身份切换器）由父级在 BusinessApp/BusinessShell 接入时
// 传入 WORKBENCH_DEMO_MARKER（见 workbench/demo-mode.ts）。
setApiFetch(createWorkbenchDemoFetch({ realFetch: (input, init) => globalThis.fetch(input, init) }))

createWebRoot(document.getElementById('root')!, {
  identifierPrefix: DEFAULT_ROOT_ID_PREFIX,
}).render(<BusinessApp demo={WORKBENCH_DEMO_MARKER} />)
