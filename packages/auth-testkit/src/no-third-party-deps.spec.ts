// 包内零第三方依赖（#156）。这条用例是门禁：往 package.json 里加一条运行时依赖，
// 或者在运行时源码里 import 一个裸包名，都必须变红。
//
// 扫描口径：src 下的 .ts/.tsx 全扫。运行时源码（不是测试文件）只允许 node: 内置模块
// 与相对路径；测试文件额外允许测试运行器本身（vitest 是 devDependency，不进产物）。
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url))
const SRC_DIR = fileURLToPath(new URL('.', import.meta.url))

/** 测试文件里唯一允许的裸包名：测试运行器。 */
const TEST_RUNNER = 'vitest'

function isTestFile(name: string): boolean {
  return /\.spec\.tsx?$/u.test(name) || /\.test\.tsx?$/u.test(name)
}

/** 不是 node: 内置模块，也不是相对路径，就是第三方包名。 */
function isBarePackage(source: string): boolean {
  if (source.startsWith('node:')) return false
  if (source.startsWith('./') || source.startsWith('../')) return false
  // Node 的子路径导入（#foo）指向本包自己的文件，不是第三方包。
  if (source.startsWith('#')) return false
  return true
}

/** 一行里可能出现的模块来源：静态 import、export from、动态 import、require。 */
const SOURCE_PATTERNS: readonly RegExp[] = [
  /^\s*import\s+.*?\bfrom\s*['"]([^'"]+)['"]/u,
  /^\s*import\s*['"]([^'"]+)['"]/u,
  /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/u,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/u,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/u,
]

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)))
    else if (/\.tsx?$/u.test(entry.name)) found.push(path)
  }
  return found
}

describe('包内零第三方依赖', () => {
  it('package.json 不带任何运行时依赖', async () => {
    const raw = await readFile(join(PACKAGE_DIR, 'package.json'), 'utf8')
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
      expect(
        Object.keys(pkg[field] ?? {}),
        `${field} 必须为空：运行时的第三方依赖会让每个用这个包的端都多背一份`,
      ).toEqual([])
    }
  })

  it('运行时源码只 import node 内置模块与相对路径', async () => {
    const files = await sourceFiles(SRC_DIR)
    // 扫描范围写错时（目录搬家、glob 失效）不能让这条用例空过。
    expect(files.length, '没有扫到任何源码文件，扫描范围可能写错了').toBeGreaterThan(0)
    const violations: string[] = []
    for (const file of files) {
      const rel = relative(PACKAGE_DIR, file)
      const allowed = isTestFile(file) ? new Set([TEST_RUNNER]) : new Set<string>()
      const lines = (await readFile(file, 'utf8')).split('\n')
      lines.forEach((line, index) => {
        for (const pattern of SOURCE_PATTERNS) {
          const source = pattern.exec(line)?.[1]
          if (!source) continue
          if (!isBarePackage(source)) continue
          if (allowed.has(source)) continue
          violations.push(
            `${rel}:${index + 1} 引入了第三方包 "${source}"（运行时只允许 node: 内置模块与相对路径）`,
          )
        }
      })
    }
    expect(violations, `包内出现了第三方依赖：\n${violations.join('\n')}`).toEqual([])
  })
})
