// 成員的顯示順序：主管在「人員管理」用 ↑↓ 調整，順序存在每位成員的 people.sortOrder(數字，越小越前面)。
// 人員管理、部門工作室、首頁預覽、主管團隊區塊共用同一套排序。純函式。
//
// 排序規則：先分組(設計師在前、Planner 在後)，同組內依 sortOrder，沒設過順序的排在後面(依姓名)。
// 調整順序只在同一組內移動，所以不會把設計師和 Planner 的順序混在一起。
const ROLE_RANK = { designer: 0, planner: 1 }
const rank = (p) => (p?.role in ROLE_RANK ? ROLE_RANK[p.role] : 2)
const orderOf = (p) => (Number.isFinite(p?.sortOrder) ? p.sortOrder : Infinity)

export function comparePeople(a, b) {
  return (rank(a) - rank(b))
    || (orderOf(a) === orderOf(b) ? 0 : orderOf(a) < orderOf(b) ? -1 : 1)
    || String(a?.name || '').localeCompare(String(b?.name || ''), 'zh-TW')
}

export const sortPeople = (people) => [...(people || [])].sort(comparePeople)

const STEP = 10

// 把 group(同一組成員，已經是顯示順序)裡的 id 往前(-1)或往後(1)移一格，
// 回傳要寫回去的 [{ id, sortOrder }]：整組重新編成 10、20、30…(避免大家順序值相同或留下空洞)，
// 只回傳「值真的有變」的人，寫入量最少。移不動(已在頭尾、找不到 id、方向不對)回傳空陣列。
export function reorderGroup(group, id, dir) {
  const list = sortPeople(group)
  const i = list.findIndex(p => p.id === id)
  const j = i + (dir < 0 ? -1 : 1)
  if (i < 0 || (dir !== -1 && dir !== 1) || j < 0 || j >= list.length) return []
  const moved = [...list]
  ;[moved[i], moved[j]] = [moved[j], moved[i]]
  return moved
    .map((p, k) => ({ id: p.id, sortOrder: (k + 1) * STEP, prev: p.sortOrder }))
    .filter(u => u.prev !== u.sortOrder)
    .map(({ id: uid, sortOrder }) => ({ id: uid, sortOrder }))
}

// ── 用名字排序(給只有「使用者帳號」、沒有人員資料的頁面用)──
// 審核頁、設計師儀表板、輪值頁、產品線負責人頁的設計師清單來自 users(登入帳號)，顯示名稱就是人員管理的姓名；
// 所以把人員管理排好的「姓名順序」拿來當標準，這些頁面照這個順序排，不再各自寫死 Sherry、Tingwei…
export const designerNameOrder = (people) => sortPeople((people || []).filter(p => p?.role === 'designer')).map(p => p.name)
export const plannerNameOrder = (people) => sortPeople((people || []).filter(p => p?.role === 'planner')).map(p => p.name)

const low = (s) => String(s || '').trim().toLowerCase()

// 這個名字在順序清單裡排第幾(不分大小寫、前後空白)；不在清單裡回傳 Infinity(排在後面)
export function nameRank(name, order) {
  const i = (order || []).findIndex(n => low(n) === low(name))
  return i === -1 ? Infinity : i
}

// 依名字順序排序：清單內的照順序，清單外的排後面(彼此依姓名)。不改動原本的陣列
export function sortByNameOrder(list, getName, order) {
  return [...(list || [])].sort((a, b) => {
    const ra = nameRank(getName(a), order), rb = nameRank(getName(b), order)
    return (ra === rb ? 0 : ra < rb ? -1 : 1) || String(getName(a) || '').localeCompare(String(getName(b) || ''), 'zh-TW')
  })
}
