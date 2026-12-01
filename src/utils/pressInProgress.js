// 進行中新聞稿(來自 ts-press)的顯示輔助。純函式，方便測試。
export const PRESS_URL = 'https://ts-press.web.app/press'

// 對應 ts-press 的 CATEGORY_LABELS
export const PRESS_CATEGORY_LABELS = {
  brand: '品牌', revenue: '營收', consumer: '商規產品', industrial: '工規產品', exhibition: '秀展',
}

export function pressCategoryLabel(c) { return PRESS_CATEGORY_LABELS[c] || c || '' }

// 距離計畫發送日的狀態：逾期(日期已過還沒發)、今天、近 3 天內、一般；沒排日期回 null
export function pressDueStatus(scheduledDate, today) {
  if (!scheduledDate) return null
  const ms = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  const days = Math.round((ms(scheduledDate) - ms(today)) / 86400000)
  if (days < 0) return { tone: 'overdue', days: -days, label: `逾期 ${-days} 天` }
  if (days === 0) return { tone: 'soon', days, label: '今天發送' }
  if (days <= 3) return { tone: 'soon', days, label: `${days} 天後發送` }
  return { tone: 'normal', days, label: '' }
}
