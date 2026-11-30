// 主管儀表板「團隊近期重點」：每位組員(人員管理裡的設計師 / Planner)近期負責的比較大的工作或專案。
// 純函式，不碰 Firestore/React，方便單元測試。today 從外面傳入('YYYY-MM-DD')。
//
// 「比較大的工作」= 秀展、活動、報獎、設計類專案(projects 集合)，不含個別的設計發稿需求(那是日常小件，
// 數量多，列出來會蓋掉真正的大案子)。範圍：還沒結束，而且從今天算起 horizonDays 天內開始(或已經在進行中)。
// 日期待定的秀展(Sheet 寫「11月待定」，起日只是該月 1 日)照樣列出，但不算「進行中」。
import { addDays } from './tradeshowCountdown'

export const BIG_PROJECT_TYPES = ['tradeshow', 'event', 'award', 'design', 'seasonal_kv']
const ROLE_ORDER = { designer: 0, planner: 1 }

function isOngoing(p, today) {
  return !p.dateTbd && !!p.startDate && !!p.endDate && p.startDate <= today && p.endDate >= today
}

export function isRelevantProject(p, today, horizonDays = 90) {
  if (!BIG_PROJECT_TYPES.includes(p?.type)) return false
  if (p.endDate && p.endDate < today) return false // 已結束
  if (p.status === '已結束') return false
  if (p.startDate && p.startDate > addDays(today, horizonDays)) return false // 還很久以後
  return true
}

// → [{ person, items: [{ id, name, type, startDate, endDate, dateTbd, ongoing }], ongoingCount }]
//   人員順序：設計師在前、Planner 在後，同角色依姓名；每個人的 items 進行中的排前面，再依開始日期
export function buildTeamHighlights({ people, projects, today, horizonDays = 90 }) {
  const relevant = (projects || []).filter(p => isRelevantProject(p, today, horizonDays))
  const members = (people || [])
    .filter(p => p && (p.role === 'designer' || p.role === 'planner'))
    .sort((a, b) => (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || String(a.name || '').localeCompare(String(b.name || '')))

  return members.map(person => {
    const items = relevant
      .filter(p => (p.assignments || []).some(a => a.personId === person.id))
      .map(p => ({
        id: p.id, name: p.name || '(未命名)', type: p.type, startDate: p.startDate || '', endDate: p.endDate || '',
        dateTbd: !!p.dateTbd, ongoing: isOngoing(p, today),
      }))
      .sort((a, b) => (Number(b.ongoing) - Number(a.ongoing)) || a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name))
    return { person, items, ongoingCount: items.filter(i => i.ongoing).length }
  })
}
