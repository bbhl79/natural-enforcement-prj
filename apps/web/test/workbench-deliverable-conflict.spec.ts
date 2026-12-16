// 成果多标签冲突纯文案/规则辅助（#215 / WB-DELIV-10、WB-ACTION-11）。
import { describe, expect, it } from 'vitest'
import { DELIVERABLE_VERSION_NOTE_MAX } from '@ne/contracts'
import {
  PERMISSION_PRIORITY_MESSAGE,
  buildConflictSaveNote,
  conflictSaveNoteSuffix,
  formatExternalVersionUpdateNotice,
} from '../src/workbench/deliverable-conflict.js'

describe('多标签版本冲突辅助', () => {
  it('其他标签更新提示使用固定文案', () => {
    expect(formatExternalVersionUpdateNotice(3, 1)).toBe(
      '该成果已在其他标签页更新至 v3（你当前基于 v1 编辑）',
    )
  })

  it('冲突另存版本说明自动附注「基于 vM 编辑，冲突另存」并保留用户说明', () => {
    expect(conflictSaveNoteSuffix(2)).toBe('基于 v2 编辑，冲突另存')
    expect(buildConflictSaveNote('', 2)).toBe('基于 v2 编辑，冲突另存')
    expect(buildConflictSaveNote('  现场补充  ', 2)).toBe(
      '现场补充；基于 v2 编辑，冲突另存',
    )
    const long = buildConflictSaveNote('说'.repeat(DELIVERABLE_VERSION_NOTE_MAX), 12)
    expect(long.length).toBeLessThanOrEqual(DELIVERABLE_VERSION_NOTE_MAX)
    expect(long.endsWith('基于 v12 编辑，冲突另存')).toBe(true)
    expect(long).not.toMatch(/^；/)
  })

  it('权限优先提示固定为「你已不是当前承办人或记录已只读」', () => {
    expect(PERMISSION_PRIORITY_MESSAGE).toBe('你已不是当前承办人或记录已只读')
  })
})
