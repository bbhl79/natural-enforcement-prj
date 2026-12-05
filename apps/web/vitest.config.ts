import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    // 全量 `devenv test` 与 api 同时跑。默认按 CPU 给每个文件一个 jsdom worker，
    // 启动池会超过 60 秒；上限只减少并发，不放宽时限。
    maxWorkers: 2,
  },
})
