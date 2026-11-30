import {
  Bell, Image, FileImage, FileText, FileSpreadsheet, Presentation, File as FileGeneric, PackagePlus, Flame, Link2,
  ClipboardList, Mail, Wallet, Pencil, Rocket, Palette, Target, Flag, Award, Umbrella, Tent, Calendar, FolderOpen,
  PartyPopper, FilePen, TriangleAlert, Users, Lock, Car, CircleCheck, Paperclip, Trash2, Lightbulb, Pin, ChartColumn,
  Flower2, Globe, BrickWall, Megaphone, HardHat, Ruler, Download, Home, TrendingUp, Scale, Sigma, UserCheck, Settings,
  RefreshCw, ChevronRight, ChevronLeft, ExternalLink, Copy, Check, Diamond,
} from 'lucide-react'

// 內容頁面統一使用的單色線稿圖示(lucide-react，跟側邊選單同一套、同樣的線寬)，取代各處的彩色 emoji。
// 顏色一律用 currentColor，跟著所在文字的顏色走。用法：<Icon name="flame" /> 後面直接接文字(自動留一小段間距)。
// 想換圖示只要改這張表；名稱用語意(flame=急件、tent=秀展…)，不要用外觀命名。
export const ICONS = {
  bell: Bell, image: Image, 'file-image': FileImage, 'file-text': FileText, 'file-sheet': FileSpreadsheet,
  'file-slides': Presentation, file: FileGeneric, 'new-product': PackagePlus, flame: Flame, link: Link2,
  clipboard: ClipboardList, mail: Mail, budget: Wallet, pencil: Pencil, rocket: Rocket, palette: Palette, target: Target,
  flag: Flag, award: Award, leave: Umbrella, tent: Tent, calendar: Calendar, folder: FolderOpen, party: PartyPopper,
  'file-pen': FilePen, warning: TriangleAlert, users: Users, lock: Lock, car: Car, done: CircleCheck, clip: Paperclip,
  trash: Trash2, idea: Lightbulb, pin: Pin, chart: ChartColumn, flower: Flower2, globe: Globe, brick: BrickWall,
  megaphone: Megaphone, 'hard-hat': HardHat, ruler: Ruler, download: Download, home: Home, trend: TrendingUp,
  scale: Scale, sigma: Sigma, 'user-check': UserCheck, settings: Settings, refresh: RefreshCw,
  'chevron-right': ChevronRight, 'chevron-left': ChevronLeft, external: ExternalLink, copy: Copy, check: Check, diamond: Diamond,
}

export default function Icon({ name, size = '1.1em', bare = false, className = '' }) {
  const Cmp = ICONS[name]
  if (!Cmp) return null
  return <Cmp size={size} strokeWidth={1.75} aria-hidden="true" className={`inline-block align-[-0.2em] shrink-0 ${bare ? '' : 'mr-1'} ${className}`} />
}
