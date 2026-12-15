// 设计系统门禁：把“样式只能来自 token / 屏幕必须使用统一外壳”固化成测试。
// 视觉返工（#152）之后，新增屏幕或临时改样式若绕过设计系统，这里会先红。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { appTheme } from '../src/theme/antd.js'
import { contrastRatio } from '../src/theme/contrast.js'
import { color, tint } from '../src/theme/tokens.js'

// vitest 的 jsdom 环境里 import.meta.url 不是 file: 协议，按包目录定位源码。
const webRoot = [process.cwd(), join(process.cwd(), 'apps', 'web')].find((dir) =>
  existsSync(join(dir, 'src', 'session')),
) ?? process.cwd()
const srcRoot = join(webRoot, 'src')
const sessionRoot = join(srcRoot, 'session')
const componentsRoot = join(srcRoot, 'components')

function sourceFiles(dir: string, pattern: RegExp): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full, pattern))
    } else if (pattern.test(entry.name)) {
      files.push(full)
    }
  }
  return files
}

function read(file: string): string {
  return readFileSync(file, 'utf8')
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

function colorLiterals(source: string): string[] {
  return source.match(/#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/g) ?? []
}

const AUTH_SCREENS = [
  'LoginScreen.tsx',
  'ForcedPasswordScreen.tsx',
  'SecondFactorScreen.tsx',
  'BindScreen.tsx',
  'RecoveryCodesScreen.tsx',
] as const

// 自带 AppShell 的页面：管理首页、业务首页、两个账户页。
const APP_SHELL_SCREENS = [
  'AdminHome.tsx',
  'BusinessApp.tsx',
  'AccountPasswordScreen.tsx',
  'AccountRecoveryScreen.tsx',
] as const

// 由 AdminHome 的外壳承载、自身不再套壳的管理面板。
const EMBEDDED_ADMIN_SCREENS = [
  'AdminUserScreen.tsx',
  'RoleListScreen.tsx',
  'GrantBoard.tsx',
  'TaskforceScreen.tsx',
  'SessionBoard.tsx',
  'AuditScreen.tsx',
  'OrgTree.tsx',
] as const

function importsShell(file: string, shell: 'AuthLayout' | 'AppShell'): boolean {
  return read(join(sessionRoot, file)).includes(`from '../ui/${shell}.js'`)
}

function attribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return node.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name,
  )
}

/** 列表行里没有标签的非空单元格：窄屏表头隐藏后，这些列会失去说明或整列消失。 */
function unlabeledTableCells(file: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const offenders: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node)) {
      const className = attribute(node.openingElement, 'className')?.initializer?.getText() ?? ''
      if (/\bne-table__row\b/.test(className)) {
        for (const child of node.children) {
          if (!ts.isJsxElement(child) || child.openingElement.tagName.getText() !== 'div') continue
          const labeled = attribute(child.openingElement, 'data-label') !== undefined
          const empty = child.children.every(
            (item) =>
              (ts.isJsxText(item) && item.text.trim() === '') ||
              (ts.isJsxExpression(item) && item.expression === undefined),
          )
          if (!labeled && !empty) offenders.push(`${relative(srcRoot, file)}: ${child.getText().slice(0, 120)}`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return offenders
}

describe('设计系统门禁', () => {
  it('色值只存在于 theme/tokens.ts，业务代码不写十六进制或 rgb/hsl', () => {
    const offenders = sourceFiles(srcRoot, /\.(ts|tsx)$/)
      .filter((file) => !/\.(spec|test)\./.test(file))
      .filter((file) => !file.endsWith(join('theme', 'tokens.ts')))
      .flatMap((file) => {
        const found = colorLiterals(stripComments(read(file)))
        return found.map((value) => `${relative(srcRoot, file)}: ${value}`)
      })
    expect(offenders).toEqual([])
  })

  it('index.css 的结构样式只经 CSS 变量取色，仅允许 var() 内的首屏回退值', () => {
    const css = read(join(srcRoot, 'index.css'))
    const withoutFallbacks = css.replace(
      /var\(--ne-[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g,
      '',
    )
    expect(colorLiterals(withoutFallbacks)).toEqual([])
  })

  it('会话与业务组件不写行内视觉样式，只保留尺寸类内联值', () => {
    const files = [
      ...sourceFiles(sessionRoot, /\.tsx$/),
      ...sourceFiles(componentsRoot, /\.tsx$/),
    ].filter((file) => !/\.(spec|test)\./.test(file))
    const offenders: string[] = []
    for (const file of files) {
      const source = stripComments(read(file))
      for (const match of source.matchAll(/style=\{\{[\s\S]*?\}\}/g)) {
        if (
          /\b(?:backgroundColor|borderColor|fontSize|background|color|fill|stroke)\s*:/.test(
            match[0],
          )
        ) {
          offenders.push(`${relative(srcRoot, file)}: ${match[0]}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('认证屏幕使用 AuthLayout', () => {
    const missing = AUTH_SCREENS.filter((file) => !importsShell(file, 'AuthLayout'))
    expect(missing).toEqual([])
  })

  it('自带外壳的页面使用 AppShell', () => {
    const missing = APP_SHELL_SCREENS.filter((file) => !importsShell(file, 'AppShell'))
    expect(missing).toEqual([])
  })

  it('新增屏幕必须登记到设计外壳分类，避免绕过统一布局', () => {
    const screens = readdirSync(sessionRoot).filter(
      (name) => name.endsWith('Screen.tsx') || name === 'AdminHome.tsx' || name === 'OrgTree.tsx',
    )
    const classified: readonly string[] = [
      ...AUTH_SCREENS,
      ...APP_SHELL_SCREENS,
      ...EMBEDDED_ADMIN_SCREENS,
    ]
    expect(screens.filter((name) => !classified.includes(name))).toEqual([])
  })

  it('系统全称只在 ui/system-name.ts 定义，页面标题与之一致', () => {
    const definition = read(join(srcRoot, 'ui', 'system-name.ts'))
    const name = /export const SYSTEM_NAME = '([^']+)'/.exec(definition)?.[1] ?? ''
    expect(name).not.toBe('')
    const offenders = sourceFiles(srcRoot, /\.(ts|tsx)$/)
      .filter((file) => !file.endsWith(join('ui', 'system-name.ts')))
      .filter((file) => read(file).includes(name))
      .map((file) => relative(srcRoot, file))
    expect(offenders).toEqual([])
    expect(read(join(webRoot, 'index.html'))).toContain(`<title>${name}</title>`)
  })

  it('移动端不裁切：侧栏不得隐藏，列表行的非空单元格必须带 data-label', () => {
    const css = stripComments(read(join(srcRoot, 'index.css')))
    expect(/\.ne-shell__sider\s*\{[^}]*display:\s*none/.test(css)).toBe(false)
    const offenders = sourceFiles(sessionRoot, /\.tsx$/)
      .filter((file) => !/\.(spec|test)\./.test(file))
      .flatMap(unlabeledTableCells)
    expect(offenders).toEqual([])
  })

  it('AppShell 跳过链接平时视觉隐藏、聚焦可见', () => {
    const css = stripComments(read(join(srcRoot, 'index.css')))
    expect(css).toMatch(/\.ne-skip-link\s*\{[^}]*clip:\s*rect\(0 0 0 0\)/)
    expect(css).toMatch(/\.ne-skip-link:focus[^{]*\{[^}]*clip:\s*auto/)
  })

  it('工作台列表仅在表格容器内横向滚动，窄屏行卡片化并保留 data-label 源', () => {
    const css = stripComments(read(join(srcRoot, 'index.css')))
    expect(css).toMatch(/\.ne-table--workbench\s*\{[^}]*overflow-x:\s*auto/)
    expect(css).toMatch(
      /@media \(max-width: 760px\)[\s\S]*\.ne-table--workbench \.ne-table__row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
    )
    expect(css).toMatch(
      /\.ne-table--workbench \.ne-table__head,\s*\.ne-table--workbench \.ne-table__row\s*\{[^}]*min-width:\s*960px/,
    )
  })
})

// 实际相邻底色：纯色表面 + 半透明语义浅底按页面/表面合成后的底色。
const SOLID_BACKGROUNDS = [
  ['surface', color.surface],
  ['page', color.page],
  ['surfaceAlt', color.surfaceAlt],
  ['brandTint', color.brandTint],
  ['brandSoft', color.brandSoft],
] as const

const COMPOSED_BACKGROUNDS = [
  ['successSoft/surface', tint.successSoft, color.surface],
  ['successSoft/page', tint.successSoft, color.page],
  ['warningSoft/surface', tint.warningSoft, color.surface],
  ['warningSoft/page', tint.warningSoft, color.page],
  ['dangerSoft/surface', tint.dangerSoft, color.surface],
  ['dangerSoft/page', tint.dangerSoft, color.page],
  ['dangerTint/surface', tint.dangerTint, color.surface],
  ['dangerTint/page', tint.dangerTint, color.page],
] as const

const TEXT_TOKENS = [
  'text',
  'textSecondary',
  'textMuted',
  'brand',
  'brandStrong',
  'success',
  'warning',
  'danger',
] as const

const NON_TEXT_TOKENS = [
  'border',
  'borderStrong',
  'brand',
  'brandStrong',
  'success',
  'warning',
  'danger',
] as const

describe('共享设计 token 对比度', () => {
  it('普通文字（含 11–12px 小字）按实际底色和半透明合成底色达到 4.5:1', () => {
    const failures: string[] = []
    for (const tokenName of TEXT_TOKENS) {
      const foreground = color[tokenName]
      for (const [backgroundName, background] of SOLID_BACKGROUNDS) {
        const ratio = contrastRatio(foreground, background)
        if (ratio < 4.5) failures.push(`${tokenName} on ${backgroundName}: ${ratio.toFixed(2)}`)
      }
      for (const [backgroundName, background, base] of COMPOSED_BACKGROUNDS) {
        const ratio = contrastRatio(foreground, background, base)
        if (ratio < 4.5) failures.push(`${tokenName} on ${backgroundName}: ${ratio.toFixed(2)}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('品牌底上的文字与半透明弱化文字达到 4.5:1', () => {
    for (const background of [color.brand, color.brandStrong]) {
      expect(contrastRatio(color.onBrand, background)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(color.brandMuted, background)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('控件边界、焦点指示、有意义图标与状态色达到 3:1', () => {
    const failures: string[] = []
    for (const tokenName of NON_TEXT_TOKENS) {
      const foreground = color[tokenName]
      for (const [backgroundName, background] of SOLID_BACKGROUNDS) {
        const ratio = contrastRatio(foreground, background)
        if (ratio < 3) failures.push(`${tokenName} on ${backgroundName}: ${ratio.toFixed(2)}`)
      }
    }
    expect(failures).toEqual([])
    expect(contrastRatio(color.brand, color.surface)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(color.brand, color.page)).toBeGreaterThanOrEqual(3)
  })

  it('选中/当前态有 ≥3:1 的色条/边界指示，不只靠浅底色', () => {
    expect(contrastRatio(color.brand, color.brandSoft)).toBeGreaterThanOrEqual(3)
    const css = stripComments(read(join(srcRoot, 'index.css')))
    expect(css).toMatch(
      /\.ne-shell__nav-item--active\s*\{[^}]*box-shadow:\s*inset\s+3px\s+0\s+0\s+var\(--ne-color-brand\)/,
    )
    expect(css).not.toMatch(/\.ne-shell__nav-item--active\s*\{[^}]*box-shadow:\s*none/)
  })

  it('AntD 主题把修正后的 token 接到控件、禁用、占位与状态颜色', () => {
    const theme = appTheme.token ?? {}
    expect(theme.colorBorder).toBe(color.border)
    expect(theme.colorBorderSecondary).toBe(color.border)
    expect(theme.colorText).toBe(color.text)
    expect(theme.colorTextSecondary).toBe(color.textSecondary)
    expect(theme.colorTextTertiary).toBe(color.textMuted)
    expect(theme.colorTextQuaternary).toBe(color.textMuted)
    expect(theme.colorTextDisabled).toBe(color.textMuted)
    expect(theme.colorTextPlaceholder).toBe(color.textMuted)
    expect(theme.colorIcon).toBe(color.textSecondary)
    expect(theme.colorWarning).toBe(color.warning)
    expect(theme.colorSuccess).toBe(color.success)
    expect(theme.colorError).toBe(color.danger)
    expect(theme.colorPrimary).toBe(color.brand)
    expect(theme.colorLink).toBe(color.brand)
    expect(contrastRatio(theme.colorBorder as string, color.surface)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(theme.colorBorder as string, color.page)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(theme.colorBorderSecondary as string, color.surface)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(theme.colorTextDisabled as string, color.surfaceAlt)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(theme.colorTextPlaceholder as string, color.surface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(theme.colorIcon as string, color.surface)).toBeGreaterThanOrEqual(3)
  })
})