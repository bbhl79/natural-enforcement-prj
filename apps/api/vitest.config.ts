import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // src/**=单元（纯函数，无基础设施）；test/**=集成（连真实 PostGIS）
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    // 全量 `devenv test` 与 web 的 jsdom 池同时跑。默认按 CPU 开满 worker 时，
    // argon2 与数据库把 30 秒用例拖过时限；上限只减少并发，不放宽时限。
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
