import { useId } from 'react'
import { MATERIAL_PATHS } from './MaterialIcon'

// 專案紀念章：統一的圓形外框(依專案類型換色)，所有職務拿到的是同一種章，沒有等級之分。
// 章面：上方是專案類型的小圖示(Google Material Symbols)，下方是專案縮寫(abbr)，讓不同專案一眼分得出來；
// 沒有縮寫時只放大圖示。專案目前沒有主視覺圖片欄位，所以不用圖片。
// 顏色用 Apple 系統色：展覽藍、活動橘、報獎綠、設計紫。
const STYLE = {
  tradeshow: { from: '#5AC8FA', to: '#007AFF' },
  event: { from: '#FFD60A', to: '#FF9500' },
  award: { from: '#63E6A1', to: '#28A745' },
  design: { from: '#E2A5FF', to: '#AF52DE' },
  seasonal_kv: { from: '#E2A5FF', to: '#AF52DE' },
}

// 章面圖案：Google Material Symbols(展覽=storefront、活動=celebration、報獎=trophy、設計=palette)
const GLYPH = { tradeshow: 'storefront', event: 'celebration', award: 'trophy', design: 'palette', seasonal_kv: 'palette' }

// 縮寫字級：字越多越小，才放得進內圓(內圓直徑 72)
function abbrSize(abbr) {
  const n = Array.from(abbr).length
  if (n <= 2) return 24
  if (n === 3) return 19
  if (n === 4) return 15
  return 12
}

export default function BadgeMedal({ type = 'design', year, size = 64, title, abbr = '' }) {
  const id = useId().replace(/:/g, '')
  const st = STYLE[type] || STYLE.design
  const d = MATERIAL_PATHS[GLYPH[type] || 'palette']
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={title || `${year || ''} 專案紀念章`}>
      <defs>
        <linearGradient id={`ring-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={st.from} />
          <stop offset="1" stopColor={st.to} />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="46" fill={`url(#ring-${id})`} />
      <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="2" />
      <circle cx="50" cy="50" r="36" fill="#fff" />
      <circle cx="50" cy="50" r="36" fill="none" stroke={st.to} strokeOpacity="0.25" strokeWidth="1.5" />
      {abbr ? (
        <>
          <svg x="38" y="22" width="24" height="24" viewBox="0 -960 960 960"><path d={d} fill={st.to} fillOpacity="0.85" /></svg>
          <text x="50" y="69" textAnchor="middle" fontSize={abbrSize(abbr)} fontWeight="700" fill={st.to}
            fontFamily='-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Microsoft JhengHei", sans-serif'>{abbr}</text>
        </>
      ) : (
        <svg x="26" y="26" width="48" height="48" viewBox="0 -960 960 960"><path d={d} fill={st.to} /></svg>
      )}
    </svg>
  )
}
