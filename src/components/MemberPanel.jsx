import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import CompanionModel from './CompanionModel'
import ProjectRows from './ProjectRows'
import BadgeShelf from './BadgeShelf'
import { PRESENCE_STYLE } from '../utils/presence'
import { categoryMeta, launchStatus, stageMeta } from '../utils/newProducts'
import { statusMeta } from '../utils/requestConstants'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const MAX_CATEGORIES = 14

function Section({ title, hint, children }) {
  return (
    <section className="mt-7">
      <h3 className="text-[16px] font-semibold text-[#1d1d1f]">
        {title}{hint && <span className="ml-2 text-[12px] font-normal" style={{ color: GRAY }}>{hint}</span>}
      </h3>
      {children}
    </section>
  )
}

const Chip = ({ children }) => (
  <span className="inline-block text-[12px] rounded-full px-2.5 py-1 bg-black/[0.05] text-[#1d1d1f]">{children}</span>
)

// 工作室點選某位同事後的面板：手機是從底部滑出的抽屜，桌面是右側的寬面板。
// 內容：可旋轉的 3D 角色(這時才載入模型)、友善狀態、負責範圍(設計師=產品分類、Planner=地區)、
// 近期行程(休息/出差/外出)、他近期負責的工作(進行中與即將開始，含職務與地點)、設計輪值、標了星號的客製化需求(只有主管看得到)、
// 新品上官網(設計師)、專案紀念章(全部，不顯示總數)。
// 用 portal 掛在 body 底下，不受毛玻璃卡片的 backdrop-filter 影響。
export default function MemberPanel({ person, items, modelUrl, presence, badges, extra = {}, onClose }) {
  const { today, contactEmail, schedule = [], categories = [], newProducts = [], regions = [], rotation = [], starred = [] } = extra
  const [failedUrl, setFailedUrl] = useState('')
  // 載入失敗時留一筆主控台紀錄(網址)，面板上也會直接說明原因，不再只是安靜地退回圓圈
  const failModel = useCallback(() => { console.warn('部門工作室：3D 角色載入失敗', modelUrl); setFailedUrl(modelUrl) }, [modelUrl])
  const noop = useCallback(() => {}, [])
  const closeRef = useRef(null)
  const show3d = !!modelUrl && failedUrl !== modelUrl

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const ps = presence ? PRESENCE_STYLE[presence.kind] : null
  const ongoing = items.filter(i => i.ongoing)
  const upcoming = items.filter(i => !i.ongoing)
  const isDesigner = person.role === 'designer'
  const hasScope = (isDesigner && categories.length > 0) || (!isDesigner && regions.length > 0)

  return createPortal(
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={`${person.name}的資料`} style={{ fontFamily: FONT }}>
      <div className="absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <div className="studio-panel absolute inset-x-0 bottom-0 max-h-[92vh] overflow-y-auto rounded-t-[28px] sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[580px] lg:w-[680px] sm:max-w-full sm:max-h-none sm:rounded-t-none sm:rounded-l-[28px] bg-white/90 supports-[backdrop-filter]:bg-white/80 backdrop-blur-2xl backdrop-saturate-150 shadow-2xl ring-1 ring-white/60">
        <div className="p-5 sm:p-8">
          <div className="flex items-start gap-4 sm:gap-6">
            {show3d ? (
              <div className="w-[132px] h-[164px] sm:w-[200px] sm:h-[248px] flex-shrink-0">
                <CompanionModel src={modelUrl} tone="info" onTap={noop} onError={failModel} label={`${person.name}的 3D 角色`} />
              </div>
            ) : (
              <div className="w-20 h-20 sm:w-28 sm:h-28 rounded-full bg-[#f5f5f7] text-gray-500 text-2xl sm:text-4xl font-medium flex items-center justify-center flex-shrink-0">
                {String(person.name || '?').charAt(0)}
              </div>
            )}
            <div className="min-w-0 flex-1 pt-1">
              <h2 className="text-[24px] sm:text-[30px] leading-tight font-semibold tracking-tight text-[#1d1d1f] break-words">{person.name}</h2>
              <p className="text-[14px] mt-0.5" style={{ color: GRAY }}>{isDesigner ? '設計師' : 'Planner'}</p>
              {presence && ps && (
                <span className="inline-block mt-2.5 text-[13px] font-medium rounded-full px-3 py-1" style={{ color: ps.color, background: ps.bg }}>
                  {presence.label}{presence.detail ? `・${presence.detail}` : ''}
                </span>
              )}
              {contactEmail && (
                <p className="mt-3 text-[13px]">
                  <a href={`mailto:${contactEmail}`} className="text-[#007AFF] hover:underline break-all">{contactEmail}</a>
                </p>
              )}
              {show3d && <p className="text-[12px] mt-3" style={{ color: GRAY }}>可以拖曳旋轉角色</p>}
              {!modelUrl && <p className="text-[12px] mt-3" style={{ color: GRAY }}>尚未設定 3D 角色(請主管到「人員管理」填寫 3D 頭像連結)</p>}
              {modelUrl && failedUrl === modelUrl && <p className="text-[12px] mt-3 text-[#D70015]">3D 角色載入失敗，請重新整理再試；若仍失敗請通知主管檢查連結</p>}
            </div>
            <button ref={closeRef} type="button" onClick={onClose} aria-label="關閉"
              className="w-9 h-9 rounded-full bg-black/5 hover:bg-black/10 text-gray-600 text-xl leading-none flex-shrink-0 transition-colors">×</button>
          </div>

          {hasScope && (
            <Section title="負責範圍" hint={isDesigner ? '產品線負責人' : '負責地區'}>
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {isDesigner
                  ? categories.slice(0, MAX_CATEGORIES).map(c => <Chip key={c.id}>{c.text}</Chip>)
                  : regions.map(r => <Chip key={r}>{r}</Chip>)}
                {isDesigner && categories.length > MAX_CATEGORIES && (
                  <span className="text-[12px] self-center" style={{ color: GRAY }}>另有 {categories.length - MAX_CATEGORIES} 項</span>
                )}
              </div>
            </Section>
          )}

          {schedule.length > 0 && (
            <Section title="近期行程" hint="未來兩個月">
              <ul className="mt-2 border-t border-black/5">
                {schedule.map(s => {
                  const st = PRESENCE_STYLE[s.kind]
                  return (
                    <li key={s.key} className="flex items-center gap-2.5 py-2.5 border-b border-black/5 last:border-b-0 text-[14px]">
                      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: st?.color || GRAY }} aria-hidden="true" />
                      <span className="flex-1 text-[#1d1d1f]">{s.label}</span>
                      <span className="tabular-nums text-[13px]" style={{ color: GRAY }}>{s.range}</span>
                      {s.current && <span className="text-[11px] font-medium rounded-full px-2 py-0.5" style={{ color: st?.color, background: st?.bg }}>目前</span>}
                    </li>
                  )
                })}
              </ul>
            </Section>
          )}

          <Section title="近期負責的工作" hint="秀展、活動、報獎、設計專案・未來三個月">
            {items.length === 0 ? (
              <ProjectRows items={[]} />
            ) : (
              <>
                {ongoing.length > 0 && (
                  <div className="mt-2">
                    {upcoming.length > 0 && <p className="text-[12px] font-medium text-[#007AFF] mt-2">進行中</p>}
                    <ProjectRows items={ongoing} max={20} detailed today={today} />
                  </div>
                )}
                {upcoming.length > 0 && (
                  <div className="mt-2">
                    {ongoing.length > 0 && <p className="text-[12px] font-medium mt-3" style={{ color: GRAY }}>即將開始</p>}
                    <ProjectRows items={upcoming} max={20} detailed today={today} />
                  </div>
                )}
              </>
            )}
          </Section>

          {isDesigner && rotation.length > 0 && (
            <Section title="輪值" hint="Transcend Info・IG・工控 DM・本月起三個月">
              <ul className="mt-2 border-t border-black/5">
                {rotation.map(r => (
                  <li key={r.month} className="flex items-center gap-3 py-2.5 border-b border-black/5 last:border-b-0 text-[14px]">
                    <span className="w-12 flex-shrink-0 tabular-nums" style={{ color: GRAY }}>{r.label}</span>
                    <span className="flex-1 flex flex-wrap gap-1.5">{r.tracks.map(t => <Chip key={t}>{t}</Chip>)}</span>
                    {r.current && <span className="text-[11px] font-medium rounded-full px-2 py-0.5" style={{ color: '#007AFF', background: 'rgba(0,122,255,0.10)' }}>本月</span>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {isDesigner && starred.length > 0 && (
            <Section title="重點客製化需求" hint="已標星號・還沒結案">
              <ul className="mt-2 border-t border-black/5">
                {starred.map(r => (
                  <li key={r.id} className="border-b border-black/5 last:border-b-0">
                    <Link to="/requests" className="flex items-start gap-2.5 py-3 hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
                      <span className="text-[#FFB800] text-[15px] leading-5 flex-shrink-0" aria-label="已標星號">★</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] text-[#1d1d1f] break-words">{r.name}</span>
                        <span className="block text-[12px] mt-0.5" style={{ color: GRAY }}>{[r.region, statusMeta(r.status).label].filter(Boolean).join('・')}</span>
                      </span>
                      <span className="text-right whitespace-nowrap flex-shrink-0">
                        <span className="block text-[13px] tabular-nums text-[#1d1d1f]">{r.dueDate ? `${r.dueDate.slice(5).replace('-', '/')} 交` : '交期未填'}</span>
                        {r.late > 0 && <span className="block text-[11px] mt-0.5 text-[#D70015]">逾期 {r.late} 天</span>}
                      </span>
                      <span className="text-[#c7c7cc] text-sm leading-none mt-1" aria-hidden="true">›</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {isDesigner && newProducts.length > 0 && (
            <Section title="新品上官網" hint="他負責的新品・進行中">
              <ul className="mt-2 border-t border-black/5">
                {newProducts.slice(0, 12).map(p => {
                  const lst = launchStatus(p, today)
                  const sm = stageMeta(p.stage)
                  const design = sm.key === 'design' || sm.key === 'design_confirm'
                  return (
                    <li key={p.id} className="border-b border-black/5 last:border-b-0">
                      <a href="#/new-products" className="flex items-center gap-3 py-2.5 hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14px] text-[#1d1d1f] break-words">{p.model}</span>
                          <span className="block text-[12px]" style={{ color: GRAY }}>{categoryMeta(p.line, p.category)?.label || p.category}</span>
                        </span>
                        <span className="text-[12px] font-medium rounded-full px-2 py-0.5 whitespace-nowrap"
                          style={design ? { color: '#007AFF', background: 'rgba(0,122,255,0.10)' } : { color: GRAY, background: 'rgba(0,0,0,0.05)' }}>{sm.label}</span>
                        <span className="text-[12px] tabular-nums whitespace-nowrap w-[78px] text-right"
                          style={{ color: lst?.tone === 'overdue' ? '#D70015' : lst?.tone === 'soon' ? '#C77700' : GRAY }}>
                          {lst?.tone === 'overdue' ? `逾期 ${lst.days} 天` : p.launchDate ? `${p.launchDate.slice(5).replace('-', '/')} 上線` : '日期未定'}
                        </span>
                      </a>
                    </li>
                  )
                })}
              </ul>
              {newProducts.length > 12 && <p className="text-[12px] mt-1" style={{ color: GRAY }}>另有 {newProducts.length - 12} 項</p>}
            </Section>
          )}

          <div className="mt-8 pb-2">
            <BadgeShelf badges={badges} title="專案紀念章" defaultAll emptyText="這位同事還沒有結案的專案紀念章。" />
          </div>
        </div>
      </div>
      <style>{`
        @media (prefers-reduced-motion: no-preference) {
          .studio-panel { animation: studio-panel-in .28s cubic-bezier(.2,.8,.2,1) }
          @keyframes studio-panel-in { from { transform: translateY(24px); opacity: 0 } to { transform: none; opacity: 1 } }
          @media (min-width: 640px) { @keyframes studio-panel-in { from { transform: translateX(24px); opacity: 0 } to { transform: none; opacity: 1 } } }
        }
      `}</style>
    </div>,
    document.body
  )
}
