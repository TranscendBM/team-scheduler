// 網址指到的那一筆找不到時的提示(已被刪除，或你沒有查看權限)。不透露是哪一種，也不會多給任何資料。
export default function OpenMissingNotice({ show, onClose, className = 'mb-4' }) {
  if (!show) return null
  return (
    <div role="status" className={`${className} flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800`}>
      <span>找不到這一筆，可能已被刪除，或你沒有查看權限。</span>
      <button type="button" onClick={onClose} aria-label="關閉提示" className="text-amber-700 hover:text-amber-900 text-lg leading-none">×</button>
    </div>
  )
}
