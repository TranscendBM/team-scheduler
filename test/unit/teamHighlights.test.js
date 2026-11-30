import { describe, it, expect } from 'vitest'
import { buildTeamHighlights, isRelevantProject } from '../../src/utils/teamHighlights.js'

const today = '2026-11-30'
const people = [
  { id: 'p-amy', name: 'Amy', role: 'planner' },
  { id: 'd-zed', name: 'Zed', role: 'designer' },
  { id: 'd-abe', name: 'Abe', role: 'designer' },
  { id: 'm1', name: 'Boss', role: 'manager' },
]
const show = (o) => ({ id: o.name, type: 'tradeshow', startDate: '2026-12-10', endDate: '2026-12-12', assignments: [{ personId: 'p-amy', role: 'planner' }], ...o })

describe('isRelevantProject', () => {
  it('大型專案類型、未結束、未來三個月內開始 → 納入', () => {
    expect(isRelevantProject(show({ name: 'A' }), today)).toBe(true)
    expect(isRelevantProject(show({ name: 'E', type: 'event' }), today)).toBe(true)
    expect(isRelevantProject(show({ name: 'R', type: 'award' }), today)).toBe(true)
  })
  it('已結束(結束日期過了或狀態已結束)、太久以後、其他類型 → 不納入', () => {
    expect(isRelevantProject(show({ name: 'Old', endDate: '2026-11-29' }), today)).toBe(false)
    expect(isRelevantProject(show({ name: 'Done', status: '已結束' }), today)).toBe(false)
    expect(isRelevantProject(show({ name: 'Far', startDate: '2027-06-01', endDate: '2027-06-03' }), today)).toBe(false)
    expect(isRelevantProject({ type: 'request', startDate: '2026-12-01', endDate: '2026-12-02' }, today)).toBe(false)
  })
  it('結束日期就是今天仍算進行中', () => {
    expect(isRelevantProject(show({ name: 'Last', startDate: '2026-11-28', endDate: today }), today)).toBe(true)
  })
})

describe('buildTeamHighlights', () => {
  it('只列設計師和 Planner(不含主管)，設計師在前、同角色依姓名', () => {
    const r = buildTeamHighlights({ people, projects: [], today })
    expect(r.map(x => x.person.name)).toEqual(['Abe', 'Zed', 'Amy'])
  })
  it('只列有指派到那個人的專案；沒有的人 items 是空陣列', () => {
    const r = buildTeamHighlights({ people, projects: [show({ name: 'CES' })], today })
    expect(r.find(x => x.person.id === 'p-amy').items.map(i => i.name)).toEqual(['CES'])
    expect(r.find(x => x.person.id === 'd-abe').items).toEqual([])
  })
  it('進行中的排前面，其餘依開始日期；進行中數量正確', () => {
    const r = buildTeamHighlights({
      people, today,
      projects: [
        show({ name: 'Later', startDate: '2026-12-20', endDate: '2026-12-22' }),
        show({ name: 'Soon', startDate: '2026-12-05', endDate: '2026-12-06' }),
        show({ name: 'Now', startDate: '2026-11-29', endDate: '2026-12-01' }),
      ],
    })
    const amy = r.find(x => x.person.id === 'p-amy')
    expect(amy.items.map(i => i.name)).toEqual(['Now', 'Soon', 'Later'])
    expect(amy.ongoingCount).toBe(1)
  })
  it('日期待定(11月待定)的秀展照樣列出，但不算進行中', () => {
    const r = buildTeamHighlights({ people, today, projects: [show({ name: 'TBD', startDate: '2026-12-01', endDate: '2026-12-31', dateTbd: true })] })
    const item = r.find(x => x.person.id === 'p-amy').items[0]
    expect(item.dateTbd).toBe(true)
    expect(item.ongoing).toBe(false)
  })
  it('一個專案指派多人，每個人都會列到', () => {
    const p = show({ name: 'Booth', assignments: [{ personId: 'p-amy' }, { personId: 'd-abe' }] })
    const r = buildTeamHighlights({ people, projects: [p], today })
    expect(r.find(x => x.person.id === 'd-abe').items).toHaveLength(1)
    expect(r.find(x => x.person.id === 'p-amy').items).toHaveLength(1)
  })
  it('沒資料也不會當掉', () => {
    expect(buildTeamHighlights({ people: undefined, projects: undefined, today })).toEqual([])
    const r = buildTeamHighlights({ people, projects: [{ id: 'x', type: 'event' }], today })
    expect(r.every(x => x.items.length === 0)).toBe(true)
  })
})
