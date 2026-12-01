import { describe, it, expect } from 'vitest'
import { withOpen } from '../../src/utils/openLink'
import { buildUpNext } from '../../src/utils/upNext'

describe('withOpen：首頁連到單筆', () => {
  it('加上 ?open=id，id 會被編碼', () => {
    expect(withOpen('/requests', 'abc123')).toBe('/requests?open=abc123')
    expect(withOpen('/projects/event', 'a b/c')).toBe('/projects/event?open=a%20b%2Fc')
  })
  it('沒有 id 就只連到列表頁', () => {
    expect(withOpen('/new-products', '')).toBe('/new-products')
    expect(withOpen('/new-products', undefined)).toBe('/new-products')
  })
})

describe('首頁各種項目都帶單筆連結', () => {
  const today = '2026-12-01'
  it('需求、新品、秀展、活動(尾牙)各自連到自己那一筆', () => {
    const rows = buildUpNext({
      today,
      assignedRequests: [{ id: 'r1', projectName: 'A', dueDate: '2026-12-02', status: 'in_progress' }],
      newProducts: [{ id: 'n1', model: 'ETD510T', stage: 'design', launchDate: '2026-12-04' }],
      ongoingShows: [{ id: 's1', name: 'Show', startDate: '2026-11-30', endDate: '2026-12-03' }],
      myProjects: [{ id: 'e1', type: 'event', name: '尾牙', startDate: '2026-12-01', endDate: '2026-12-01' }],
    })
    const link = (k) => rows.find(r => r.key === k).link
    expect(link('req-r1')).toBe('/requests?open=r1')
    expect(link('np-n1')).toBe('/new-products?open=n1')
    expect(link('show-s1')).toBe('/tradeshow-list?open=s1')
    expect(link('proj-e1')).toBe('/projects/event?open=e1')
  })
})
