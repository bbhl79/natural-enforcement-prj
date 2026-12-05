// 已实测的 qemu/jsdom 慢用例超时（#78 macOS 验收）。
//
// arm64 宿主上 workspace 镜像走 qemu（NODE_IMAGE 仍为 amd64 锁），下列渲染用例
// 单栈实测 ~5.0s、三 worktree 并发 7–10s，命中 vitest 默认 5000ms 产生假失败。
// 仅对这些用例放宽到 30s；其余用例保留默认门禁，原生平台不受影响。
// #165 在 arm64 qemu 上同页再挂登录屏、业务壳与点位面板，整包并行渲染实测超过 30s。
export const SLOW_QEMU_TIMEOUT_MS = 60_000