import { describe, expect, it } from 'vitest'
import {
  compareTradeshowYears, summarizeTradeshowYear,
  tradeshowComparisonYears, tradeshowYearTarget,
} from '../../src/utils/tradeshowStats.js'

const show = (year, office, month, extra = {}) => ({
  type: 'tradeshow', year, office, startDate: `${year}-${month}-10`, source: 'google-sheet', ...extra,
})

describe('秀展跨年度比較', () => {
  it('三年各自計算場次、月份、預算及目標，並保留只有其中一年有場次的分公司', () => {
    const projects = [
      show(2027, 'JP', '03', { rentUSD: 50, decorUSD: 30, prUSD: 20 }),
      show(2027, 'TW', '07'),
      show(2026, 'JP', '03', { rentUSD: 40 }),
      show(2026, 'GM', '03', { prUSD: 60 }),
      show(2026, '', '12'),
      show(2025, 'KR', '07'),
    ]
    const { years, summaries: [current, reference, oldest], months, offices } = compareTradeshowYears(projects, { 2026: 4, 2027: { JP: 1, TW: 1 } }, 2027)
    expect(years).toEqual([2027, 2026, 2025])
    expect(current).toMatchObject({ count: 2, target: 2, rate: 100, budget: 100, missingBudget: 1 })
    expect(reference).toMatchObject({ count: 3, target: 4, rate: 75, budget: 100, missingBudget: 1 })
    expect(current.months[2]).toBe(1)
    expect(current.months[6]).toBe(1)
    expect(reference.months[2]).toBe(2)
    expect(reference.months[11]).toBe(1)
    expect(oldest).toMatchObject({ count: 1, target: null, budget: null })
    expect(months).toHaveLength(12)
    expect(months[6]).toEqual([1, 0, 1])
    expect(offices).toEqual([
      { office: 'TW', values: [1, 0, 0] },
      { office: 'GM', values: [0, 1, 0] },
      { office: 'JP', values: [1, 1, 0] },
      { office: 'KR', values: [0, 0, 1] },
      { office: '未分公司', values: [0, 1, 0] },
    ])
  })

  it('不計評估中、已被 Sheet 移除與非秀展資料；手動建立的正常秀展仍計入', () => {
    const projects = [
      show(2027, 'JP', '03', { sheetPending: true, rentUSD: 90 }),
      show(2026, 'JP', '03', { sheetMissing: true, rentUSD: 90 }),
      show(2027, 'JP', '03', { type: 'event' }),
      show(2027, 'JP', '04', { source: 'manual', sheetMissing: true }),
    ]
    const { summaries: [current, reference, oldest], months, offices } = compareTradeshowYears(projects, {}, 2027)
    expect(current).toMatchObject({ count: 1, budget: null, missingBudget: 1, target: null, rate: null })
    expect(current.months[2]).toBe(0)
    expect(current.months[3]).toBe(1)
    expect(reference).toBeNull()
    expect(oldest).toBeNull()
    expect(months[3]).toEqual([1, null, null])
    expect(offices).toEqual([{ office: 'JP', values: [1, null, null] }])
  })

  it('沒有預算資料或目標時顯示缺值，目標為 0 時不計算達成率', () => {
    expect(tradeshowYearTarget(undefined)).toBeNull()
    expect(tradeshowYearTarget({})).toBeNull()
    expect(summarizeTradeshowYear([show(2026, 'NL', '01')], { 2026: 0 }, 2026))
      .toMatchObject({ target: 0, rate: null, budget: null })
    expect(summarizeTradeshowYear([show(2026, 'NL', '01'), show(2026, 'NL', '02')], { 2026: 1 }, 2026).rate).toBe(200)
  })

  it('切換主年度就換比較區間，缺資料的年度不跳過，也不納入未來年度', () => {
    const projects = [
      show(2024, 'JP', '03'),
      show(2027, 'JP', '03', { sheetPending: true }),
      show(2026, 'JP', '03', { sheetMissing: true }),
    ]
    const targets = { 2025: { JP: 3 }, 2028: 3, invalid: 99 }
    expect(tradeshowComparisonYears(projects, targets)).toEqual([2024, 2025, 2028])
    expect(compareTradeshowYears(projects, targets, 2027).summaries)
      .toEqual([null, null, expect.objectContaining({ count: 0, target: 3 })])
    const comparison = compareTradeshowYears(projects, targets, 2026)
    expect(comparison.years).toEqual([2026, 2025, 2024])
    expect(comparison.months[2]).toEqual([null, 0, 1])
    expect(comparison.offices).toEqual([{ office: 'JP', values: [null, 0, 1] }])
  })
})
