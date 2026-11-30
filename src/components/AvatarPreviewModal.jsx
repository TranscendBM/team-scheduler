import { useCallback, useEffect, useState } from 'react'
import CompanionModel from './CompanionModel'
import { glbUrl } from '../utils/avatarManifest'

// 人員管理頁：點頭像放大預覽 3D 角色(可拖曳旋轉)。模型檔數 MB，所以只在點開時才載入，列表上不載入。
export default function AvatarPreviewModal({ name, glbKey, manifest, onClose }) {
  const [failed, setFailed] = useState(false)
  const fail = useCallback(() => setFailed(true), [])
  const noop = useCallback(() => {}, [])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={`${name}的 3D 頭像`}>
      <div className="bg-white rounded-2xl shadow-xl w-80 p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-2">
          <p className="font-semibold text-gray-800">{name}</p>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none" aria-label="關閉">✕</button>
        </div>
        <div className="h-72 rounded-xl bg-gray-50 flex items-center justify-center">
          {failed ? (
            <p className="text-sm text-gray-500">模型載入失敗</p>
          ) : (
            <CompanionModel src={glbUrl(glbKey, manifest)} tone="info" onTap={noop} onError={fail} label={`${name}的 3D 頭像`} />
          )}
        </div>
        <p className="text-xs text-gray-400 mt-2 text-center">可拖曳旋轉・登入後儀表板也會顯示這個角色</p>
      </div>
    </div>
  )
}
