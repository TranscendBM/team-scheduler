import { describe, it, expect } from 'vitest'
import { defaultListYear } from '../../src/utils/tradeshowStats'

describe('展覽列表預設年份', () => {
  it('12 月起預設看明年度(2026-12-01 → 2027)', () => {
    expect(defaultListYear('2026-12-01')).toBe(2027)
    expect(defaultListYear('2026-12-31')).toBe(2027)
  })
  it('1~11 月看今年', () => {
    expect(defaultListYear('2026-11-30')).toBe(2026)
    expect(defaultListYear('2027-01-01')).toBe(2027)
    expect(defaultListYear('2027-06-15')).toBe(2027)
  })
  it('12 月起跨到下一年度時會再往後推(2027-12-01 → 2028)', () => {
    expect(defaultListYear('2027-12-01')).toBe(2028)
  })
})
