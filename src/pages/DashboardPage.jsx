import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { collection, onSnapshot, query, where, doc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { statusMeta, ACTIVE_STATUSES } from '../utils/requestConstants'
import { urgentInfo } from '../utils/requestUrgency'
import { TYPE_COLORS, TYPE_LABELS } from '../utils/milestoneUtils'
import { addDays, showCountdown, tbdLabel } from '../utils/tradeshowCountdown'
import RequestDetailModal from '../components/RequestDetailModal'
import CompanionCard from '../components/CompanionCard'
import TeamHighlights from '../components/TeamHighlights'
import UpNextCard from '../components/UpNextCard'
import MyNewProductsCard from '../components/MyNewProductsCard'
import { ownersForProduct, isOwnerMe } from '../utils/productLineOwners'
import { NP_PLANNER_PATH, isNewProductPlanner, plannerNewProducts } from '../utils/newProductPlanner'
import BadgeShelf from '../components/BadgeShelf'
import { HomeStudioPreview } from '../components/StudioPreview'
import { useCelebration } from '../components/Celebration'
import { buildUpNext } from '../utils/upNext'
import { memberRotation } from '../utils/memberProfile'
import { deriveBadges, diffNewBadges, loadSeenBadges, saveSeenBadges } from '../utils/badges'
import { buildCompanionMessages, avatarKey, avatarKeys } from '../utils/companionMessages'
import { STAGES, lineMeta, categoryMeta, isLive, stageMeta, launchStatus, sortByLaunch, countByStage, localTodayStr } from '../utils/newProducts'

const PROJECT_TYPES = ['event', 'award', 'design', 'seasonal_kv']
const PROJECT_LINK = { event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
const LEAVE_COLORS = { '特休': '#8b5cf6', '病假': '#f59e0b', '事假': '#6b7280', '出差': '#0ea5e9', '其他': '#d1d5db' }

function todayStr() { return localTodayStr() } // 本機(台北)日期，不是 UTC
function addDaysStr(days) { return addDays(todayStr(), days) }

// 主管儀表板：活動／報獎／設計三個獨立區塊共用的卡片渲染（純函式，非元件，避免每次 render 都重新定義元件）
function projectBlock(icon, label, list, linkTo, emptyText) {
  return (
    <div key={label} className="bg-white rounded-xl border border-gray-200 p-5">
      <p className="text-sm font-semibold text-gray-700 mb-3">{icon} {label}</p>
      {list.length === 0 ? (
        <p className="text-sm text-gray-500 py-4 text-center">{emptyText}</p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {list.map(p => (
            <Link key={p.id} to={linkTo}
              className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors">
              <p className="text-sm font-medium text-gray-800 truncate flex-1 min-w-0">{p.name}</p>
              {/* 活動／報獎／設計只需要看到最後截止日，起始日不重要，故只顯示 endDate(沒有才退回 startDate) */}
              <span className="text-xs text-gray-500 whitespace-nowrap ml-2">{p.endDate || p.startDate || ''}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const { user, email, role } = useAuth()
  const [people, setPeople] = useState([])
  const [projects, setProjects] = useState([])
  const [myRequests, setMyRequests] = useState([])         // planner：我送出的需求
  const [assignedRequests, setAssignedRequests] = useState([]) // designer：指派給我、設計中/確認中的需求
  const [detail, setDetail] = useState(null)

  const [myUser, setMyUser] = useState(null)
  const [leaves, setLeaves] = useState([])
  const [newProducts, setNewProducts] = useState([])
  const [ownerDocs, setOwnerDocs] = useState([]) // 產品線負責人：設計師用來找「我負責的新品」
  const [npPlannerCfg, setNpPlannerCfg] = useState(null) // 新品上官網負責 Planner(settings/newProductPlanner)
  const [rotations, setRotations] = useState([]) // 設計輪值：設計師的「接下來」要列出我本月、下月的輪值

  useEffect(() => {
    // 他部門申請人讀不到人員與專案(規則直接擋下，團隊內部資料不開放)，也用不到，不訂閱
    if (role === 'requester') return
    const u1 = onSnapshot(collection(db, 'people'), snap => setPeople(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    const u2 = onSnapshot(collection(db, 'projects'), snap => setProjects(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    return () => { u1(); u2() }
  }, [role])

  // 休假預排只有主管的儀表板需要，其他角色不訂閱
  useEffect(() => {
    if (role !== 'manager') return
    const unsub = onSnapshot(collection(db, 'leaves'), snap => setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    return unsub
  }, [role])

  // 新品上官網進度：主管儀表板要看重點(進行中的數量、各階段分佈、快到期/逾期)；
  // 設計師要看「我負責的新品」(依產品線負責人對應)，所以也訂閱新品與產品線負責人。其他角色不訂閱
  useEffect(() => {
    if (role !== 'manager' && role !== 'designer' && role !== 'planner') return
    const unsub = onSnapshot(collection(db, 'newProducts'), snap => setNewProducts(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    let unsubOwners = () => {}
    let unsubPlanner = () => {}
    if (role === 'designer') {
      unsubOwners = onSnapshot(collection(db, 'productLineOwners'), snap => setOwnerDocs(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    }
    // Planner 要知道自己是不是「新品上官網負責 Planner」(是的話首頁列出全部新品)
    if (role === 'planner') {
      unsubPlanner = onSnapshot(doc(db, ...NP_PLANNER_PATH), snap => setNpPlannerCfg(snap.exists() ? snap.data() : null))
    }
    return () => { unsub(); unsubOwners(); unsubPlanner() }
  }, [role])

  // 設計輪值(每月 Transcend Info / IG / 工控 DM 由誰負責)：只有設計師的首頁需要
  useEffect(() => {
    if (role !== 'designer') return
    const unsub = onSnapshot(collection(db, 'designRotations'), snap => setRotations(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    return unsub
  }, [role])

  // people.email 存的是公司信箱，登入用的是 Gmail（users 的 doc id）；
  // 兩邊的橋接欄位是 users.notifyEmail（跟 people.email 是同一組公司信箱）
  useEffect(() => {
    if (!email) return
    const unsub = onSnapshot(doc(db, 'users', email), snap => setMyUser(snap.exists() ? snap.data() : null))
    return unsub
  }, [email])

  useEffect(() => {
    if (!email) return
    let unsub = () => {}
    if (role === 'planner' || role === 'requester') {
      unsub = onSnapshot(query(collection(db, 'requests'), where('submittedBy', '==', email)), snap => {
        const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
        setMyRequests(rows) // 全部都留著(訊息統計要用)，畫面只列最近 6 件
      })
    } else if (role === 'designer') {
      unsub = onSnapshot(query(collection(db, 'requests'), where('assignedDesigners', 'array-contains', email)), snap => {
        // 跟總表的「進行中」同一套：已發稿(還沒開始)、設計中、設計確認中，不然剛指派的案子會顯示成「沒有進行中」
        const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => ACTIVE_STATUSES.includes(r.status))
        rows.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''))
        setAssignedRequests(rows)
      })
    }
    return unsub
  }, [email, role])

  const myCompanyEmail = myUser?.notifyEmail?.trim().toLowerCase()
  const me = myCompanyEmail
    ? people.find(p => p.email && p.email.trim().toLowerCase() === myCompanyEmail)
    : null
  const today = todayStr()
  const in90 = addDaysStr(90)

  const myTradeshows = me
    ? projects.filter(p => p.type === 'tradeshow' && (p.assignments || []).some(a => a.personId === me.id))
    : []
  const ongoingShows = myTradeshows
    .filter(p => !p.dateTbd && p.startDate && p.endDate && p.startDate <= today && p.endDate >= today) // 日期待定的不算「進行中」
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
  const upcomingShows = myTradeshows
    .filter(p => p.startDate && p.startDate > today && p.startDate <= in90)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))

  const myProjects = me
    ? projects
        .filter(p => PROJECT_TYPES.includes(p.type) && (p.assignments || []).some(a => a.personId === me.id))
        .filter(p => !p.endDate || p.endDate >= today)
        .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''))
        .slice(0, 8)
    : []

  // 主管：公司範圍內近三個月的秀展清單（進行中＋未來三個月，不限「我負責」）
  const companyUpcomingShows = role === 'manager'
    ? projects
        .filter(p => p.type === 'tradeshow')
        .filter(p => p.startDate && ((p.endDate && p.startDate <= today && p.endDate >= today) || (p.startDate > today && p.startDate <= in90)))
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
    : []

  // 主管：公司範圍內未來三個月的活動／報獎／設計專案（不限「我負責」），分開三類各自呈現
  function companyProjectsByType(type) {
    if (role !== 'manager') return []
    return projects
      .filter(p => type === 'design' ? (p.type === 'design' || p.type === 'seasonal_kv') : p.type === type)
      .filter(p => (!p.endDate || p.endDate >= today) && (!p.startDate || p.startDate <= in90))
      .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''))
  }
  const companyEvents = companyProjectsByType('event')
  const companyAwards = companyProjectsByType('award')
  const companyDesigns = companyProjectsByType('design')

  // 主管：新品上官網重點。清單依預計上線日排序，逾期/7 天內要上線的標色，最多列 6 筆其餘到完整頁看
  const npToday = localTodayStr()
  const activeNewProducts = sortByLaunch(newProducts.filter(p => !isLive(p)))
  const newProductStageCounts = countByStage(activeNewProducts)
  const newProductAttention = activeNewProducts.filter(p => ['overdue', 'soon'].includes(launchStatus(p, npToday)?.tone)).length

  // 主管：未來一個月的休假預排
  const in30 = addDaysStr(30)
  const upcomingLeaves = role === 'manager'
    ? leaves
        .filter(l => l.startDate && l.endDate && l.endDate >= today && l.startDate <= in30)
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
    : []

  // ── 個人首頁：接下來、專案紀念章(都由既有資料推導，不新增資料)──
  const isTeamMember = role === 'designer' || role === 'planner'
  // 我負責的新品上官網：依「產品線負責人」對到我(登入信箱或名字)的、還沒上線的新品，預計上線日近的在前
  const myNames = [me?.name, myUser?.displayName, user?.displayName]
  // 新品上官網負責 Planner(主管在「產品線負責設計師」頁指定)則看到全部新品，因為資料是他在維護
  const isNpPlanner = role === 'planner' && isNewProductPlanner(npPlannerCfg, { email, names: myNames })
  const npPlannerView = isNpPlanner ? plannerNewProducts(newProducts) : null
  const myNewProducts = role === 'designer'
    ? sortByLaunch(newProducts.filter(p => !isLive(p) && ownersForProduct(p, ownerDocs).owners.some(o => isOwnerMe(o, { email, names: myNames }))))
    : (npPlannerView ? npPlannerView.active : [])
  const myRotation = role === 'designer' ? memberRotation({ name: me?.name || user?.displayName }, rotations, { email, todayMonth: today.slice(0, 7), months: 2 }) : []
  const upNext = isTeamMember ? buildUpNext({ today, assignedRequests, ongoingShows, upcomingShows, myProjects, newProducts: myNewProducts, rotation: myRotation }) : []
  const meId = me?.id || ''
  const myBadges = meId ? deriveBadges({ projects, personId: meId, today }) : []
  // 這台裝置上看過哪些章：只有「之後新增」的才算新章；第一次只建立基準，不會把過去的章當成新的。
  // seenBadges 在這次造訪期間固定不變(只在登入帳號改變時重讀)，所以「新」標籤會一直留到下次重新整理
  const seenBadges = useMemo(() => loadSeenBadges(email), [email])
  const newBadgeIds = diffNewBadges(myBadges, seenBadges).newIds
  const { celebrate } = useCelebration()
  useEffect(() => {
    if (!email || !meId || projects.length === 0) return
    const { newIds, baseline } = diffNewBadges(deriveBadges({ projects, personId: meId, today }), seenBadges)
    saveSeenBadges(email, baseline)
    if (newIds.length > 0) celebrate('獲得新的專案紀念章')
  }, [email, meId, projects, today, seenBadges, celebrate])

  return (
    <div className="p-4 sm:p-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-1">{user?.displayName ? `${user.displayName}，你好` : '總覽'}</h1>
      <p className="text-sm text-gray-500 mb-6">登入時的重點資訊一覽</p>

      {/* 我的夥伴：角色圖 + 個人化訊息(圖放 public/avatars/<公司信箱前綴>.png) */}
      <CompanionCard
        name={me?.name || user?.displayName || ''}
        avatarKey={avatarKey(me?.email, myUser?.notifyEmail, email)}
        avatarKeys={avatarKeys(me?.email, myUser?.notifyEmail, email)}
        modelUrl={me?.avatarUrl || myUser?.avatarUrl || ''}
        photoURL={user?.photoURL}
        messages={buildCompanionMessages({
          name: me?.name || user?.displayName || '', role, today, hour: new Date().getHours(),
          ongoingShows, upcomingShows, assignedRequests, myRequests,
          manager: { newProductAttention, showsSoon: companyUpcomingShows.length, onLeaveSoon: upcomingLeaves.length },
        })}
      />

      {/* 接下來 / 專案紀念章 / 部門工作室預覽(組員專屬；他部門申請人與主管不顯示接下來與預覽) */}
      {isTeamMember && <UpNextCard items={upNext} />}
      {(role === 'designer' || isNpPlanner) && (
        <MyNewProductsCard items={myNewProducts} today={today}
          title={isNpPlanner ? '新品上官網(全部)' : '我負責的新品上官網'}
          liveCount={npPlannerView ? npPlannerView.liveCount : 0} />
      )}
      {me && role !== 'requester' && (
        <div className="mb-6 rounded-[22px] bg-white p-5 ring-1 ring-black/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <BadgeShelf badges={myBadges} newIds={newBadgeIds} />
        </div>
      )}
      {isTeamMember && <HomeStudioPreview today={today} />}

      {role !== 'manager' && role !== 'requester' && !me && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 mb-6 text-sm text-amber-700">
          「人員管理」尚未設定你的 email 對照，無法顯示你被指派的秀展／專案，請聯絡主管補上。
        </div>
      )}

      {/* 秀展(他部門申請人不顯示：看不到團隊的秀展與專案) */}
      {role !== 'manager' && role !== 'requester' && (
      <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-700">🎪 進行中的秀展</p>
            <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
          </div>
          {ongoingShows.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">目前沒有進行中的秀展</p>
          ) : (
            <div className="space-y-2">
              {ongoingShows.map(p => (
                <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-blue-50/60">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                    <p className="text-xs text-gray-500">{p.office || ''} {p.location || ''}</p>
                  </div>
                  <span className="text-xs text-blue-600 whitespace-nowrap ml-2">{p.startDate}~{p.endDate}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-700">📅 未來三個月即將開展</p>
            <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看展覽列表 →</Link>
          </div>
          {upcomingShows.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">未來三個月沒有你負責的秀展</p>
          ) : (
            <div className="space-y-2">
              {upcomingShows.map(p => (
                <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                    <p className="text-xs text-gray-500">{p.office || ''} {p.location || ''}</p>
                  </div>
                  <span className="text-xs text-gray-500 whitespace-nowrap ml-2">{tbdLabel(p) || p.startDate}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 專案項目（活動/報獎/設計） */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
        <p className="text-sm font-semibold text-gray-700 mb-3">📁 我近期要負責的專案項目</p>
        {myProjects.length === 0 ? (
          <p className="text-sm text-gray-500 py-4 text-center">目前沒有你負責的活動／報獎／設計項目</p>
        ) : (
          <div className="space-y-2">
            {myProjects.map(p => (
              <Link key={p.id} to={PROJECT_LINK[p.type] || '/projects/event'}
                className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: TYPE_COLORS[p.type] }} />
                  <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 flex-shrink-0">{TYPE_LABELS[p.type]}</span>
                  <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                </div>
                <span className="text-xs text-gray-500 whitespace-nowrap ml-2">
                  {p.startDate ? `${p.startDate}${p.endDate ? ' ~ ' + p.endDate : ''}` : ''}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
      </>
      )}

      {/* 主管：近三個月秀展清單 + 活動／報獎／設計（各自獨立區塊）+ 未來一個月休假預排 */}
      {role === 'manager' && (
        <>
          {/* 全部組員的頭像 + 各自近期負責的大型工作／專案 */}
          <TeamHighlights people={people} projects={projects} today={today} />

          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-gray-700">
                🆕 新品上官網
                {activeNewProducts.length > 0 && <span className="ml-2 text-xs font-normal text-gray-500">進行中 {activeNewProducts.length} 項</span>}
                {newProductAttention > 0 && (
                  <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-red-100 text-red-700">{newProductAttention} 項逾期或即將上線</span>
                )}
              </p>
              <Link to="/new-products" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
            </div>
            {activeNewProducts.length === 0 ? (
              <p className="text-sm text-gray-500 py-4 text-center">目前沒有準備中的新品</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 mb-3">
                  {STAGES.filter(st => newProductStageCounts[st.key] !== undefined).map(st => (
                    <span key={st.key} className={`text-xs px-2.5 py-1 rounded-lg border ${newProductStageCounts[st.key] > 0 ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-white text-gray-500 border-gray-200'}`}>
                      {st.label} <b className="ml-0.5">{newProductStageCounts[st.key]}</b>
                    </span>
                  ))}
                </div>
                <div className="space-y-2">
                  {activeNewProducts.slice(0, 6).map(p => {
                    const ls = launchStatus(p, npToday)
                    return (
                      <Link key={p.id} to="/new-products"
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg transition-colors ${ls?.tone === 'overdue' ? 'bg-red-50 hover:bg-red-100' : 'bg-gray-50 hover:bg-gray-100'}`}>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-800 truncate">{p.model}</p>
                          <p className="text-xs text-gray-500 truncate">{lineMeta(p.line)?.label} · {categoryMeta(p.line, p.category)?.label || p.category}</p>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 whitespace-nowrap">{stageMeta(p.stage).label}</span>
                          {ls?.tone === 'overdue' && <span className="text-xs font-semibold text-red-600 whitespace-nowrap">逾期 {ls.days} 天</span>}
                          {ls?.tone === 'soon' && <span className="text-xs font-semibold text-amber-600 whitespace-nowrap">{ls.days === 0 ? '今天上線' : `${ls.days} 天後`}</span>}
                          <span className="text-xs text-gray-500 whitespace-nowrap">{p.launchDate || '日期未定'}</span>
                        </div>
                      </Link>
                    )
                  })}
                  {activeNewProducts.length > 6 && (
                    <p className="text-xs text-gray-500 text-center pt-1">還有 {activeNewProducts.length - 6} 項，到完整頁面查看</p>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-gray-700">🎪 近三個月的秀展清單</p>
              <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
            </div>
            {companyUpcomingShows.length === 0 ? (
              <p className="text-sm text-gray-500 py-4 text-center">近三個月沒有秀展</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {companyUpcomingShows.map(p => {
                  const cd = showCountdown(p, today)
                  return (
                    <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                        <p className="text-xs text-gray-500">{p.office || ''} {p.location || ''}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                        {cd.weekTag && (
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-600 whitespace-nowrap">
                            {cd.weekTag}
                          </span>
                        )}
                        {cd.ongoing ? (
                          <span className="text-xs font-medium text-blue-600 whitespace-nowrap">進行中</span>
                        ) : cd.label ? (
                          <span className="text-xs font-semibold text-red-600 whitespace-nowrap">{cd.label}</span>
                        ) : (
                          <span className="text-xs text-gray-500 whitespace-nowrap">還有 {cd.days} 天</span>
                        )}
                        <span className="text-xs text-gray-500 whitespace-nowrap">{p.startDate}{p.endDate ? `~${p.endDate}` : ''}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            {projectBlock('🎉', '活動', companyEvents, '/projects/event', '未來三個月沒有活動項目')}
            {projectBlock('🏆', '報獎', companyAwards, '/projects/award', '未來三個月沒有報獎項目')}
            {projectBlock('🎨', '設計', companyDesigns, '/projects/design', '未來三個月沒有設計項目')}
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-gray-700">🏖️ 未來一個月的休假預排</p>
              <Link to="/leave" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
            </div>
            {upcomingLeaves.length === 0 ? (
              <p className="text-sm text-gray-500 py-4 text-center">未來一個月沒有排休</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {upcomingLeaves.map(l => (
                  <div key={l.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: LEAVE_COLORS[l.type] || '#d1d5db' }} />
                      <p className="text-sm font-medium text-gray-800 truncate">{l.personName}</p>
                      <span className="text-xs text-gray-500 flex-shrink-0">{l.type}</span>
                    </div>
                    <span className="text-xs text-gray-500 whitespace-nowrap ml-2">
                      {l.startDate === l.endDate ? l.startDate : `${l.startDate} ~ ${l.endDate}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Planner / 他部門申請人：我送出的發稿需求 */}
      {(role === 'planner' || role === 'requester') && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-700">📝 我近期提交的發稿需求</p>
            <Link to="/my-requests" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
          </div>
          {myRequests.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">你還沒有送出任何需求</p>
          ) : (
            <div className="space-y-2">
              {myRequests.slice(0, 6).map(r => {
                const meta = statusMeta(r.status)
                return (
                  <button key={r.id} onClick={() => setDetail(r)}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${meta.dot}`} />
                    <p className="flex-1 min-w-0 text-sm font-medium text-gray-800 truncate">{r.projectName || r.title}</p>
                    <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${meta.color}`}>{meta.label}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Designer：我負責的發稿（設計中/確認中） */}
      {role === 'designer' && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-700">🎨 我負責的發稿（待開始／設計中／確認中）</p>
            <Link to="/requests" className="text-xs text-blue-500 hover:underline">查看總表 →</Link>
          </div>
          {assignedRequests.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">目前沒有進行中的發稿</p>
          ) : (
            <div className="space-y-2">
              {assignedRequests.map(r => {
                const meta = statusMeta(r.status)
                return (
                  <button key={r.id} onClick={() => setDetail(r)}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${meta.dot}`} />
                    <p className="flex-1 min-w-0 text-sm font-medium text-gray-800 truncate">
                      {r.important && <span className="text-amber-400 mr-1" title="主管標為重要">★</span>}{urgentInfo(r).urgent && <span className="text-red-500 mr-1">🔥</span>}{r.projectName || r.title}
                    </p>
                    <span className="text-xs text-gray-500 whitespace-nowrap">交期 {r.dueDate || '未指定'}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${meta.color}`}>{meta.label}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      <RequestDetailModal r={detail} onClose={() => setDetail(null)} />
    </div>
  )
}
