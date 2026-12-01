import { cleanName, LEVEL_LABEL } from '../utils/duplicateShows'
import { formatDateRange } from '../utils/dateRange'

// 新增時的「可能重複」提示(依名稱、年份、日期比對既有資料，忽略多餘空白、換行與不可見字元)。
// 只是提醒，不會擋住儲存：第一次按儲存會停下來讓你確認，再按一次才真的新增。
export default function DuplicateHint({ matches, confirmed = false, today }) {
  if (!matches || matches.length === 0) return null
  return (
    <div role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      <p className="font-medium">
        可能已經有這一筆了{confirmed ? '(你已確認，再按一次「儲存」就會新增)' : '，確認不是重複再按「儲存」'}
      </p>
      <ul className="mt-1 space-y-1">
        {matches.slice(0, 3).map(m => (
          <li key={m.project.id} className="break-words">
            「{cleanName(m.project.name)}」{formatDateRange(m.project.startDate, m.project.endDate, today)}・{LEVEL_LABEL[m.level]}：{m.reasons[0]}
          </li>
        ))}
        {matches.length > 3 && <li>還有 {matches.length - 3} 筆類似的</li>}
      </ul>
    </div>
  )
}
