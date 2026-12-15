// 公开 API 端点契约注册表：API_CONTRACT_ENDPOINTS 的唯一装配点。
// OpenAPI 完整性检查（#66）把产出文档与本清单双向核对，遗漏或未登记端点都会报错。
//
// 生成器（devenv gen nest-module --http，#67）按整行锚点追加生成契约：
//   - `// @gen:endpoint-import` 之后插入 `export * from './<name>.js'` 与
//     生成端点清单 `import { <UPPER>_ENDPOINTS } from './<name>.js'`；
//   - `// @gen:endpoint-spread` 之后插入 `...<UPPER>_ENDPOINTS,`。
// 因此生成端点无需事后手工补注册表，OpenAPI 文档与运行时共享同一契约。
import type { ApiContractEndpoint } from './api-contract.js'
import { ADMIN_AFFILIATION_ENDPOINTS } from './admin-affiliations.js'
import { ADMIN_AUDIT_ENDPOINTS } from './admin-audit.js'
import { ADMIN_ROLE_ENDPOINTS } from './admin-roles.js'
import { ADMIN_SESSION_ENDPOINTS } from './admin-sessions.js'
import { ADMIN_STEP_UP_ENDPOINTS } from './admin-step-up.js'
import { ADMIN_TASKFORCE_ENDPOINTS } from './admin-taskforces.js'
import { ADMIN_USER_ENDPOINTS } from './admin-users.js'
import { AUTH_ENDPOINTS } from './auth.js'
import { ENFORCEMENT_POINT_ENDPOINTS } from './enforcement-point.js'
import { EVIDENCE_ENDPOINTS } from './evidence.js'
import { ORGANIZATION_ENDPOINTS } from './organization.js'
import { WORKBENCH_ENDPOINTS } from './workbench.js'
// @gen:endpoint-import

export const API_CONTRACT_ENDPOINTS: readonly ApiContractEndpoint[] = [
  ...AUTH_ENDPOINTS,
  ...ADMIN_AFFILIATION_ENDPOINTS,
  ...ADMIN_AUDIT_ENDPOINTS,
  ...ADMIN_ROLE_ENDPOINTS,
  ...ADMIN_STEP_UP_ENDPOINTS,
  ...ADMIN_SESSION_ENDPOINTS,
  ...ADMIN_TASKFORCE_ENDPOINTS,
  ...ORGANIZATION_ENDPOINTS,
  ...ADMIN_USER_ENDPOINTS,
  ...ENFORCEMENT_POINT_ENDPOINTS,
  ...EVIDENCE_ENDPOINTS,
  ...WORKBENCH_ENDPOINTS,
  // @gen:endpoint-spread
]
