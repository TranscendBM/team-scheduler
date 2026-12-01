import { useCallback, useEffect, useState } from 'react'
import { initialsOf } from '../utils/companionMessages'
import CompanionModel from './CompanionModel'
import { loadAvatarManifest, resolveGlbKey, glbUrl, EMPTY_MANIFEST } from '../utils/avatarManifest'

const TONE = {
  info: 'bg-white border-gray-200 text-gray-700',
  warn: 'bg-amber-50 border-amber-200 text-amber-800',
  good: 'bg-emerald-50 border-emerald-200 text-emerald-800',
}

// 儀表板最上面的「我的夥伴」：角色 + 對話泡泡。
// 角色優先順序：3D 模型(人員管理填的連結 modelUrl → 專案內 manifest 的 .glb) → 圖片 public/avatars/<key>.png → Google 頭像 → 姓名縮寫。
// 拖曳角色只會旋轉 3D 模型、點角色只會彈跳一下，都不會換訊息；要換提醒訊息請按對話泡泡裡獨立的「下一則」按鈕，
// 這樣拖曳旋轉時不會誤切訊息。
export default function CompanionCard({ name, avatarKey, avatarKeys, modelUrl, photoURL, messages }) {
  const [idx, setIdx] = useState(0)
  const [bouncing, setBouncing] = useState(false)
  const [imgFailed, setImgFailed] = useState(false)
  const [photoFailed, setPhotoFailed] = useState(false)
  const [manifest, setManifest] = useState(EMPTY_MANIFEST)
  const [failedSrc, setFailedSrc] = useState('')

  const keysId = (avatarKeys || [avatarKey]).filter(Boolean).join('|')
  useEffect(() => {
    let alive = true
    if (keysId) loadAvatarManifest().then(m => alive && setManifest(m))
    return () => { alive = false }
  }, [keysId])
  const glbKey = keysId ? resolveGlbKey(keysId.split('|'), manifest) : ''

  const list = messages?.length ? messages : [{ tone: 'info', text: '你好！' }]
  const msg = list[idx % list.length]
  const png = avatarKey && !imgFailed ? `/avatars/${avatarKey}.png` : null
  // 人員管理填的連結優先；沒有才用專案內的檔案。連結載入失敗(連結錯、CORS 沒開)就退回圖片/縮寫
  const src3d = modelUrl || (glbKey ? glbUrl(glbKey, manifest) : '')
  const show3d = !!src3d && failedSrc !== src3d

  // 換下一則：只有「下一則」按鈕會呼叫；角色本身(點或拖曳)不會換訊息
  const next = useCallback(() => setIdx(i => (i + 1) % list.length), [list.length])
  const bounce = useCallback(() => setBouncing(true), [])
  // 彈跳動畫播完就移除 class(不能用 key 重新掛載，否則 3D 模型會重新載入)
  useEffect(() => {
    if (!bouncing) return
    const t = setTimeout(() => setBouncing(false), 520)
    return () => clearTimeout(t)
  }, [bouncing])
  const failGlb = useCallback(() => setFailedSrc(src3d), [src3d])

  const fallback = png ? (
    <img src={png} alt={`${name || '我'}的夥伴`} onError={() => setImgFailed(true)}
      className="w-full h-full object-contain drop-shadow-md select-none" draggable={false} />
  ) : photoURL && !photoFailed ? (
    <img src={photoURL} alt="" referrerPolicy="no-referrer" onError={() => setPhotoFailed(true)}
      className="w-full h-full rounded-full object-cover border-4 border-white shadow-md" />
  ) : (
    <span className="w-full h-full rounded-full bg-indigo-100 text-indigo-600 text-3xl font-bold flex items-center justify-center border-4 border-white shadow-md">
      {initialsOf(name)}
    </span>
  )

  const body = (
    <span className={`block w-full h-full ${bouncing ? 'companion-bounce' : ''}`}>
      <span className="companion-float block w-full h-full">
        {show3d ? (
          <CompanionModel src={src3d} poster={png} tone={msg.tone}
            onError={failGlb} label={`${name || '我'}的夥伴`} />
        ) : fallback}
      </span>
    </span>
  )

  return (
    <div className="flex items-end gap-4 mb-6">
      {show3d ? (
        // 3D：容器本身不是按鈕(內部要拖曳旋轉)，點擊由 CompanionModel 判斷
        <div className="flex-shrink-0 w-32 h-40" role="img" aria-label={`${name || '我'}的 3D 夥伴，可拖曳旋轉`}>{body}</div>
      ) : (
        <button type="button" onClick={bounce} aria-label="跟夥伴打招呼"
          className="flex-shrink-0 w-24 h-24 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-full">
          {body}
        </button>
      )}

      <div className={`relative flex-1 min-w-0 border rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-sm ${TONE[msg.tone] || TONE.info}`}>
        <span className="absolute -left-1.5 bottom-6 w-3 h-3 rotate-45 border-l border-b bg-inherit border-inherit" aria-hidden="true" />
        <p>{msg.text}</p>
        {list.length > 1 && (
          <div className="mt-2 flex items-center gap-2">
            <button type="button" onClick={next}
              className="min-h-[36px] text-xs font-medium text-[#007AFF] rounded-full px-3.5 bg-[#007AFF]/10 hover:bg-[#007AFF]/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]">
              下一則 ›
            </button>
            <span className="text-note text-gray-400 tabular-nums" aria-live="polite">{(idx % list.length) + 1}/{list.length}</span>
          </div>
        )}
      </div>

      <style>{`
        @keyframes companion-float { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-5px) } }
        @keyframes companion-bounce { 0% { transform: scale(1) } 30% { transform: scale(1.12, 0.9) } 60% { transform: scale(0.95, 1.08) translateY(-8px) } 100% { transform: scale(1) } }
        .companion-float { animation: companion-float 3s ease-in-out infinite }
        .companion-bounce { animation: companion-bounce 0.5s ease-out }
        @media (prefers-reduced-motion: reduce) { .companion-float, .companion-bounce { animation: none } }
      `}</style>
    </div>
  )
}
