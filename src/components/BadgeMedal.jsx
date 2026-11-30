import { useId } from 'react'
import { MATERIAL_PATHS } from './MaterialIcon'

// 專案紀念章：圓形章，章面是專案類型的圖示(Google Material Symbols)。所有職務拿到的是同一種章，沒有等級之分。
// 顏色用 Apple 系統色：展覽藍、活動橘、報獎綠、設計紫。
const STYLE = {
  tradeshow: { from: '#5AC8FA', to: '#007AFF' },
  event: { from: '#FFD60A', to: '#FF9500' },
  award: { from: '#63E6A1', to: '#28A745' },
  design: { from: '#E2A5FF', to: '#AF52DE' },
  seasonal_kv: { from: '#E2A5FF', to: '#AF52DE' },
}

// 章面圖案：Google Material Symbols(展覽=storefront、活動=celebration、報獎=trophy、設計=palette)，放在白色內圓正中央
const GLYPH = { tradeshow: 'storefront', event: 'celebration', award: 'trophy', design: 'palette', seasonal_kv: 'palette' }

function Glyph({ type, color }) {
  const d = MATERIAL_PATHS[GLYPH[type] || 'palette']
  return (
    <svg x="26" y="26" width="48" height="48" viewBox="0 -960 960 960">
      <path d={d} fill={color} />
    </svg>
  )
}

export default function BadgeMedal({ type = 'design', year, size = 64, title }) {
  const id = useId().replace(/:/g, '')
  const st = STYLE[type] || STYLE.design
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
      <Glyph type={type} color={st.to} />
    </svg>
  )
}
