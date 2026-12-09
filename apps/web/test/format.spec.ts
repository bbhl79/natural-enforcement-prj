import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  formatDistance,
  formatLocalTime,
  formatRemaining,
  shortSha,
} from '../src/lib/format.js'

describe('formatDistance', () => {
  it('空值渲染占位符', () => {
    expect(formatDistance(null)).toBe('—')
    expect(formatDistance(undefined)).toBe('—')
  })
  it('米级取整', () => {
    expect(formatDistance(0)).toBe('0 m')
    expect(formatDistance(123.4)).toBe('123 m')
    expect(formatDistance(999.9)).toBe('1000 m')
  })
  it('公里级保留两位', () => {
    expect(formatDistance(1984)).toBe('1.98 km')
    expect(formatDistance(3000)).toBe('3.00 km')
  })
})

describe('formatBytes（证据文件，10MiB 上限内）', () => {
  it('空值占位，B/KiB/MiB 三档', () => {
    expect(formatBytes(null)).toBe('—')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KiB')
    expect(formatBytes(10 * 1024 * 1024)).toBe('10.00 MiB')
  })
})

describe('shortSha', () => {
  it('空值占位；长 sha256 截断展示', () => {
    expect(shortSha(null)).toBe('—')
    expect(shortSha('abcdef0123456789')).toBe('abcdef012345…')
    expect(shortSha('abc')).toBe('abc')
  })
})

describe('formatRemaining（免问窗口剩余时间）', () => {
  it('按分:秒显示；不足一秒按一秒算，到期为 00:00', () => {
    expect(formatRemaining(5 * 60 * 1000)).toBe('05:00')
    expect(formatRemaining(4 * 60 * 1000 + 59_000)).toBe('04:59')
    expect(formatRemaining(61_500)).toBe('01:02')
    expect(formatRemaining(1)).toBe('00:01')
    expect(formatRemaining(0)).toBe('00:00')
    expect(formatRemaining(-1)).toBe('00:00')
  })
})

describe('formatLocalTime（审计时间）', () => {
  it('空值与非法值占位', () => {
    expect(formatLocalTime(null)).toBe('—')
    expect(formatLocalTime(undefined)).toBe('—')
    expect(formatLocalTime('不是时间')).toBe('—')
  })

  it('按本地时区显示成可读格式，不带 T 和 Z', () => {
    const iso = '2026-01-01T00:00:00.000Z'
    const at = new Date(iso)
    const pad = (value: number): string => String(value).padStart(2, '0')
    const local =
      `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
      `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
    expect(formatLocalTime(iso)).toBe(local)
    expect(formatLocalTime(iso)).not.toContain('T')
    expect(formatLocalTime(iso)).not.toContain('Z')
  })
})
