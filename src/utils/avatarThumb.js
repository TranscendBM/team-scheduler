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

export function thumbUrl(modelUrl, version = 0) {
  const key = thumbKeyOf(modelUrl)
  return key ? `/avatars/thumbs/${key}.png?v=${version || 0}` : ''
}
