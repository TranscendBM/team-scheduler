// 專案紀念章：專案結案後，所有負責人(設計師、Planner、以及在名單內的主管)都會獲得，保留參與專案的記憶。
// 由專案資料「推導」出來，不新增任何資料表、不需要額外填寫；純函式，今天(today)從外面傳入。
//
// 公平原則：
//  - 只看「有沒有被指派到這個專案」，不看職務、不看工作量；不同職務拿到的是同一種章，職務只當作小標註。
//  - 不提供個人章數、排名、比較；章不是績效，介面也不顯示總數。
//  - 同一個專案同一個人只會有一枚(編號 = 專案編號__成員編號，天然不重複)。
//
// 結案判定：
//  - 秀展：結束日期已過，或狀態手動標為「已結束」
//  - 報獎：頒獎典禮日已過(沒填就用結束日期)，或狀態已結束
//  - 活動、設計類(含季節 KV)：結束日期已過(沒有結束日期就用開始日期)，或狀態已結束
//  - 日期待定(dateTbd)、沒有任何日期的專案不發章
export const BADGE_TYPES = ['tradeshow', 'event', 'award', 'design', 'seasonal_kv']

// 章面用的專案縮寫(專案沒有圖片時用文字辨識)：去掉年份與符號後，
//   中文取前 2 字(「2026 台灣精品獎」→「台灣」、「尾牙」→「尾牙」)；
//   英文第一個詞是 2~5 碼大寫縮寫就直接用(「DSEI Germany 2027」→「DSEI」、「EE Awards Asia」→「EE」)，
//   否則多個詞取前 3 個詞的字首(「Computex Taipei」→「CT」)，單一詞取前 3 個字母。
// 沒有可用文字回傳空字串(章面就只顯示專案類型圖示)。
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
export function projectAbbr(name) {
  const cleaned = String(name || '').normalize('NFKC')
    .replace(/[()[\]{}"'·,.:;!?\-–—_/\\|+&*#@~<>「」『』【】《》（）、，。：；！？]/g, ' ')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/(^|\s)\d+(?=\s|$)/g, ' ')
    .trim()
  const tokens = cleaned.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return ''
  const first = tokens[0]
  const cjk = Array.from(first).filter(c => CJK.test(c)).slice(0, 2).join('')
  if (cjk) return cjk
  if (/^[A-Za-z0-9]{2,5}$/.test(first) && first === first.toUpperCase()) return first
  const latin = tokens.filter(t => /^[A-Za-z]/.test(t))
  if (latin.length >= 2) return latin.slice(0, 3).map(t => t[0].toUpperCase()).join('')
  return first.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()
}

export const BADGE_TYPE_LABEL = { tradeshow: '展覽', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }

// 紀念章的分類(工作室面板依這個分組)：順序固定；季節 KV 歸在「設計」。icon 是 Google Material Symbols(見 components/MaterialIcon.jsx)
export const BADGE_GROUPS = [
  { key: 'tradeshow', label: '展覽', icon: 'storefront' },
  { key: 'event', label: '活動', icon: 'celebration' },
  { key: 'award', label: '報獎', icon: 'trophy' },
  { key: 'design', label: '設計', icon: 'palette' },
]
export const badgeGroupKey = (type) => (['tradeshow', 'event', 'award'].includes(type) ? type : 'design')

// 把章依分類分組(沒有章的分類不回傳)；組內維持原本順序(結案日新的在前)
export function groupBadges(badges) {
  return BADGE_GROUPS
    .map(g => ({ ...g, badges: (badges || []).filter(b => badgeGroupKey(b.type) === g.key) }))
    .filter(g => g.badges.length > 0)
}

// 該專案「結案日」：過了這天就算結案。回傳 '' 代表無法判定(不發章)
export function badgeCloseDate(p) {
  if (!p || p.dateTbd) return ''
  if (p.type === 'award') return p.ceremonyDate || p.endDate || p.startDate || ''
  return p.endDate || p.startDate || ''
}

export function isProjectClosed(p, today) {
  if (!BADGE_TYPES.includes(p?.type) || p.dateTbd) return false
  if (p.status === '已結束') return true
  const close = badgeCloseDate(p)
  return !!close && close < today
}

// → [{ id, projectId, name, type, year, closeDate, role }]，最近結案的排前面
export function deriveBadges({ projects, personId, today }) {
  if (!personId || !today) return []
  const seen = new Set()
  const out = []
  for (const p of projects || []) {
    if (!isProjectClosed(p, today)) continue
    const a = (p.assignments || []).find(x => x.personId === personId)
    if (!a) continue
    const id = `${p.id}__${personId}`
    if (seen.has(id)) continue
    seen.add(id)
    const closeDate = badgeCloseDate(p) || p.endDate || p.startDate || ''
    out.push({
      id, projectId: p.id, name: p.name || '(未命名)', type: p.type, abbr: projectAbbr(p.name),
      year: Number(p.year) || Number(String(closeDate).slice(0, 4)) || 0,
      closeDate, role: a.role || '',
    })
  }
  return out.sort((x, y) => y.closeDate.localeCompare(x.closeDate) || x.name.localeCompare(y.name))
}

// ── 「新章」偵測：記錄這個帳號在這台裝置上已經看過哪些章，只有之後新增的才算新 ──
// 第一次(還沒有紀錄)只靜默建立基準，不會把過去所有的章都當成新的慶祝一遍。
export const BADGE_SEEN_KEY = (email) => `ts-badges-seen:${String(email || '').toLowerCase()}`

export function loadSeenBadges(email) {
  try {
    const raw = localStorage.getItem(BADGE_SEEN_KEY(email))
    return raw ? new Set(JSON.parse(raw)) : null
  } catch { return null }
}
export function saveSeenBadges(email, ids) {
  try { localStorage.setItem(BADGE_SEEN_KEY(email), JSON.stringify([...ids].slice(-3000))) } catch { /* 忽略 */ }
}

// seen 為 null(第一次) → newIds 一律空，baseline 為目前全部；否則 newIds 是不在 seen 裡的章
export function diffNewBadges(badges, seen) {
  const all = (badges || []).map(b => b.id)
  if (!seen) return { newIds: [], baseline: new Set(all) }
  return { newIds: all.filter(id => !seen.has(id)), baseline: new Set([...seen, ...all]) }
}
