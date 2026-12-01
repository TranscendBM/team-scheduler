import { describe, it, expect } from 'vitest'
import { matchPair, findDuplicateGroups } from '../../src/utils/duplicateShows'

const show = (id, name, o = {}) => ({ id, type: 'tradeshow', name, year: 2027, office: 'UK', source: 'google-sheet', ...o })
const aesNL = show('nl', 'Advanced Engineering (AES)', { office: 'NL', startDate: '2027-05-26', endDate: '2027-05-27' })
const aesUK = show('uk', 'Advanced Engineering (AES)', { startDate: '2027-11-03', endDate: '2027-11-04' })

describe('同名但在 Sheet 上是兩列的展覽，不算重複', () => {
  it('AES 在 Ghent 與 Birmingham 各辦一場(都是 Sheet 上還在的獨立列、日期不同) → 不算重複', () => {
    expect(matchPair(aesNL, aesUK)).toBeNull()
    expect(findDuplicateGroups([aesNL, aesUK])).toEqual([])
  })
  it('其中一筆已被標「Sheet 已經沒有」(改名留下的舊那筆)，仍然會被抓出來', () => {
    const m = matchPair({ ...aesNL, sheetMissing: true }, aesUK)
    expect(m?.level).toBe('medium')
  })
  it('手動建立的同名、不同日期，仍提示可能重複', () => {
    expect(matchPair({ ...aesNL, source: undefined }, aesUK)?.level).toBe('medium')
  })
  it('兩筆都在 Sheet 上、同名且開始日期相同 → 仍是重複', () => {
    expect(matchPair(aesUK, { ...aesUK, id: 'uk2' })?.level).toBe('high')
  })
})
