// 設計師的 loading(手上的工作量)：審核頁右側「設計師工作量」用。純函式。
//
// 計算規則：
//  - 只算「已發稿」「設計中」兩種：這兩種才是設計師手上真正要做的事。
//    「設計確認中」是設計稿已經送出、在等對方確認，不計入 loading(另外顯示件數當參考)。
//  - 主管在需求總表標了星號(important)的案件加乘：每件算 STAR_WEIGHT 件，反映它佔用的心力比較大。
//  - 等級(輕鬆/適中/吃緊)的門檻只是給審核者快速判斷輕重的視覺輔助，不是正式的產能上限。
import { ACTIVE_STATUSES } from './requestConstants'

export const STAR_WEIGHT = 2
export const LOAD_STATUSES = ACTIVE_STATUSES.filter(s => s !== 'reviewing') // assigned、in_progress

const assignedTo = (r, email) => (r.assignedDesigners || []).includes(email)

// 這位設計師手上算 loading 的案件：星號的在前，其次交期近的
export function loadItems(requests, email) {
  return (requests || [])
    .filter(r => LOAD_STATUSES.includes(r.status) && assignedTo(r, email))
    .sort((a, b) => (b.important ? 1 : 0) - (a.important ? 1 : 0) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999'))
}

// 加乘後的 loading 分數：一般案件 1，星號案件 STAR_WEIGHT
export function loadScore(items) {
  return (items || []).reduce((sum, r) => sum + (r.important ? STAR_WEIGHT : 1), 0)
}

// 設計確認中的件數(不計入 loading，只當參考)
export function waitingCount(requests, email) {
  return (requests || []).filter(r => r.status === 'reviewing' && assignedTo(r, email)).length
}

// key 給各頁自己決定外觀用(審核頁用實心色條，設計師儀表板用淡色標籤)；門檻與名稱兩頁共用同一套
export function loadLevel(score) {
  if (score === 0) return { key: 'none', label: '目前沒有進行中案件', color: 'bg-gray-300' }
  if (score <= 2) return { key: 'light', label: '輕鬆', color: 'bg-emerald-500' }
  if (score <= 5) return { key: 'mid', label: '適中', color: 'bg-amber-500' }
  return { key: 'high', label: '吃緊', color: 'bg-red-500' }
}
