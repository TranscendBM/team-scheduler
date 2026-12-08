import { expect, it } from 'vitest'
import { isSheetPending, isSheetRemoved, monthlyCounts } from '../../src/utils/tradeshowStats.js'

it('只從列表與統計排除已標記的 2027 Sheet 匯入資料，不等同 Sheet 已刪除', () => {
  const imported = { source: 'google-sheet', startDate: '2027-03-10', year: 2027, status: '提案通過' }
  const pending = { ...imported, sheetPending: true }
  const approved = { ...pending, sheetPending: false }
  const manual = { ...pending, source: 'manual' }
  const oldYear = { ...pending, year: 2026 }
  const visible = [pending, approved, manual, oldYear].filter(row => !isSheetPending(row))

  expect(isSheetRemoved(pending)).toBe(false)
  expect(visible).toEqual([approved, manual, oldYear])
  expect(monthlyCounts(visible.filter(p => p.year === 2027))[2]).toBe(2)
})
