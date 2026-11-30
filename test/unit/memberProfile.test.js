import { describe, it, expect } from 'vitest'
import { upcomingSchedule, ownedCategories, memberNewProducts, memberRegions, cardSummary, memberWeekRequests } from '../../src/utils/memberProfile.js'

const today = '2026-12-01'

describe('upcomingSchedule — 近期行程', () => {
  const leaves = [
    { id: 'a', personId: 'p1', type: '病假', startDate: '2026-11-30', endDate: '2026-12-03' }, // 進行中
    { id: 'b', personId: 'p1', type: '出差', startDate: '2026-12-10', endDate: '2026-12-12' },
    { id: 'c', personId: 'p1', type: '特休', startDate: '2026-11-01', endDate: '2026-11-05' }, // 已結束
    { id: 'd', personId: 'p1', type: '特休', startDate: '2027-03-01', endDate: '2027-03-02' }, // 太久以後
    { id: 'e', personId: 'p2', type: '特休', startDate: '2026-12-02', endDate: '2026-12-02' }, // 別人
  ]
  const outings = [{ id: 'o', personId: 'p1', date: '2026-12-01' }, { id: 'o2', personId: 'p1', date: '2026-11-20' }]

  it('只列這個人、今天起 60 天內、還沒結束的；依開始日期排', () => {
    const r = upcomingSchedule({ personId: 'p1', leaves, outings, today })
    expect(r.map(x => x.key)).toEqual(['l-a', 'o-o', 'l-b'])
  })
  it('不顯示假別原因(病假也只說「休息」)，出差是工作行程所以說「出差」', () => {
    const r = upcomingSchedule({ personId: 'p1', leaves, outings, today })
    expect(r[0]).toMatchObject({ kind: 'rest', label: '休息', range: '11/30–12/3', current: true })
    expect(r.find(x => x.key === 'l-b')).toMatchObject({ kind: 'travel', label: '出差', range: '12/10–12/12', current: false })
    expect(JSON.stringify(r)).not.toContain('病假')
  })
  it('外出只有日期，今天的算進行中', () => {
    expect(upcomingSchedule({ personId: 'p1', outings, today }).map(x => x.range)).toEqual(['12/1'])
  })
  it('最多 limit 筆；沒資料、沒人不會噴錯', () => {
    expect(upcomingSchedule({ personId: 'p1', leaves, outings, today, limit: 2 })).toHaveLength(2)
    expect(upcomingSchedule({ personId: '', leaves, today })).toEqual([])
    expect(upcomingSchedule({ personId: 'p1', today })).toEqual([])
  })
})

describe('ownedCategories / memberNewProducts — 設計師的負責範圍', () => {
  const o = (name, email = '') => ({ name, email })
  const docs = [
    { id: 'a', line: 'consumer', category: 'internal-ssd', sub: 'pcie-m2', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
    { id: 'b', line: 'consumer', category: 'dashcam', sub: '', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
    { id: 'c', line: 'consumer', category: 'usb', sub: 'usb32', owners: [o('Sherry')], status: 'active' },
    { id: 'd', line: 'consumer', category: 'external-hard-drive', sub: 'x-sjc', owners: [o('Yuna')], status: 'to_remove' },
  ]
  const yuna = { id: 'p-yuna', name: 'Yuna' }

  it('列出他負責的分類(子分類接在後面)，預計刪除的不算，依名稱排序', () => {
    const r = ownedCategories(yuna, docs, { email: 'yuna@g.com' })
    expect(r.map(x => x.text)).toEqual(['內接式固態硬碟 › PCIe M.2固態硬碟', '行車記錄器'])
  })
  it('沒有登入信箱時用名字對', () => {
    expect(ownedCategories(yuna, docs).map(x => x.id).sort()).toEqual(['a', 'b'])
    expect(ownedCategories({ name: 'Nobody' }, docs)).toEqual([])
  })
  it('新品：只列對到他、還沒上線的，預計上線日近的在前', () => {
    const products = [
      { id: '1', model: 'A', line: 'consumer', category: 'dashcam', stage: 'design', launchDate: '2026-12-20' },
      { id: '2', model: 'B', line: 'consumer', category: 'dashcam', stage: 'live', launchDate: '2026-11-01' }, // 已上線
      { id: '3', model: 'C', line: 'consumer', category: 'usb', sub: 'usb32', stage: 'design', launchDate: '2026-12-01' }, // Sherry 的
      { id: '4', model: 'D', line: 'consumer', category: 'dashcam', stage: 'rd', launchDate: '2026-12-05' },
    ]
    expect(memberNewProducts(yuna, products, docs, { email: 'yuna@g.com' }).map(p => p.model)).toEqual(['D', 'A'])
    expect(memberNewProducts(yuna, undefined, docs)).toEqual([])
  })
})

describe('memberRegions — Planner 負責的地區', () => {
  const people = [
    { id: 'p-ash', name: 'Ashley', role: 'planner' },
    { id: 'p-rac', name: 'Rachel', role: 'planner' },
    { id: 'd1', name: 'Yuna', role: 'designer' },
  ]
  it('沒有每年設定時用預設(HQ、US 是 Ashley，TW、CN 是 Rachel)', () => {
    expect(memberRegions(people[0], {}, people, [2026, 2027])).toEqual(['HQ', 'US'])
    expect(memberRegions(people[1], {}, people, [2026, 2027])).toEqual(['TW', 'CN'])
  })
  it('今年與明年取聯集：HQ 明年換人，Ashley 因為今年還是 HQ 所以仍列出，Rachel 明年多了 HQ', () => {
    const cfg = { 2027: { hq: ['p-rac'] } }
    expect(memberRegions(people[0], cfg, people, [2026, 2027])).toEqual(['HQ', 'US']) // 2026 預設還是 Ashley
    expect(memberRegions(people[1], cfg, people, [2027])).toEqual(['HQ', 'TW', 'CN']) // 依固定的地區順序
  })
  it('不是 Planner(設計師)回傳空陣列；沒資料不會噴錯', () => {
    expect(memberRegions(people[2], {}, people, [2026])).toEqual([])
    expect(memberRegions(undefined, undefined, undefined, undefined)).toEqual([])
  })
})

describe('cardSummary(工作室同仁卡片摘要)', () => {
  const designer = { id: 'd', role: 'designer', name: 'Yuna' }
  const planner = { id: 'p', role: 'planner', name: 'Rachel' }
  const items = [
    { id: '1', name: 'CES', ongoing: true, startDate: '2026-11-01', endDate: '2026-12-01' },
    { id: '2', name: 'MWC', ongoing: true, startDate: '2026-11-05', endDate: '2026-12-02' },
    { id: '3', name: 'Computex', ongoing: false, startDate: '2027-05-01', endDate: '2027-05-04' },
  ]
  it('有進行中的專案：取第一個，並標出其餘件數', () => {
    const r = cardSummary({ person: designer, items })
    expect(r.work).toEqual({ kind: 'ongoing', name: 'CES', when: '', more: 1 })
  })
  it('沒有進行中就列最近要開始的專案(含日期)；什麼都沒有是 none', () => {
    expect(cardSummary({ person: designer, items: [items[2]] }).work).toMatchObject({ kind: 'next', name: 'Computex', when: '5/1–5/4' })
    expect(cardSummary({ person: designer, items: [] }).work.kind).toBe('none')
    expect(cardSummary({}).work.kind).toBe('none')
  })
  it('設計師的範圍是產品分類(最多 2 個，其餘「等 N 項」)，Planner 是地區', () => {
    const categories = [{ id: 'a', text: 'SSD' }, { id: 'b', text: '記憶卡' }, { id: 'c', text: 'DRAM' }]
    expect(cardSummary({ person: designer, profile: { categories } }).scope).toBe('SSD、記憶卡 等 3 項')
    expect(cardSummary({ person: designer, profile: { categories: categories.slice(0, 1) } }).scope).toBe('SSD')
    expect(cardSummary({ person: planner, profile: { regions: ['HQ', 'TW'] } }).scope).toBe('HQ・TW')
  })
  it('提醒：新品件數、本月輪值、下一次休假(進行中的不算下一次)', () => {
    const profile = {
      newProducts: [{}, {}], newProductsAll: false,
      rotation: [{ current: true, tracks: ['Transcend Info', 'IG'] }, { current: false, tracks: ['工控 DM'] }],
      schedule: [{ current: true, label: '休息', range: '11/30' }, { current: false, label: '出差', range: '12/5–12/9' }],
    }
    expect(cardSummary({ person: designer, profile }).chips).toEqual(['新品 2 項', '本月輪值 Transcend Info、IG', '出差 12/5–12/9'])
    expect(cardSummary({ person: planner, profile: { newProducts: [{}], newProductsAll: true } }).chips).toEqual(['新品 1 項(全部)'])
    expect(cardSummary({ person: designer, profile: {} }).chips).toEqual([])
  })
})

describe('memberWeekRequests(本週需求件數)', () => {
  const today = '2026-12-02' // 週三，本週 11/30(一)~12/6(日)
  const person = { id: 'd', name: 'Yuna', role: 'designer' }
  const mk = (o) => ({ id: Math.random().toString(36).slice(2), status: 'in_progress', assignedDesigners: ['yuna@x.com'], ...o })
  it('只算指派給他、還沒結案、交期在本週的；已逾期的另外計', () => {
    const reqs = [
      mk({ dueDate: '2026-12-03' }), mk({ dueDate: '2026-12-06' }), // 本週 2 件
      mk({ dueDate: '2026-12-07' }), // 下週不算
      mk({ dueDate: '2026-11-28' }), // 逾期
      mk({ dueDate: '2026-12-04', status: 'completed' }), // 已結案不算
      mk({ dueDate: '2026-12-04', assignedDesigners: ['other@x.com'] }), // 別人的
      mk({ dueDate: '2026-12-04', assignedDesigners: [], assignedDesignersNames: ['Yuna'] }), // 靠名稱對到
    ]
    expect(memberWeekRequests(person, reqs, { email: 'YUNA@x.com', today })).toEqual({ due: 3, overdue: 1 })
  })
  it('沒有需求或沒給 today 時是 0', () => {
    expect(memberWeekRequests(person, [], { email: 'yuna@x.com', today })).toEqual({ due: 0, overdue: 0 })
    expect(memberWeekRequests(person, [mk({ dueDate: '2026-12-03' })], { email: 'yuna@x.com' })).toEqual({ due: 0, overdue: 0 })
  })
  it('cardSummary 帶出 week；沒有資料(非主管)時是 null', () => {
    expect(cardSummary({ person, profile: { weekReq: { due: 2, overdue: 1 } } }).week).toEqual({ due: 2, overdue: 1 })
    expect(cardSummary({ person, profile: {} }).week).toBeNull()
  })
})
