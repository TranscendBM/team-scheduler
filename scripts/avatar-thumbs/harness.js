/* global document, fetch, location, setTimeout, URLSearchParams, createImageBitmap */
// 離線縮圖工具(2/2)：在瀏覽器裡載入每個 3D 模型，拍成 240x300 透明 PNG，POST 給 receiver.mjs 寫檔。
// 參數：keys=模型檔名(不含 .glb，逗號分隔)、base=模型所在路徑(預設 /avatars-export)、port=接收器埠(預設 5199)
import '@google/model-viewer'

const params = new URLSearchParams(location.search)
const keys = (params.get('keys') || '').split(',').map(s => s.trim()).filter(Boolean)
const base = params.get('base') || '/avatars-export'
const port = params.get('port') || '5199'
const wait = Number(params.get('wait')) || 500 // 貼圖大或機器慢時可加長(毫秒)
const W = 240
const H = 300
const log = (msg) => { document.getElementById('log').textContent += msg + '\n' }

async function shoot(key) {
  const mv = document.createElement('model-viewer')
  mv.setAttribute('src', `${base}/${key}.glb`)
  mv.setAttribute('interaction-prompt', 'none')
  mv.setAttribute('shadow-intensity', '0.7')
  mv.setAttribute('exposure', '1.1')
  mv.style.cssText = `width:${W}px;height:${H}px;background:transparent;display:block`
  document.getElementById('stage').appendChild(mv)
  await new Promise((resolve, reject) => {
    mv.addEventListener('load', resolve, { once: true })
    mv.addEventListener('error', () => reject(new Error('模型載入失敗')), { once: true })
  })
  await new Promise(r => setTimeout(r, wait)) // 等貼圖與陰影穩定
  const blob = await mv.toBlob({ mimeType: 'image/png' })
  // 統一縮成 240x300，檔案才小(一張約 50–100 KB)
  const bmp = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  canvas.getContext('2d').drawImage(bmp, 0, 0, W, H)
  const out = await new Promise(r => canvas.toBlob(r, 'image/png'))
  const res = await fetch(`http://127.0.0.1:${port}/thumb/${key}`, { method: 'POST', body: out })
  if (!res.ok) throw new Error(`接收器回應 ${res.status}`)
  mv.remove()
  return out.size
}

;(async () => {
  if (keys.length === 0) { log('請在網址加上 ?keys=ashley_lin,tingwei,…'); return }
  for (const key of keys) {
    try { log(`✔ ${key}  ${(await shoot(key) / 1024).toFixed(0)} KB`) } catch (e) { log(`✖ ${key}  ${e.message}`) }
  }
  log('完成')
  document.title = 'done'
})()
