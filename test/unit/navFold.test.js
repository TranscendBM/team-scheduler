import { describe, it, expect } from 'vitest'
import { PAGES, PAGE_BY_KEY, canAccess, isNavVisible, ADJUSTABLE_PAGES } from '../../src/utils/pages'

// 側邊選單實際用的判斷：先看選單是否列出，再看這個人有沒有權限
const navKeysFor = (perms, role) => PAGES
  .filter(p => isNavVisible(p, k => canAccess(perms, k, role)) && canAccess(perms, p.key, role))
  .map(p => p.key)

describe('提交需求的入口收進「我的需求」', () => {
  it('提交需求標記 foldInto: my-requests，頁面本身與權限開關都還在', () => {
    expect(PAGE_BY_KEY['request/new'].foldInto).toBe('my-requests')
    expect(PAGE_BY_KEY['request/new'].path).toBe('/request/new')
    expect(ADJUSTABLE_PAGES.map(p => p.key)).toContain('request/new')
    expect(ADJUSTABLE_PAGES.map(p => p.key)).toContain('my-requests')
  })

  it('Planner 與他部門申請人(預設兩者都有權限)：選單只剩「我的需求」', () => {
    for (const role of ['planner', 'requester']) {
      const nav = navKeysFor({}, role)
      expect(nav).toContain('my-requests')
      expect(nav).not.toContain('request/new')
    }
  })

  it('主管兩個都有權限，選單同樣只列「我的需求」', () => {
    const nav = navKeysFor({}, 'manager')
    expect(nav).toContain('my-requests')
    expect(nav).not.toContain('request/new')
  })

  it('有提交權限、但沒有「我的需求」權限的人：選單照常列出「提交需求」，不會進不去', () => {
    const perms = { 'my-requests': { planner: false } }
    const nav = navKeysFor(perms, 'planner')
    expect(nav).not.toContain('my-requests')
    expect(nav).toContain('request/new')
  })

  it('沒有提交權限的人，選單和按鈕權限都沒有(canAccess 為 false)', () => {
    const perms = { 'request/new': { planner: false } }
    expect(canAccess(perms, 'request/new', 'planner')).toBe(false)
    expect(navKeysFor(perms, 'planner')).not.toContain('request/new')
    expect(navKeysFor(perms, 'planner')).toContain('my-requests')
  })

  it('設計師預設兩者都沒有：什麼都不列，沒有按鈕', () => {
    const nav = navKeysFor({}, 'designer')
    expect(nav).not.toContain('request/new')
    expect(nav).not.toContain('my-requests')
  })
})

describe('isNavVisible', () => {
  it('hideInNav 永遠不列；沒有 foldInto 的頁面照常列', () => {
    expect(isNavVisible({ key: 'x', hideInNav: true }, () => false)).toBe(false)
    expect(isNavVisible({ key: 'y' }, () => false)).toBe(true)
    expect(isNavVisible(PAGE_BY_KEY['requests'], () => true)).toBe(true)
  })
  it('foldInto 的頁面：收進去的那一頁看得到才隱藏', () => {
    const p = { key: 'a', foldInto: 'b' }
    expect(isNavVisible(p, k => k === 'b')).toBe(false)
    expect(isNavVisible(p, () => false)).toBe(true)
  })
})

describe('設計師儀表板已移除(由「我的儀表板」的部門工作室取代)', () => {
  it('頁面登錄表裡沒有 dashboard，也不會出現在權限矩陣', () => {
    expect(PAGES.map(p => p.key)).not.toContain('dashboard')
    expect(PAGE_BY_KEY['dashboard']).toBeUndefined()
    expect(canAccess({}, 'dashboard', 'manager')).toBe(false)
    expect(ADJUSTABLE_PAGES.map(p => p.key)).not.toContain('dashboard')
  })
})
