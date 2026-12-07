// 「立即同步」按鈕按完後要顯示給主管看的訊息(純函式，方便測試)。
// result 是 Cloud Function syncTradeshowsNow 的回傳；error 是 httpsCallable 丟出的錯誤。

// → { type: 'success' | 'warning', text }
export function syncResultMessage(result) {
  const created = Number(result?.created) || 0
  const updated = Number(result?.updated) || 0
  const skippedRows = Number(result?.skippedRows) || 0
  if (!result?.ok) {
    return { type: 'warning', text: '讀不到 Google Sheet，這次沒有更新任何資料，請稍後再試。' }
  }
  const parts = [`新增 ${created} 場`, `更新 ${updated} 場`]
  if (skippedRows > 0) parts.push(`${skippedRows} 列因格式不符被略過`)
  const failedTabs = (result.tabs || []).filter((t) => t.status === 'skipped' && !/不存在/.test(t.reason || ''))
  if (failedTabs.length > 0) parts.push(`${failedTabs.map((t) => t.tab).join('、')} 讀取失敗`)
  return { type: failedTabs.length > 0 ? 'warning' : 'success', text: `同步完成：${parts.join('，')}。` }
}

// 後端用 HttpsError 回的訊息(冷卻中、同步中、沒有權限)本身就是寫給使用者看的中文，直接顯示；
// 其他未預期的錯誤只顯示通用訊息，不把內部錯誤細節露給畫面。
export function syncErrorMessage(error) {
  const code = String(error?.code || '')
  if (/resource-exhausted|permission-denied|unauthenticated/.test(code) && error?.message) return error.message
  return '同步失敗，請稍後再試。'
}
