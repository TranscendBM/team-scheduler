import { describe, it, expect, beforeEach } from 'vitest'
import { derivePresence } from '../../src/utils/presence.js'
import { deriveBadges, isProjectClosed, badgeCloseDate, diffNewBadges, loadSeenBadges, saveSeenBadges } from '../../src/utils/badges.js'
import { buildUpNext } from '../../src/utils/upNext.js'
import { thumbKeyOf, thumbUrl } from '../../src/utils/avatarThumb.js'
import { shouldCelebrate, loadCelebrateEnabled, saveCelebrateEnabled, hasCelebratedThisSession, markCelebratedThisSession } from '../../src/utils/celebrate.js'

const today = '2026-12-01'

describe('derivePresence — 友善狀態', () => {
  const base = { personId: 'p1', today }
  it('沒有任何狀態 → null(在崗不顯示標籤)', () => {
    expect(derivePresence(base)).toBeNull()
    expect(derivePresence({ today })).toBeNull()
  })
  it('休假中：中性的「休息中・至 M/D」，不顯示假別(病假、事假都一樣)', () => {
    for (const type of ['特休', '病假', '事假', '其他']) {
      const r = derivePresence({ ...base, leaves: [{ personId: 'p1', type, startDate: '2026-11-30', endDate: '2026-12-05' }] })
      expect(r).toEqual({ kind: 'rest', label: '休息中・至 12/5' })
      expect(r.label).not.toContain(type)
    }
  })
  it('出差是工作行程，顯示「出差中」', () => {
    const r = derivePresence({ ...base, leaves: [{ personId: 'p1', type: '出差', startDate: '2026-12-01', endDate: '2026-12-03' }] })
    expect(r.kind).toBe('travel')
    expect(r.label).toBe('出差中・至 12/3')
  })
  it('別人的假、已過期或還沒開始的假都不算', () => {
    const leaves = [
      { personId: 'p2', type: '特休', startDate: '2026-11-30', endDate: '2026-12-05' },
      { personId: 'p1', type: '特休', startDate: '2026-11-20', endDate: '2026-11-30' },
      { personId: 'p1', type: '特休', startDate: '2026-12-02', endDate: '2026-12-03' },
    ]
    expect(derivePresence({ ...base, leaves })).toBeNull()
  })
  it('外出：只有「今天」那天算', () => {
    expect(derivePresence({ ...base, outings: [{ personId: 'p1', date: today }] })).toEqual({ kind: 'out', label: '外出中' })
    expect(derivePresence({ ...base, outings: [{ personId: 'p1', date: '2026-12-02' }] })).toBeNull()
  })
  it('展覽中：我被指派、展期包含今天、日期不是待定', () => {
    const show = { type: 'tradeshow', name: 'CES', startDate: '2026-11-30', endDate: '2026-12-02', assignments: [{ personId: 'p1' }] }
    expect(derivePresence({ ...base, projects: [show] })).toMatchObject({ kind: 'expo', label: '展覽中', detail: 'CES' })
    expect(derivePresence({ ...base, projects: [{ ...show, dateTbd: true }] })).toBeNull()
    expect(derivePresence({ ...base, projects: [{ ...show, assignments: [{ personId: 'p2' }] }] })).toBeNull()
  })
  it('優先順序：休假 > 外出 > 展覽', () => {
    const show = { type: 'tradeshow', name: 'CES', startDate: today, endDate: today, assignments: [{ personId: 'p1' }] }
    const outing = { personId: 'p1', date: today }
    const leave = { personId: 'p1', type: '特休', startDate: today, endDate: today }
    expect(derivePresence({ ...base, projects: [show], outings: [outing] }).kind).toBe('out')
    expect(derivePresence({ ...base, projects: [show], outings: [outing], leaves: [leave] }).kind).toBe('rest')
  })
})

describe('紀念章 — 結案判定與資格', () => {
  const mk = (o) => ({ id: 'x', type: 'event', name: 'N', startDate: '2026-11-01', endDate: '2026-11-02', assignments: [{ personId: 'p1', role: 'designer' }], ...o })

  it('結案日：報獎用頒獎典禮日，其他用結束日期，沒結束日期退回開始日期', () => {
    expect(badgeCloseDate(mk({ type: 'award', ceremonyDate: '2026-12-10', endDate: '2026-11-02' }))).toBe('2026-12-10')
    expect(badgeCloseDate(mk({ type: 'award', endDate: '2026-11-02' }))).toBe('2026-11-02')
    expect(badgeCloseDate(mk({ endDate: '' }))).toBe('2026-11-01')
    expect(badgeCloseDate(mk({ startDate: '', endDate: '' }))).toBe('')
    expect(badgeCloseDate(mk({ dateTbd: true }))).toBe('')
  })
  it('結束日期已過才算結案；當天還沒結案；手動「已結束」也算', () => {
    expect(isProjectClosed(mk({ endDate: '2026-11-30' }), today)).toBe(true)
    expect(isProjectClosed(mk({ endDate: today }), today)).toBe(false)
    expect(isProjectClosed(mk({ endDate: '2026-12-20', status: '已結束' }), today)).toBe(true)
  })
  it('報獎要等頒獎典禮過了才發章(即使結束日期早就過了)', () => {
    const p = mk({ type: 'award', endDate: '2026-11-02', ceremonyDate: '2026-12-10' })
    expect(isProjectClosed(p, today)).toBe(false)
    expect(isProjectClosed(p, '2026-12-11')).toBe(true)
  })
  it('日期待定、沒有任何日期、不在章的類型(發稿需求等)都不發', () => {
    expect(isProjectClosed(mk({ dateTbd: true, endDate: '2026-01-01' }), today)).toBe(false)
    expect(isProjectClosed(mk({ startDate: '', endDate: '' }), today)).toBe(false)
    expect(isProjectClosed(mk({ type: 'request' }), today)).toBe(false)
  })
  it('所有負責人都有章，不分職務；沒被指派的人沒有', () => {
    const p = mk({ id: 'a', assignments: [{ personId: 'p1', role: 'designer' }, { personId: 'p2', role: 'planner' }] })
    expect(deriveBadges({ projects: [p], personId: 'p1', today })).toHaveLength(1)
    expect(deriveBadges({ projects: [p], personId: 'p2', today })).toHaveLength(1)
    expect(deriveBadges({ projects: [p], personId: 'p3', today })).toHaveLength(0)
  })
  it('編號固定為「專案編號__成員編號」；同一個專案重複出現也只會有一枚', () => {
    const p = mk({ id: 'dup' })
    const r = deriveBadges({ projects: [p, p, { ...p }], personId: 'p1', today })
    expect(r).toHaveLength(1)
    expect(r[0].id).toBe('dup__p1')
  })
  it('最近結案的排前面；年份取專案年度，沒有就用結案日期的年份', () => {
    const r = deriveBadges({
      today, personId: 'p1',
      projects: [mk({ id: 'old', name: 'Old', endDate: '2026-03-01', year: 2026 }), mk({ id: 'new', name: 'New', endDate: '2026-11-20', year: undefined })],
    })
    expect(r.map(b => b.name)).toEqual(['New', 'Old'])
    expect(r[0].year).toBe(2026)
  })
  it('沒資料不會當掉', () => {
    expect(deriveBadges({ projects: undefined, personId: 'p1', today })).toEqual([])
    expect(deriveBadges({ projects: [mk({})], personId: '', today })).toEqual([])
  })
})

describe('紀念章 — 新章偵測', () => {
  beforeEach(() => { try { localStorage.clear() } catch { /* node 環境沒有 localStorage */ } })
  const badges = [{ id: 'a__p1' }, { id: 'b__p1' }]

  it('第一次(沒有看過紀錄)：不把過去所有的章當成新章，只建立基準', () => {
    const r = diffNewBadges(badges, null)
    expect(r.newIds).toEqual([])
    expect([...r.baseline].sort()).toEqual(['a__p1', 'b__p1'])
  })
  it('之後新增的章才算新章', () => {
    const r = diffNewBadges([...badges, { id: 'c__p1' }], new Set(['a__p1', 'b__p1']))
    expect(r.newIds).toEqual(['c__p1'])
    expect(r.baseline.has('c__p1')).toBe(true)
  })
  it('沒有 localStorage 的環境讀寫都不會當掉', () => {
    expect(loadSeenBadges('x@y.com')).toBeNull()
    expect(() => saveSeenBadges('x@y.com', new Set(['a']))).not.toThrow()
  })
})

describe('接下來清單', () => {
  it('逾期置頂，其次進行中，再來依日期；設計確認中的發稿(在等對方)不算我的待辦', () => {
    const rows = buildUpNext({
      today,
      assignedRequests: [
        { id: 'r1', projectName: '逾期案', status: 'in_progress', dueDate: '2026-11-25' },
        { id: 'r2', projectName: '兩天後', status: 'assigned', dueDate: '2026-12-03' },
        { id: 'r3', projectName: '等確認', status: 'reviewing', dueDate: '2026-11-01' },
        { id: 'r4', projectName: '沒交期', status: 'assigned' },
      ],
      ongoingShows: [{ id: 's1', name: 'CES' }],
      upcomingShows: [{ id: 's2', name: 'MWC', startDate: '2026-12-20' }],
    })
    expect(rows.map(r => r.title)).toEqual(['逾期案', 'CES', '兩天後', 'MWC'])
    expect(rows[0]).toMatchObject({ tone: 'overdue', when: '逾期 6 天' })
    expect(rows[2]).toMatchObject({ tone: 'soon' })
  })
  it('最多 6 筆；超過一個月的專案不列；日期待定的專案不算進行中', () => {
    const projects = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, type: 'event', name: `活動${i}`, startDate: `2026-12-${String(10 + i).padStart(2, '0')}`, endDate: `2026-12-${String(10 + i).padStart(2, '0')}` }))
    expect(buildUpNext({ today, myProjects: projects })).toHaveLength(6)
    expect(buildUpNext({ today, myProjects: [{ id: 'far', type: 'event', name: 'F', startDate: '2027-03-01', endDate: '2027-03-01' }] })).toEqual([])
    const tbd = buildUpNext({ today, myProjects: [{ id: 't', type: 'event', name: 'T', startDate: '2026-12-01', endDate: '2026-12-31', dateTbd: true }] })
    expect(tbd[0].tone).not.toBe('now')
  })
  it('什麼都沒有 → 空陣列', () => {
    expect(buildUpNext({ today })).toEqual([])
  })
})

describe('縮圖路徑', () => {
  it('由模型網址推出縮圖檔名(不分大小寫、去掉參數)', () => {
    expect(thumbKeyOf('https://www.transcend-info.com/pr/download/elvis/3d/Tingwei.GLB?v=2')).toBe('tingwei')
    expect(thumbKeyOf('/avatars/ashley_lin.glb?v=5')).toBe('ashley_lin')
    expect(thumbUrl('/avatars/ashley_lin.glb', 5)).toBe('/avatars/thumbs/ashley_lin.png?v=5')
  })
  it('不是 .glb 或空值 → 空字串', () => {
    expect(thumbKeyOf('')).toBe('')
    expect(thumbKeyOf(undefined)).toBe('')
    expect(thumbKeyOf('https://a.com/x.png')).toBe('')
    expect(thumbUrl('', 1)).toBe('')
  })
})

describe('慶祝節流與設定', () => {
  it('只有「沒關閉」且「這次登入還沒慶祝過」才慶祝', () => {
    expect(shouldCelebrate({ enabled: true, alreadyThisSession: false })).toBe(true)
    expect(shouldCelebrate({ enabled: false, alreadyThisSession: false })).toBe(false)
    expect(shouldCelebrate({ enabled: true, alreadyThisSession: true })).toBe(false)
  })
  it('沒有 storage 的環境，預設是開啟、也沒慶祝過，讀寫不會當掉', () => {
    expect(loadCelebrateEnabled()).toBe(true)
    expect(hasCelebratedThisSession()).toBe(false)
    expect(() => saveCelebrateEnabled(false)).not.toThrow()
    expect(() => markCelebratedThisSession()).not.toThrow()
  })
})

import { thumbCandidates, pickThumbKey, thumbUrlOf } from '../../src/utils/avatarThumb.js'

describe('縮圖對應：模型檔名 → 公司信箱前綴 → 名字', () => {
  const ashley = { name: 'Ashley', email: 'Ashley_Lin@transcend-info.com' }
  it('候選依序是模型檔名、信箱前綴、名字第一個英文字，去重並轉小寫', () => {
    expect(thumbCandidates('https://x.com/3d/Ashley.glb?v=2', ashley)).toEqual(['ashley', 'ashley_lin'])
    expect(thumbCandidates('', ashley)).toEqual(['ashley_lin', 'ashley'])
    expect(thumbCandidates('/avatars/tingwei.glb', { name: 'Tingwei Chen', email: 'tw@x.com' })).toEqual(['tingwei', 'tw'])
  })
  it('中文名字、沒資料都不會產生奇怪的候選', () => {
    expect(thumbCandidates('', { name: '王小明', email: '' })).toEqual([])
    expect(thumbCandidates(undefined, undefined)).toEqual([])
  })
  it('有清單時只挑清單裡確定存在的(模型檔名對不到，就退而求其次用信箱前綴)', () => {
    expect(pickThumbKey(['ashley_x', 'ashley_lin', 'ashley'], ['ashley_lin', 'tingwei'])).toBe('ashley_lin')
    expect(pickThumbKey(['nobody'], ['ashley_lin'])).toBe('')
  })
  it('沒有清單(舊版 manifest)就用第一個候選；沒有候選回空字串', () => {
    expect(pickThumbKey(['a', 'b'], null)).toBe('a')
    expect(pickThumbKey(['a'], undefined)).toBe('a')
    expect(pickThumbKey([], ['a'])).toBe('')
  })
  it('縮圖網址帶版本號', () => {
    expect(thumbUrlOf('ashley', 6)).toBe('/avatars/thumbs/ashley.png?v=6')
    expect(thumbUrlOf('', 6)).toBe('')
  })
})
