import { describe, it, expect } from 'vitest'
import { isSheetRemoved } from '../../src/utils/tradeshowStats'

const show = (id, o = {}) => ({ id, type: 'tradeshow', name: id, year: 2027, ...o })

describe('isSheetRemoved：Google Sheet 已刪除的場次不計入統計', () => {
  it('由 Sheet 同步來、而且 Sheet 已經沒有 → 排除', () => {
    expect(isSheetRemoved(show('a', { source: 'google-sheet', sheetMissing: true }))).toBe(true)
  })
  it('手動建立的展覽就算不在 Sheet 上也照算(不能因為 Sheet 沒有就排除)', () => {
    expect(isSheetRemoved(show('b', { sheetMissing: true }))).toBe(false)
    expect(isSheetRemoved(show('b2', { source: '手動', sheetMissing: true }))).toBe(false)
  })
  it('還在 Sheet 上的、沒有標記的、取消標記的都照算', () => {
    expect(isSheetRemoved(show('c', { source: 'google-sheet' }))).toBe(false)
    expect(isSheetRemoved(show('c2', { source: 'google-sheet', sheetMissing: false }))).toBe(false)
  })
  it('Sheet 補回這一場(sheetMissing 被取消)就自動算回來', () => {
    const p = show('d', { source: 'google-sheet', sheetMissing: true })
    expect(isSheetRemoved(p)).toBe(true)
    expect(isSheetRemoved({ ...p, sheetMissing: false })).toBe(false)
  })
  it('沒資料不噴錯', () => {
    expect(isSheetRemoved(undefined)).toBe(false)
    expect(isSheetRemoved(null)).toBe(false)
  })
  it('用在統計：過濾後場數只少掉 Sheet 已刪除的', () => {
    const shows = [show('a', { source: 'google-sheet' }), show('b', { source: 'google-sheet', sheetMissing: true }), show('c', { sheetMissing: true })]
    expect(shows.filter(p => !isSheetRemoved(p)).map(p => p.id)).toEqual(['a', 'c'])
  })
})
