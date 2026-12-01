import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    // #78 macOS 验收实测：workspace 镜像在 arm64 宿主上走 qemu（NODE_IMAGE 为
    // amd64 锁），jsdom + 双表单渲染单例可达 ~5.0s，三 worktree 并发时 7–10s，
    // 默认 5s 门禁产生假失败。放宽到 15s：仍是有界门禁，真实挂起 15s 必失败；
    // 原生平台用例仍 <1s 完成，不受影响。
    testTimeout: 15000,
  },
})
