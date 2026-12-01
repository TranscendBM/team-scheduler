import { useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import MemberThumb from './MemberThumb'
import MemberPanel from './MemberPanel'
import { buildTeamHighlights } from '../utils/teamHighlights'
import { personModelUrl } from '../utils/avatarManifest'
import { derivePresence, PRESENCE_STYLE } from '../utils/presence'
import { deriveBadges } from '../utils/badges'
import { isNewProductPlanner, plannerNewProducts } from '../utils/newProductPlanner'
import { upcomingSchedule, ownedCategories, memberNewProducts, memberRegions, memberRotation, memberStarredRequests, memberWeekRequests, memberAttention, cardSummary } from '../utils/memberProfile'

const GRAY = '#86868b'
const EXPAND_KEY = 'ts-studio-expanded'
// 精簡/展開的選擇記在這台瀏覽器(讀寫失敗就用預設：精簡)
const loadExpanded = () => { try { return localStorage.getItem(EXPAND_KEY) === '1' } catch { return false } }
const saveExpanded = (v) => { try { localStorage.setItem(EXPAND_KEY, v ? '1' : '0') } catch { /* 忽略 */ } }
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'

// 部門工作室(純顯示元件：資料由外面傳進來，方便測試與預覽)。
// 每位組員一個站位：靜態縮圖(輕量)+ 名字 + 友善狀態氣泡；點選後才載入那一位的 3D 與詳細資料。
// 只有設計師與 Planner 會出現(他部門申請人、沒有名冊資料的主管不在工作室裡)。
export default function StudioView({ people, projects, leaves, outings, users = [], manifest, today, newProducts = [], ownerDocs = [], regionConfig = null, npPlanner = null, rotations = [], activeRequests = [], isManager = false }) {
  // 開著哪位同事記在網址 ?member=id：重新整理還在，瀏覽器「返回」就是關掉面板(從首頁點開時用 push，直接開網址時用 replace 關閉)
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const pushedRef = useRef(false)
  const selectedId = searchParams.get('member') || null
  const setSelectedId = (id) => {
    pushedRef.current = true
    setSearchParams(prev => { const n = new URLSearchParams(prev); n.set('member', id); return n })
  }
  const closeMember = () => {
    if (pushedRef.current) { pushedRef.current = false; navigate(-1); return }
    setSearchParams(prev => { const n = new URLSearchParams(prev); n.delete('member'); return n }, { replace: true })
  }
  const [expanded, setExpandedState] = useState(loadExpanded)
  const setExpanded = (v) => { setExpandedState(v); saveExpanded(v) }
  const rows = useMemo(() => buildTeamHighlights({ people, projects, today }), [people, projects, today])

  // 人員管理的公司信箱 ↔ 登入帳號的通知信箱，用來找 3D 頭像(只有主管讀得到 users，其他人靠成員資料上的連結或專案內清單)
  const loginOf = (person) => {
    const e = String(person.email || '').trim().toLowerCase()
    return e ? users.find(u => String(u.notifyEmail || '').trim().toLowerCase() === e) || null : null
  }
  const modelOf = (person) => personModelUrl(person, loginOf(person), manifest)
  const presenceOf = (person) => derivePresence({ personId: person.id, leaves, outings, projects, today })

  const selected = rows.find(r => r.person.id === selectedId)

  // 成員面板的額外資訊(只在點開某位同事時才計算)：近期行程、負責範圍(設計師=產品分類，Planner=地區)、新品
  function profileOf(person) {
    const loginEmail = loginOf(person)?.id || '' // 登入信箱只有主管讀得到；沒有就用名字對負責人資料
    const year = Number(String(today).slice(0, 4))
    const designer = person.role === 'designer'
    const npAll = person.role === 'planner' && isNewProductPlanner(npPlanner, { email: loginEmail || person.email, names: [person.name] })
    // 設計師=他負責分類的新品；被指定為「新品上官網負責 Planner」的人=全部新品(資料是他在維護)
    const npList = designer ? memberNewProducts(person, newProducts, ownerDocs, { email: loginEmail })
      : (npAll ? plannerNewProducts(newProducts).active : [])
    return {
      today,
      contactEmail: person.email || '',
      schedule: upcomingSchedule({ personId: person.id, leaves, outings, today }),
      categories: designer ? ownedCategories(person, ownerDocs, { email: loginEmail }) : [],
      newProducts: npList,
      // 面板最上面的「需要留意」：他手上逾期/今天到期/本週交/待確認的需求(需求只有主管讀得到，非主管只會有新品)與逾期、即將上線的新品
      attention: memberAttention(person, designer ? activeRequests : [], npList, { email: loginEmail, today }),
      newProductsAll: npAll,
      regions: memberRegions(person, regionConfig, people, [year, year + 1]),
      // 設計輪值(本月起三個月)與主管標了星號的客製化需求(只有主管讀得到，非主管這裡是空的)
      rotation: designer ? memberRotation(person, rotations, { email: loginEmail, todayMonth: String(today).slice(0, 7) }) : [],
      starred: designer ? memberStarredRequests(person, activeRequests, { email: loginEmail, today }) : [],
      // 本週需求件數：只有主管讀得到全部需求(非主管 activeRequests 是空的，就不顯示這一行)
      weekReq: designer && isManager ? memberWeekRequests(person, activeRequests, { email: loginEmail, today }) : null,
    }
  }

  return (
    <section className="relative overflow-hidden rounded-[28px] bg-[#f5f5f7] p-5 sm:p-8" style={{ fontFamily: FONT }}>
      <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
        <div className="absolute -top-20 -left-12 w-80 h-80 rounded-full blur-3xl" style={{ background: 'rgba(0,122,255,0.20)' }} />
        <div className="absolute top-1/3 -right-20 w-96 h-96 rounded-full blur-3xl" style={{ background: 'rgba(175,82,222,0.16)' }} />
        <div className="absolute -bottom-24 left-1/4 w-96 h-80 rounded-full blur-3xl" style={{ background: 'rgba(255,149,0,0.14)' }} />
      </div>

      <div className="relative">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-xl sm:text-2xl leading-tight font-semibold tracking-tight text-[#1d1d1f]">部門工作室</h2>
            <p className="text-sm mt-1" style={{ color: GRAY }}>點選同事，看看他近期負責的工作與專案紀念章</p>
          </div>
          {rows.length > 0 && (
            <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
              className="flex-shrink-0 text-sm font-medium text-[#007AFF] rounded-full px-3 py-1.5 bg-white/70 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]">
              {expanded ? '收合' : '展開詳細'}
            </button>
          )}
        </div>

        {rows.length === 0 ? (
          <p className="text-sm" style={{ color: GRAY }}>還沒有成員資料。</p>
        ) : !expanded ? (
          // 精簡：一排角色(頭像、名字、狀態)，手機可橫向滑動；點角色一樣開詳細面板
          <ul className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:overflow-visible">
            {rows.map(({ person, ongoingCount }) => {
              const presence = presenceOf(person)
              const ps = presence ? PRESENCE_STYLE[presence.kind] : null
              return (
                <li key={person.id} className="flex-shrink-0 w-[96px] sm:w-[104px] snap-start">
                  <button type="button" onClick={() => setSelectedId(person.id)}
                    aria-label={`${person.name}，${person.role === 'designer' ? '設計師' : 'Planner'}${presence ? `，${presence.label}` : ''}，點選查看詳細`}
                    className="studio-tile w-full text-center rounded-[18px] px-1.5 pt-2 pb-2.5 bg-white/90 ring-1 ring-white/70 shadow-[0_4px_16px_rgba(0,0,0,0.05)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]">
                    <div className="h-[72px] flex items-end justify-center">
                      <MemberThumb name={person.name} modelUrl={modelOf(person)} person={person} manifest={manifest}
                        imgClass="max-h-full max-w-full object-contain select-none"
                        fallbackClass="w-14 h-14 text-xl" />
                    </div>
                    <p className="text-sm font-semibold text-[#1d1d1f] mt-1 truncate">{person.name}</p>
                    <p className="text-note mt-0.5 truncate" style={{ color: presence && ps ? ps.color : ongoingCount > 0 ? '#007AFF' : GRAY }}>
                      {presence ? presence.label : ongoingCount > 0 ? `進行中 ${ongoingCount}` : person.role === 'designer' ? '設計師' : 'Planner'}
                    </p>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
            {rows.map(({ person, items, ongoingCount }) => {
              const presence = presenceOf(person)
              const sum = cardSummary({ person, items, profile: profileOf(person) })
              const ps = presence ? PRESENCE_STYLE[presence.kind] : null
              return (
                <li key={person.id} className="min-w-0">
                  <button type="button" onClick={() => setSelectedId(person.id)}
                    aria-label={`${person.name}，${person.role === 'designer' ? '設計師' : 'Planner'}${presence ? `，${presence.label}` : ''}，點選查看詳細`}
                    className="studio-tile w-full h-full flex flex-col justify-start text-center rounded-[22px] px-2 pt-3 pb-4 bg-white/90 supports-[backdrop-filter]:bg-white/55 backdrop-blur-xl backdrop-saturate-150 ring-1 ring-white/70 shadow-[0_8px_30px_rgba(0,0,0,0.06)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]">
                    <div className="h-8 flex items-start justify-center">
                      {presence && ps && (
                        <span className="text-xs font-medium rounded-full px-2 py-0.5 max-w-full truncate" style={{ color: ps.color, background: ps.bg }}>{presence.label}</span>
                      )}
                    </div>
                    <div className="h-[116px] sm:h-[132px] flex items-end justify-center">
                      <MemberThumb name={person.name} modelUrl={modelOf(person)} person={person} manifest={manifest}
                        imgClass="max-h-full max-w-full object-contain select-none"
                        fallbackClass="w-20 h-20 text-2xl" />
                    </div>
                    <p className="text-base font-semibold text-[#1d1d1f] mt-2 truncate">{person.name}</p>
                    <p className="text-note mt-0.5" style={{ color: ongoingCount > 0 ? '#007AFF' : GRAY }}>
                      {person.role === 'designer' ? '設計師' : 'Planner'}{ongoingCount > 0 ? `・進行中 ${ongoingCount}` : ''}
                    </p>
                    {/* 不用點開就看得到：目前的工作、負責範圍、新品/輪值/下次休假 */}
                    <div className="mt-3 pt-3 border-t border-black/5 text-left space-y-2">
                      <div>
                        <p className="text-xs" style={{ color: GRAY }}>{sum.work.kind === 'next' ? `接下來・${sum.work.when}` : '目前工作'}</p>
                        <p className="text-sm text-[#1d1d1f] leading-snug line-clamp-2 break-words">
                          {sum.work.kind === 'none' ? <span style={{ color: GRAY }}>近期沒有大型專案</span> : sum.work.name}
                          {sum.work.more > 0 && <span className="text-xs ml-1" style={{ color: GRAY }}>+{sum.work.more}</span>}
                        </p>
                      </div>
                      {sum.week && (
                        <div>
                          <p className="text-xs" style={{ color: GRAY }}>本週需求</p>
                          <p className="text-sm text-[#1d1d1f] leading-snug">
                            {sum.week.due} 件
                            {sum.week.overdue > 0 && <span className="text-xs font-medium ml-1.5" style={{ color: '#D70015' }}>逾期 {sum.week.overdue} 件</span>}
                          </p>
                        </div>
                      )}
                      {sum.scope && (
                        <div>
                          <p className="text-xs" style={{ color: GRAY }}>負責地區</p>
                          <p className="text-sm text-[#1d1d1f] leading-snug line-clamp-2 break-words">{sum.scope}</p>
                        </div>
                      )}
                      {sum.chips.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {sum.chips.map(c => (
                            <span key={c} className="text-xs rounded-full px-2 py-0.5 bg-black/[0.05] text-[#1d1d1f] max-w-full truncate">{c}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {selected && (
        <MemberPanel
          person={selected.person} items={selected.items} modelUrl={modelOf(selected.person)}
          presence={presenceOf(selected.person)}
          badges={deriveBadges({ projects, personId: selected.person.id, today })}
          extra={profileOf(selected.person)}
          onClose={closeMember}
        />
      )}

      <style>{`
        .studio-tile { transition: transform .2s ease, box-shadow .2s ease }
        .studio-tile:hover { transform: translateY(-3px); box-shadow: 0 14px 34px rgba(0,0,0,.10) }
        .studio-tile:active { transform: scale(.98) }
        @media (prefers-reduced-motion: reduce) { .studio-tile { transition: none } .studio-tile:hover, .studio-tile:active { transform: none } }
      `}</style>
    </section>
  )
}
