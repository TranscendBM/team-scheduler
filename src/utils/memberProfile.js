// 部門工作室「點選同事」面板的額外資訊：全部由既有資料推導，不需要額外填寫。純函式。
// 原則：資訊用來讓同事知道「該找誰、他在忙什麼、什麼時候在」，不是績效；不顯示假別原因(出差例外，那是工作行程)。
import { addDays, weekRange } from './tradeshowCountdown'
import { isOwnerMe, ownersForProduct, subLabelOf } from './productLineOwners'
import { resolveRegionPlanners, REGIONS } from './regionPlanners'
import { isLive, sortByLaunch, categoryMeta } from './newProducts'
import { TRACKS, ownersOf, shiftMonth, monthLabel, currentMonthKey } from './designRotation'
import { ACTIVE_STATUSES } from './requestConstants'
import { overdueDays } from './requestActions'

const md = (d) => {
  const m = String(d || '').match(/^\d{4}-(\d{2})-(\d{2})$/)
  return m ? `${Number(m[1])}/${Number(m[2])}` : ''
}
const rangeText = (a, b) => (b && b !== a ? `${md(a)}–${md(b)}` : md(a))

// 未來 horizonDays 天內(含目前正在進行)的休假、出差、外出。
// → [{ key, kind: 'rest' | 'travel' | 'out', label, range, current }]，依開始日期排，最多 limit 筆
export function upcomingSchedule({ personId, leaves = [], outings = [], today, horizonDays = 60, limit = 8 }) {
  if (!personId || !today) return []
  const horizon = addDays(today, horizonDays)
  const rows = []
  for (const l of leaves) {
    if (l.personId !== personId || !l.startDate || !l.endDate || l.endDate < today || l.startDate > horizon) continue
    const travel = l.type === '出差'
    rows.push({ key: `l-${l.id || l.startDate}`, kind: travel ? 'travel' : 'rest', label: travel ? '出差' : '休息', range: rangeText(l.startDate, l.endDate), current: l.startDate <= today, sort: l.startDate })
  }
  for (const o of outings) {
    if (o.personId !== personId || !o.date || o.date < today || o.date > horizon) continue
    rows.push({ key: `o-${o.id || o.date}`, kind: 'out', label: '外出', range: md(o.date), current: o.date === today, sort: o.date })
  }
  return rows.sort((a, b) => a.sort.localeCompare(b.sort)).slice(0, limit)
    .map(({ sort, ...rest }) => rest) // eslint-disable-line no-unused-vars
}

// 設計師負責哪些產品分類(來自「產品線負責人」)。email 是這位同事的登入信箱(只有主管讀得到，沒有就用名字對)
// → [{ id, text }]，預計刪除的列不算
export function ownedCategories(person, ownerDocs, { email } = {}) {
  return (ownerDocs || [])
    .filter(d => d.status !== 'to_remove' && (d.owners || []).some(o => isOwnerMe(o, { email, names: [person?.name] })))
    .map(d => {
      const cat = categoryMeta(d.line, d.category)?.label || d.category
      return { id: d.id, text: d.sub ? `${cat} › ${subLabelOf(d)}` : cat }
    })
    .sort((a, b) => a.text.localeCompare(b.text, 'zh-TW'))
}

// 對到這位設計師、還沒上線的新品，預計上線日近的在前
export function memberNewProducts(person, products, ownerDocs, { email } = {}) {
  return sortByLaunch((products || []).filter(p => !isLive(p)
    && ownersForProduct(p, ownerDocs).owners.some(o => isOwnerMe(o, { email, names: [person?.name] }))))
}

// 這位設計師從本月起 months 個月內的輪值(Transcend Info / IG / 工控 DM，每月三條線)。
// docs 是 designRotations 文件(id = 'yyyy-mm')。沒有輪值的月份不列。
// → [{ month, label, current, tracks: ['Transcend Info', ...] }]
export function memberRotation(person, docs, { email, todayMonth = currentMonthKey(), months = 3 } = {}) {
  const byId = new Map((docs || []).map(d => [d.id, d]))
  const out = []
  for (let i = 0; i < months; i++) {
    const key = shiftMonth(todayMonth, i)
    const tracks = TRACKS
      .filter(t => ownersOf(byId.get(key), t.key).some(o => isOwnerMe(o, { email, names: [person?.name] })))
      .map(t => t.label)
    if (tracks.length > 0) out.push({ month: key, label: monthLabel(key), current: i === 0, tracks })
  }
  return out
}

// 主管在需求總表標了星號(important)、指派給這位設計師、還沒結案的客製化設計需求。
// 對到人的方式：指派的登入信箱，或指派時存的顯示名稱(信箱改過也對得到)。交期近的在前，沒交期的排最後。
// → [{ id, name, region, dueDate, status, late }]，late 是逾期天數(跟需求總表同一套定義)
const low = (s) => String(s || '').trim().toLowerCase()
// 這份需求是不是指派給這個人(登入信箱，或指派時存的顯示名稱)
const assignedToPerson = (r, person, email) => {
  const myName = low(person?.name)
  return !!((email && (r.assignedDesigners || []).some(e => low(e) === low(email)))
    || (myName && (r.assignedDesignersNames || []).some(n => low(n) === myName)))
}

export function memberStarredRequests(person, requests, { email, today } = {}) {
  return (requests || [])
    .filter(r => r?.important && ACTIVE_STATUSES.includes(r.status) && assignedToPerson(r, person, email))
    .map(r => ({
      id: r.id, name: r.projectName || r.title || '(未命名)', region: r.region || '', dueDate: r.dueDate || '', status: r.status,
      late: today ? overdueDays(r, today) : 0,
    }))
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.name.localeCompare(b.name))
}

// 這位設計師手上(還沒結案)的需求：本週交期的件數(週一~週日，不含已逾期的)與已逾期的件數。
// 需求只有主管讀得到全部，所以呼叫端只在主管看工作室時才有資料。→ { due, overdue }
export function memberWeekRequests(person, requests, { email, today } = {}) {
  if (!today) return { due: 0, overdue: 0 }
  const [from, to] = weekRange(today)
  let due = 0, overdue = 0
  for (const r of requests || []) {
    if (!r || !ACTIVE_STATUSES.includes(r.status) || !assignedToPerson(r, person, email)) continue
    if (overdueDays(r, today) > 0) overdue += 1
    else if (r.dueDate && r.dueDate >= from && r.dueDate <= to) due += 1
  }
  return { due, overdue }
}

// Planner 負責哪些地區(依「負責人與設計師管理」每年的設定，今年與明年取聯集)。非 Planner 回傳空陣列
export function memberRegions(person, regionConfig, people, years) {
  if (person?.role !== 'planner') return []
  const keys = new Set()
  for (const y of years || []) {
    const map = resolveRegionPlanners(regionConfig, y, people)
    for (const r of REGIONS) if ((map[r.key] || []).includes(person.id)) keys.add(r.key)
  }
  return REGIONS.filter(r => keys.has(r.key)).map(r => r.label)
}

// 工作室同仁卡片(不用點開就看得到)的摘要：目前在忙什麼、負責範圍、其他提醒。由 profileOf 的結果與專案清單推導。
// → { work: { kind: 'ongoing' | 'next' | 'none', name, when, more }, scope, chips: [] }
//   work：進行中的專案(取第一個，more = 其餘件數)；沒有就取最近要開始的專案；都沒有 kind 是 'none'
//   scope：設計師=負責的產品分類(最多 2 個，其餘「等 N 項」)、Planner=負責的地區
//   chips：新品件數、本月輪值、下一次休假/出差/外出
export function cardSummary({ person, items = [], profile = {} } = {}) {
  const ongoing = items.filter(i => i.ongoing)
  const upcoming = items.find(i => !i.ongoing && i.startDate && !i.dateTbd) || items.find(i => !i.ongoing)
  let work = { kind: 'none', name: '', when: '', more: 0 }
  if (ongoing.length > 0) work = { kind: 'ongoing', name: ongoing[0].name, when: '', more: ongoing.length - 1 }
  else if (upcoming) work = { kind: 'next', name: upcoming.name, when: upcoming.dateTbd ? '日期待定' : rangeText(upcoming.startDate, upcoming.endDate), more: 0 }

  const designer = person?.role === 'designer'
  const cats = profile.categories || []
  const scope = designer
    ? cats.slice(0, 2).map(c => c.text).join('、') + (cats.length > 2 ? ` 等 ${cats.length} 項` : '')
    : (profile.regions || []).join('・')

  const chips = []
  const np = (profile.newProducts || []).length
  if (np > 0) chips.push(profile.newProductsAll ? `新品 ${np} 項(全部)` : `新品 ${np} 項`)
  const cur = (profile.rotation || []).find(r => r.current)
  if (cur) chips.push(`本月輪值 ${cur.tracks.join('、')}`)
  const nextOff = (profile.schedule || []).find(s => !s.current)
  if (nextOff) chips.push(`${nextOff.label} ${nextOff.range}`)
  // 本週需求(只有主管這裡才有資料；非主管 weekReq 是空的就不顯示)
  const week = profile.weekReq ? { due: profile.weekReq.due, overdue: profile.weekReq.overdue } : null
  return { work, scope, chips, week }
}
