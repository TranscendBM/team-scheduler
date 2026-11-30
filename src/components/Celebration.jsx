import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  loadCelebrateEnabled, saveCelebrateEnabled, hasCelebratedThisSession, markCelebratedThisSession, shouldCelebrate,
} from '../utils/celebrate'

// 輕量慶祝：完成需求、第一次看到新的紀念章時出現一下(約 2.5 秒)。
// - 角色沒有骨架動畫，所以用「柔光 + 少量彩色紙片 + 底部小提示」，全部是介面動畫。
// - 不擋操作(pointer-events: none)、對螢幕閱讀器隱藏(aria-hidden，提示文字用 role=status 念一次)。
// - 使用者可以關閉(存在本機)；系統設定「減少動態效果」時不放紙片和動畫，只顯示底部的小提示。
// - 每次登入最多一次(同一個分頁工作階段)，不做連續獎勵、不累計次數。
const Ctx = createContext({ celebrate: () => false, enabled: true, setEnabled: () => {} })
export const useCelebration = () => useContext(Ctx)

const COLORS = ['#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#5AC8FA', '#007AFF', '#AF52DE', '#FF2D55']
const SHOW_MS = 2600

function makePieces(count = 28) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5
    const dist = 120 + Math.random() * 190
    return {
      id: i,
      dx: Math.round(Math.cos(angle) * dist),
      dy: Math.round(Math.sin(angle) * dist - 60), // 整體稍微往上噴
      rot: Math.round((Math.random() - 0.5) * 720),
      color: COLORS[i % COLORS.length],
      delay: Math.round(Math.random() * 120),
      w: 6 + Math.round(Math.random() * 5),
      h: 9 + Math.round(Math.random() * 6),
    }
  })
}

export function CelebrationProvider({ children }) {
  const [enabled, setEnabledState] = useState(loadCelebrateEnabled)
  const [burst, setBurst] = useState(null) // { id, message, pieces }
  const timer = useRef(null)

  const setEnabled = useCallback((on) => { setEnabledState(on); saveCelebrateEnabled(on) }, [])

  const celebrate = useCallback((message = '') => {
    if (!shouldCelebrate({ enabled, alreadyThisSession: hasCelebratedThisSession() })) return false
    markCelebratedThisSession()
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    setBurst({ id: Date.now(), message, pieces: reduced ? [] : makePieces(), reduced: !!reduced })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setBurst(null), SHOW_MS)
    return true
  }, [enabled])

  useEffect(() => () => clearTimeout(timer.current), [])

  const value = useMemo(() => ({ celebrate, enabled, setEnabled }), [celebrate, enabled, setEnabled])
  return (
    <Ctx.Provider value={value}>
      {children}
      {burst && <CelebrationLayer burst={burst} />}
    </Ctx.Provider>
  )
}

function CelebrationLayer({ burst }) {
  return (
    <>
      <div className="fixed inset-0 z-[70] pointer-events-none overflow-hidden" aria-hidden="true">
        {!burst.reduced && (
          <>
            <div className="celebrate-glow" />
            {burst.pieces.map(p => (
              <span key={p.id} className="celebrate-piece"
                style={{ '--dx': `${p.dx}px`, '--dy': `${p.dy}px`, '--rot': `${p.rot}deg`, background: p.color, width: p.w, height: p.h, animationDelay: `${p.delay}ms` }} />
            ))}
          </>
        )}
      </div>
      {burst.message && (
        <div role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[70] pointer-events-none px-4 py-2 rounded-full text-[13px] font-medium text-[#1d1d1f] bg-white/85 supports-[backdrop-filter]:bg-white/70 backdrop-blur-xl ring-1 ring-black/5 shadow-lg celebrate-toast">
          {burst.message}
        </div>
      )}
      <style>{`
        .celebrate-glow { position: absolute; left: 50%; top: 42%; width: 70vmin; height: 70vmin; margin: -35vmin 0 0 -35vmin; border-radius: 9999px;
          background: radial-gradient(circle, rgba(255,214,10,0.38) 0%, rgba(255,149,0,0.16) 40%, rgba(255,255,255,0) 70%);
          animation: celebrate-glow 1.8s ease-out forwards }
        .celebrate-piece { position: absolute; left: 50%; top: 42%; border-radius: 2px; opacity: 0;
          animation: celebrate-burst 1.7s cubic-bezier(.15,.7,.25,1) forwards }
        .celebrate-toast { animation: celebrate-toast ${SHOW_MS}ms ease forwards }
        @keyframes celebrate-glow { 0% { opacity: 0; transform: scale(.4) } 25% { opacity: 1 } 100% { opacity: 0; transform: scale(1.25) } }
        @keyframes celebrate-burst { 0% { opacity: 1; transform: translate(0,0) rotate(0) } 100% { opacity: 0; transform: translate(var(--dx), calc(var(--dy) + 140px)) rotate(var(--rot)) } }
        @keyframes celebrate-toast { 0% { opacity: 0; transform: translate(-50%, 10px) } 12% { opacity: 1; transform: translate(-50%, 0) } 85% { opacity: 1 } 100% { opacity: 0 } }
        @media (prefers-reduced-motion: reduce) { .celebrate-toast { animation: celebrate-toast-calm ${SHOW_MS}ms linear forwards } @keyframes celebrate-toast-calm { 0%, 90% { opacity: 1 } 100% { opacity: 0 } } }
      `}</style>
    </>
  )
}

// 側邊欄底部的小開關：慶祝效果 開／關(存在本機，不影響別人)
export function CelebrationToggle() {
  const { enabled, setEnabled } = useCelebration()
  return (
    <button type="button" role="switch" aria-checked={enabled} onClick={() => setEnabled(!enabled)}
      className="w-full flex items-center justify-between text-xs text-gray-500 hover:text-gray-700 transition-colors mb-2">
      <span>慶祝效果</span>
      <span className={`relative inline-block w-8 h-[18px] rounded-full transition-colors ${enabled ? 'bg-[#34C759]' : 'bg-gray-300'}`}>
        <span className={`absolute top-[2px] left-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-[14px]' : ''}`} />
      </span>
    </button>
  )
}
