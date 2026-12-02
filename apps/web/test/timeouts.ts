// 已实测的 qemu/jsdom 慢用例超时（#78 macOS 验收）。
//
// arm64 宿主上 workspace 镜像走 qemu（NODE_IMAGE 仍为 amd64 锁），下列渲染用例
// 单栈实测 ~5.0s、三 worktree 并发 7–10s，命中 vitest 默认 5000ms 产生假失败。
// 仅对这些用例放宽到 15s；其余用例保留默认门禁，原生平台不受影响。
export const SLOW_QEMU_TIMEOUT_MS = 15_000