// 輕量慶祝的設定與節流：純函式 + 薄薄一層 storage 包裝(storage 讀寫失敗一律當成預設值，不會當掉)。
// 原則：慶祝效果預設開啟、可以關掉；尊重系統「減少動態效果」；**每次登入(同一個瀏覽器分頁工作階段)最多一次**，
// 不做連續獎勵、不做次數統計。
export const CELEBRATE_OFF_KEY = 'ts-celebrate-off' // 存在本機：'1' = 使用者關閉
export const CELEBRATED_SESSION_KEY = 'ts-celebrated-session'

export function loadCelebrateEnabled() {
  try { return localStorage.getItem(CELEBRATE_OFF_KEY) !== '1' } catch { return true }
}
export function saveCelebrateEnabled(on) {
  try { on ? localStorage.removeItem(CELEBRATE_OFF_KEY) : localStorage.setItem(CELEBRATE_OFF_KEY, '1') } catch { /* 忽略 */ }
}
export function hasCelebratedThisSession() {
  try { return sessionStorage.getItem(CELEBRATED_SESSION_KEY) === '1' } catch { return false }
}
export function markCelebratedThisSession() {
  try { sessionStorage.setItem(CELEBRATED_SESSION_KEY, '1') } catch { /* 忽略 */ }
}

// 要不要現在慶祝：使用者沒關閉，而且這次登入還沒慶祝過
export function shouldCelebrate({ enabled, alreadyThisSession }) {
  return !!enabled && !alreadyThisSession
}
