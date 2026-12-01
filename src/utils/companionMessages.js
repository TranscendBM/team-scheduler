// 儀表板「我的夥伴」的個人化訊息 —— 純函式，不碰 Firestore/React，方便單元測試。
// 訊息由現有資料用規則產生(不呼叫 AI)：問候、我負責的秀展倒數、設計師/需求人的需求狀況、主管的全公司重點。
// today 從外面傳入('YYYY-MM-DD')，測試才不用 mock 時間。
import { daysBetween, addDays, tbdLabel } from './tradeshowCountdown'
import { overdueDays, OVERDUE_WATCH_STATUSES } from './requestActions'
import { toLocalDateStr } from './requestUrgency'

export function greeting(hour) {
  if (hour < 5) return '夜深了'
  if (hour < 11) return '早安'
  if (hour < 14) return '午安'
  if (hour < 18) return '午安'
  return '辛苦了'
}

// 頭像檔名 key：信箱 @ 前面那段(小寫)；檔案放 public/avatars/<key>.png / .glb
export function emailKey(e) {
  return String(e || '').trim().toLowerCase().split('@')[0].replace(/[^a-z0-9._-]/g, '')
}
// 第一個有值的信箱(公司信箱優先，其次通知信箱、登入信箱)
export function avatarKey(...emails) {
  for (const e of emails) { const k = emailKey(e); if (k) return k }
  return ''
}
// 一個人可能有多個信箱(公司信箱、登入 Gmail)，全部列出，讓 manifest 的任何一個寫法都能對到
export function avatarKeys(...emails) {
  return [...new Set(emails.map(emailKey).filter(Boolean))]
}

// 找不到圖時顯示的縮寫：英文取前兩個字母，中文取第一個字
export function initialsOf(name) {
  const s = String(name || '').trim()
  if (!s) return '?'
  if (/^[ -~]+$/.test(s)) {
    const parts = s.split(/\s+/).filter(Boolean)
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : s.slice(0, 2)).toUpperCase()
  }
  return s[0]
}

// → [{ text, tone }]，tone: 'info' | 'warn' | 'good'。依重要性由高到低排序，最後一則一定是問候
export function buildCompanionMessages({
  name = '', role = '', today, hour = 9,
  ongoingShows = [], upcomingShows = [],
  assignedRequests = [], myRequests = [],
  manager = {},
} = {}) {
  const out = []
  const who = name ? `${name}，` : ''

  // 秀展：進行中最優先，其次是最近要開展的
  for (const p of ongoingShows.slice(0, 2)) {
    const day = daysBetween(p.startDate, today) + 1
    out.push({ tone: 'info', text: `「${p.name}」展期進行中，今天是第 ${day} 天，現場加油！` })
  }
  // 日期待定的秀展(起日只是該月 1 日)不能拿來算倒數，另外提醒
  const next = upcomingShows.find(p => !p.dateTbd)
  const tbd = upcomingShows.find(p => p.dateTbd)
  if (next) {
    const days = daysBetween(today, next.startDate)
    if (days === 0) out.push({ tone: 'warn', text: `「${next.name}」今天開展！` })
    else if (days <= 14) out.push({ tone: 'warn', text: `你負責的「${next.name}」還有 ${days} 天開展，進度都還順利嗎？` })
    else out.push({ tone: 'info', text: `下一場是「${next.name}」，還有 ${days} 天。` })
  }

  if (tbd) out.push({ tone: 'info', text: `「${tbd.name}」的日期還在確認中(${tbdLabel(tbd)})。` })

  // 設計師：指派給我、還沒結案的需求(已發稿／設計中／設計確認中)。
  // 「逾期」跟總表紅底、逾期提醒信是同一套定義(overdueDays)：只看已發稿與設計中，交期當天不算、隔天才算；
  // 已送出設計稿(設計確認中)在等 planner 確認，不算設計師逾期。
  if (role === 'designer') {
    const working = assignedRequests.filter(r => OVERDUE_WATCH_STATUSES.includes(r.status))
    const waiting = assignedRequests.filter(r => r.status === 'reviewing')
    const overdue = working.filter(r => overdueDays(r, today) > 0)
    const dueToday = working.filter(r => r.dueDate === today)
    const soon = working.filter(r => r.dueDate && r.dueDate > today && daysBetween(today, r.dueDate) <= 3)
    if (overdue.length) out.push({ tone: 'warn', text: `有 ${overdue.length} 件需求已經超過交期，先處理它們吧。` })
    if (dueToday.length) out.push({ tone: 'warn', text: `有 ${dueToday.length} 件需求今天到期。` })
    if (soon.length) out.push({ tone: 'warn', text: `有 ${soon.length} 件需求 3 天內到期。` })
    if (working.length && !overdue.length && !dueToday.length && !soon.length) {
      out.push({ tone: 'info', text: `手上有 ${working.length} 件需求進行中，目前沒有快到期的。` })
    }
    if (waiting.length) out.push({ tone: 'info', text: `有 ${waiting.length} 件已送出設計稿，等 planner 確認。` })
    if (!assignedRequests.length) out.push({ tone: 'good', text: '目前沒有進行中的需求，可以喘口氣！' })
  }

  // 需求人：我送出的需求(Planner 與他部門申請人)。Planner 負責區域的需求可以自己結案，所以「設計稿等你確認」只對 Planner 說；
  // 申請人沒有結案權限(由設計師送出後打勾結案)，只告知進度
  if (role === 'planner' || role === 'requester') {
    // 已結案只算最近 7 天(用結案時間)，不是「最近送出的幾件裡有幾件結案」
    const since = addDays(today, -6)
    const done = myRequests.filter(r => r.status === 'completed' && toLocalDateStr(r.completedAt) >= since).length
    const review = myRequests.filter(r => r.status === 'reviewing').length
    const pending = myRequests.filter(r => r.status === 'pending').length
    if (review) {
      out.push(role === 'planner'
        ? { tone: 'warn', text: `有 ${review} 件需求的設計稿等你確認。` }
        : { tone: 'info', text: `有 ${review} 件需求的設計稿已送出，正在確認中。` })
    }
    if (done) out.push({ tone: 'good', text: `最近 7 天有 ${done} 件需求已經結案，太棒了！` })
    if (pending) out.push({ tone: 'info', text: `${pending} 件需求正在等主管審核。` })
  }

  // 主管：全公司重點
  if (role === 'manager') {
    const np = manager.newProductAttention || {}
    if (np.overdue) out.push({ tone: 'warn', text: `有 ${np.overdue} 項新品上官網已逾期。` })
    if (np.soon) out.push({ tone: 'info', text: `有 ${np.soon} 項新品上官網即將上線(7 天內)。` })
    if (manager.showsSoon) out.push({ tone: 'info', text: `未來三個月共有 ${manager.showsSoon} 場秀展。` })
    if (manager.onLeaveSoon) out.push({ tone: 'info', text: `未來一個月有 ${manager.onLeaveSoon} 筆休假預排。` })
  }

  out.push({ tone: 'info', text: `${greeting(hour)}，${who}今天也一起加油！` })
  return out
}
