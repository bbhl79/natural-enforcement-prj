import { createWebRoot, DEFAULT_ROOT_ID_PREFIX } from './lib/root.js'
import { BusinessApp } from './session/BusinessApp.js'
import { applyDesignVariables } from './theme/css.js'
import './index.css'

// 首帧之前注入 token，避免结构 CSS 在 effect 之前取不到色值。
applyDesignVariables()

createWebRoot(document.getElementById('root')!, {
  identifierPrefix: DEFAULT_ROOT_ID_PREFIX,
}).render(<BusinessApp />)
