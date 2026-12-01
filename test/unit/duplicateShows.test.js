import { describe, it, expect } from 'vitest'
import { cleanName, normalizeName, nameKey, hasHiddenChars, matchPair, findDuplicateGroups, findPossibleDuplicates, duplicateImpact } from '../../src/utils/duplicateShows'

const show = (id, name, o = {}) => ({ id, type: 'tradeshow', name, year: 2027, startDate: '2027-03-09', endDate: '2027-03-12', office: 'GM', assignments: [], ...o })

describe('名稱整理：多餘空白、換行、不可見字元', () => {
  it('去掉零寬字元、BOM、軟連字號，換行與定位字元變空白，連續空白合成一個', () => {
    expect(cleanName('  DSEI\u200B  Germany\n2027\t')).toBe('DSEI Germany 2027')
    expect(cleanName('DSEI\uFEFF Germany\u00AD')).toBe('DSEI Germany')
    expect(cleanName('A\u00A0B\u3000C')).toBe('A B C')
  })
  it('全形轉半形、不分大小寫', () => {
    expect(normalizeName('ＤＳＥＩ Germany')).toBe('dsei germany')
  })
  it('nameKey 另外拿掉年份與頭尾符號', () => {
    expect(nameKey('DSEI Germany 2027')).toBe('dsei germany')
    expect(nameKey('DSEI Germany - 2027')).toBe('dsei germany')
    expect(nameKey('2027 DSEI Germany')).toBe('dsei germany')
    expect(nameKey('Computex 2027')).toBe('computex')
  })
  it('hasHiddenChars：整理後跟原本不同才算', () => {
    expect(hasHiddenChars('CFMS 2027')).toBe(false)
    expect(hasHiddenChars('CFMS 2027 ')).toBe(true)
    expect(hasHiddenChars('CFMS\n2027')).toBe(true)
    expect(hasHiddenChars('CF\u200BMS')).toBe(true)
  })
})

describe('DSEI Germany 案例：名稱只差年份、日期相同', () => {
  const a = show('a', 'DSEI Germany', { sheetMissing: true, source: 'google-sheet', assignments: [{ personId: 'p1', role: 'designer' }] })
  const b = show('b', 'DSEI Germany 2027', { source: 'google-sheet' })
  it('判為很可能重複，並說明依據', () => {
    const m = matchPair(a, b)
    expect(m.level).toBe('high')
    expect(m.reasons.join('|')).toContain('名稱只差年份')
    expect(m.reasons.join('|')).toContain('開始日期相同(2027-03-09)')
  })
  it('分組後，帶出「Sheet 已經沒有」的舊名稱那一筆當依據', () => {
    const [g] = findDuplicateGroups([a, b, show('c', '完全不同的展')])
    expect(g.items.map(i => i.project.id)).toEqual(['a', 'b'])
    expect(g.level).toBe('high')
    expect(g.reasons.join('|')).toContain('「DSEI Germany」已被同步標記為「Google Sheet 已經沒有」')
  })
})

describe('matchPair 的判斷', () => {
  it('名稱只差空白、換行、不可見字元 → 名稱相同', () => {
    expect(matchPair(show('a', 'CFMS 2027 '), show('b', 'CFMS 2027')).reasons[0]).toContain('名稱相同')
    expect(matchPair(show('a', 'CF\u200BMS'), show('b', 'CFMS')).level).toBe('high')
    const withHidden = matchPair(show('a', 'CFMS\n2027'), show('b', 'CFMS 2027'))
    expect(withHidden.reasons.join('|')).toContain('多餘空白、換行或不可見字元')
  })
  it('名稱相同但日期不同 → medium，並寫出兩個日期', () => {
    const m = matchPair(show('a', 'CES'), show('b', 'CES', { startDate: '2027-03-20', endDate: '2027-03-22' }))
    expect(m.level).toBe('medium')
    expect(m.reasons.join('|')).toContain('開始日期不同(2027-03-09 / 2027-03-20)')
  })
  it('不同年份的同名展覽不算重複(例如每年都辦的 CES)', () => {
    expect(matchPair(show('a', 'CES 2026', { year: 2026, startDate: '2026-01-06' }), show('b', 'CES 2027', { year: 2027, startDate: '2027-01-05' }))).toBeNull()
  })
  it('名稱互相包含但日期與分公司都相同 → low；日期不同就不算', () => {
    expect(matchPair(show('a', 'DSEI'), show('b', 'DSEI Germany')).level).toBe('low')
    expect(matchPair(show('a', 'DSEI'), show('b', 'DSEI Germany', { startDate: '2027-04-01', endDate: '2027-04-03' }))).toBeNull()
    expect(matchPair(show('a', 'DSEI'), show('b', 'DSEI Germany', { office: 'US' }))).toBeNull()
  })
  it('名稱太短、毫不相干、缺名稱都不算', () => {
    expect(matchPair(show('a', 'AB'), show('b', 'ABC'))).toBeNull()
    expect(matchPair(show('a', 'Computex'), show('b', 'embedded world'))).toBeNull()
    expect(matchPair(show('a', ''), show('b', ''))).toBeNull()
    expect(matchPair(null, show('b', 'X'))).toBeNull()
  })
})

describe('findDuplicateGroups', () => {
  it('三筆互相重複會合成同一組；非 tradeshow 不看；信心高的組在前', () => {
    const groups = findDuplicateGroups([
      show('a', 'X Show'), show('b', 'X Show 2027'), show('c', ' x show '),
      show('l1', 'LowOne'), show('l2', 'LowOne Plus', { startDate: '2027-05-01', endDate: '2027-05-02' }), // 互包含但日期相同才算 → 這組是 low
      show('l3', 'LowOne Plus', { startDate: '2027-05-01', endDate: '2027-05-02', year: 2027 }),
      { id: 'e', type: 'event', name: 'X Show', year: 2027, startDate: '2027-03-09' },
    ])
    expect(groups[0].items.map(i => i.project.id).sort()).toEqual(['a', 'b', 'c'])
    expect(groups[0].level).toBe('high')
    expect(groups.some(g => g.items.some(i => i.project.id === 'e'))).toBe(false)
  })
  it('沒有重複、沒有資料時回空陣列', () => {
    expect(findDuplicateGroups([show('a', 'A Show'), show('b', 'B Show')])).toEqual([])
    expect(findDuplicateGroups(undefined)).toEqual([])
  })
  it('只標來源，不會改傳進來的資料', () => {
    const a = show('a', 'DSEI Germany'), b = show('b', 'DSEI Germany 2027', { source: 'google-sheet' })
    const snapshot = JSON.stringify([a, b])
    const [g] = findDuplicateGroups([a, b])
    expect(g.items.map(i => i.sourceLabel)).toEqual(['手動建立', 'Google Sheet 同步'])
    expect(JSON.stringify([a, b])).toBe(snapshot)
  })
})

describe('findPossibleDuplicates：新增時的提示', () => {
  const existing = [show('a', 'DSEI Germany 2027'), show('b', 'Computex 2027', { startDate: '2027-06-01', endDate: '2027-06-04' })]
  it('依名稱、年份、日期比對，名稱的空白與不可見字元會被忽略', () => {
    const m = findPossibleDuplicates({ name: ' DSEI\u200B Germany\n', year: 2027, startDate: '2027-03-09', endDate: '2027-03-12' }, existing)
    expect(m).toHaveLength(1)
    expect(m[0]).toMatchObject({ level: 'high' })
    expect(m[0].project.id).toBe('a')
  })
  it('不同年份、沒填名稱、編輯自己(excludeId)都不提示', () => {
    expect(findPossibleDuplicates({ name: 'DSEI Germany', year: 2028, startDate: '2028-03-09' }, existing)).toEqual([])
    expect(findPossibleDuplicates({ name: '  ', year: 2027 }, existing)).toEqual([])
    expect(findPossibleDuplicates({ name: 'DSEI Germany', year: 2027, startDate: '2027-03-09' }, existing, { excludeId: 'a' })).toEqual([])
  })
  it('年份欄位忘了改(預設今年)，但開始日期是明年：仍然會跟明年的既有資料比對', () => {
    const m = findPossibleDuplicates({ name: 'DSEI Germany', year: 2026, startDate: '2027-03-09', endDate: '2027-03-12' }, existing)
    expect(m).toHaveLength(1)
    expect(m[0].project.id).toBe('a')
  })
  it('年份欄位沒填時用開始日期的年份', () => {
    expect(findPossibleDuplicates({ name: 'Computex', startDate: '2027-06-01' }, existing)).toHaveLength(1)
  })
})

describe('duplicateImpact：對場次統計與紀念章的影響', () => {
  const today = '2027-12-01' // 兩場都已結案
  it('多算場次、重複指派的人、會拿到重複紀念章的人', () => {
    const a = show('a', 'DSEI Germany', { assignments: [{ personId: 'p1' }, { personId: 'p2' }] })
    const b = show('b', 'DSEI Germany 2027', { assignments: [{ personId: 'p1' }, { personId: 'p3' }] })
    const [g] = findDuplicateGroups([a, b])
    expect(duplicateImpact(g, today)).toEqual({ extraShows: 1, excludedFromStats: 0, doubleAssigned: ['p1'], duplicateBadgePeople: ['p1'] })
  })
  it('還沒結案就還沒有紀念章，只有場次多算', () => {
    const a = show('a', 'DSEI Germany', { assignments: [{ personId: 'p1' }] })
    const b = show('b', 'DSEI Germany 2027', { assignments: [{ personId: 'p1' }] })
    const [g] = findDuplicateGroups([a, b])
    expect(duplicateImpact(g, '2027-01-01')).toEqual({ extraShows: 1, excludedFromStats: 0, doubleAssigned: ['p1'], duplicateBadgePeople: [] })
  })
  it('只有一筆有指派 → 紀念章不會重複', () => {
    const a = show('a', 'DSEI Germany', { assignments: [{ personId: 'p1' }] })
    const b = show('b', 'DSEI Germany 2027', { assignments: [] })
    const [g] = findDuplicateGroups([a, b])
    expect(duplicateImpact(g, today)).toEqual({ extraShows: 1, excludedFromStats: 0, doubleAssigned: [], duplicateBadgePeople: [] })
  })
})

describe('duplicateImpact：Google Sheet 已刪除的那筆不計入統計', () => {
  it('舊名稱那筆(Sheet 同步來、Sheet 已刪)已排除，場次不算多算；紀念章仍會重複，要如實說明', () => {
    const a = show('a', 'DSEI Germany', { source: 'google-sheet', sheetMissing: true, assignments: [{ personId: 'p1' }] })
    const b = show('b', 'DSEI Germany 2027', { source: 'google-sheet', assignments: [{ personId: 'p1' }] })
    const [g] = findDuplicateGroups([a, b])
    expect(duplicateImpact(g, '2027-12-01')).toEqual({ extraShows: 0, excludedFromStats: 1, doubleAssigned: ['p1'], duplicateBadgePeople: ['p1'] })
  })
  it('手動建立的不在 Sheet 上不算被排除(仍計入)', () => {
    const a = show('a', 'DSEI Germany', { sheetMissing: true, assignments: [] })
    const b = show('b', 'DSEI Germany 2027', { source: 'google-sheet' })
    const [g] = findDuplicateGroups([a, b])
    expect(duplicateImpact(g, '2027-12-01')).toMatchObject({ extraShows: 1, excludedFromStats: 0 })
  })
})
