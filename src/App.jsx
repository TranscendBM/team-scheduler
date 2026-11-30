import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuth } from './contexts/AuthContext'
import { usePermissions } from './contexts/PermissionsContext'
import { PAGES } from './utils/pages'
import Layout from './components/Layout'
import LoginPage from './pages/LoginPage'
import GanttPage from './pages/GanttPage'
import DashboardPage from './pages/DashboardPage'
import StudioPage from './pages/StudioPage'
import CalendarPage from './pages/CalendarPage'
import EventsPage from './pages/EventsPage'
import AwardsPage from './pages/AwardsPage'
import DesignHubPage from './pages/DesignHubPage'
import PeoplePage from './pages/PeoplePage'
import SettingsPage from './pages/SettingsPage'
import LeavePage from './pages/LeavePage'
import OutingsPage from './pages/OutingsPage'
import NewProductsPage from './pages/NewProductsPage'
import ProductLineOwnersPage from './pages/ProductLineOwnersPage'
import SponsorPage from './pages/SponsorPage'
import RequestNewPage from './pages/RequestNewPage'
import SharedRequestPage from './pages/SharedRequestPage'
import MyRequestsPage from './pages/MyRequestsPage'
import RequestsTablePage from './pages/RequestsTablePage'
import ReviewPage from './pages/ReviewPage'
import RequestsDashboardPage from './pages/RequestsDashboardPage'
import RequestsStatsPage from './pages/RequestsStatsPage'
import PermissionsPage from './pages/PermissionsPage'
import TradeshowAnalysisPage from './pages/TradeshowAnalysisPage'
import TradeshowListPage from './pages/TradeshowListPage'
import TradeshowAssignmentsPage from './pages/TradeshowAssignmentsPage'
import TradeshowGanttPage from './pages/TradeshowGanttPage'

function ProtectedRoute({ children }) {
  const { user, unauthorized, loading } = useAuth()
  if (loading) return <div className="flex items-center justify-center h-screen text-gray-500">載入中…</div>
  if (!user || unauthorized) return <Navigate to="/login" replace />
  return children
}

// 依「權限設定」判斷角色能否進入該頁；不能就導回首頁
function PermRoute({ pageKey, children }) {
  const { role } = useAuth()
  const { canAccess } = usePermissions()
  if (!canAccess(pageKey, role)) return <Navigate to="/" replace />
  return children
}

// 一個頁面由多個權限項目組成(例如設計頁含「輪值」分頁)：任一項目有權限就能進入，頁內再各自控制分頁
function AnyPermRoute({ pageKeys, children }) {
  const { role } = useAuth()
  const { canAccess } = usePermissions()
  if (!pageKeys.some(k => canAccess(k, role))) return <Navigate to="/" replace />
  return children
}

// 系統管理頁固定僅 manager
function ManagerRoute({ children }) {
  const { role } = useAuth()
  if (role !== 'manager') return <Navigate to="/" replace />
  return children
}

// 需求審核：manager 或目前被指派的臨時審核代理人都能進入（pages.js 仍固定寫 manager，
// 代理人是動態、有到期時間的例外，刻意不塞進靜態的權限矩陣）
function ReviewRoute({ children }) {
  const { canReview } = useAuth()
  if (!canReview) return <Navigate to="/" replace />
  return children
}

// 首頁：所有角色登入後都先落地在「我的儀表板」（登入時的重點資訊，內容依角色分不同區塊）
function Home() {
  const { role } = useAuth()
  const { canAccess } = usePermissions()
  if (canAccess('my-dashboard', role)) return <Navigate to="/dashboard-me" replace />
  if (canAccess('gantt', role)) return <Navigate to="/gantt" replace />
  // planner 的慣用首頁是「我的需求」，優先於秀展等其他頁面（PAGES 陣列順序不代表落地頁優先序）
  if (canAccess('my-requests', role)) return <Navigate to="/my-requests" replace />
  const first = PAGES.find(p => p.key !== 'gantt' && canAccess(p.key, role))
  return <Navigate to={first ? first.path : '/login'} replace />
}

export default function App() {
  const { user, unauthorized, loading } = useAuth()

  if (loading) return <div className="flex items-center justify-center h-screen text-gray-500">載入中…</div>

  return (
    <Routes>
      <Route path="/login" element={user && !unauthorized ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
        <Route index element={<Home />} />
        <Route path="dashboard-me" element={<PermRoute pageKey="my-dashboard"><DashboardPage /></PermRoute>} />
        <Route path="studio" element={<PermRoute pageKey="studio"><StudioPage /></PermRoute>} />
        <Route path="gantt" element={<PermRoute pageKey="gantt"><GanttPage /></PermRoute>} />
        <Route path="calendar" element={<PermRoute pageKey="calendar"><CalendarPage /></PermRoute>} />
        <Route path="tradeshow-analysis" element={<PermRoute pageKey="tradeshow-analysis"><TradeshowAnalysisPage /></PermRoute>} />
        <Route path="tradeshow-list" element={<PermRoute pageKey="tradeshow-list"><TradeshowListPage /></PermRoute>} />
        <Route path="tradeshow-targets" element={<Navigate to="/tradeshow-analysis" replace />} />
        <Route path="tradeshow-assignments" element={<PermRoute pageKey="tradeshow-assignments"><TradeshowAssignmentsPage /></PermRoute>} />
        <Route path="tradeshow-gantt" element={<PermRoute pageKey="tradeshow-gantt"><TradeshowGanttPage /></PermRoute>} />
        <Route path="projects/event" element={<PermRoute pageKey="projects-event"><EventsPage /></PermRoute>} />
        <Route path="projects/award" element={<PermRoute pageKey="projects-award"><AwardsPage /></PermRoute>} />
        <Route path="projects/design" element={<AnyPermRoute pageKeys={['projects-design', 'projects-rotation']}><DesignHubPage /></AnyPermRoute>} />
        <Route path="projects/rotation" element={<Navigate to="/projects/design?tab=rotation" replace />} />
        <Route path="people" element={<PermRoute pageKey="people"><PeoplePage /></PermRoute>} />
        <Route path="settings" element={<PermRoute pageKey="settings"><SettingsPage /></PermRoute>} />
        <Route path="leave" element={<PermRoute pageKey="leave"><LeavePage /></PermRoute>} />
        <Route path="outings" element={<PermRoute pageKey="outings"><OutingsPage /></PermRoute>} />
        <Route path="new-products" element={<PermRoute pageKey="new-products"><NewProductsPage /></PermRoute>} />
        <Route path="product-line-owners" element={<PermRoute pageKey="product-line-owners"><ProductLineOwnersPage /></PermRoute>} />
        <Route path="sponsor" element={<PermRoute pageKey="sponsor"><SponsorPage /></PermRoute>} />
        <Route path="request/new" element={<PermRoute pageKey="request/new"><RequestNewPage /></PermRoute>} />
        <Route path="request/edit/:id" element={<PermRoute pageKey="request/new"><RequestNewPage /></PermRoute>} />
        {/* 分享連結：能不能看這一筆由網址帶的 token 決定(見 SharedRequestPage)，
            刻意不套用 PermRoute——不屬於角色/地區決定的靜態權限矩陣 */}
        <Route path="request/shared/:id" element={<SharedRequestPage />} />
        <Route path="my-requests" element={<PermRoute pageKey="my-requests"><MyRequestsPage /></PermRoute>} />
        <Route path="requests" element={<PermRoute pageKey="requests"><RequestsTablePage /></PermRoute>} />
        <Route path="review" element={<ReviewRoute><ReviewPage /></ReviewRoute>} />
        <Route path="dashboard" element={<PermRoute pageKey="dashboard"><RequestsDashboardPage /></PermRoute>} />
        <Route path="requests-stats" element={<PermRoute pageKey="requests-stats"><RequestsStatsPage /></PermRoute>} />
        {/* 使用者管理已併入「人員管理」，舊書籤導過去 */}
        <Route path="users" element={<Navigate to="/people" replace />} />
        <Route path="permissions" element={<ManagerRoute><PermissionsPage /></ManagerRoute>} />
      </Route>
    </Routes>
  )
}
