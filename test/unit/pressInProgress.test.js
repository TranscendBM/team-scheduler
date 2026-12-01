import { describe, it, expect } from 'vitest'
import { pressDueStatus, pressCategoryLabel } from '../../src/utils/pressInProgress'

describe('pressDueStatus', () => {
  const today = '2026-12-01'
  it('沒排日期回 null', () => expect(pressDueStatus('', today)).toBeNull())
  it('過期算逾期並帶天數', () => expect(pressDueStatus('2026-11-28', today)).toMatchObject({ tone: 'overdue', days: 3, label: '逾期 3 天' }))
  it('今天與 3 天內是即將', () => {
    expect(pressDueStatus('2026-12-01', today).label).toBe('今天發送')
    expect(pressDueStatus('2026-12-04', today)).toMatchObject({ tone: 'soon', label: '3 天後發送' })
  })
  it('超過 3 天沒有標籤', () => expect(pressDueStatus('2026-12-10', today)).toMatchObject({ tone: 'normal', label: '' }))
})

describe('pressCategoryLabel', () => {
  it('對應中文，未知類別原樣顯示', () => {
    expect(pressCategoryLabel('brand')).toBe('品牌')
    expect(pressCategoryLabel('zzz')).toBe('zzz')
  })
})
