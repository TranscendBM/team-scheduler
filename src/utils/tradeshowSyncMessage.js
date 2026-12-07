// 「立即同步」按鈕按完後要顯示給主管看的訊息(純函式，方便測試)。
// result 是 Cloud Function syncTradeshowsNow 的回傳；error 是 httpsCallable 丟出的錯誤。
//
// 判定看後端回的 outcome / tabs[].code，不比對中文文字：
//   outcome 'success' = 全部成功；'partial' = 部分成功(有分頁讀取失敗或有寫入失敗)；'failed' = 沒有成功處理任何資料。
//   分頁 code：'tab-missing' = 該年份分頁不存在(預期情況，不算失敗)；
//   'fetch-failed' / 'fetch-error' / 'load-existing-failed' = 讀取失敗；'write-failed' = 有寫入失敗。
const READ_FAILED_CODES = ['fetch-failed', 'fetch-error', 'load-existing-failed']

// → { type: 'success' | 'warning' | 'error', text }
export function syncResultMessage(result) {
  const outcome = result?.outcome || (result?.ok ? 'success' : 'failed')
  const created = Number(result?.created) || 0
  const updated = Number(result?.updated) || 0
  const skippedRows = Number(result?.skippedRows) || 0
  const failedWrites = Number(result?.failedWrites) || 0
  const tabs = Array.isArray(result?.tabs) ? result.tabs : []

  const problems = []
  const readFailed = tabs.filter((t) => READ_FAILED_CODES.includes(t.code))
  if (readFailed.length > 0) problems.push(`${readFailed.map((t) => t.tab).join('、')} 讀取失敗`)
  if (failedWrites > 0) problems.push(`${failedWrites} 筆寫入失敗`)

  if (outcome !== 'success' && outcome !== 'partial') {
    const why = problems.length > 0 ? `(${problems.join('，')})` : ''
    return { type: 'error', text: `同步失敗：這次沒有成功更新任何資料${why}，請稍後再試。` }
  }

  const parts = [`新增 ${created} 場`, `更新 ${updated} 場`]
  if (skippedRows > 0) parts.push(`${skippedRows} 列因格式不符被略過`)
  if (outcome === 'partial') {
    return { type: 'warning', text: `部分完成：${parts.join('，')}；但${problems.length > 0 ? problems.join('，') : '有部分資料沒有同步成功'}，請稍後再試一次。` }
  }
  return { type: 'success', text: `同步完成：${parts.join('，')}。` }
}

// 後端用 HttpsError 回的訊息(冷卻中、同步中、被中止、沒有權限)本身就是寫給使用者看的中文，直接顯示；
// 其他未預期的錯誤只顯示通用訊息，不把內部錯誤細節露給畫面。
export function syncErrorMessage(error) {
  const code = String(error?.code || '')
  if (/resource-exhausted|permission-denied|unauthenticated|aborted/.test(code) && error?.message) return error.message
  return '同步失敗，請稍後再試。'
}
