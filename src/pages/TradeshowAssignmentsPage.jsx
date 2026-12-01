import { useEffect, useState } from 'react'
import DuplicateShowsPanel from '../components/DuplicateShowsPanel'
import { taipeiToday } from '../utils/taipeiDate'
import Icon from '../components/Icon'
import { sortPeople } from '../utils/peopleOrder'
import { collection, onSnapshot, doc, updateDoc, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { sortByOfficeOrder } from '../utils/officeCurrency'
import { dateStr } from '../utils/requestUrgency'
import { defaultAnalysisYear } from '../utils/tradeshowStats'
import { REGIONS, DEFAULT_PLANNER_NAMES, regionKeyOfOffice, resolveRegionPlanners, plannerNames } from '../utils/regionPlanners'

// 結束日期一過，狀態自動視為「已結束」（畫面顯示用，不覆蓋原本手動填的狀態文字）—— 跟展覽列表頁一致
function effectiveStatus(p) {
  const today = taipeiToday()
  if (p.endDate && p.endDate < today) return '已結束'
  return p.status || ''
}

const STATUSES = ['提案通過', '進行中', '已結束']

export default function TradeshowAssignmentsPage() {
  const { isManager } = useAuth()
  const [projects, setProjects] = useState([])
  const [people, setPeople] = useState([])
  // 沒手動選年份時，今年的秀展都結束了就預設看明年(跟秀展分析頁一致)
  const [pickedYear, setYear] = useState(null)
  const [today] = useState(() => dateStr(new Date()))
  const [busy, setBusy] = useState(null)
  const [officeFilters, setOfficeFilters] = useState([])   // 空陣列 = 不篩選（全部）
  const [statusFilters, setStatusFilters] = useState([])
  const [regionCfg, setRegionCfg] = useState({})   // settings/regionPlanners：{ 年度: { 地區key: [personId] } }

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'projects'), snap =>
      setProjects(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p.type === 'tradeshow')))
    const u2 = onSnapshot(collection(db, 'people'), snap =>
      setPeople(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    const u3 = onSnapshot(doc(db, 'settings', 'regionPlanners'), snap =>
      setRegionCfg(snap.exists() ? snap.data() : {}))
    return () => { u1(); u2(); u3() }
  }, [])

  const year = pickedYear ?? defaultAnalysisYear(projects, today)
  // 順序跟「人員管理」的 ↑↓ 排序一致
  const designers = sortPeople(people.filter(p => p.role === 'designer'))
  const planners = sortPeople(people.filter(p => p.role === 'planner'))

  const years = [...new Set(projects.map(p => p.year).filter(Boolean))].sort()
  if (!years.includes(year)) years.push(year)
  years.sort()

  const offices = sortByOfficeOrder([...new Set(projects.filter(p => p.year === year).map(p => p.office).filter(Boolean))])

  // 地區 → Planner：每年可不同(HQ 每年都可能換人)；沒設定的地區用預設姓名(TW Rachel、US Ashley、EU Ecco、JPKR Shinpei)
  const plannerMap = resolveRegionPlanners(regionCfg, year, people)
  const regionPlannerIdsOf = (p) => plannerMap[regionKeyOfOffice(p.office)] || []
  async function toggleRegionPlanner(regionKey, personId) {
    const cur = plannerMap[regionKey] || []
    const next = cur.includes(personId) ? cur.filter(id => id !== personId) : [...cur, personId]
    setBusy('region:' + regionKey + personId)
    try {
      await setDoc(doc(db, 'settings', 'regionPlanners'), { [String(year)]: { [regionKey]: next } }, { merge: true })
    } catch (e) {
      alert('更新失敗：' + (e.code || e.message))
    }
    setBusy(null)
  }

  // 本年度還沒指派到地區 Planner 的秀展 → 一鍵補上(只新增，不會移除任何既有指派)
  const yearShows = projects.filter(p => p.year === year)
  const missingShows = yearShows
    .map(p => ({ p, ids: regionPlannerIdsOf(p).filter(id => !(p.assignments || []).some(a => a.personId === id)) }))
    .filter(x => x.ids.length > 0)
  async function applyRegionPlanners() {
    if (missingShows.length === 0) return
    const names = missingShows.slice(0, 8).map(x => x.p.name).join('、') + (missingShows.length > 8 ? '…' : '')
    if (!window.confirm(`要把地區 Planner 補到 ${missingShows.length} 場 ${year} 年秀展的指派嗎？\n只會新增，不會移除原本的指派。\n\n${names}`)) return
    setBusy('apply-region')
    try {
      for (const { p, ids } of missingShows) {
        const next = [...(p.assignments || []), ...ids.map(personId => ({ personId, role: 'planner' }))]
        await updateDoc(doc(db, 'projects', p.id), { assignments: next, updatedAt: new Date().toISOString() })
      }
    } catch (e) {
      alert('套用失敗：' + (e.code || e.message))
    }
    setBusy(null)
  }

  function toggleFilter(setFn, value) {
    setFn(cur => cur.includes(value) ? cur.filter(v => v !== value) : [...cur, value])
  }

  const filtered = projects
    .filter(p => p.year === year)
    .filter(p => officeFilters.length === 0 || officeFilters.includes(p.office))
    .filter(p => statusFilters.length === 0 || statusFilters.includes(effectiveStatus(p)))
    .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''))

  async function toggle(p, personId, role) {
    const key = p.id + personId
    setBusy(key)
    const cur = p.assignments || []
    const exists = cur.some(a => a.personId === personId)
    const next = exists ? cur.filter(a => a.personId !== personId) : [...cur, { personId, role }]
    try {
      await updateDoc(doc(db, 'projects', p.id), { assignments: next, updatedAt: new Date().toISOString() })
    } catch (e) {
      alert('更新失敗：' + (e.code || e.message))
    }
    setBusy(null)
  }

  if (!isManager) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500">
        <div className="text-center"><div className="text-4xl mb-2"><Icon name="lock" bare /></div><p>只有主管可以管理指派</p></div>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-8">
      <div className="flex items-center justify-between mb-1">
        <h1 className="text-2xl font-bold text-gray-800">負責人與設計師管理</h1>
        <select value={year} onChange={e => setYear(parseInt(e.target.value))}
          className="text-sm border border-gray-300 rounded-lg px-3 py-1.5 bg-white">
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      <p className="text-sm text-gray-500 mb-3">一次檢視每場秀展的指派，點擊姓名直接切換，不用逐場開編輯視窗</p>
      <DuplicateShowsPanel projects={projects} people={people} today={today} />

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 mb-5">
        <div className="flex items-start justify-between gap-3 mb-2">
          <div>
            <p className="text-sm font-semibold text-gray-700"><Icon name="globe" />{year} 年地區 Planner</p>
            <p className="text-xs text-gray-500">點姓名切換。每年可以不同（HQ 每年都可能換人）；沒特別設定的地區，預設 {Object.entries(DEFAULT_PLANNER_NAMES).map(([k, v]) => `${REGIONS.find(r => r.key === k).label} ${v.join('/')}`).join('、')}。秀展分析頁會依這裡顯示各地區 Planner。</p>
          </div>
          <button onClick={applyRegionPlanners} disabled={missingShows.length === 0 || busy === 'apply-region'}
            title="把地區 Planner 補進這一年各場秀展的指派(只新增，不移除)"
            className="text-xs px-3 py-1.5 rounded-lg border border-teal-300 bg-teal-50 text-teal-700 hover:bg-teal-100 disabled:opacity-40 disabled:cursor-default whitespace-nowrap shrink-0">
            {missingShows.length > 0 ? `套用到 ${missingShows.length} 場秀展` : '各場都已有地區 Planner'}
          </button>
        </div>
        <div className="space-y-2">
          {REGIONS.map(r => (
            <div key={r.key} className="flex flex-wrap items-center gap-1.5">
              <span className="w-24 text-xs font-medium text-gray-700 shrink-0">{r.label}<span className="text-gray-400 font-normal ml-1">{r.offices.join('/')}</span></span>
              {planners.map(pl => {
                const selected = (plannerMap[r.key] || []).includes(pl.id)
                return (
                  <button key={pl.id} disabled={busy === 'region:' + r.key + pl.id} onClick={() => toggleRegionPlanner(r.key, pl.id)}
                    className={`text-xs px-2 py-1 rounded-lg border transition-colors disabled:opacity-50 ${
                      selected ? 'bg-teal-600 text-white border-teal-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'
                    }`}>
                    {pl.name}
                  </button>
                )
              })}
              {planners.length === 0 && <span className="text-xs text-gray-500">尚無 Planner</span>}
            </div>
          ))}
        </div>
      </div>

      <div className="mb-4">
        {(officeFilters.length > 0 || statusFilters.length > 0) && (
          <button onClick={() => { setOfficeFilters([]); setStatusFilters([]) }}
            className="text-xs text-gray-500 hover:text-gray-600 mb-1.5">✕ 清除篩選</button>
        )}
        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
          <span className="text-xs text-gray-500 mr-1">分公司</span>
          {offices.map(o => (
            <button key={o} onClick={() => toggleFilter(setOfficeFilters, o)}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                officeFilters.includes(o) ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
              }`}>
              {o}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-gray-500 mr-1">狀態</span>
          {STATUSES.map(s => (
            <button key={s} onClick={() => toggleFilter(setStatusFilters, s)}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                statusFilters.includes(s) ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
              }`}>
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-500 text-xs">
            <tr>
              <th className="text-left px-4 py-3 font-medium min-w-[200px]">秀展</th>
              <th className="text-left px-4 py-3 font-medium">交期</th>
              <th className="text-left px-4 py-3 font-medium min-w-[220px]">設計師</th>
              <th className="text-left px-4 py-3 font-medium min-w-[220px]">Planner</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filtered.map(p => {
              const ended = effectiveStatus(p) === '已結束'
              return (
              <tr key={p.id} className="hover:bg-gray-50/60 align-top">
                <td className={`px-4 py-3 font-medium ${ended ? 'text-gray-500' : 'text-gray-800'}`}>
                  {p.name}
                  {regionKeyOfOffice(p.office) && (
                    <div className="text-xs font-normal text-gray-500 mt-0.5">
                      {p.office}・地區 Planner：{plannerNames(plannerMap, regionKeyOfOffice(p.office), people).join('、') || '未指定'}
                    </div>
                  )}
                </td>
                <td className={`px-4 py-3 whitespace-nowrap ${ended ? 'text-gray-500' : 'text-gray-500'}`}>{p.startDate || '—'}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {designers.map(d => {
                      const selected = (p.assignments || []).some(a => a.personId === d.id)
                      const key = p.id + d.id
                      return (
                        <button key={d.id} disabled={busy === key} onClick={() => toggle(p, d.id, 'designer')}
                          className={`text-xs px-2 py-1 rounded-lg border transition-colors disabled:opacity-50 ${
                            selected ? 'bg-purple-600 text-white border-purple-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'
                          }`}>
                          {d.name}
                        </button>
                      )
                    })}
                    {designers.length === 0 && <span className="text-xs text-gray-500">尚無設計師</span>}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {planners.map(pl => {
                      const selected = (p.assignments || []).some(a => a.personId === pl.id)
                      const key = p.id + pl.id
                      return (
                        <button key={pl.id} disabled={busy === key} onClick={() => toggle(p, pl.id, 'planner')}
                          title={regionPlannerIdsOf(p).includes(pl.id) ? '此地區的 Planner' : undefined}
                          className={`text-xs px-2 py-1 rounded-lg border transition-colors disabled:opacity-50 ${
                            selected ? 'bg-teal-600 text-white border-teal-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'
                          } ${regionPlannerIdsOf(p).includes(pl.id) ? 'ring-2 ring-amber-300' : ''}`}>
                          {pl.name}
                        </button>
                      )
                    })}
                    {planners.length === 0 && <span className="text-xs text-gray-500">尚無 Planner</span>}
                  </div>
                </td>
              </tr>
              )
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-8 text-center text-gray-500 text-sm">此年度沒有秀展資料</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
