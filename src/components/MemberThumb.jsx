import { useState } from 'react'
import { thumbCandidates, pickThumbKey, thumbUrlOf } from '../utils/avatarThumb'

// 成員的靜態縮圖(列表用，很輕)。縮圖檔名依序用 3D 模型檔名、公司信箱前綴、名字來對，
// 而且只會請求 manifest.thumbs 清單裡確定存在的檔案(見 utils/avatarThumb.js)；
// 沒有對得到的縮圖、或縮圖載入失敗時，退回姓名首字圓圈，不會出現破圖。
export default function MemberThumb({ name, modelUrl, person, manifest, imgClass = '', fallbackClass = '' }) {
  const key = pickThumbKey(thumbCandidates(modelUrl, person), manifest?.thumbs)
  const src = thumbUrlOf(key, manifest?.v)
  const [failed, setFailed] = useState('')
  if (!src || failed === src) {
    return (
      <div className={`rounded-full bg-white/70 text-gray-500 font-medium flex items-center justify-center ${fallbackClass}`} aria-hidden="true">
        {String(name || '?').charAt(0)}
      </div>
    )
  }
  return <img src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(src)} className={imgClass} />
}
