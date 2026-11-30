import { describe, it, expect } from 'vitest'
import { BADGE_GROUPS, badgeGroupKey, groupBadges } from '../../src/utils/badges'
import { MATERIAL_PATHS } from '../../src/components/MaterialIcon'

describe('紀念章分類', () => {
  it('季節 KV 與未知類型歸在設計，其餘各自一類', () => {
    expect(badgeGroupKey('tradeshow')).toBe('tradeshow')
    expect(badgeGroupKey('event')).toBe('event')
    expect(badgeGroupKey('award')).toBe('award')
    expect(badgeGroupKey('design')).toBe('design')
    expect(badgeGroupKey('seasonal_kv')).toBe('design')
    expect(badgeGroupKey('whatever')).toBe('design')
  })

  it('依固定順序(展覽、活動、報獎、設計)分組，沒有章的分類不出現，組內維持原順序', () => {
    const badges = [
      { id: '1', type: 'award', name: 'A1' },
      { id: '2', type: 'tradeshow', name: 'T1' },
      { id: '3', type: 'seasonal_kv', name: 'D1' },
      { id: '4', type: 'tradeshow', name: 'T2' },
      { id: '5', type: 'design', name: 'D2' },
    ]
    const groups = groupBadges(badges)
    expect(groups.map(g => g.key)).toEqual(['tradeshow', 'award', 'design'])
    expect(groups[0].badges.map(b => b.id)).toEqual(['2', '4'])
    expect(groups[2].badges.map(b => b.id)).toEqual(['3', '5'])
  })

  it('沒有章時回傳空陣列', () => {
    expect(groupBadges([])).toEqual([])
    expect(groupBadges(undefined)).toEqual([])
  })

  it('每個分類都有對應的 Material 圖示', () => {
    for (const g of BADGE_GROUPS) expect(MATERIAL_PATHS[g.icon], g.key).toBeTruthy()
  })
})
