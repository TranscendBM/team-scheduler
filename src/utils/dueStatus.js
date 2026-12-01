// 到期狀態的統一判定(純函式)：「已逾期」與「即將到期」分開，不混在一起。
//   逾期     = 日期已過(到期日隔天起算，逾期 1 天)
//   今天到期 = 就是今天，還沒逾期
//   即將到期 = 1 ~ soonDays 天內
//   其餘     = 還早(ok)
// 日期都是 yyyy-mm-dd 日曆日；today 由呼叫端傳入(用 utils/taipeiDate.js 的台北今天)。
import { daysBetween } from './tradeshowCountdown'

export const DUE_STATES = ['overdue', 'today', 'soon', 'ok']

// → null(沒填日期) | { state, days }；days：逾期=已逾期天數(正數)，其餘=還剩幾天
export function dueStatus(date, today, { soonDays = 3 } = {}) {
  if (!date || !today) return null
  const diff = daysBetween(today, date) // 日期 - 今天
  if (!Number.isFinite(diff)) return null
  if (diff < 0) return { state: 'overdue', days: -diff }
  if (diff === 0) return { state: 'today', days: 0 }
  if (diff <= soonDays) return { state: 'soon', days: diff }
  return { state: 'ok', days: diff }
}

// 顯示文字。verb：到期的說法，例如 '到期'(預設)、'上線'、'發送'
export function dueLabel(st, verb = '到期') {
  if (!st) return ''
  if (st.state === 'overdue') return `逾期 ${st.days} 天`
  if (st.state === 'today') return `今天${verb}`
  if (st.state === 'soon') return `${st.days} 天後${verb}`
  return ''
}

// 把多筆狀態分開統計：{ overdue, today, soon }。today 算在「即將」之外，另外一欄
export function countDue(states) {
  const c = { overdue: 0, today: 0, soon: 0 }
  for (const s of states) if (s && c[s.state] !== undefined) c[s.state]++
  return c
}
