import { describe, it, expect } from 'vitest'
import { buildManagerAttention, groupAttention, countAttention, shortDate } from '../../src/utils/attention'
import { buildUpNext } from '../../src/utils/upNext'

const today = '2026-12-01'
const req = (id, dueDate, status = 'in_progress', extra = {}) => ({ id, projectName: id, dueDate, status, assignedDesigners: ['d@x.com'], ...extra })
const nameOf = (e) => ({ 'd@x.com': 'Des' }[e] || e)

describe('shortDate：跨年補年份', () => {
  it('同年只顯示月/日，不同年補年份', () => {
    expect(shortDate('2026-12-04', today)).toBe('12/4')
    expect(shortDate('2027-01-05', today)).toBe('2027/01/05')
    expect(shortDate('', today)).toBe('')
  })
})

describe('主管版待處理', () => {
  it('逾期、今天到期、即將到期分開，且逾期在最前；帶設計師、階段、日期', () => {
    const rows = buildManagerAttention({
      today, pendingCount: 2, nameOf,
      activeRequests: [req('c', '2026-12-03', 'assigned'), req('b', '2026-12-01'), req('a', '2026-11-29'), req('far', '2026-12-20')],
    })
    expect(rows.map(r => [r.key, r.tone])).toEqual([
      ['req-a', 'overdue'], ['req-b', 'today'], ['pending', 'now'], ['req-c', 'soon'],
    ])
    expect(rows[0]).toMatchObject({ when: '逾期 2 天', sub: 'Des・設計中・11/29 交', link: '/requests?open=a' })
    expect(rows[1].when).toBe('今天到期')
    expect(rows[3].when).toBe('2 天後到期')
  })
  it('設計確認中、已結案、待審核的交期不算到期提醒；沒填交期略過', () => {
    const rows = buildManagerAttention({ today, activeRequests: [req('x', '2026-11-01', 'reviewing'), req('y', '2026-11-01', 'completed'), req('z', '')] })
    expect(rows).toEqual([])
  })
  it('ETD510T 3 天後上線是即將到期，不是逾期；已上線不列入', () => {
    const rows = buildManagerAttention({ today, newProducts: [
      { id: '1', model: 'ETD510T', stage: 'design', launchDate: '2026-12-04' },
      { id: '2', model: 'LIVE', stage: 'live', launchDate: '2026-11-01' },
      { id: '3', model: 'LATE', stage: 'copy', launchDate: '2026-11-30' },
    ] })
    expect(rows.map(r => [r.title, r.tone, r.when])).toEqual([['LATE', 'overdue', '逾期 1 天'], ['ETD510T', 'soon', '3 天後上線']])
    expect(rows[1].sub).toBe('設計中・12/4 上線')
    expect(rows[1].link).toBe('/new-products?open=1')
  })
  it('秀展只列 7 天內開展的；進行中、已過、日期待定、太遠的不列', () => {
    const rows = buildManagerAttention({ today, shows: [
      { id: 'a', name: 'A', startDate: '2026-12-01' }, { id: 'b', name: 'B', startDate: '2026-12-08' },
      { id: 'c', name: 'C', startDate: '2026-12-09' }, { id: 'd', name: 'D', startDate: '2026-11-20', endDate: '2026-12-05' },
      { id: 'e', name: 'E', startDate: '2026-12-03', dateTbd: true },
    ] })
    expect(rows.map(r => [r.title, r.tone, r.when])).toEqual([['A', 'today', '今天開展'], ['B', 'soon', '7 天後開展']])
  })
  it('沒有待審核就不放審核列', () => {
    expect(buildManagerAttention({ today, pendingCount: 0 })).toEqual([])
  })
})

describe('分組與統計', () => {
  const rows = buildManagerAttention({ today, pendingCount: 1, nameOf, activeRequests: [req('a', '2026-11-29'), req('b', '2026-12-01'), req('c', '2026-12-02'), req('d', '2026-12-03')] })
  it('countAttention 三種到期分開統計，待處理不算', () => {
    expect(countAttention(rows)).toEqual({ overdue: 1, today: 1, soon: 2 })
  })
  it('groupAttention 依序：已逾期、今天到期、即將到期、待處理；空的組不出現', () => {
    expect(groupAttention(rows).map(g => [g.label, g.rows.length])).toEqual([['已逾期', 1], ['今天到期', 1], ['即將到期', 2], ['待處理與進行中', 1]])
    expect(groupAttention([]).length).toBe(0)
  })
})

describe('個人版 upNext 新增欄位', () => {
  it('需求帶階段與日期，下一步只用明確的流程(已發稿→開始設計、設計中→送出確認)', () => {
    const rows = buildUpNext({ today, assignedRequests: [req('a', '2026-12-02', 'assigned'), req('b', '2026-12-03', 'in_progress')] })
    expect(rows[0]).toMatchObject({ sub: '已發稿・12/2 交', next: '開始設計', link: '/requests?open=a' })
    expect(rows[1]).toMatchObject({ sub: '設計中・12/3 交', next: '送出確認' })
  })
  it('新品帶階段、日期與下一階段；最後一個階段前才有「上線」，已上線沒有下一步', () => {
    const rows = buildUpNext({ today, newProducts: [{ id: '1', model: 'ETD510T', stage: 'design', launchDate: '2026-12-04' }] })
    expect(rows[0]).toMatchObject({ tone: 'soon', when: '3 天後上線', sub: '設計中・12/4 上線', next: '下一階段：設計確認' })
  })
  it('Planner 設計稿已送出，列為「待確認」', () => {
    const rows = buildUpNext({ today, reviewingRequests: [req('r', '2026-12-05', 'reviewing')] })
    expect(rows[0]).toMatchObject({ tag: '待確認', when: '等你確認', tone: 'now', link: '/my-requests?open=r', next: '確認設計稿' })
  })
  it('limit 可調，預設仍是 6 筆', () => {
    const many = Array.from({ length: 9 }, (_, i) => req('r' + i, '2026-12-0' + (i % 3 + 1)))
    expect(buildUpNext({ today, assignedRequests: many }).length).toBe(6)
    expect(buildUpNext({ today, assignedRequests: many, limit: 60 }).length).toBe(9)
  })
})
