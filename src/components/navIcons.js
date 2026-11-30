import {
  Home, BarChart3, TrendingUp, ClipboardList, Users, FilePlus2, FileText, FolderOpen, Scale, LineChart, Calendar,
  Umbrella, Car, Settings, Award, Palette, PackagePlus, UserCheck, CalendarClock, Sigma, PartyPopper,
} from 'lucide-react'

// 單色線稿 icon(lucide-react)：側邊選單與權限設定頁共用，顏色一律用 currentColor 跟著文字色走。
// key 對應 utils/pages.js 的 PAGES[].key。內容頁面裡其他小圖示見 components/Icon.jsx(同一套風格)。
export const NAV_ICONS = {
  'my-dashboard': Home,
  gantt: BarChart3,
  'tradeshow-analysis': TrendingUp,
  'tradeshow-list': ClipboardList,
  'tradeshow-assignments': Users,
  'request/new': FilePlus2,
  'my-requests': FileText,
  requests: FolderOpen,
  review: Scale,
  dashboard: LineChart,
  'requests-stats': Sigma,
  calendar: Calendar,
  leave: Umbrella,
  outings: Car,
  'new-products': PackagePlus,
  'product-line-owners': UserCheck,
  people: Users,
  settings: Settings,
  'projects-event': PartyPopper,
  'projects-award': Award,
  'projects-design': Palette,
  'projects-rotation': CalendarClock,
}
