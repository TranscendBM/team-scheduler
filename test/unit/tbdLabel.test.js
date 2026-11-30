import { describe, it, expect } from 'vitest'
import { tbdLabel } from '../../src/utils/tradeshowCountdown.js'

describe('tbdLabel', () => {
  it('dateTbd 的秀展顯示「N月待定」', () => {
    expect(tbdLabel({ dateTbd: true, startDate: '2027-11-01' })).toBe('11月待定')
    expect(tbdLabel({ dateTbd: true, startDate: '2027-07-01' })).toBe('7月待定')
  })
  it('日期已確定、沒有旗標、沒資料都回傳空字串', () => {
    expect(tbdLabel({ dateTbd: false, startDate: '2027-03-03' })).toBe('')
    expect(tbdLabel({ startDate: '2027-03-03' })).toBe('')
    expect(tbdLabel({ dateTbd: true })).toBe('')
    expect(tbdLabel(null)).toBe('')
  })
})
