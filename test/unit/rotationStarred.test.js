import { describe, it, expect } from 'vitest'
import { memberRotation, memberStarredRequests } from '../../src/utils/memberProfile.js'
import { buildUpNext } from '../../src/utils/upNext.js'

const o = (name, email = '') => ({ name, email })

describe('memberRotation — 設計輪值', () => {
  const docs = [
    { id: '2026-12', transcendInfo: [o('Tingwei', 't@g.com')], ig: [o('Yuna')], industrialDm: [o('Tingwei')] },
    { id: '2027-01', transcendInfo: [o('Sherry')], ig: [o('Tingwei')], industrialDm: [] },
    { id: '2027-03', transcendInfo: [o('Tingwei')], ig: [], industrialDm: [] }, // 超過三個月
    { id: '2026-11', transcendInfo: [o('Tingwei')], ig: [], industrialDm: [] }, // 上個月
  ]
  const ting = { name: 'Tingwei' }

  it('本月起三個月、有輪到他的月份才列(跨年也對)，每月列出他負責的線', () => {
    const r = memberRotation(ting, docs, { email: 't@g.com', todayMonth: '2026-12' })
    expect(r.map(x => x.month)).toEqual(['2026-12', '2027-01'])
    expect(r[0]).toMatchObject({ label: '12 月', current: true, tracks: ['Transcend Info', '工控 DM'] })
    expect(r[1]).toMatchObject({ label: '1 月', current: false, tracks: ['IG'] })
  })
  it('不含過去的月份與三個月以外的月份', () => {
    const r = memberRotation(ting, docs, { todayMonth: '2026-12' })
    expect(r.some(x => x.month === '2026-11' || x.month === '2027-03')).toBe(false)
  })
  it('登入信箱對不到時用名字對；別人的輪值不列', () => {
    expect(memberRotation({ name: 'Yuna' }, docs, { todayMonth: '2026-12' }).map(x => x.tracks)).toEqual([['IG']])
    expect(memberRotation({ name: 'Nobody' }, docs, { todayMonth: '2026-12' })).toEqual([])
  })
  it('months 可調；沒資料不會噴錯', () => {
    expect(memberRotation(ting, docs, { todayMonth: '2026-12', months: 1 })).toHaveLength(1)
    expect(memberRotation(ting, undefined, { todayMonth: '2026-12' })).toEqual([])
    expect(memberRotation(undefined, docs, { todayMonth: '2026-12' })).toEqual([])
  })
})

describe('memberStarredRequests — 標星號的客製化需求', () => {
  const today = '2026-12-01'
  const mk = (x) => ({ id: 'r', projectName: '專案', status: 'in_progress', important: true, assignedDesigners: ['t@g.com'], assignedDesignersNames: ['Tingwei'], dueDate: '2026-12-10', region: 'US', ...x })
  const ting = { name: 'Tingwei' }

  it('只列有星號、指派給他、還沒結案的(已發稿、設計中、設計確認中)', () => {
    const reqs = [
      mk({ id: 'a' }),
      mk({ id: 'b', important: false }), // 沒星號
      mk({ id: 'c', status: 'completed' }), // 已結案
      mk({ id: 'd', status: 'pending' }), // 還在審核
      mk({ id: 'e', assignedDesigners: ['y@g.com'], assignedDesignersNames: ['Yuna'] }), // 別人的
      mk({ id: 'f', status: 'reviewing' }),
    ]
    expect(memberStarredRequests(ting, reqs, { email: 't@g.com', today }).map(r => r.id).sort()).toEqual(['a', 'f'])
  })
  it('信箱對不到(換過 Gmail)時，用指派當時存的顯示名稱對', () => {
    const r = memberStarredRequests(ting, [mk({ assignedDesigners: ['old@g.com'] })], { email: 'new@g.com', today })
    expect(r).toHaveLength(1)
  })
  it('交期近的在前、沒交期的排最後；逾期天數跟需求總表同一套(交期隔天才算逾期，設計確認中不算)', () => {
    const r = memberStarredRequests(ting, [
      mk({ id: 'late', dueDate: '2026-11-25' }),
      mk({ id: 'none', dueDate: '' }),
      mk({ id: 'soon', dueDate: '2026-12-02' }),
      mk({ id: 'rev', status: 'reviewing', dueDate: '2026-11-20' }),
    ], { email: 't@g.com', today })
    expect(r.map(x => x.id)).toEqual(['rev', 'late', 'soon', 'none'])
    expect(r.find(x => x.id === 'late').late).toBe(6)
    expect(r.find(x => x.id === 'rev').late).toBe(0)
  })
  it('沒資料、沒人不會噴錯', () => {
    expect(memberStarredRequests(ting, undefined, { email: 't@g.com', today })).toEqual([])
    expect(memberStarredRequests(undefined, [mk({})], { today })).toEqual([])
  })
})

describe('接下來 — 輪值與星號', () => {
  const today = '2026-12-01'
  it('輪值列入：本月是進行中，下個月先預告', () => {
    const r = buildUpNext({ today, rotation: [{ month: '2026-12', label: '12 月', current: true, tracks: ['Transcend Info', 'IG'] }, { month: '2027-01', label: '1 月', current: false, tracks: ['工控 DM'] }] })
    expect(r[0]).toMatchObject({ tag: '輪值', title: 'Transcend Info、IG', when: '本月', tone: 'now', link: '/projects/design?tab=rotation' })
    expect(r[1]).toMatchObject({ tag: '輪值', title: '工控 DM', when: '1 月', tone: 'normal' })
  })
  it('標了星號的發稿，標題不顯示 ★(星號只有主管看得到)', () => {
    const r = buildUpNext({ today, assignedRequests: [{ id: 'r', projectName: '重要案', status: 'assigned', dueDate: '2026-12-05', important: true }, { id: 's', projectName: '一般案', status: 'assigned', dueDate: '2026-12-06' }] })
    expect(r.map(x => x.title)).toEqual(['重要案', '一般案'])
  })
  it('沒有 rotation 參數時行為不變', () => {
    expect(buildUpNext({ today })).toEqual([])
  })
})
