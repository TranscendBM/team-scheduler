import { describe, it, expect } from 'vitest'
import { hasNewProductPlanner, isNewProductPlanner, plannerNewProducts, plannerConfigOf } from '../../src/utils/newProductPlanner'

const cfg = { email: 'shinpei@transcend-info.com', name: 'Shinpei' }

describe('hasNewProductPlanner', () => {
  it('沒設定、空白都算沒有', () => {
    expect(hasNewProductPlanner(null)).toBe(false)
    expect(hasNewProductPlanner({})).toBe(false)
    expect(hasNewProductPlanner({ email: ' ', name: '' })).toBe(false)
    expect(hasNewProductPlanner(cfg)).toBe(true)
    expect(hasNewProductPlanner({ name: 'Shinpei' })).toBe(true)
  })
})

describe('isNewProductPlanner', () => {
  it('信箱相同或名字相同就算是他(不分大小寫)', () => {
    expect(isNewProductPlanner(cfg, { email: 'SHINPEI@transcend-info.com', names: [] })).toBe(true)
    expect(isNewProductPlanner(cfg, { email: '', names: ['shinpei'] })).toBe(true)
    expect(isNewProductPlanner(cfg, { email: 'x@y.com', names: ['Shinpei Tanaka'] })).toBe(true)
  })
  it('別人、沒設定都不是', () => {
    expect(isNewProductPlanner(cfg, { email: 'rachel@transcend-info.com', names: ['Rachel'] })).toBe(false)
    expect(isNewProductPlanner(null, { email: 'shinpei@transcend-info.com', names: ['Shinpei'] })).toBe(false)
    expect(isNewProductPlanner({ email: '', name: '' }, { names: [''] })).toBe(false)
  })
  it('換人後原本的人不再是負責人', () => {
    const next = { email: 'rachel@transcend-info.com', name: 'Rachel' }
    expect(isNewProductPlanner(next, { email: 'shinpei@transcend-info.com', names: ['Shinpei'] })).toBe(false)
    expect(isNewProductPlanner(next, { email: 'rachel@transcend-info.com', names: ['Rachel'] })).toBe(true)
  })
})

describe('plannerNewProducts', () => {
  const list = [
    { id: 'a', model: 'A', stage: 'design', launchDate: '2026-12-20' },
    { id: 'b', model: 'B', stage: 'copy', launchDate: '2026-12-05' },
    { id: 'c', model: 'C', stage: 'live', launchDate: '2026-11-01' },
    { id: 'd', model: 'D', stage: 'rd', launchDate: '' },
  ]
  it('全部進行中的新品(不分產品線負責人)，上線日近的在前；已上線只計件數', () => {
    const r = plannerNewProducts(list)
    expect(r.active.map(p => p.id)).toEqual(['b', 'a', 'd'])
    expect(r.liveCount).toBe(1)
  })
  it('空資料', () => {
    expect(plannerNewProducts(undefined)).toEqual({ active: [], liveCount: 0 })
  })
})

describe('plannerConfigOf', () => {
  it('取出 email 與名字，清除時兩個都空', () => {
    expect(plannerConfigOf({ email: ' a@b.com ', name: ' Ann ' })).toEqual({ email: 'a@b.com', name: 'Ann' })
    expect(plannerConfigOf(null)).toEqual({ email: '', name: '' })
  })
})
