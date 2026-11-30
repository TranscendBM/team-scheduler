// 人員管理「3D 頭像連結」欄位的檢查：主管貼上模型檔(.glb)的網址，存在 people.avatarUrl。
// 這個網址會被瀏覽器直接載入當 3D 模型，所以只收 https、.glb、不帶帳號密碼，其他一律拒絕。
// 空字串代表「不使用連結」(改用專案內 public/avatars 的檔案或不顯示 3D)。
// → { ok: true, url } 或 { ok: false, error }
export const MAX_AVATAR_URL_LENGTH = 500

export function normalizeAvatarUrl(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: true, url: '' }
  if (raw.length > MAX_AVATAR_URL_LENGTH) return { ok: false, error: `3D 頭像連結太長(上限 ${MAX_AVATAR_URL_LENGTH} 字)` }
  let u
  try { u = new URL(raw) } catch { return { ok: false, error: '3D 頭像連結不是有效的網址' } }
  if (u.protocol !== 'https:') return { ok: false, error: '3D 頭像連結必須是 https:// 開頭' }
  if (u.username || u.password) return { ok: false, error: '3D 頭像連結不能含帳號密碼' }
  if (!/\.glb$/i.test(u.pathname)) return { ok: false, error: '3D 頭像連結必須指向 .glb 檔案' }
  return { ok: true, url: u.toString() }
}
