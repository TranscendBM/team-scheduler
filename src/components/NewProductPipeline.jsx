import { Link } from 'react-router-dom'
import { withOpen } from '../utils/openLink'
import Icon from './Icon'
import { STAGES, lineMeta, categoryMeta, stageMeta, launchStatus, launchLabel, countByStage, countLaunchAttention } from '../utils/newProducts'

// 新品上官網的準備進度：各階段件數、逾期/即將上線的提醒、進行中的新品清單(上線日近的在前)。
// 主管儀表板與「新品上官網負責 Planner」的儀表板共用。products 是還沒上線的新品。
export default function NewProductPipeline({ products, today, liveCount = 0, limit = 6 }) {
  const stageCounts = countByStage(products)
  const attention = countLaunchAttention(products, today)
  return (
  <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
    <div className="flex items-center justify-between mb-3">
      <p className="text-sm font-semibold text-gray-700">
        <Icon name="new-product" />新品上官網
        {products.length > 0 && <span className="ml-2 text-xs font-normal text-gray-500">進行中 {products.length} 項{liveCount > 0 ? `・已上線 ${liveCount} 項` : ''}</span>}
        {attention.overdue > 0 && (
          <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-red-100 text-red-700">{attention.overdue} 項已逾期</span>
        )}
        {attention.soon > 0 && (
          <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">{attention.soon} 項即將上線</span>
        )}
      </p>
      <Link to="/new-products" className="text-xs text-blue-500 hover:underline">查看全部 →</Link>
    </div>
    {products.length === 0 ? (
      <p className="text-sm text-gray-500 py-4 text-center">目前沒有準備中的新品</p>
    ) : (
      <>
        <div className="flex flex-wrap gap-2 mb-3">
          {STAGES.filter(st => stageCounts[st.key] !== undefined).map(st => (
            <span key={st.key} className={`text-xs px-2.5 py-1 rounded-lg border ${stageCounts[st.key] > 0 ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-white text-gray-500 border-gray-200'}`}>
              {st.label} <b className="ml-0.5">{stageCounts[st.key]}</b>
            </span>
          ))}
        </div>
        <div className="space-y-2">
          {products.slice(0, limit).map(p => {
            const ls = launchStatus(p, today)
            return (
              <Link key={p.id} to={withOpen('/new-products', p.id)}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg transition-colors ${ls?.tone === 'overdue' ? 'bg-red-50 hover:bg-red-100' : 'bg-gray-50 hover:bg-gray-100'}`}>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-800 truncate">{p.model}</p>
                  <p className="text-xs text-gray-500 truncate">{lineMeta(p.line)?.label} · {categoryMeta(p.line, p.category)?.label || p.category}</p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 whitespace-nowrap">{stageMeta(p.stage).label}</span>
                  {ls?.tone === 'overdue' && <span className="text-xs font-semibold text-red-600 whitespace-nowrap">{launchLabel(ls)}</span>}
                  {ls?.tone === 'soon' && <span className="text-xs font-semibold text-amber-600 whitespace-nowrap">{launchLabel(ls)}</span>}
                  <span className="text-xs text-gray-500 whitespace-nowrap">{p.launchDate || '日期未定'}</span>
                </div>
              </Link>
            )
          })}
          {products.length > limit && (
            <p className="text-xs text-gray-500 text-center pt-1">還有 {products.length - limit} 項，到完整頁面查看</p>
          )}
        </div>
      </>
    )}
  </div>
  )
}
