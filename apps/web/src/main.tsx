import { createWebRoot, DEFAULT_ROOT_ID_PREFIX } from './lib/root.js'
import { BusinessApp } from './session/BusinessApp.js'
import './index.css'

createWebRoot(document.getElementById('root')!, {
  identifierPrefix: DEFAULT_ROOT_ID_PREFIX,
}).render(<BusinessApp />)
