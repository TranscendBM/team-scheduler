// 3D 頭像清單：public/avatars/manifest.json
//   { "v": 4, "glb": ["ashley_lin", "tingwei"], "aliases": { "tingwei135": "tingwei" } }
// - glb：有 3D 模型的檔名(對應 /avatars/<檔名>.glb)
// - aliases：同一個人的其他信箱前綴(例如登入 Gmail)對到同一個檔名
// - v：版本號，換模型時加 1，網址跟著變，瀏覽器才不會用到快取(Firebase 對靜態檔預設快取 1 小時)
// 儀表板的夥伴卡片與人員管理頁共用同一份，兩邊的頭像永遠同步。
//
// Firebase Hosting 對不存在的檔案會回首頁(不是 404)，所以不能用「試著抓 .glb」判斷有沒有，要看清單。
export const EMPTY_MANIFEST = { v: 0, glb: [], aliases: {} }

let manifestPromise = null
export function loadAvatarManifest() {
  manifestPromise ||= fetch('/avatars/manifest.json', { cache: 'no-cache' })
    .then(r => r.json())
    .then(j => ({
      v: j?.v ?? 0,
      glb: Array.isArray(j?.glb) ? j.glb : [],
      aliases: j?.aliases && typeof j.aliases === 'object' ? j.aliases : {},
    }))
    .catch(() => EMPTY_MANIFEST)
  return manifestPromise
}

// keys：這個人所有信箱的前綴(見 avatarKeys)。回傳第一個在清單裡找得到的檔名，沒有就回傳空字串
export function resolveGlbKey(keys, manifest) {
  const m = manifest || EMPTY_MANIFEST
  return (keys || []).map(k => m.aliases?.[k] || k).find(k => m.glb?.includes(k)) || ''
}

export function glbUrl(key, manifest) {
  return `/avatars/${key}.glb?v=${manifest?.v ?? 0}`
}
