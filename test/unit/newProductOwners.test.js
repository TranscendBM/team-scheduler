import { describe, it, expect } from 'vitest'
import { ownersForProduct, subChoicesFor, isOwnerMe } from '../../src/utils/productLineOwners.js'
import { buildUpNext } from '../../src/utils/upNext.js'

const o = (name, email = '') => ({ name, email })
// 仿真實資料：內接式固態硬碟各子分類由不同設計師負責；行車記錄器整類由 Yuna 負責；JetDrive 預計刪除
const docs = [
  { id: 'a', line: 'consumer', category: 'internal-ssd', sub: 'ssd-25', owners: [o('Sherry', 'sherry@g.com')], status: 'active' },
  { id: 'b', line: 'consumer', category: 'internal-ssd', sub: 'pcie-m2', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
  { id: 'c', line: 'consumer', category: 'internal-ssd', sub: 'sata-m2', owners: [o('Tingwei', 'tingwei@g.com')], status: 'active' },
  { id: 'd', line: 'consumer', category: 'internal-ssd', sub: 'x-jetdrive', owners: [o('Sherry'), o('Yuna')], status: 'to_remove' },
  { id: 'e', line: 'consumer', category: 'dashcam', sub: '', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
  { id: 'f', line: 'consumer', category: 'usb', sub: 'usb32', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
  { id: 'g', line: 'consumer', category: 'usb', sub: 'usb20', owners: [o('Yuna', 'yuna@g.com')], status: 'active' },
]
const names = (r) => r.owners.map(x => x.name)

describe('ownersForProduct — 新品對應負責設計師', () => {
  it('有填子分類 → 對到那一列的設計師', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'internal-ssd', sub: 'sata-m2' }, docs)
    expect(names(r)).toEqual(['Tingwei'])
    expect(r).toMatchObject({ ambiguous: false, source: 'sub' })
  })
  it('整個分類只有一列 → 直接用那一列，不需要子分類', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'dashcam' }, docs)
    expect(names(r)).toEqual(['Yuna'])
    expect(r).toMatchObject({ ambiguous: false, source: 'category' })
  })
  it('各子分類由不同設計師負責、新品沒填子分類 → 合併所有人，並標記 ambiguous(請編輯新品選子分類)', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'internal-ssd' }, docs)
    expect(names(r).sort()).toEqual(['Sherry', 'Tingwei', 'Yuna'])
    expect(r.ambiguous).toBe(true)
  })
  it('各子分類其實都是同一位設計師 → 不算 ambiguous，直接對到', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'usb' }, docs)
    expect(names(r)).toEqual(['Yuna'])
    expect(r.ambiguous).toBe(false)
  })
  it('「預計刪除」的列不算(JetDrive 的 Sherry、Yuna 不會被當成這個分類的負責人)', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'internal-ssd', sub: 'x-jetdrive' }, docs)
    expect(r.source).not.toBe('sub') // 找不到有效的列 → 退回合併
    expect(names(r).sort()).toEqual(['Sherry', 'Tingwei', 'Yuna'])
  })
  it('子分類填了但那一列沒有負責人資料 → 退回整類或合併，不會變成沒人', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'dashcam', sub: 'no-such' }, docs)
    expect(names(r)).toEqual(['Yuna'])
  })
  it('分類完全沒有負責人資料 → 空，source none', () => {
    expect(ownersForProduct({ line: 'embedded', category: 'ssd' }, docs)).toEqual({ owners: [], ambiguous: false, source: 'none' })
    expect(ownersForProduct(undefined, docs).owners).toEqual([])
    expect(ownersForProduct({ line: 'consumer', category: 'usb' }, undefined).owners).toEqual([])
  })
  it('同一位設計師重複出現只算一次(以信箱或名字去重)', () => {
    const r = ownersForProduct({ line: 'consumer', category: 'usb' }, docs)
    expect(r.owners).toHaveLength(1)
  })
})

describe('subChoicesFor — 新品表單的子分類選項', () => {
  it('子分類由不同設計師負責 → needed，並列出每個子分類的負責人(不含預計刪除的)', () => {
    const { choices, needed } = subChoicesFor('consumer', 'internal-ssd', docs)
    expect(needed).toBe(true)
    expect(choices.map(c => c.sub).sort()).toEqual(['pcie-m2', 'sata-m2', 'ssd-25'])
    expect(choices.find(c => c.sub === 'pcie-m2').owners[0].name).toBe('Yuna')
  })
  it('子分類都是同一位、或整類有一列 → 不需要選', () => {
    expect(subChoicesFor('consumer', 'usb', docs).needed).toBe(false)
    expect(subChoicesFor('consumer', 'dashcam', docs).needed).toBe(false)
    expect(subChoicesFor('embedded', 'ssd', docs)).toEqual({ choices: [], needed: false })
  })
})

describe('isOwnerMe — 這位負責人是不是我', () => {
  it('登入信箱相同(不分大小寫)', () => {
    expect(isOwnerMe(o('Tingwei', 'Tingwei@G.com'), { email: 'tingwei@g.com', names: [] })).toBe(true)
    expect(isOwnerMe(o('Tingwei', 'tingwei@g.com'), { email: 'yuna@g.com', names: ['Yuna'] })).toBe(false)
  })
  it('負責人資料只有名字、沒有信箱時，用名字對(整個英文單字相同才算)', () => {
    expect(isOwnerMe(o('Sherry'), { email: 'x@g.com', names: ['Sherry'] })).toBe(true)
    expect(isOwnerMe(o('Tingwei'), { email: 'x@g.com', names: ['Tingwei Chen'] })).toBe(true)
    expect(isOwnerMe(o('Yuna'), { email: 'x@g.com', names: ['Yunatsao'] })).toBe(false)
    expect(isOwnerMe(o('Sherry'), { email: 'x@g.com', names: ['Yuna', undefined, ''] })).toBe(false)
  })
  it('信箱改過(Gmail 換過)但名字還對得上也算我；什麼都沒有就不是', () => {
    expect(isOwnerMe(o('Abby', 'old@g.com'), { email: 'new@g.com', names: ['Abby'] })).toBe(true)
    expect(isOwnerMe(o(''), { email: 'x@g.com', names: ['Abby'] })).toBe(false)
    expect(isOwnerMe(undefined, {})).toBe(false)
  })
})

describe('接下來 — 我負責的新品', () => {
  const today = '2026-12-01'
  const mk = (o2) => ({ id: 'p1', model: 'MTE999', line: 'consumer', category: 'internal-ssd', stage: 'rd', launchDate: '', ...o2 })

  it('設計中、設計確認階段的新品會出現，顯示階段名稱', () => {
    const r = buildUpNext({ today, newProducts: [mk({ stage: 'design' }), mk({ id: 'p2', model: 'ESD999', stage: 'design_confirm' })] })
    expect(r.map(x => x.title).sort()).toEqual(['ESD999', 'MTE999'])
    expect(r.find(x => x.title === 'MTE999')).toMatchObject({ tag: '新品', when: '設計中', tone: 'now', link: '/new-products?open=p1' })
  })
  it('還在收通知、準備文案的先不佔位置，除非預計上線日逾期或 7 天內', () => {
    expect(buildUpNext({ today, newProducts: [mk({ stage: 'rd' }), mk({ id: 'p2', stage: 'copy', launchDate: '2027-02-01' })] })).toEqual([])
    const urgent = buildUpNext({ today, newProducts: [mk({ stage: 'copy', launchDate: '2026-12-04' })] })
    expect(urgent[0]).toMatchObject({ tone: 'soon', when: '3 天後上線' })
  })
  it('預計上線日已過 → 逾期置頂', () => {
    const r = buildUpNext({
      today, newProducts: [mk({ stage: 'design', launchDate: '2026-11-28' })],
      assignedRequests: [{ id: 'r', projectName: '一般發稿', status: 'assigned', dueDate: '2026-12-10' }],
    })
    expect(r[0]).toMatchObject({ title: 'MTE999', tone: 'overdue', when: '逾期 3 天' })
  })
  it('沒有新品參數時行為不變', () => {
    expect(buildUpNext({ today })).toEqual([])
  })
})
