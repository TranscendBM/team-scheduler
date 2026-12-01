import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { findDuplicateGroups, duplicateImpact, cleanName, LEVEL_LABEL } from '../utils/duplicateShows'
import { withOpen } from '../utils/openLink'
import { formatDateRange } from '../utils/dateRange'

const LEVEL_STYLE = { high: 'bg-red-100 text-red-700', medium: 'bg-amber-100 text-amber-700', low: 'bg-gray-100 text-gray-600' }

// 名稱含多餘空白、換行或不可見字元時，把「原始名稱」用看得見的符號顯示出來(↵ 換行、□ 不可見字元、· 空白)
const visibleRaw = (name) => `"${String(name).replace(/\n/g, '↵').replace(/\t/g, '⇥').replace(/[\u00AD\u200B-\u200F\u2060-\u206F\uFEFF]/g, '□').replace(/ {2,}/g, m => '·'.repeat(m.length))}"`

// 主管專用、只讀的「疑似重複展覽」清單：列出疑似重複的場次、判斷依據，以及對場次統計與紀念章的影響。
// 這個清單不會刪除、合併或修改任何資料；確認是重複後請自己到展覽列表處理(先把指派移到要保留的那一筆，再刪掉多的那一筆)。
export default function DuplicateShowsPanel({ projects, people = [], today }) {
  const groups = useMemo(() => findDuplicateGroups(projects), [projects])
  const [open, setOpen] = useState(false)
  if (groups.length === 0) return null
  const nameOf = (id) => people.find(p => p.id === id)?.name || id
  const names = (ids) => ids.map(nameOf).join('、')
  return (
    <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50" aria-label="疑似重複的展覽">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left text-sm text-amber-900">
        <span className="font-medium">發現 {groups.length} 組疑似重複的展覽<span className="font-normal text-amber-700">(只讀，不會自動刪除或合併)</span></span>
        <span className="text-amber-700 text-xs whitespace-nowrap">{open ? '收合' : '查看依據'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-4">
          {groups.map(g => {
            const impact = duplicateImpact(g, today)
            return (
              <div key={g.key} className="rounded-lg bg-white border border-amber-100 p-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${LEVEL_STYLE[g.level]}`}>{LEVEL_LABEL[g.level]}</span>
                  <span className="text-xs text-gray-500">{g.items[0].project.year || ''} 年</span>
                </div>
                <ul className="divide-y divide-gray-100">
                  {g.items.map(({ project: p, sourceLabel, hiddenChars }) => (
                    <li key={p.id} className="py-2 flex items-start justify-between gap-3">
                      <div className="min-w-0 text-sm">
                        <p className="font-medium text-gray-800 break-words">{cleanName(p.name)}</p>
                        <p className="text-xs text-gray-500">
                          {formatDateRange(p.startDate, p.endDate, today) || '日期未填'}
                          {[p.office, p.location].filter(Boolean).length > 0 && `・${[p.office, p.location].filter(Boolean).join(' ')}`}
                          ・{sourceLabel}
                          {p.sheetMissing && <span className="text-amber-700">・Google Sheet 已經沒有</span>}
                        </p>
                        <p className="text-xs text-gray-500">
                          指派：{(p.assignments || []).length > 0 ? names((p.assignments || []).map(a => a.personId)) : '無'}
                        </p>
                        {hiddenChars && (
                          <p className="text-xs text-amber-700 break-all">名稱含多餘空白、換行或不可見字元：{visibleRaw(p.name)}</p>
                        )}
                      </div>
                      <Link to={withOpen('/tradeshow-list', p.id)} className="text-xs text-blue-500 hover:underline whitespace-nowrap flex-shrink-0">開啟 →</Link>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 text-xs text-gray-600 space-y-0.5">
                  <p className="font-medium text-gray-700">判斷依據</p>
                  <ul className="list-disc pl-4">{g.reasons.map(r => <li key={r}>{r}</li>)}</ul>
                  <p className="font-medium text-gray-700 pt-1">可能的影響</p>
                  <ul className="list-disc pl-4">
                    {impact.extraShows > 0
                      ? <li>場次統計與「已報名」數會多算 {impact.extraShows} 場(同一組只該算 1 場)</li>
                      : <li>場次統計不會多算{impact.excludedFromStats > 0 ? '(Google Sheet 已刪除的那筆已不計入)' : ''}</li>}
                    {impact.doubleAssigned.length > 0 && <li>{names(impact.doubleAssigned)} 在 2 筆以上都有指派</li>}
                    {impact.duplicateBadgePeople.length > 0
                      ? <li>{names(impact.duplicateBadgePeople)} 會因為 2 筆都已結案而拿到重複的專案紀念章(一個專案一枚章)</li>
                      : <li>目前不會有人因此拿到重複的專案紀念章</li>}
                  </ul>
                </div>
              </div>
            )
          })}
          <p className="text-xs text-amber-800">
            確認是重複後，請到展覽列表處理：先把指派移到要保留的那一筆，再刪掉多的那一筆。這份清單只提供判斷依據，不會改動任何資料。
          </p>
        </div>
      )}
    </section>
  )
}
