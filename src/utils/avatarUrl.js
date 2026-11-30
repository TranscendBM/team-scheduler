// 人員管理「3D 頭像連結」欄位的檢查：主管貼上模型檔(.glb)的網址，存在 people.avatarUrl。
// 這個網址會被瀏覽器直接載入當 3D 模型，所以只收 https、.glb、不帶帳號密碼，其他一律拒絕。
// 空字串代表「不使用連結」(改用專案內 public/avatars 的檔案或不顯示 3D)。
// → { ok: true, url } 或 { ok: false, error }
export const MAX_AVATAR_URL_LENGTH = 500

// 公司 server 的 3D 模型資料夾沒有設定 CORS，瀏覽器不讓網站直接讀，所以這個資料夾底下的網址改走本站的
// 中繼(Cloud Function avatarProxy，由 Hosting rewrite 成 /avatarProxy)。其他 https 網址仍直接載入。
// 要跟 functions/index.js 的 AVATAR_PROXY_PREFIXES 保持一致(中繼那邊有同一份允許清單，不在清單內會被拒絕)。
export const AVATAR_PROXY_PREFIXES = ['https://www.transcend-info.com/pr/download/elvis/3d/']

// 實際拿去載入 3D 模型的網址：屬於上述資料夾的走中繼，其他原樣
export function resolveAvatarSrc(url) {
  const s = String(url ?? '')
  return AVATAR_PROXY_PREFIXES.some(p => s.startsWith(p)) ? `/avatarProxy?u=${encodeURIComponent(s)}` : s
}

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
