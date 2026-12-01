import { useEffect, useMemo, useState } from 'react'
import { withOpen } from '../utils/openLink'
import { taipeiToday } from '../utils/taipeiDate'
import Icon from '../components/Icon'
import { Link } from 'react-router-dom'
import { collection, onSnapshot, query, where, doc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { usePermissions } from '../contexts/PermissionsContext'
import { statusMeta, ACTIVE_STATUSES } from '../utils/requestConstants'
import { urgentInfo } from '../utils/requestUrgency'
import { TYPE_COLORS, TYPE_LABELS } from '../utils/milestoneUtils'
import { addDays, showCountdown, tbdLabel } from '../utils/tradeshowCountdown'
import RequestDetailModal from '../components/RequestDetailModal'
import CompanionCard from '../components/CompanionCard'
import StudioView from '../components/StudioView'
import { useStudioData } from '../utils/useStudioData'
import UpNextCard from '../components/UpNextCard'
import MyNewProductsCard from '../components/MyNewProductsCard'
import NewProductPipeline from '../components/NewProductPipeline'
import PressInProgressCard from '../components/PressInProgressCard'
import { ownersForProduct, isOwnerMe } from '../utils/productLineOwners'
import { NP_PLANNER_PATH, isNewProductPlanner, plannerNewProducts } from '../utils/newProductPlanner'
import BadgeShelf from '../components/BadgeShelf'
import { useCelebration } from '../components/Celebration'
import { buildUpNext } from '../utils/upNext'
import { buildManagerAttention } from '../utils/attention'
import { memberRotation } from '../utils/memberProfile'
import { deriveBadges, diffNewBadges, loadSeenBadges, saveSeenBadges } from '../utils/badges'
import { buildCompanionMessages, avatarKey, avatarKeys } from '../utils/companionMessages'
import { isLive, sortByLaunch, localTodayStr, countLaunchAttention } from '../utils/newProducts'

const PROJECT_TYPES = ['event', 'award', 'design', 'seasonal_kv']
const PROJECT_LINK = { event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
const LEAVE_COLORS = { '特休': '#8b5cf6', '病假': '#f59e0b', '事假': '#6b7280', '出差': '#0ea5e9', '其他': '#d1d5db' }

function todayStr() { return taipeiToday() } // 固定台北日期，不看使用者電腦時區
function addDaysStr(days) { return addDays(todayStr(), days) }

// 主管儀表板：活動／報獎／設計三個獨立區塊共用的卡片渲染（純函式，非元件，避免每次 render 都重新定義元件）
function projectBlock(icon, label, list, linkTo, emptyText) {
  return (
    <div key={label} className="bg-white rounded-xl border border-gray-200 p-5">
      <p className="text-sm font-semibold text-gray-700 mb-3"><Icon name={icon} />{label}</p>
      {list.length === 0 ? (
        <p className="text-sm text-gray-500 py-4 text-center">{emptyText}</p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {list.map(p => (
            <Link key={p.id} to={withOpen(linkTo, p.id)}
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
  const { canAccess } = usePermissions()
  // 部門工作室(整合在儀表板)：全部組員的卡片與詳細面板。他部門申請人看不到團隊資料，不訂閱
  const studio = useStudioData({ enabled: role !== 'requester', isManager: role === 'manager', detail: true })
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
  const newProductAttention = countLaunchAttention(activeNewProducts, npToday) // { overdue, soon } 分開統計

  // 主管首頁最上面的「待處理與近期交期」：待審核、逾期/今天到期/即將到期的需求、新品、7 天內開展的秀展(都只用主管讀得到的資料)
  const nameOfDesigner = (e) => studio.users.find(u => u.id === e)?.displayName || String(e || '').split('@')[0]
  const managerAttention = role === 'manager'
    ? buildManagerAttention({ today, pendingCount: studio.pendingRequests.length, activeRequests: studio.activeRequests, newProducts: activeNewProducts, shows: companyUpcomingShows, nameOf: nameOfDesigner })
    : []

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
  const upNext = isTeamMember ? buildUpNext({ today, assignedRequests, reviewingRequests: role === 'planner' ? myRequests.filter(r => r.status === 'reviewing') : [], limit: 60, ongoingShows, upcomingShows, myProjects, newProducts: myNewProducts, rotation: myRotation }) : []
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
      {role === 'manager' && <UpNextCard items={managerAttention} emptyText="目前沒有逾期或即將到期的事項。" />}
      {role === 'designer' && <MyNewProductsCard items={myNewProducts} today={today} />}
      {/* 新品上官網負責 Planner：全部新品的準備進度(各階段件數、逾期提醒、清單)，資料是他在維護 */}
      {isNpPlanner && (
        <NewProductPipeline products={npPlannerView.active} liveCount={npPlannerView.liveCount} today={today} limit={10} />
      )}
      {/* 進行中的新聞稿(ts-press)：組員只看到自己負責的，沒有就不顯示；主管的在下方主管區塊 */}
      {isTeamMember && <PressInProgressCard today={today} isManager={false} />}
      {me && role !== 'requester' && (
        <div className="mb-6 rounded-[22px] bg-white p-5 ring-1 ring-black/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <BadgeShelf badges={myBadges} newIds={newBadgeIds} />
        </div>
      )}
      {role !== 'requester' && <div className="mb-6"><StudioView {...studio} isManager={role === 'manager'} today={today} /></div>}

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
            <p className="text-sm font-semibold text-gray-700"><Icon name="tent" />進行中的秀展</p>
            <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
          </div>
          {ongoingShows.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">目前沒有進行中的秀展</p>
          ) : (
            <div className="space-y-2">
              {ongoingShows.map(p => (
                <Link key={p.id} to={withOpen('/tradeshow-list', p.id)} className="flex items-center justify-between px-3 py-2 rounded-lg bg-blue-50/60 hover:bg-blue-100/70 transition-colors">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                    <p className="text-xs text-gray-500">{p.office || ''} {p.location || ''}</p>
                  </div>
                  <span className="text-xs text-blue-600 whitespace-nowrap ml-2">{p.startDate}~{p.endDate}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-700"><Icon name="calendar" />未來三個月即將開展</p>
            <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看展覽列表 →</Link>
          </div>
          {upcomingShows.length === 0 ? (
            <p className="text-sm text-gray-500 py-4 text-center">未來三個月沒有你負責的秀展</p>
          ) : (
            <div className="space-y-2">
              {upcomingShows.map(p => (
                <Link key={p.id} to={withOpen('/tradeshow-list', p.id)} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 hover:bg-gray-100 transition-colors">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">{p.name}</p>
                    <p className="text-xs text-gray-500">{p.office || ''} {p.location || ''}</p>
                  </div>
                  <span className="text-xs text-gray-500 whitespace-nowrap ml-2">{tbdLabel(p) || p.startDate}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 專案項目（活動/報獎/設計） */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
        <p className="text-sm font-semibold text-gray-700 mb-3"><Icon name="folder" />我近期要負責的專案項目</p>
        {myProjects.length === 0 ? (
          <p className="text-sm text-gray-500 py-4 text-center">目前沒有你負責的活動／報獎／設計項目</p>
        ) : (
          <div className="space-y-2">
            {myProjects.map(p => (
              <Link key={p.id} to={withOpen(PROJECT_LINK[p.type] || '/projects/event', p.id)}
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
          <NewProductPipeline products={activeNewProducts} today={npToday} />
          <PressInProgressCard today={npToday} isManager />
          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-gray-700"><Icon name="tent" />近三個月的秀展清單</p>
              <Link to="/tradeshow-list" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
            </div>
            {companyUpcomingShows.length === 0 ? (
              <p className="text-sm text-gray-500 py-4 text-center">近三個月沒有秀展</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {companyUpcomingShows.map(p => {
                  const cd = showCountdown(p, today)
                  return (
                    <Link key={p.id} to={withOpen('/tradeshow-list', p.id)} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 hover:bg-gray-100 transition-colors">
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
                    </Link>
                  )
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            {projectBlock('party', '活動', companyEvents, '/projects/event', '未來三個月沒有活動項目')}
            {projectBlock('award', '報獎', companyAwards, '/projects/award', '未來三個月沒有報獎項目')}
            {projectBlock('palette', '設計', companyDesigns, '/projects/design', '未來三個月沒有設計項目')}
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-gray-700"><Icon name="leave" />未來一個月的休假預排</p>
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
            <p className="text-sm font-semibold text-gray-700"><Icon name="file-pen" />我近期提交的發稿需求</p>
            <div className="flex items-center gap-3">
              {canAccess('request/new', role) && <Link to="/request/new" className="text-xs font-medium text-blue-600 hover:underline">＋ 提交需求</Link>}
              <Link to="/my-requests" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
            </div>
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
            <p className="text-sm font-semibold text-gray-700"><Icon name="palette" />我負責的發稿（待開始／設計中／確認中）</p>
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
                      {role === 'manager' && r.important && <span className="text-amber-400 mr-1" title="主管標為重要">★</span>}{urgentInfo(r).urgent && <Icon name="flame" className="text-red-500" />}{r.projectName || r.title}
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
