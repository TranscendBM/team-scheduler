import { useAuth } from '../contexts/AuthContext'
import { useStudioData } from '../utils/useStudioData'
import { localTodayStr } from '../utils/newProducts'
import StudioView from '../components/StudioView'

// 部門工作室：全部組員的角色與近期工作。資料訂閱放在這裡，畫面在 StudioView。
export default function StudioPage() {
  const { isManager } = useAuth()
  const data = useStudioData({ isManager, detail: true })
  return (
    <div className="p-4 sm:p-8">
      <StudioView {...data} isManager={isManager} today={localTodayStr()} />
    </div>
  )
}
