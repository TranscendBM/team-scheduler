import { useState } from 'react'
import { thumbUrl } from '../utils/avatarThumb'

// 成員的靜態縮圖(列表用，很輕)。縮圖路徑由 3D 模型網址推出(見 utils/avatarThumb.js)；
// 沒有模型、或縮圖檔找不到時，退回姓名首字圓圈，不會出現破圖。
export default function MemberThumb({ name, modelUrl, version = 0, imgClass = '', fallbackClass = '' }) {
  const src = thumbUrl(modelUrl, version)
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
