import { sortByOfficeOrder } from './officeCurrency.js'
import { REGIONS } from './regionPlanners.js'

export const BOOTH_FORMAT_ORDER = ['Show Kit', '標準', '特裝', '空地', 'Counter Booth']
export const NO_FORMAT = '未填'
export const NO_SIZE = '未填'
export const SIZE_BUCKETS = ['1 個', '2 個', '3 個', '4 個以上']

// 秀展算「已結束」：結束日期已過，或手動把狀態標為已結束
export function isTradeshowEnded(p, today) {
  if (p?.status === '已結束') return true
  return !!p?.endDate && p.endDate < today
}

// 「由 Google Sheet 同步來、但 Sheet 上已經刪除」的場次：Sheet 是場次的依據，刪掉就代表不辦了(或改名，舊名稱那筆)，
// 所以不計入場次統計。手動建立的展覽就算不在 Sheet 上也照算(不是 Sheet 來的，不能因為 Sheet 沒有就排除)。
// Sheet 之後補回這一場，下一輪同步會取消 sheetMissing 標記，就自動算回來。
export const isSheetRemoved = (p) => p?.sheetMissing === true && p?.source === 'google-sheet'

// 與「Sheet 已無」分開：評估中的資料仍在 Sheet，也仍保留在 App 的資料庫，但不列入展覽或統計。
export const isSheetPending = (p) => p?.year === 2027 && p?.source === 'google-sheet' && p?.sheetPending === true

const validYear = (year) => Number.isInteger(year) && year >= 1900 && year <= 9999
const countedShow = (p) => p?.type === 'tradeshow' && !isSheetRemoved(p) && !isSheetPending(p)
const finiteNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

export function tradeshowYearTarget(target) {
  if (typeof target === 'number' && Number.isFinite(target)) return target
  if (!target || typeof target !== 'object' || Array.isArray(target)) return null
  const values = Object.values(target)
  return values.length ? values.reduce((sum, value) => sum + finiteNumber(value), 0) : null
}

export function tradeshowComparisonYears(projects, targets) {
  return [...new Set([
    ...projects.filter(countedShow).map(p => p.year),
    ...Object.keys(targets).map(Number),
  ].filter(validYear))].sort((a, b) => a - b)
}

export function summarizeTradeshowYear(projects, targets, year) {
  const shows = projects.filter(p => p.year === year && countedShow(p))
  const target = tradeshowYearTarget(targets[String(year)])
  const budgets = shows.map(p => finiteNumber(p.rentUSD) + finiteNumber(p.decorUSD) + finiteNumber(p.prUSD))
  const hasBudget = budgets.some(n => n > 0)
  const offices = new Map()
  for (const show of shows) {
    const office = String(show.office || '').trim() || '未分公司'
    offices.set(office, (offices.get(office) || 0) + 1)
  }
  return {
    year,
    count: shows.length,
    target,
    rate: target > 0 ? Math.round(shows.length / target * 100) : null,
    budget: hasBudget ? budgets.reduce((sum, n) => sum + n, 0) : null,
    missingBudget: budgets.filter(n => n <= 0).length,
    months: monthlyCounts(shows),
    offices,
  }
}

export function compareTradeshowYears(projects, targets, year) {
  const years = [year, year - 1, year - 2]
  const available = new Set(tradeshowComparisonYears(projects, targets))
  const summaries = years.map(value => available.has(value) ? summarizeTradeshowYear(projects, targets, value) : null)
  const offices = sortByOfficeOrder([...new Set(summaries.flatMap(summary => summary ? [...summary.offices.keys()] : []))])
  return {
    years,
    summaries,
    months: Array.from({ length: 12 }, (_, index) => summaries.map(summary => summary?.months[index] ?? null)),
    offices: offices.map(office => ({
      office, values: summaries.map(summary => summary ? (summary.offices.get(office) ?? 0) : null),
    })),
  }
}

// 展覽列表預設要看哪一年：12 月起進入明年度規劃，就預設看明年；其餘月份看今年。
// (不看資料筆數，所以一打開就是對的年份，不會因為資料還沒載入而跳來跳去)
export function defaultListYear(today) {
  const [y, m] = String(today).split('-').map(Number)
  return m >= 12 ? y + 1 : y
}

// 秀展預算分析預設要看哪一年：
// 今年的秀展都已經結束(協助完)就自動看明年；今年沒有任何秀展則維持今年(不會跳到空白年度)
export function defaultAnalysisYear(shows, today) {
  const thisYear = Number(String(today).slice(0, 4))
  const mine = (shows || []).filter(p => p.year === thisYear)
  if (mine.length > 0 && mine.every(p => isTradeshowEnded(p, today))) return thisYear + 1
  return thisYear
}

// 圖表的地區篩選可複選：傳入選到的地區 key 陣列，回傳這些地區包含的分公司代碼；
// 沒選任何地區(空陣列)代表「全部」，回傳 null(含沒填分公司的秀展)
export function officesOfRegions(keys) {
  if (!keys || keys.length === 0) return null
  return REGIONS.filter(r => keys.includes(r.key)).flatMap(r => r.offices)
}

// 只留下指定分公司的秀展；offices = null 不篩選
export function filterByOffices(shows, offices) {
  if (!offices) return shows || []
  return (shows || []).filter(p => offices.includes(String(p.office || '').trim()))
}

// 各月份(依開始日期)的秀展場數，長度 12；offices 給陣列就只算這些分公司
export function monthlyCounts(shows, offices = null) {
  const out = Array(12).fill(0)
  for (const p of shows || []) {
    if (offices && !offices.includes(String(p.office || '').trim())) continue
    const m = parseInt(String(p.startDate || '').slice(5, 7), 10) - 1
    if (m >= 0 && m < 12) out[m]++
  }
  return out
}

// 攤位形式：空字串歸「未填」；已知形式照固定順序，其他自訂值接在後面，「未填」放最後
export function boothFormatOf(p) {
  return String(p?.boothFormat || '').trim() || NO_FORMAT
}

// 攤位數量分組：1、2、3、4 以上；沒填或 <= 0 歸「未填」
export function boothSizeBucket(p) {
  const n = Number(p?.boothSize)
  if (!(n > 0)) return NO_SIZE
  const r = Math.max(1, Math.round(n))
  return r >= 4 ? SIZE_BUCKETS[3] : SIZE_BUCKETS[r - 1]
}

// 分公司 × 分類 交叉統計(場數)。columnOrder 之外的分類接在後面；「未填」固定最後；
// 沒出現過的分類不列欄(未填也一樣，沒有就不顯示)。
export function crosstabByOffice(shows, keyFn, columnOrder = [], lastKey = null) {
  const cells = new Map() // office -> Map(col -> n)
  const seen = new Set()
  for (const p of shows || []) {
    const office = String(p.office || '').trim() || '未指定'
    const col = keyFn(p)
    seen.add(col)
    if (!cells.has(office)) cells.set(office, new Map())
    const m = cells.get(office)
    m.set(col, (m.get(col) || 0) + 1)
  }
  const known = columnOrder.filter(c => seen.has(c))
  const extra = [...seen].filter(c => !columnOrder.includes(c) && c !== lastKey).sort((a, b) => a.localeCompare(b))
  const columns = [...known, ...extra, ...(lastKey && seen.has(lastKey) ? [lastKey] : [])]
  const rows = sortByOfficeOrder([...cells.keys()]).map(office => {
    const m = cells.get(office)
    const counts = Object.fromEntries(columns.map(c => [c, m.get(c) || 0]))
    return { office, counts, total: columns.reduce((n, c) => n + counts[c], 0) }
  })
  const totals = Object.fromEntries(columns.map(c => [c, rows.reduce((n, r) => n + r.counts[c], 0)]))
  return { columns, rows, totals, total: rows.reduce((n, r) => n + r.total, 0) }
}

export const boothFormatByOffice = (shows) =>
  crosstabByOffice(shows, boothFormatOf, BOOTH_FORMAT_ORDER, NO_FORMAT)
export const boothSizeByOffice = (shows) =>
  crosstabByOffice(shows, boothSizeBucket, SIZE_BUCKETS, NO_SIZE)

// 各分公司費用總額(租金+裝潢+PR，USD)連同場數與平均，用來說明「總額 = 場數 × 平均」
export function costByOffice(shows) {
  const map = new Map()
  for (const p of shows || []) {
    const cost = (Number(p.rentUSD) || 0) + (Number(p.decorUSD) || 0) + (Number(p.prUSD) || 0)
    if (cost <= 0) continue
    const office = String(p.office || '').trim() || '未指定'
    const cur = map.get(office) || { office, shows: 0, total: 0 }
    cur.shows++
    cur.total += cost
    map.set(office, cur)
  }
  return [...map.values()].map(r => ({ ...r, avg: r.total / r.shows })).sort((a, b) => b.total - a.total)
}
