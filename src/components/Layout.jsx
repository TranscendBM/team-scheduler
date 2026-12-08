import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Shield } from 'lucide-react'
import { NAV_ICONS } from './navIcons'
import { useAuth } from '../contexts/AuthContext'
import { usePermissions } from '../contexts/PermissionsContext'
import { useNotifications } from '../contexts/NotificationsContext'
import { PAGES, GROUPS, isNavVisible } from '../utils/pages'
import transcendLogo from '../assets/transcend-logo.svg'
import AssignmentAlertBanner from './AssignmentAlertBanner'
import { CelebrationProvider, CelebrationToggle } from './Celebration'

const ROLE_LABELS = { manager: '主管', designer: '設計師', planner: 'Planner', requester: '申請人' }

// 系統管理頁（固定僅 manager）。使用者管理已併入「人員管理」，不再獨立列出
const ADMIN_ITEMS = [
  { to: '/permissions', label: '權限設定', icon: Shield },
]

export default function Layout() {
  const { user, role, logout, canReview } = useAuth()
  const { canAccess } = usePermissions()
  const { newCount, pendingCount } = useNotifications()
  const { pathname } = useLocation()
  const wide = pathname.startsWith('/gantt') || pathname.replace(/\/+$/, '') === '/tradeshow-analysis'
  const contactDirectory = pathname.replace(/\/+$/, '') === '/business-contacts'
  // 提交/編輯需求的入口收在「我的需求」，在那兩頁時選單仍停在「我的需求」
  const inRequestForm = /^\/request\/(new|edit\/)/.test(pathname)

  // 每個頁面的提示數量:總表=未讀新任務、審核=待審核件數
  const badgeFor = (key) => {
    if (key === 'requests' && newCount > 0) return newCount
    if (key === 'review' && pendingCount > 0) return pendingCount
    return 0
  }

  // review 是動態例外：manager 固定看得到，非 manager 只有目前被指派為臨時審核代理人才看得到
  // (canAccess('review', role) 對 designer/planner 恆為 false，因為 pages.js 寫死 fixed:'manager')
  const visibleNav = PAGES.filter(p => isNavVisible(p, k => canAccess(k, role)) && (canAccess(p.key, role) || (p.key === 'review' && canReview)))
  const navGroups = GROUPS
    .map(g => ({ ...g, items: visibleNav.filter(p => p.group === g.key) }))
    .filter(g => g.items.length > 0)

  return (
    <CelebrationProvider>
    <div className="flex h-screen bg-gray-50">
      {/* Sidebar */}
      <aside className="w-56 bg-white border-r border-gray-200 flex flex-col shadow-sm">
        <div className="px-5 py-4 border-b border-gray-100">
          <img src={transcendLogo} alt="創見資訊" className="h-6 mb-2" />
          <h1 className="text-lg font-bold text-gray-800">行銷設計部</h1>
          <p className="text-xs text-gray-500 mt-0.5">專案管理系統</p>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navGroups.map((g, gi) => (
            <div key={g.key} className={gi > 0 ? 'pt-3 mt-2 border-t border-gray-100' : ''}>
              <p className="px-3 pb-1 text-xs text-gray-500 font-medium">{g.label}</p>
              {g.items.map(({ key, path, label, end }) => {
                const badge = badgeFor(key)
                const Icon = NAV_ICONS[key]
                return (
                  <NavLink
                    key={path}
                    to={path}
                    end={end}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                        isActive || (key === 'my-requests' && inRequestForm)
                          ? 'bg-blue-50 text-blue-700 font-medium'
                          : 'text-gray-600 hover:bg-gray-100'
                      }`
                    }
                  >
                    {Icon && <Icon size={18} strokeWidth={1.75} className="shrink-0" />}
                    <span className="flex-1">{label}</span>
                    {badge > 0 && (
                      <span className="text-xs font-bold bg-red-500 text-white rounded-full px-1.5 py-0.5 min-w-[18px] text-center leading-none">
                        {badge > 99 ? '99+' : badge}
                      </span>
                    )}
                  </NavLink>
                )
              })}
            </div>
          ))}

          {role === 'manager' && (
            <>
              <div className="pt-3 mt-2 border-t border-gray-100">
                <p className="px-3 pb-1 text-xs text-gray-500 font-medium">系統管理</p>
              </div>
              {ADMIN_ITEMS.map(({ to, label, icon: Icon }) => (
                <NavLink key={to} to={to}
                  className={({ isActive }) =>
                    `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                      isActive ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100'
                    }`
                  }>
                  <Icon size={18} strokeWidth={1.75} className="shrink-0" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </>
          )}
        </nav>

        {/* User info */}
        <div className="px-4 py-3 border-t border-gray-100">
          <div className="flex items-center gap-2 mb-2">
            {user?.photoURL && (
              <img src={user.photoURL} alt="" className="w-7 h-7 rounded-full" referrerPolicy="no-referrer" />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-gray-700 truncate">{user?.displayName || user?.email}</p>
              {role && <p className="text-xs text-blue-500">{ROLE_LABELS[role] || role}</p>}
            </div>
          </div>
          <CelebrationToggle />
          <button
            onClick={logout}
            className="w-full text-xs text-gray-500 hover:text-red-500 text-left transition-colors"
          >
            登出
          </button>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-auto">
        <AssignmentAlertBanner />
        {/* 甘特圖需要整個內容區寬度；秀展分析自行限制內容寬度，讓上方導覽列滿寬。 */}
        {/* 聯絡簿依內容高度排列，避免通知橫幅 + 一整個視窗高度讓短結果也可往下捲空白。 */}
        <div className={`w-full mx-auto ${contactDirectory ? '' : 'h-full'} ${wide ? "" : "max-w-7xl"}`}>
          <Outlet />
        </div>
      </main>
    </div>
    </CelebrationProvider>
  )
}
