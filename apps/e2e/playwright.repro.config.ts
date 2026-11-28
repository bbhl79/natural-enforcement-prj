// 复现轨道配置（#110；Spec-e2e §1 / ADR 双轨 §8）：tests/repro 专用，CI 逐 PR 只跑这条轨。
// **草稿区 _drafts/ 不收集**（testIgnore）——毕业补完前的过渡位，CI 不收集；目录约定 +
// 独立配置使双轨自动生效，**毕业不改任何 CI 文件**。explore 轨道由独立配置承载，互不收集。
//
// JSON 报告**不加 onlyFailures**：预期失败用例（test.fail() 且失败）被 Playwright 计为
// expected（成功语义），onlyFailures 会将其滤掉——而 #112 CI 判定恰恰需要这些用例的失败
// 签名（与毕业 verify-run 入库的 graduation.failureSignature 比对同一份）。全量结果是判定前提。
import { defineConfig } from '@playwright/test'

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? './.artifacts-run'
const CI = !!process.env.CI

export default defineConfig({
  testDir: 'tests/repro',
  testIgnore: /_drafts\//, // 草稿区：CI 不收集（毕业转正后才入正式位）
  fullyParallel: false,
  forbidOnly: CI,
  workers: CI ? 1 : undefined, // 官方建议 CI 从 1 起步（docs/research/playwright-e2e.md §2.1）
  retries: CI ? 1 : 0,
  globalTimeout: 10 * 60_000,
  outputDir: `${ARTIFACTS}/test-results`,
  reporter: [
    ['list'],
    ['json', { outputFile: `${ARTIFACTS}/results.json` }],
    ['html', { open: 'never', outputFolder: `${ARTIFACTS}/html-report` }],
  ],
  use: {
    baseURL: process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
})