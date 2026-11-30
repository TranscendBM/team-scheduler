#!/usr/bin/env node
// 離線縮圖工具(1/2)：本機小接收器。harness.html 在瀏覽器裡把每個 3D 模型拍成 PNG 後，POST 到這裡寫成檔案。
// 只監聽 127.0.0.1(本機)，只接受 POST /thumb/<檔名>，檔名限小寫英數與 . _ -，只寫進 public/avatars/thumbs/。
// 用法：node scripts/avatar-thumbs/receiver.mjs   (另開一個終端機跑 npm run dev，再開 harness 頁，見 README.md)
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT = join(ROOT, 'public', 'avatars', 'thumbs')
const PORT = Number(process.env.PORT) || 5199
const MAX_BYTES = 2 * 1024 * 1024
mkdirSync(OUT, { recursive: true })

// 把 public/avatars/thumbs/ 裡實際存在的縮圖清單寫進 public/avatars/manifest.json 的 thumbs 欄位。
// 網站只會請求清單裡有的縮圖(不存在的檔案 Firebase 會回首頁，還會被瀏覽器快取)。版本號 v 請手動加 1。
const MANIFEST = join(ROOT, 'public', 'avatars', 'manifest.json')
function syncManifestThumbs() {
  const thumbs = readdirSync(OUT).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)).sort()
  const m = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  m.thumbs = thumbs
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2) + '\n')
  console.log(`manifest.thumbs = [${thumbs.join(', ')}]`)
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': '*' }

createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  const m = req.method === 'POST' && /^\/thumb\/([a-z0-9._-]{1,80})$/.exec(req.url || '')
  if (!m) { res.writeHead(404, CORS); return res.end('not found') }
  const chunks = []
  let size = 0
  req.on('data', c => {
    size += c.length
    if (size > MAX_BYTES) { res.writeHead(413, CORS); res.end('too large'); req.destroy() } else chunks.push(c)
  })
  req.on('end', () => {
    if (size > MAX_BYTES) return
    const buf = Buffer.concat(chunks)
    if (buf.length < 8 || buf.toString('latin1', 1, 4) !== 'PNG') { res.writeHead(415, CORS); return res.end('not a png') }
    writeFileSync(join(OUT, `${m[1]}.png`), buf)
    console.log(`wrote ${m[1]}.png (${(buf.length / 1024).toFixed(0)} KB)`)
    syncManifestThumbs()
    res.writeHead(200, CORS); res.end('ok')
  })
}).listen(PORT, '127.0.0.1', () => console.log(`avatar thumb receiver on http://127.0.0.1:${PORT} → ${OUT}`))
