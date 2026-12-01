// 首頁「待處理與近期交期」：把逾期、今天到期、即將到期、待處理分開整理(純函式，今天從外面傳入)。
// 個人版(設計師、Planner)的資料列由 upNext.js 產生；這裡是主管版(全公司)，以及兩邊共用的分組與統計。
// 資料列格式：{ key, tag, title, sub?, next?, when, tone: 'overdue'|'today'|'soon'|'now'|'normal', link, sort }
import { daysBetween } from './tradeshowCountdown'
import { dueStatus, dueLabel } from './dueStatus'
import { withOpen } from './openLink'
import { overdueDays, OVERDUE_WATCH_STATUSES } from './requestActions'
import { statusMeta } from './requestConstants'
import { launchStatus, launchLabel, isLive, stageMeta } from './newProducts'

// 月/日；跟今天不同年份就補年份，例如 2027/1/5
export function shortDate(date, today) {
  if (!date || date.length < 10) return ''
  const y = date.slice(0, 4)
  const md = `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
  return today && y !== String(today).slice(0, 4) ? `${y}/${md}` : md
}

// 分組顯示用：順序固定，空的組不顯示。now 與 normal 併成「進行中與近期」
export const ATTENTION_GROUPS = [
  { key: 'overdue', label: '已逾期', tones: ['overdue'] },
  { key: 'today', label: '今天到期', tones: ['today'] },
  { key: 'soon', label: '即將到期', tones: ['soon'] },
  { key: 'rest', label: '待處理與進行中', tones: ['now', 'normal'] },
]

export function groupAttention(rows) {
  return ATTENTION_GROUPS
    .map(g => ({ ...g, rows: rows.filter(r => g.tones.includes(r.tone)) }))
    .filter(g => g.rows.length > 0)
}

// 三種「到期」分開統計(待處理不算在內)
export function countAttention(rows) {
  const c = { overdue: 0, today: 0, soon: 0 }
  for (const r of rows) if (c[r.tone] !== undefined) c[r.tone]++
  return c
}

const TONE_ORDER = { overdue: 0, today: 1, now: 2, soon: 3, normal: 4 }
export const sortAttention = (rows) => [...rows].sort((a, b) =>
  (TONE_ORDER[a.tone] - TONE_ORDER[b.tone]) || (a.sort || '').localeCompare(b.sort || '') || a.title.localeCompare(b.title))

// 主管版：全公司需要留意的事項
//   pendingCount  待審核的需求件數
//   activeRequests 進行中的需求(已發稿、設計中、設計確認中)；只看已發稿與設計中的交期，跟總表、提醒信同一套定義
//   newProducts   還沒上線的新品
//   shows         秀展(7 天內開展的會列出)
//   nameOf        設計師信箱 → 顯示名稱
export function buildManagerAttention({ today, pendingCount = 0, activeRequests = [], newProducts = [], shows = [], nameOf = (e) => e }) {
  const rows = []

  if (pendingCount > 0) {
    rows.push({ key: 'pending', tag: '審核', title: `${pendingCount} 件需求待審核`, sub: '到需求審核頁指派設計師', when: '待處理', tone: 'now', link: '/review', sort: '0000' })
  }

  for (const r of activeRequests) {
    if (!OVERDUE_WATCH_STATUSES.includes(r.status) || !r.dueDate) continue
    const st = dueStatus(r.dueDate, today, { soonDays: 3 })
    if (!st || st.state === 'ok') continue
    const who = (r.assignedDesigners || []).map(nameOf).filter(Boolean).join('、')
    rows.push({
      key: `req-${r.id}`, tag: '需求', title: `${r.important ? '★ ' : ''}${r.projectName || r.title || '(未命名)'}`,
      sub: [who, statusMeta(r.status).label, `${shortDate(r.dueDate, today)} 交`].filter(Boolean).join('・'),
      when: overdueDays(r, today) > 0 ? `逾期 ${overdueDays(r, today)} 天` : dueLabel(st),
      tone: st.state, link: `/requests?open=${encodeURIComponent(r.id)}`, sort: r.dueDate,
    })
  }

  for (const p of newProducts) {
    if (isLive(p)) continue
    const st = launchStatus(p, today)
    if (!st || (st.tone !== 'overdue' && st.tone !== 'soon')) continue
    rows.push({
      key: `np-${p.id}`, tag: '新品', title: p.model || '(未填型號)',
      sub: [stageMeta(p.stage).label, `${shortDate(p.launchDate, today)} 上線`].join('・'),
      when: launchLabel(st), tone: st.tone === 'overdue' ? 'overdue' : st.today ? 'today' : 'soon',
      link: withOpen('/new-products', p.id), sort: p.launchDate,
    })
  }

  for (const p of shows) {
    if (p.dateTbd || !p.startDate || p.startDate < today) continue
    const d = daysBetween(today, p.startDate)
    if (d > 7) continue
    rows.push({
      key: `show-${p.id}`, tag: '秀展', title: p.name,
      sub: [p.office, p.location].filter(Boolean).join('・') || `${shortDate(p.startDate, today)} 開展`,
      when: d === 0 ? '今天開展' : `${d} 天後開展`, tone: d === 0 ? 'today' : 'soon',
      link: `/tradeshow-list?open=${encodeURIComponent(p.id)}`, sort: p.startDate,
    })
  }

  return sortAttention(rows)
}
