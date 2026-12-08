import { defineConfig } from 'vitest/config'

const TIMEOUTS = { testTimeout: 30_000, hookTimeout: 30_000 }

export default defineConfig({
  test: {
    // src/**=单元（纯函数，无基础设施）；test/**=集成（连真实 PostGIS）。
    // 集成每个文件先由 test/fixture-sandbox.ts 克隆一个自己的库、换一个 Redis 键前缀，
    // 文件结束整库删除、整段键删除，测试不写共享开发库。单元不碰这些。
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.spec.ts'],
          // 两个 project 的 maxWorkers 不同，vitest 要求各自给 groupOrder，否则一起跑时报错。
          sequence: { groupOrder: 1 },
          ...TIMEOUTS,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/**/*.spec.ts'],
          // 全量 `devenv test` 与 web 的 jsdom 池同时跑。默认按 CPU 开满 worker 时，
          // argon2 与数据库把 30 秒用例拖过时限；上限只减少并发，不放宽时限。
          maxWorkers: 2,
          sequence: { groupOrder: 2 },
          setupFiles: ['./test/fixture-sandbox.ts'],
          ...TIMEOUTS,
        },
      },
    ],
  },
})
