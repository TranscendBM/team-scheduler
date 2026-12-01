import { useEffect, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import Icon from './Icon'
import { PRESS_URL, pressCategoryLabel, pressDueStatus } from '../utils/pressInProgress'

const getPressFn = httpsCallable(functions, 'getPressInProgress')

// 進行中的新聞稿(另一套 ts-press 系統)：標題、類別、計畫發送日、負責人。
// 資料由後端 Function 轉接，主管看全部、組員只看自己負責的；組員沒有負責的就整塊不顯示。
export default function PressInProgressCard({ today, isManager }) {
  const [items, setItems] = useState(null) // null = 讀取中
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    getPressFn()
      .then(r => { if (alive) setItems(r.data?.items || []) })
      .catch(() => { if (alive) { setFailed(true); setItems([]) } })
    return () => { alive = false }
  }, [])

  if (items === null) return null
  if (!isManager && items.length === 0) return null

  const overdue = items.filter(p => pressDueStatus(p.scheduledDate, today)?.tone === 'overdue').length
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-semibold text-gray-700">
          <Icon name="megaphone" />進行中的新聞稿
          {items.length > 0 && <span className="ml-2 text-xs font-normal text-gray-500">{items.length} 篇{isManager ? '' : '(你負責的)'}</span>}
          {overdue > 0 && <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-red-100 text-red-700">{overdue} 篇已過計畫發送日</span>}
        </p>
        <a href={PRESS_URL} target="_blank" rel="noreferrer" className="text-xs text-blue-500 hover:underline">到新聞稿系統 →</a>
      </div>
      {failed ? (
        <p className="text-sm text-gray-500 py-4 text-center">暫時讀不到新聞稿資料，稍後重新整理再試</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-500 py-4 text-center">目前沒有進行中的新聞稿</p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {items.map(p => {
            const st = pressDueStatus(p.scheduledDate, today)
            return (
              <a key={p.id} href={PRESS_URL} target="_blank" rel="noreferrer"
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg transition-colors ${st?.tone === 'overdue' ? 'bg-red-50 hover:bg-red-100' : 'bg-gray-50 hover:bg-gray-100'}`}>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-800 truncate">{p.title || '(未命名)'}</p>
                  <p className="text-xs text-gray-500 truncate">{pressCategoryLabel(p.category)}{isManager && p.ownerName ? ` · ${p.ownerName}` : ''}</p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {st?.label && <span className={`text-xs font-semibold whitespace-nowrap ${st.tone === 'overdue' ? 'text-red-600' : 'text-amber-600'}`}>{st.label}</span>}
                  <span className="text-xs text-gray-500 whitespace-nowrap">{p.scheduledDate || '未排日期'}</span>
                </div>
              </a>
            )
          })}
        </div>
      )}
    </div>
  )
}
