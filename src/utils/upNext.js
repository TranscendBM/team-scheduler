// 個人首頁「接下來」：把我的近期交期與進行中的工作整成一份依時間排序的短清單(最多 6 筆)。
// 純函式。逾期的定義跟總表、逾期提醒信一致(overdueDays：只看已發稿與設計中，交期隔天才算逾期)。
import { daysBetween, addDays } from './tradeshowCountdown'
import { overdueDays, OVERDUE_WATCH_STATUSES } from './requestActions'
import { launchStatus, normalizeStage, stageMeta } from './newProducts'

const BIG_TYPES = ['event', 'award', 'design', 'seasonal_kv']
const TYPE_NAME = { tradeshow: '秀展', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }
const LINK = { request: '/requests', tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }

function dayLabel(date, today) {
  const d = daysBetween(today, date)
  if (d === 0) return '今天'
  if (d === 1) return '明天'
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

// → [{ key, tag, title, when, tone: 'overdue' | 'now' | 'soon' | 'normal', link }]
export function buildUpNext({ today, assignedRequests = [], ongoingShows = [], upcomingShows = [], myProjects = [], newProducts = [], rotation = [], horizonDays = 30, limit = 6 }) {
  const horizon = addDays(today, horizonDays)
  const rows = []

  for (const r of assignedRequests) {
    if (!OVERDUE_WATCH_STATUSES.includes(r.status) || !r.dueDate) continue // 設計確認中是在等對方，不算我的待辦
    const late = overdueDays(r, today)
    rows.push({
      key: `req-${r.id}`, tag: '發稿', title: `${r.important ? '★ ' : ''}${r.projectName || r.title || '(未命名)'}`, sort: r.dueDate,
      when: late > 0 ? `逾期 ${late} 天` : dayLabel(r.dueDate, today),
      tone: late > 0 ? 'overdue' : daysBetween(today, r.dueDate) <= 3 ? 'soon' : 'normal', link: LINK.request,
    })
  }

  for (const p of ongoingShows) {
    rows.push({ key: `show-${p.id}`, tag: '秀展', title: p.name, sort: '0000', when: '進行中', tone: 'now', link: LINK.tradeshow })
  }
  for (const p of upcomingShows) {
    if (!p.startDate || p.startDate > horizon) continue
    rows.push({
      key: `show-${p.id}`, tag: '秀展', title: p.name, sort: p.startDate, when: dayLabel(p.startDate, today),
      tone: daysBetween(today, p.startDate) <= 7 ? 'soon' : 'normal', link: LINK.tradeshow,
    })
  }

  for (const p of myProjects) {
    if (!BIG_TYPES.includes(p.type)) continue
    const start = p.startDate || p.endDate
    if (!start || start > horizon) continue
    const ongoing = !p.dateTbd && p.startDate && p.startDate <= today && (!p.endDate || p.endDate >= today)
    rows.push({
      key: `proj-${p.id}`, tag: TYPE_NAME[p.type] || '專案', title: p.name,
      sort: ongoing ? '0000' : start, when: ongoing ? '進行中' : dayLabel(start, today),
      tone: ongoing ? 'now' : daysBetween(today, start) <= 7 ? 'soon' : 'normal', link: LINK[p.type] || LINK.event,
    })
  }

  // 輪值(Transcend Info / IG / 工控 DM)：本月是進行中，下個月先預告。rotation 由 memberRotation 推導
  for (const r of rotation) {
    rows.push({
      key: `rot-${r.month}`, tag: '輪值', title: r.tracks.join('、'), sort: r.current ? '0000' : r.month,
      when: r.current ? '本月' : `${r.label}`, tone: r.current ? 'now' : 'normal', link: '/projects/design?tab=rotation',
    })
  }

  // 我負責的新品上官網：已進到設計階段(設計中、設計確認)的，或預計上線日逾期/快到了的，才放進來；
  // 還在收通知、準備文案的先不佔位置(完整清單在首頁的「我負責的新品上官網」)
  for (const p of newProducts) {
    const st = launchStatus(p, today)
    const stage = normalizeStage(p.stage)
    const inDesign = stage === 'design' || stage === 'design_confirm'
    const urgent = st && (st.tone === 'overdue' || st.tone === 'soon')
    if (!inDesign && !urgent) continue
    rows.push({
      key: `np-${p.id}`, tag: '新品', title: p.model || '(未填型號)', sort: p.launchDate || '9999-12-31',
      when: st?.tone === 'overdue' ? `逾期 ${st.days} 天` : st?.tone === 'soon' ? (st.days === 0 ? '今天上線' : `${st.days} 天後上線`) : stageMeta(p.stage).label,
      tone: st?.tone === 'overdue' ? 'overdue' : st?.tone === 'soon' ? 'soon' : 'now', link: '/new-products',
    })
  }

  const ORDER = { overdue: 0, now: 1, soon: 2, normal: 3 }
  return rows
    .sort((a, b) => (ORDER[a.tone] - ORDER[b.tone]) || a.sort.localeCompare(b.sort) || a.title.localeCompare(b.title))
    .slice(0, limit)
}
