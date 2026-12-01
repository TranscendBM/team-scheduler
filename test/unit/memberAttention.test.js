import { describe, it, expect } from 'vitest'
import { projectAbbr, deriveBadges } from '../../src/utils/badges'
import { requestDueTag, memberAttention, memberStarredRequests } from '../../src/utils/memberProfile'

// 2026-12-01 是週二，這週是 11/30(一) ~ 12/6(日)
const today = '2026-12-01'
const person = { id: 'p1', name: 'Yuna' }
const email = 'yuna@x.com'
const req = (id, dueDate, status = 'in_progress', extra = {}) => ({ id, projectName: id, dueDate, status, assignedDesigners: [email], ...extra })

describe('requestDueTag：逾期 / 今天到期 / 本週交 / 待確認，與星號無關', () => {
  it('逾期 N 天、今天到期、本週交', () => {
    expect(requestDueTag(req('a', '2026-11-29'), today)).toEqual({ label: '逾期 2 天', tone: 'overdue' })
    expect(requestDueTag(req('b', '2026-12-01'), today)).toEqual({ label: '今天到期', tone: 'today' })
    expect(requestDueTag(req('c', '2026-12-04'), today)).toEqual({ label: '本週交', tone: 'soon' })
    expect(requestDueTag(req('d', '2026-12-06'), today)).toEqual({ label: '本週交', tone: 'soon' })
  })
  it('下週以後、沒填交期沒有標籤', () => {
    expect(requestDueTag(req('e', '2026-12-07'), today)).toBeNull()
    expect(requestDueTag(req('f', ''), today)).toBeNull()
  })
  it('設計稿已送出(設計確認中)是待確認，不算逾期', () => {
    expect(requestDueTag(req('g', '2026-11-01', 'reviewing'), today)).toEqual({ label: '待確認', tone: 'now' })
  })
  it('已結案、待審核等不在進行中的不標', () => {
    expect(requestDueTag(req('h', '2026-11-01', 'completed'), today)).toBeNull()
    expect(requestDueTag(req('i', '2026-11-01', 'pending'), today)).toBeNull()
  })
  it('星號不影響標籤', () => {
    expect(requestDueTag(req('j', '2026-12-04', 'in_progress', { important: true }), today)).toEqual({ label: '本週交', tone: 'soon' })
    expect(requestDueTag(req('k', '2026-12-20', 'in_progress', { important: true }), today)).toBeNull()
  })
})

describe('memberAttention：同仁面板最上面的「需要留意」', () => {
  const np = (id, launchDate, stage = 'design') => ({ id, model: id, stage, launchDate })
  it('依 逾期 → 今天到期 → 本週交/即將上線 → 待確認 排序，並帶星號記號', () => {
    const rows = memberAttention(person,
      [req('wait', '2026-12-10', 'reviewing'), req('week', '2026-12-04'), req('today', '2026-12-01', 'in_progress', { important: true }), req('late', '2026-11-28'), req('far', '2026-12-30')],
      [np('ETD510T', '2026-12-04'), np('OLD', '2026-11-20'), np('later', '2027-02-01')],
      { email, today })
    expect(rows.map(r => [r.title, r.label, r.tone])).toEqual([
      ['OLD', '逾期 11 天', 'overdue'], ['late', '逾期 3 天', 'overdue'],
      ['today', '今天到期', 'today'],
      ['ETD510T', '3 天後上線', 'soon'], ['week', '本週交', 'soon'], // 同一天(12/4)時依名稱排
      ['wait', '待確認', 'now'],
    ])
    expect(rows.find(r => r.title === 'today').starred).toBe(true)
    expect(rows.find(r => r.title === 'week').starred).toBe(false)
  })
  it('ETD510T 3 天後上線是「即將上線」(soon)，不是逾期', () => {
    const rows = memberAttention(person, [], [np('ETD510T', '2026-12-04')], { email, today })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'newProduct', label: '3 天後上線', tone: 'soon' })
  })
  it('只算指派給這個人的需求；非主管傳空陣列就只剩新品', () => {
    const other = req('x', '2026-11-28', 'in_progress', { assignedDesigners: ['other@x.com'] })
    expect(memberAttention(person, [other], [], { email, today })).toEqual([])
    expect(memberAttention(person, [], [np('A', '2026-11-30')], { email, today })).toHaveLength(1)
  })
  it('沒有 today 回空', () => {
    expect(memberAttention(person, [req('a', '2026-11-28')], [], { email })).toEqual([])
  })
})

describe('星號需求：星號與日期狀態分開', () => {
  it('每筆有獨立的日期標籤(tag)，星號需求之外的需求不會進來', () => {
    const rows = memberStarredRequests(person, [
      req('s1', '2026-11-29', 'in_progress', { important: true }),
      req('s2', '2026-12-20', 'assigned', { important: true }),
      req('plain', '2026-11-29'),
    ], { email, today })
    expect(rows.map(r => r.id)).toEqual(['s1', 's2'])
    expect(rows[0].tag).toEqual({ label: '逾期 2 天', tone: 'overdue' })
    expect(rows[1].tag).toBeNull()
  })
})

describe('projectAbbr：專案縮寫', () => {
  it('中文取前 2 字，並略過年份與符號', () => {
    expect(projectAbbr('尾牙')).toBe('尾牙')
    expect(projectAbbr('2026 台灣精品獎')).toBe('台灣')
    expect(projectAbbr('【設計】春季 KV')).toBe('設計')
  })
  it('英文：開頭是 2~5 碼大寫縮寫就用它，否則取字首', () => {
    expect(projectAbbr('DSEI Germany 2027')).toBe('DSEI')
    expect(projectAbbr('EE Awards Asia 2026')).toBe('EE')
    expect(projectAbbr('Computex Taipei 2027')).toBe('CT')
    expect(projectAbbr('embedded world 2027')).toBe('EW')
    expect(projectAbbr('Computex')).toBe('COM')
  })
  it('沒有可用文字回傳空字串', () => {
    expect(projectAbbr('')).toBe('')
    expect(projectAbbr('2026')).toBe('')
    expect(projectAbbr(undefined)).toBe('')
  })
  it('紀念章資料帶縮寫', () => {
    const p = { id: 'e1', type: 'event', name: '2026 尾牙', endDate: '2026-11-01', assignments: [{ personId: 'p1', role: 'designer' }] }
    expect(deriveBadges({ projects: [p], personId: 'p1', today })[0]).toMatchObject({ abbr: '尾牙', name: '2026 尾牙', role: 'designer' })
  })
})
