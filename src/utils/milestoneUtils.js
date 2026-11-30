// 專案類型的顏色、標籤、列表圓點與甘特圖長條的組裝。(里程碑計算與設定已於 2026-11-30 移除：長條就是專案的起訖日)

export const TYPE_COLORS = {
  tradeshow: '#3B82F6',
  event: '#F97316',
  award: '#10B981',
  seasonal_kv: '#EC4899',   // legacy – kept for backward compat
  design: '#6366F1',        // new: 設計類（含季節KV、型錄、桌曆…）
  request: '#F43F5E',       // 設計發稿需求(requests 集合)，甘特圖用，跟其他四種顏色明顯區分
}

export const TYPE_LABELS = {
  tradeshow: '秀展',
  event: '活動',
  award: '報獎',
  seasonal_kv: 'Seasonal KV',
  design: '設計類',
  request: '設計發稿需求',
}

// 專案列表(活動/報獎/設計)名稱前面的圓點：依起訖日期算出目前階段，而不是「這個類型」
// 固定不變的顏色(同一頁每一列原本都一樣，沒有資訊量)。共用給 SimpleProjectPage.jsx
// (活動/報獎)跟 DesignPage.jsx(設計，因為 KV 自動排程邏輯而獨立成另一個元件，UI 卻是同一套)。
export const PHASE_DOT = {
  ongoing: { color: '#10B981', label: '進行中' },   // 綠色
  upcoming: { color: '#93C5FD', label: '尚未開始' }, // 灰藍
  ended: { color: '#D1D5DB', label: '已結束' },      // 淺灰，呼應同一列文字變淡的處理
}
export function projectPhase(p, today) {
  if (!p?.startDate || !p?.endDate) return null
  if (p.startDate <= today && today <= p.endDate) return 'ongoing'
  if (today < p.startDate) return 'upcoming'
  return 'ended'
}

export const TYPE_BG = {
  tradeshow: 'bg-blue-100 text-blue-700',
  event: 'bg-orange-100 text-orange-700',
  award: 'bg-emerald-100 text-emerald-700',
  seasonal_kv: 'bg-pink-100 text-pink-700',
  design: 'bg-indigo-100 text-indigo-700',
}

// Loading level based on booth count and project name
export function getLoadingLevel(boothSize, projectName) {
  if (projectName && projectName.toUpperCase().includes('COMPUTEX')) return '高度'
  const count = parseInt(boothSize) || 0
  if (count <= 0) return null
  if (count >= 9) return '高度'
  if (count >= 5) return '中度'
  return '輕度'
}

export const LOADING_COLORS = {
  '輕度': { bg: '#bfdbfe', text: '#1e40af' },
  '中度': { bg: '#fed7aa', text: '#9a3412' },
  '高度': { bg: '#fca5a5', text: '#7f1d1d' },
}

// requests 集合裡的欄位(reviewedAt/createdAt)是 Firestore Timestamp(有 .toDate())或
// 純 { seconds } 物件(視讀取路徑而定)，這裡統一轉成 Date，缺欄位/格式不明就回傳 null。
function tsToDate(ts) {
  if (!ts) return null
  if (typeof ts.toDate === 'function') return ts.toDate()
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000)
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? null : d
}

// 「設計發稿需求」(requests 集合)只計入設計師的工作量、不計入 planner——planner 是提交
// 需求的人，不是執行設計的人。只有 ACTIVE_STATUSES(assigned/in_progress/reviewing)才算
// 目前的工作量，已結案/已駁回/待審核都不佔用甘特圖上的時段。
// workStart 用 reviewedAt(需求被核准指派給設計師的時間點，firestore.rules 的
// isApproveTransition 保證這個狀態下一定有值)，缺的話退回 createdAt 當保守估計；
// workEnd 用 dueDate——沒有 dueDate 就沒辦法畫出一個有意義的區間，直接跳過這筆。
export function buildRequestBarsForDesigner(personEmail, requests, activeStatuses) {
  if (!personEmail) return []
  const bars = []
  for (const r of requests || []) {
    if (!activeStatuses.includes(r.status)) continue
    if (!(r.assignedDesigners || []).includes(personEmail)) continue
    if (!r.dueDate) continue
    const workStart = tsToDate(r.reviewedAt) || tsToDate(r.createdAt)
    if (!workStart) continue
    bars.push({
      projectId: r.id,
      projectName: r.projectName || r.title || '（未命名需求）',
      type: 'request',
      role: 'designer',
      workStart,
      workEnd: new Date(r.dueDate),
      color: TYPE_COLORS.request,
      loadingLevel: null,
      boothSize: null,
      artworkDone: false,
    })
  }
  return bars
}

/**
 * 甘特圖：組出某位成員在所有專案上的長條。長條就是專案的起訖日(開始日 ~ 結束日)，
 * 沒有另外往前推算的「工作開始日」或里程碑。
 */
export function buildBarsForPerson(personId, projects) {
  const bars = []
  for (const project of projects) {
    const assignments = (project.assignments || []).filter(a => a.personId === personId)
    for (const assignment of assignments) {
      bars.push({
        projectId: project.id,
        projectName: project.name,
        type: project.type,
        role: assignment.role,
        workStart: new Date(project.startDate),
        workEnd: new Date(project.endDate),
        color: TYPE_COLORS[project.type] || '#6B7280',
        loadingLevel: project.type === 'tradeshow'
          ? getLoadingLevel(project.boothSize, project.name)
          : null,
        boothSize: project.boothSize || null,
        artworkDone: project.type === 'tradeshow' ? !!project.artworkDone : false,
      })
    }
  }
  return bars
}
