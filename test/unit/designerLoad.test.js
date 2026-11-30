import { describe, it, expect } from 'vitest'
import { loadItems, loadScore, waitingCount, loadLevel, STAR_WEIGHT, LOAD_STATUSES } from '../../src/utils/designerLoad.js'

const mk = (o) => ({ id: 'r', status: 'in_progress', assignedDesigners: ['d@g.com'], ...o })

describe('設計師 loading 的算法', () => {
  it('只算已發稿、設計中；設計確認中、待審核、已結案都不算', () => {
    expect(LOAD_STATUSES).toEqual(['assigned', 'in_progress'])
    const reqs = ['assigned', 'in_progress', 'reviewing', 'pending', 'rejected', 'completed'].map(status => mk({ id: status, status }))
    expect(loadItems(reqs, 'd@g.com').map(r => r.id).sort()).toEqual(['assigned', 'in_progress'])
  })
  it('只算指派給這位設計師的；多位設計師共同負責各算各的', () => {
    const reqs = [mk({ id: 'a' }), mk({ id: 'b', assignedDesigners: ['x@g.com'] }), mk({ id: 'c', assignedDesigners: ['x@g.com', 'd@g.com'] })]
    expect(loadItems(reqs, 'd@g.com').map(r => r.id).sort()).toEqual(['a', 'c'])
  })
  it('標星號的案件加乘：一般算 1、星號算 STAR_WEIGHT', () => {
    expect(STAR_WEIGHT).toBe(2)
    expect(loadScore([mk({}), mk({ id: '2' })])).toBe(2)
    expect(loadScore([mk({ important: true }), mk({ id: '2' })])).toBe(STAR_WEIGHT + 1)
    expect(loadScore([])).toBe(0)
    expect(loadScore(undefined)).toBe(0)
  })
  it('設計確認中的星號案件也不計入(加乘只套用在算 loading 的案件)', () => {
    const items = loadItems([mk({ status: 'reviewing', important: true }), mk({ id: '2', important: true })], 'd@g.com')
    expect(loadScore(items)).toBe(STAR_WEIGHT)
  })
  it('設計確認中的件數另外給(只當參考)', () => {
    const reqs = [mk({ status: 'reviewing' }), mk({ id: '2', status: 'reviewing' }), mk({ id: '3' }), mk({ id: '4', status: 'reviewing', assignedDesigners: ['x@g.com'] })]
    expect(waitingCount(reqs, 'd@g.com')).toBe(2)
    expect(waitingCount(undefined, 'd@g.com')).toBe(0)
  })
  it('清單排序：星號的在前，其次交期近的，沒交期的最後', () => {
    const items = loadItems([
      mk({ id: 'none', dueDate: '' }), mk({ id: 'soon', dueDate: '2026-12-02' }),
      mk({ id: 'star', important: true, dueDate: '2026-12-30' }), mk({ id: 'later', dueDate: '2026-12-20' }),
    ], 'd@g.com')
    expect(items.map(r => r.id)).toEqual(['star', 'soon', 'later', 'none'])
  })
  it('等級門檻套用在加乘後的分數：0 沒案件、≤2 輕鬆、≤5 適中、其餘吃緊', () => {
    expect(loadLevel(0)).toMatchObject({ key: 'none', label: '目前沒有進行中案件' })
    expect(loadLevel(2)).toMatchObject({ key: 'light', label: '輕鬆' })
    expect(loadLevel(3).label).toBe('適中')
    expect(loadLevel(5)).toMatchObject({ key: 'mid', label: '適中' })
    expect(loadLevel(6)).toMatchObject({ key: 'high', label: '吃緊' })
    // 兩件星號案件(分數 4)原本只算 2 件「輕鬆」，加乘後是「適中」
    expect(loadLevel(loadScore([mk({ important: true }), mk({ id: '2', important: true })])).label).toBe('適中')
  })
})
