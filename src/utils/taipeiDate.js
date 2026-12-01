// 全站「今天」與日曆日的唯一來源：一律用 Asia/Taipei，不看使用者電腦的時區。
// 之前有的地方用瀏覽器本機時間、有的用 toISOString(UTC，台北凌晨 0~8 點會變成前一天)，
// 在不同時區或凌晨時段會讓「逾期 / 今天到期」差一天。要算今天就從這裡拿。
const FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })

// Date → 'yyyy-mm-dd'(台北當地的那一天)
export function taipeiDateStr(d = new Date()) {
  return FMT.format(d)
}

// 今天(台北)。now 可注入，方便測試
export function taipeiToday(now = new Date()) {
  return taipeiDateStr(now)
}
