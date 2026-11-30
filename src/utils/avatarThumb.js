// 工作室、首頁小預覽用的「靜態縮圖」：3D 模型一個 2.5–5 MB，十幾位同事全載入會讓手機很慢，
// 所以列表一律先顯示小張 PNG，點選某位才載入他的 3D。
// 縮圖由離線腳本(scripts/avatar-thumbs)在模型更新時一次產生，放在 public/avatars/thumbs/<檔名>.png，
// 檔名跟 3D 模型檔名一致(不含副檔名、小寫)。找不到縮圖時畫面會退回姓名首字圓圈，不會壞。
export function thumbKeyOf(modelUrl) {
  const s = String(modelUrl ?? '')
  if (!s) return ''
  const path = s.split('#')[0].split('?')[0]
  const base = path.split('/').pop() || ''
  const m = base.match(/^(.+)\.glb$/i)
  return m ? m[1].toLowerCase().replace(/[^a-z0-9._-]/g, '') : ''
}

// 縮圖檔名的候選：優先用 3D 模型檔名，其次公司信箱前綴、名字第一個英文字(例如模型叫 ashley.glb、
// 縮圖叫 ashley_lin.png 也對得到)。只保留英數與 . _ -，空的略過、重複的只留一個。
export function thumbCandidates(modelUrl, person) {
  const out = []
  const add = (k) => {
    const s = String(k || '').toLowerCase().replace(/[^a-z0-9._-]/g, '')
    if (s && !out.includes(s)) out.push(s)
  }
  add(thumbKeyOf(modelUrl))
  add(String(person?.email || '').split('@')[0])
  add(String(person?.name || '').trim().split(/\s+/)[0])
  return out
}

// 從候選裡挑出「確定存在」的縮圖。available 是 manifest.thumbs(實際有的縮圖清單)：
// 有清單 → 只挑清單裡有的(不會去請求不存在的檔案；Firebase Hosting 對不存在的檔案會回首頁，還會被瀏覽器快取)；
// 沒有清單(舊版 manifest) → 退回第一個候選，維持原本行為。
export function pickThumbKey(candidates, available) {
  if (!candidates || candidates.length === 0) return ''
  if (!Array.isArray(available)) return candidates[0]
  return candidates.find(k => available.includes(k)) || ''
}

export function thumbUrlOf(key, version = 0) {
  return key ? `/avatars/thumbs/${key}.png?v=${version || 0}` : ''
}

export function thumbUrl(modelUrl, version = 0) {
  const key = thumbKeyOf(modelUrl)
  return key ? `/avatars/thumbs/${key}.png?v=${version || 0}` : ''
}
