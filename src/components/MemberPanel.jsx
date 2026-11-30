import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import CompanionModel from './CompanionModel'
import ProjectRows from './ProjectRows'
import BadgeShelf from './BadgeShelf'
import { PRESENCE_STYLE } from '../utils/presence'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'

// 工作室點選某位同事後的面板：手機是從底部滑出的抽屜，桌面是右側面板。
// 內容：可旋轉的 3D 角色(這時才載入模型)、友善狀態、他近期負責的工作、他的專案紀念章(不顯示總數)。
// 用 portal 掛在 body 底下，不受毛玻璃卡片的 backdrop-filter 影響。
export default function MemberPanel({ person, items, modelUrl, presence, badges, onClose }) {
  const [failedUrl, setFailedUrl] = useState('')
  // 載入失敗時留一筆主控台紀錄(網址)，面板上也會直接說明原因，不再只是安靜地退回圓圈
  const failModel = useCallback(() => { console.warn('部門工作室：3D 角色載入失敗', modelUrl); setFailedUrl(modelUrl) }, [modelUrl])
  const noop = useCallback(() => {}, [])
  const closeRef = useRef(null)
  const show3d = !!modelUrl && failedUrl !== modelUrl

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const ps = presence ? PRESENCE_STYLE[presence.kind] : null
  return createPortal(
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={`${person.name}的資料`} style={{ fontFamily: FONT }}>
      <div className="absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <div className="studio-panel absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-[28px] sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[420px] sm:max-h-none sm:rounded-t-none sm:rounded-l-[28px] bg-white/90 supports-[backdrop-filter]:bg-white/80 backdrop-blur-2xl backdrop-saturate-150 shadow-2xl ring-1 ring-white/60">
        <div className="p-5 sm:p-6">
          <div className="flex items-start gap-4">
            {show3d ? (
              <div className="w-[132px] h-[164px] flex-shrink-0">
                <CompanionModel src={modelUrl} tone="info" onTap={noop} onError={failModel} label={`${person.name}的 3D 角色`} />
              </div>
            ) : (
              <div className="w-20 h-20 rounded-full bg-[#f5f5f7] text-gray-500 text-2xl font-medium flex items-center justify-center flex-shrink-0">
                {String(person.name || '?').charAt(0)}
              </div>
            )}
            <div className="min-w-0 flex-1 pt-1">
              <h2 className="text-[22px] leading-tight font-semibold tracking-tight text-[#1d1d1f] truncate">{person.name}</h2>
              <p className="text-[13px] mt-0.5" style={{ color: GRAY }}>{person.role === 'designer' ? '設計師' : 'Planner'}</p>
              {presence && ps && (
                <span className="inline-block mt-2 text-[12px] font-medium rounded-full px-2.5 py-1" style={{ color: ps.color, background: ps.bg }}>{presence.label}</span>
              )}
              {show3d && <p className="text-[11px] mt-2" style={{ color: GRAY }}>可以拖曳旋轉角色</p>}
              {!modelUrl && <p className="text-[11px] mt-2" style={{ color: GRAY }}>尚未設定 3D 角色(請主管到「人員管理」填寫 3D 頭像連結)</p>}
              {modelUrl && failedUrl === modelUrl && <p className="text-[11px] mt-2 text-[#D70015]">3D 角色載入失敗，請重新整理再試；若仍失敗請通知主管檢查連結</p>}
            </div>
            <button ref={closeRef} type="button" onClick={onClose} aria-label="關閉"
              className="w-8 h-8 rounded-full bg-black/5 hover:bg-black/10 text-gray-600 text-lg leading-none flex-shrink-0 transition-colors">×</button>
          </div>

          <div className="mt-5">
            <h3 className="text-[15px] font-semibold text-[#1d1d1f]">近期負責的工作</h3>
            <ProjectRows items={items} max={8} />
          </div>

          <div className="mt-6 pb-2">
            <BadgeShelf badges={badges} title="專案紀念章" compact emptyText="這位同事還沒有結案的專案紀念章。" />
          </div>
        </div>
      </div>
      <style>{`
        @media (prefers-reduced-motion: no-preference) {
          .studio-panel { animation: studio-panel-in .28s cubic-bezier(.2,.8,.2,1) }
          @keyframes studio-panel-in { from { transform: translateY(24px); opacity: 0 } to { transform: none; opacity: 1 } }
          @media (min-width: 640px) { @keyframes studio-panel-in { from { transform: translateX(24px); opacity: 0 } to { transform: none; opacity: 1 } } }
        }
      `}</style>
    </div>,
    document.body
  )
}
