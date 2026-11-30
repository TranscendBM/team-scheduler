// 工作室裡每位組員的「友善狀態」：由既有的休假(leaves)、外出(outings)、展覽(projects)推導，不需要任何額外填寫。
// 純函式，不碰 Firestore/React。today 從外面傳入('YYYY-MM-DD')。
//
// 呈現原則：中性、友善，像旅行或休息的小標籤。**不顯示假別原因**(病假、事假都一律是「休息中」)，
// 只有「出差」會說「出差中」，因為那是工作行程、不涉及隱私。在崗(沒有任何特殊狀態)就不顯示標籤，避免干擾。
// 優先順序：休假/出差 > 外出 > 展覽中。
function md(dateStr) {
  const m = String(dateStr || '').match(/^\d{4}-(\d{2})-(\d{2})$/)
  return m ? `${Number(m[1])}/${Number(m[2])}` : ''
}

// → null(在崗)，或 { kind: 'rest' | 'travel' | 'out' | 'expo', label, detail? }
export function derivePresence({ personId, leaves = [], outings = [], projects = [], today }) {
  if (!personId || !today) return null

  const current = leaves
    .filter(l => l.personId === personId && l.startDate && l.endDate && l.startDate <= today && l.endDate >= today)
    .sort((a, b) => b.endDate.localeCompare(a.endDate))[0]
  if (current) {
    const until = md(current.endDate)
    return current.type === '出差'
      ? { kind: 'travel', label: until ? `出差中・至 ${until}` : '出差中' }
      : { kind: 'rest', label: until ? `休息中・至 ${until}` : '休息中' }
  }

  if (outings.some(o => o.personId === personId && o.date === today)) return { kind: 'out', label: '外出中' }

  const expo = projects.find(p => p.type === 'tradeshow' && !p.dateTbd && p.startDate && p.endDate
    && p.startDate <= today && p.endDate >= today && (p.assignments || []).some(a => a.personId === personId))
  if (expo) return { kind: 'expo', label: '展覽中', detail: expo.name || '' }

  return null
}

// 氣泡顏色(Apple 系統色的淡色版)
export const PRESENCE_STYLE = {
  rest: { color: '#5856D6', bg: 'rgba(88,86,214,0.12)' },
  travel: { color: '#0A84FF', bg: 'rgba(10,132,255,0.12)' },
  out: { color: '#C77700', bg: 'rgba(255,149,0,0.14)' },
  expo: { color: '#248A3D', bg: 'rgba(52,199,89,0.14)' },
}
