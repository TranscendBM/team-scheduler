// 部門工作室「點選同事」面板的額外資訊：全部由既有資料推導，不需要額外填寫。純函式。
// 原則：資訊用來讓同事知道「該找誰、他在忙什麼、什麼時候在」，不是績效；不顯示假別原因(出差例外，那是工作行程)。
import { addDays } from './tradeshowCountdown'
import { isOwnerMe, ownersForProduct, subLabelOf } from './productLineOwners'
import { resolveRegionPlanners, REGIONS } from './regionPlanners'
import { isLive, sortByLaunch, categoryMeta } from './newProducts'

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
