import { describe, it, expect } from 'vitest'
import { dueStatus, dueLabel, countDue } from '../../src/utils/dueStatus'
import { taipeiToday, taipeiDateStr } from '../../src/utils/taipeiDate'
import { launchStatus, launchLabel, countLaunchAttention } from '../../src/utils/newProducts'
import { buildUpNext } from '../../src/utils/upNext'

describe('taipeiToday：固定台北時區，不看執行環境時區', () => {
  it('UTC 16:30(台北已是隔天 00:30)算隔天', () => {
    expect(taipeiToday(new Date('2026-12-01T16:30:00Z'))).toBe('2026-12-02')
  })
  it('UTC 15:59(台北 23:59)還是同一天；整點跨日', () => {
    expect(taipeiToday(new Date('2026-12-01T15:59:00Z'))).toBe('2026-12-01')
    expect(taipeiToday(new Date('2026-12-01T16:00:00Z'))).toBe('2026-12-02')
  })
  it('跨年夜：UTC 12/31 20:00 在台北已是 1/1', () => {
    expect(taipeiDateStr(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01')
  })
})

describe('dueStatus：逾期、今天、即將分開', () => {
  const today = '2026-12-01'
  it('沒填日期回 null', () => expect(dueStatus('', today)).toBeNull())
  it('到期日當天是「今天到期」，不是逾期', () => {
    expect(dueStatus('2026-12-01', today)).toEqual({ state: 'today', days: 0 })
    expect(dueLabel(dueStatus('2026-12-01', today))).toBe('今天到期')
  })
  it('隔天仍未完成才算逾期 1 天', () => {
    expect(dueStatus('2026-11-30', today)).toEqual({ state: 'overdue', days: 1 })
    expect(dueLabel(dueStatus('2026-11-30', today))).toBe('逾期 1 天')
  })
  it('1~soonDays 天是即將；超過是 ok', () => {
    expect(dueStatus('2026-12-04', today).state).toBe('soon')
    expect(dueStatus('2026-12-05', today).state).toBe('ok')
    expect(dueStatus('2026-12-08', today, { soonDays: 7 }).state).toBe('soon')
    expect(dueLabel(dueStatus('2026-12-04', today), '上線')).toBe('3 天後上線')
  })
  it('跨月、跨年也算得對', () => {
    expect(dueStatus('2027-01-01', '2026-12-31')).toEqual({ state: 'soon', days: 1 })
    expect(dueStatus('2026-12-31', '2027-01-02')).toEqual({ state: 'overdue', days: 2 })
  })
  it('countDue 分開統計', () => {
    const c = countDue(['2026-11-20', '2026-12-01', '2026-12-02', '2026-12-30', ''].map(d => dueStatus(d, today)))
    expect(c).toEqual({ overdue: 1, today: 1, soon: 1 })
  })
})

describe('新品上線：ETD510T 3 天後上線是「即將上線」，不是逾期', () => {
  const today = '2026-12-01'
  const p = (launchDate, stage = 'design') => ({ id: launchDate, model: 'ETD510T', stage, launchDate })
  it('3 天後 → soon，標籤「3 天後上線」', () => {
    const st = launchStatus(p('2026-12-04'), today)
    expect(st.tone).toBe('soon')
    expect(launchLabel(st)).toBe('3 天後上線')
  })
  it('上線日當天 → soon + today，「今天上線」；隔天才逾期', () => {
    expect(launchLabel(launchStatus(p('2026-12-01'), today))).toBe('今天上線')
    expect(launchStatus(p('2026-12-01'), today).today).toBe(true)
    expect(launchStatus(p('2026-11-30'), today).tone).toBe('overdue')
  })
  it('已上線的不列入提醒', () => {
    expect(launchStatus(p('2026-11-01', 'live'), today)).toBeNull()
  })
  it('countLaunchAttention 逾期與即將分開，不相加', () => {
    const list = [p('2026-11-20'), p('2026-12-04'), p('2026-12-01'), p('2026-12-30'), p('2026-11-01', 'live')]
    expect(countLaunchAttention(list, today)).toEqual({ overdue: 1, soon: 2 })
  })
})

describe('接下來(upNext)：今天到期獨立標示並排在逾期之後', () => {
  const today = '2026-12-01'
  const req = (id, dueDate, status = 'in_progress') => ({ id, projectName: id, dueDate, status })
  it('逾期 → 今天到期 → 3 天內 依序，且文字分開', () => {
    const rows = buildUpNext({ today, assignedRequests: [req('c', '2026-12-03'), req('b', '2026-12-01'), req('a', '2026-11-29')] })
    expect(rows.map(r => [r.title, r.tone, r.when])).toEqual([
      ['a', 'overdue', '逾期 2 天'], ['b', 'today', '今天到期'], ['c', 'soon', '2 天後到期'],
    ])
  })
  it('已結案、設計確認中的需求不列入到期提醒', () => {
    const rows = buildUpNext({ today, assignedRequests: [req('x', '2026-11-01', 'completed'), req('y', '2026-11-01', 'reviewing')] })
    expect(rows).toEqual([])
  })
  it('新品 3 天後上線是 soon，今天上線是 today', () => {
    const rows = buildUpNext({ today, newProducts: [
      { id: '1', model: 'ETD510T', stage: 'design', launchDate: '2026-12-04' },
      { id: '2', model: 'X', stage: 'design', launchDate: '2026-12-01' },
    ] })
    expect(rows.find(r => r.title === 'ETD510T')).toMatchObject({ tone: 'soon', when: '3 天後上線' })
    expect(rows.find(r => r.title === 'X')).toMatchObject({ tone: 'today', when: '今天上線' })
  })
})
