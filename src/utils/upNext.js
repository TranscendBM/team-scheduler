// 個人首頁「接下來」：把我的近期交期與進行中的工作整成一份依時間排序的短清單(最多 6 筆)。
// 純函式。逾期的定義跟總表、逾期提醒信一致(overdueDays：只看已發稿與設計中，交期隔天才算逾期)。
import { daysBetween, addDays } from './tradeshowCountdown'
import { overdueDays, OVERDUE_WATCH_STATUSES } from './requestActions'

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
export function buildUpNext({ today, assignedRequests = [], ongoingShows = [], upcomingShows = [], myProjects = [], horizonDays = 30, limit = 6 }) {
  const horizon = addDays(today, horizonDays)
  const rows = []

  for (const r of assignedRequests) {
    if (!OVERDUE_WATCH_STATUSES.includes(r.status) || !r.dueDate) continue // 設計確認中是在等對方，不算我的待辦
    const late = overdueDays(r, today)
    rows.push({
      key: `req-${r.id}`, tag: '發稿', title: r.projectName || r.title || '(未命名)', sort: r.dueDate,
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

  const ORDER = { overdue: 0, now: 1, soon: 2, normal: 3 }
  return rows
    .sort((a, b) => (ORDER[a.tone] - ORDER[b.tone]) || a.sort.localeCompare(b.sort) || a.title.localeCompare(b.title))
    .slice(0, limit)
}
