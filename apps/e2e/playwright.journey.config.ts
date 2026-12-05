// 阶段 3 浏览器旅程（#180）。只收集 tests/journey，不进探索轨道，也不进复现轨道。
// 失败是任务失败，不是探索发现。
import { defineConfig } from '@playwright/test'

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? './.artifacts-run'

export default defineConfig({
  testDir: 'tests/journey',
  fullyParallel: false,
  forbidOnly: true,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  globalTimeout: 20 * 60_000,
  outputDir: `${ARTIFACTS}/test-results`,
  reporter: [
    ['list'],
    ['json', { outputFile: `${ARTIFACTS}/results.json` }],
    ['html', { open: 'never', outputFolder: `${ARTIFACTS}/html-report` }],
  ],
  use: {
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
