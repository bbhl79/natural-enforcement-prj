// 界面显示名（#152）：契约里的英文标识只用于接口和测试，界面上显示中文。
// 权限点用契约目录里的中文显示名；密级、范畴用规格 §14 的中文名；三员角色用库里预置角色的显示名（规格 §11）。
import { PERMISSIONS, PRESET_ADMIN_ROLES, type Category, type Clearance } from '@ne/contracts'

const PERMISSION_LABELS: ReadonlyMap<string, string> = new Map(
  PERMISSIONS.map((item) => [item.id, item.displayName]),
)

/** 权限点的中文显示名。目录之外的标识（契约校验过不会出现）原样返回，不另造名字。 */
export function permissionLabel(id: string): string {
  return PERMISSION_LABELS.get(id) ?? id
}

const CLEARANCE_LABELS: Record<Clearance, string> = {
  routine: '常规',
  restricted: '受限',
  controlled: '受控',
}

/** 安全等级：常规、受限、受控。 */
export function clearanceLabel(clearance: Clearance): string {
  return CLEARANCE_LABELS[clearance]
}

const CATEGORY_LABELS: Record<Category, string> = {
  informant: '举报人',
  clue: '线索',
  parcel: '图斑',
}

/** 主体范畴：举报人、线索、图斑。 */
export function categoryLabel(category: Category): string {
  return CATEGORY_LABELS[category]
}

const PRESET_ROLE_LABELS = {
  sysadmin: '系统管理员',
  secadmin: '安全管理员',
  auditadmin: '审计管理员',
} satisfies Record<(typeof PRESET_ADMIN_ROLES)[number], string>

const PRESET_ROLE_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(PRESET_ROLE_LABELS))

/** 三员角色的中文名。没有三员角色的用户显示「无」。 */
export function presetRoleLabel(code: string | null): string {
  if (code === null) return '无'
  return PRESET_ROLE_NAMES.get(code) ?? code
}
