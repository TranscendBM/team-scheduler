// 日期顯示的統一格式(純函式)。日期都是 yyyy-mm-dd；today 是台北的今天(utils/taipeiDate.js)。
//   同一年且是今年          → 5/9、5/9–5/12(月/日，不補年份，保持精簡)
//   跨年的區間              → 2026/10/01–2027/01/31(兩端都補年份，避免誤以為同一年)
//   不是今年(單日或同年區間) → 2027/03/09、2027/03/09–03/12(年份只寫一次)
// 沒給 today 時，只有跨年才補年份。格式不對的日期回空字串。

const parse = (d) => {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? { y: m[1], m: m[2], d: m[3] } : null
}

// 單一日期：今年 → 月/日；其他年份 → yyyy/mm/dd
export function shortDate(date, today) {
  const p = parse(date)
  if (!p) return ''
  if (today && p.y !== String(today).slice(0, 4)) return `${p.y}/${p.m}/${p.d}`
  return `${Number(p.m)}/${Number(p.d)}`
}

// 日期區間(結束日沒填或同一天就當單日)
export function formatDateRange(start, end, today) {
  const s = parse(start)
  if (!s) return ''
  const e = parse(end)
  if (!e || end === start) return shortDate(start, today)
  if (s.y !== e.y) return `${s.y}/${s.m}/${s.d}–${e.y}/${e.m}/${e.d}`
  if (today && s.y !== String(today).slice(0, 4)) return `${s.y}/${s.m}/${s.d}–${e.m}/${e.d}`
  return `${Number(s.m)}/${Number(s.d)}–${Number(e.m)}/${Number(e.d)}`
}
