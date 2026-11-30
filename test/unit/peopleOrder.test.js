import { describe, it, expect } from 'vitest'
import { comparePeople, sortPeople, reorderGroup } from '../../src/utils/peopleOrder.js'
import { buildTeamHighlights } from '../../src/utils/teamHighlights.js'

const P = (id, name, role, sortOrder) => ({ id, name, role, ...(sortOrder === undefined ? {} : { sortOrder }) })

describe('comparePeople / sortPeople', () => {
  it('設計師在前、Planner 在後；其他角色最後', () => {
    const r = sortPeople([P('p', 'Amy', 'planner'), P('x', 'Zed', 'manager'), P('d', 'Zoe', 'designer')])
    expect(r.map(p => p.id)).toEqual(['d', 'p', 'x'])
  })
  it('同組內依 sortOrder 由小到大', () => {
    const r = sortPeople([P('a', 'Abe', 'designer', 30), P('b', 'Bob', 'designer', 10), P('c', 'Cat', 'designer', 20)])
    expect(r.map(p => p.id)).toEqual(['b', 'c', 'a'])
  })
  it('沒設順序的排在有設的後面，彼此依姓名', () => {
    const r = sortPeople([P('n2', 'Zed', 'designer'), P('s', 'Yuna', 'designer', 10), P('n1', 'Abe', 'designer')])
    expect(r.map(p => p.id)).toEqual(['s', 'n1', 'n2'])
  })
  it('順序值相同時依姓名；順序值不是數字(壞資料)視為沒設', () => {
    expect(sortPeople([P('b', 'Bob', 'planner', 10), P('a', 'Amy', 'planner', 10)]).map(p => p.id)).toEqual(['a', 'b'])
    expect(sortPeople([P('b', 'Bob', 'planner', 'x'), P('a', 'Amy', 'planner', 5)]).map(p => p.id)).toEqual(['a', 'b'])
  })
  it('不會改動原本的陣列；沒資料不會噴錯', () => {
    const src = [P('b', 'B', 'designer'), P('a', 'A', 'designer')]
    sortPeople(src)
    expect(src.map(p => p.id)).toEqual(['b', 'a'])
    expect(sortPeople(undefined)).toEqual([])
    expect(comparePeople({}, {})).toBe(0)
  })
})

describe('reorderGroup — 往前 / 往後移一格', () => {
  it('第一次排序(全都沒設值)：整組編成 10、20、30…，被移動的和被它換位的都會寫入', () => {
    const group = [P('a', 'Abe', 'designer'), P('b', 'Bob', 'designer'), P('c', 'Cat', 'designer')]
    const u = reorderGroup(group, 'c', -1) // Cat 往前 → Abe, Cat, Bob
    expect(u).toEqual([{ id: 'a', sortOrder: 10 }, { id: 'c', sortOrder: 20 }, { id: 'b', sortOrder: 30 }])
  })
  it('已經有順序值時只寫入真的有變的人', () => {
    const group = [P('a', 'Abe', 'designer', 10), P('b', 'Bob', 'designer', 20), P('c', 'Cat', 'designer', 30)]
    expect(reorderGroup(group, 'a', 1)).toEqual([{ id: 'b', sortOrder: 10 }, { id: 'a', sortOrder: 20 }])
  })
  it('寫回之後再排序，結果就是被移動後的順序', () => {
    const group = [P('a', 'Abe', 'planner', 10), P('b', 'Bob', 'planner', 20), P('c', 'Cat', 'planner', 30)]
    const updates = reorderGroup(group, 'c', -1)
    const after = group.map(p => ({ ...p, ...(updates.find(u => u.id === p.id) || {}) }))
    expect(sortPeople(after).map(p => p.id)).toEqual(['a', 'c', 'b'])
  })
  it('已經在頭或尾、找不到成員、方向不對 → 不動(空陣列)', () => {
    const group = [P('a', 'A', 'designer', 10), P('b', 'B', 'designer', 20)]
    expect(reorderGroup(group, 'a', -1)).toEqual([])
    expect(reorderGroup(group, 'b', 1)).toEqual([])
    expect(reorderGroup(group, 'zzz', 1)).toEqual([])
    expect(reorderGroup(group, 'a', 0)).toEqual([])
    expect(reorderGroup([], 'a', 1)).toEqual([])
  })
  it('順序有重複值也能整理乾淨(整組重新編號)', () => {
    const group = [P('a', 'Abe', 'designer', 10), P('b', 'Bob', 'designer', 10), P('c', 'Cat', 'designer', 10)]
    const u = reorderGroup(group, 'b', 1) // 依姓名 Abe, Bob, Cat → Bob 往後 → Abe, Cat, Bob
    const after = group.map(p => ({ ...p, ...(u.find(x => x.id === p.id) || {}) }))
    expect(sortPeople(after).map(p => p.id)).toEqual(['a', 'c', 'b'])
  })
})

describe('部門工作室 / 團隊區塊套用同一個順序', () => {
  it('buildTeamHighlights 依主管設定的順序，不再固定依姓名', () => {
    const people = [P('a', 'Abe', 'designer', 20), P('b', 'Bob', 'designer', 10), P('p', 'Amy', 'planner', 5)]
    const r = buildTeamHighlights({ people, projects: [], today: '2026-12-01' })
    expect(r.map(x => x.person.id)).toEqual(['b', 'a', 'p'])
  })
})

import { designerNameOrder, plannerNameOrder, nameRank, sortByNameOrder } from '../../src/utils/peopleOrder.js'

describe('用名字順序排序(給只有使用者帳號的頁面)', () => {
  const people = [P('a', 'Abe', 'designer', 30), P('b', 'Bob', 'designer', 10), P('p', 'Amy', 'planner', 20), P('q', 'Zed', 'planner', 10), P('c', 'Cat', 'designer')]
  it('設計師、Planner 各自的姓名順序，依人員管理設定的順序', () => {
    expect(designerNameOrder(people)).toEqual(['Bob', 'Abe', 'Cat'])
    expect(plannerNameOrder(people)).toEqual(['Zed', 'Amy'])
    expect(designerNameOrder(undefined)).toEqual([])
  })
  it('nameRank：不分大小寫與前後空白；不在清單回傳 Infinity', () => {
    expect(nameRank(' bob ', ['Bob', 'Abe'])).toBe(0)
    expect(nameRank('ABE', ['Bob', 'Abe'])).toBe(1)
    expect(nameRank('Nobody', ['Bob'])).toBe(Infinity)
    expect(nameRank('x', undefined)).toBe(Infinity)
  })
  it('sortByNameOrder：清單內照順序，清單外排後面(彼此依姓名)；不改動原陣列', () => {
    const users = [{ displayName: 'Cat' }, { displayName: 'Zoe' }, { displayName: 'Abe' }, { displayName: 'Bob' }, { displayName: 'Ann' }]
    const r = sortByNameOrder(users, u => u.displayName, ['Bob', 'Abe', 'Cat'])
    expect(r.map(u => u.displayName)).toEqual(['Bob', 'Abe', 'Cat', 'Ann', 'Zoe'])
    expect(users.map(u => u.displayName)).toEqual(['Cat', 'Zoe', 'Abe', 'Bob', 'Ann'])
  })
  it('沒有順序清單時依姓名；沒資料不會噴錯', () => {
    expect(sortByNameOrder([{ n: 'b' }, { n: 'a' }], x => x.n, []).map(x => x.n)).toEqual(['a', 'b'])
    expect(sortByNameOrder(undefined, x => x, [])).toEqual([])
  })
})
