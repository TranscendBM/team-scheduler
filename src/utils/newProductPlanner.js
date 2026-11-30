// 新品上官網的「負責 Planner」：實際維護新品資料(文案、進度、上線)的人，通常是一位 Planner。
// 設定存在 settings/newProductPlanner：{ email, name }，由主管在「產品線負責設計師」頁最上方調整，換人時改這裡就好。
// 跟「產品線負責設計師」不同：設計師只看自己負責分類的新品，這位 Planner 看全部新品。純函式。
import { isLive, sortByLaunch } from './newProducts'
import { isOwnerMe } from './productLineOwners'

export const NP_PLANNER_PATH = ['settings', 'newProductPlanner']

// 設定裡有沒有指定人(email 或名字至少一個)
export const hasNewProductPlanner = (cfg) => !!(cfg && (String(cfg.email || '').trim() || String(cfg.name || '').trim()))

// 這個人是不是新品上官網的負責 Planner：登入信箱相同，或名字相同(同 isOwnerMe 的比對規則)
export function isNewProductPlanner(cfg, { email, names } = {}) {
  if (!hasNewProductPlanner(cfg)) return false
  return isOwnerMe({ email: cfg.email, name: cfg.name }, { email, names })
}

// 負責 Planner 的工作清單：全部還沒上線的新品，預計上線日近的在前(已上線的退出清單，只回傳件數供顯示)
export function plannerNewProducts(products) {
  const list = products || []
  return { active: sortByLaunch(list.filter(p => !isLive(p))), liveCount: list.filter(isLive).length }
}

// 設定頁存檔用的資料：清除時 email/name 都是空字串
export const plannerConfigOf = (person) => ({ email: String(person?.email || '').trim(), name: String(person?.name || '').trim() })
