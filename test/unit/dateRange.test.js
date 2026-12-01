import { describe, it, expect } from 'vitest'
import { shortDate, formatDateRange } from '../../src/utils/dateRange'
import { projectDateText } from '../../src/components/ProjectRows'
import { upcomingSchedule, cardSummary } from '../../src/utils/memberProfile'
import { derivePresence } from '../../src/utils/presence'
import { buildUpNext } from '../../src/utils/upNext'

const today = '2026-12-01'

describe('shortDate', () => {
  it('今年只顯示月/日，其他年份補年份', () => {
    expect(shortDate('2026-12-04', today)).toBe('12/4')
    expect(shortDate('2027-03-09', today)).toBe('2027/03/09')
    expect(shortDate('2025-12-31', today)).toBe('2025/12/31')
  })
  it('沒給 today 一律月/日；格式不對回空字串', () => {
    expect(shortDate('2027-03-09')).toBe('3/9')
    expect(shortDate('')).toBe('')
    expect(shortDate('2027/03/09', today)).toBe('')
  })
})

describe('formatDateRange：跨年補年份', () => {
  it('跨年區間兩端都補年份(例：2026/10/01–2027/01/31)', () => {
    expect(formatDateRange('2026-10-01', '2027-01-31', today)).toBe('2026/10/01–2027/01/31')
    expect(formatDateRange('2026-12-30', '2027-01-02')).toBe('2026/12/30–2027/01/02')
  })
  it('今年同年區間維持精簡月/日', () => {
    expect(formatDateRange('2026-12-04', '2026-12-09', today)).toBe('12/4–12/9')
  })
  it('單日、結束日沒填、起訖同一天都當單日', () => {
    expect(formatDateRange('2026-12-04', '', today)).toBe('12/4')
    expect(formatDateRange('2026-12-04', '2026-12-04', today)).toBe('12/4')
    expect(formatDateRange('2027-03-09', '2027-03-09', today)).toBe('2027/03/09')
  })
  it('不是今年的同年區間，年份只寫一次', () => {
    expect(formatDateRange('2027-03-09', '2027-03-12', today)).toBe('2027/03/09–03/12')
  })
  it('沒有 today 時只有跨年才補年份', () => {
    expect(formatDateRange('2027-03-09', '2027-03-12')).toBe('3/9–3/12')
  })
  it('沒有開始日回空字串', () => {
    expect(formatDateRange('', '2027-03-12', today)).toBe('')
  })
})

describe('各處日期顯示都走同一套', () => {
  it('成員面板的專案日期(跨年補年份)', () => {
    expect(projectDateText({ startDate: '2026-10-01', endDate: '2027-01-31' }, today)).toBe('2026/10/01–2027/01/31')
    expect(projectDateText({ startDate: '2026-12-04', endDate: '2026-12-09' }, today)).toBe('12/4–12/9')
    expect(projectDateText({ dateTbd: true, startDate: '2026-12-01' }, today)).toBe('12月待定')
  })
  it('同仁卡片「接下來」的日期', () => {
    const items = [{ id: 'a', name: '年度專案', startDate: '2026-12-20', endDate: '2027-01-10', ongoing: false }]
    expect(cardSummary({ person: { role: 'designer' }, items, profile: { today } }).work.when).toBe('2026/12/20–2027/01/10')
  })
  it('近期行程(休假跨年)', () => {
    const r = upcomingSchedule({ personId: 'p1', today, leaves: [{ id: 'l', personId: 'p1', type: '特休', startDate: '2026-12-30', endDate: '2027-01-03' }] })
    expect(r[0].range).toBe('2026/12/30–2027/01/03')
  })
  it('休假中「至 N」跨到明年會補年份', () => {
    const leave = (end) => derivePresence({ personId: 'p1', today, leaves: [{ personId: 'p1', type: '特休', startDate: '2026-11-30', endDate: end }] }).label
    expect(leave('2026-12-05')).toBe('休息中・至 12/5')
    expect(leave('2027-01-03')).toBe('休息中・至 2027/01/03')
  })
  it('首頁待處理清單的秀展/專案日期', () => {
    const rows = buildUpNext({ today, ongoingShows: [{ id: 's', name: 'Show', startDate: '2026-11-30', endDate: '2027-01-05' }] })
    expect(rows[0].sub).toBe('2026/11/30–2027/01/05')
  })
})
