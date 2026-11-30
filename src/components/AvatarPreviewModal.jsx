import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import CompanionModel from './CompanionModel'

// 放大預覽 3D 角色(可拖曳旋轉)：人員管理卡片的 ⤢，以及編輯視窗輸入連結後的「預覽」(用來確認連結和 CORS 設定正確)。
// src：模型檔完整網址
// 用 portal 掛在 body 底下：父層如果有 backdrop-filter / transform(例如毛玻璃卡片)，position:fixed 會以父層為基準，視窗就會被卡在卡片裡
export default function AvatarPreviewModal({ name, src, onClose }) {
  const [failed, setFailed] = useState(false)
  const fail = useCallback(() => setFailed(true), [])
  const noop = useCallback(() => {}, [])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="fixed inset-0 z-[60] bg-black/30 backdrop-blur-sm flex items-center justify-center p-4" onClick={(e) => { e.stopPropagation(); onClose() }} role="dialog" aria-modal="true" aria-label={`${name}的 3D 頭像`}>
      <div className="bg-white/90 supports-[backdrop-filter]:bg-white/75 backdrop-blur-2xl backdrop-saturate-150 ring-1 ring-white/60 rounded-3xl shadow-2xl w-80 p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-2">
          <p className="font-semibold text-gray-800">{name}</p>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none" aria-label="關閉">✕</button>
        </div>
        <div className="h-72 flex items-center justify-center">
          {failed ? (
            <p className="text-sm text-gray-500 px-4 text-center">模型載入失敗，請確認連結正確，且伺服器有允許本站讀取(CORS)</p>
          ) : (
            <CompanionModel src={src} tone="info" onTap={noop} onError={fail} label={`${name}的 3D 頭像`} />
          )}
        </div>
        <p className="text-xs text-gray-500 mt-2 text-center">可拖曳旋轉・登入後儀表板也會顯示這個角色</p>
      </div>
    </div>,
    document.body
  )
}
