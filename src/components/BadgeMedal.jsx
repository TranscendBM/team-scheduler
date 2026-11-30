import { useId } from 'react'

// 專案紀念章(原創)：圓形章，章面是專案類型的簡單圖案 + 年份。所有職務拿到的是同一種章，沒有等級之分。
// 顏色用 Apple 系統色：展覽藍、活動橘、報獎綠、設計紫。
const STYLE = {
  tradeshow: { from: '#5AC8FA', to: '#007AFF' },
  event: { from: '#FFD60A', to: '#FF9500' },
  award: { from: '#63E6A1', to: '#28A745' },
  design: { from: '#E2A5FF', to: '#AF52DE' },
  seasonal_kv: { from: '#E2A5FF', to: '#AF52DE' },
}

function Glyph({ type, color }) {
  // 都畫在 100x100 的章面中央(約 36x30 的範圍)
  switch (type) {
    case 'tradeshow': // 展位：屋頂 + 攤位
      return (
        <g fill={color}>
          <path d="M31 47 L50 30 L69 47 Z" />
          <rect x="35" y="48" width="30" height="16" rx="2" />
          <rect x="46" y="54" width="8" height="10" rx="1.5" fill="#fff" />
        </g>
      )
    case 'event': // 活動：星
      return <path fill={color} d="M50 28 L55.3 41.6 L69.8 42.3 L58.5 51.5 L62.3 65.6 L50 57.6 L37.7 65.6 L41.5 51.5 L30.2 42.3 L44.7 41.6 Z" />
    case 'award': // 報獎：獎盃
      return (
        <g fill={color}>
          <path d="M38 30 H62 V44 C62 52 56 57 50 57 C44 57 38 52 38 44 Z" />
          <path d="M38 33 H32 C32 41 35 44 39 45 M62 33 H68 C68 41 65 44 61 45" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" />
          <rect x="47" y="56" width="6" height="7" />
          <rect x="40" y="63" width="20" height="5" rx="2" />
        </g>
      )
    default: // 設計：調色盤
      return (
        <g>
          <path fill={color} d="M50 29 C36 29 28 39 28 49 C28 60 37 68 48 68 C53 68 54 64 52 61 C50 58 52 55 56 55 H62 C67 55 72 52 72 46 C72 36 63 29 50 29 Z" />
          <circle cx="40" cy="44" r="3.2" fill="#fff" />
          <circle cx="50" cy="38" r="3.2" fill="#fff" />
          <circle cx="60" cy="44" r="3.2" fill="#fff" />
        </g>
      )
  }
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
      {year ? (
        <text x="50" y="82" textAnchor="middle" fontSize="12" fontWeight="700" fill={st.to}
          fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif">{year}</text>
      ) : null}
    </svg>
  )
}
