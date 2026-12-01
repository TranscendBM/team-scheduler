import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

// 網址 ?open=<id> 與「目前開著的那一筆」雙向同步，讓單筆工作可以直接連結、重新整理後還在、關掉後網址自動乾淨：
//   網址 → 畫面：資料載入完成後，網址有 ?open=id 且在清單裡找得到，就開啟那一筆(並捲到該列、標示一下)；
//                找不到(已刪除，或你沒有查看權限)就顯示提示，不會擴大任何資料存取——能不能看到仍然完全由各頁既有的查詢與 Firestore 規則決定。
//   畫面 → 網址：使用者自己點開某一筆時，網址同步加上 ?open=id；關掉時移除。都用 replace，不會塞滿歷史，「返回」就是回到上一頁。
//
// 參數：
//   items     這一頁讀得到的資料(每筆要有 id)
//   loaded    第一次資料已經回來(沒載入完不能判定「找不到」)
//   openId    目前開著的是哪一筆的 id(沒開就是 ''/null)
//   openItem  依網址開啟時呼叫；要順便切年度/篩選也寫在這裡。回傳 false 表示「這一頁沒有詳情視窗，只定位標示」，網址會自動清掉
export function useOpenSync({ items, loaded, openId, openItem, param = 'open' }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const paramId = searchParams.get(param) || ''
  const [missingId, setMissingId] = useState('')
  const appliedRef = useRef('') // 已經依網址處理過的 id，避免重複開啟
  const openedRef = useRef('')  // 這個畫面開過的 id，用來判斷「是使用者關掉的」
  const openItemRef = useRef(openItem)
  useEffect(() => { openItemRef.current = openItem })

  const setParam = useCallback((id) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (id) next.set(param, id); else next.delete(param)
      return next
    }, { replace: true })
  }, [setSearchParams, param])

  // 網址 → 畫面
  useEffect(() => {
    if (!paramId) { appliedRef.current = ''; return }
    if (!loaded || appliedRef.current === paramId) return
    appliedRef.current = paramId
    const target = items.find(i => i.id === paramId)
    queueMicrotask(() => {
      if (!target) { setMissingId(paramId); return }
      const opened = openItemRef.current(target)
      flashRow(paramId)
      if (opened === false) setParam('')
    })
  }, [paramId, loaded, items, setParam])

  // 畫面 → 網址
  useEffect(() => {
    if (openId) {
      openedRef.current = openId
      if (paramId !== openId) { appliedRef.current = openId; setParam(openId) }
    } else if (openedRef.current) {
      const was = openedRef.current
      openedRef.current = ''
      if (paramId === was) setParam('')
      flashRow(was) // 關掉詳情後，在列表上標示剛剛看的那一筆
    }
  }, [openId, paramId, setParam])

  const dismissMissing = useCallback(() => { setMissingId(''); setParam('') }, [setParam])
  return { missing: !!missingId && missingId === paramId, dismissMissing }
}

// 捲到那一列並短暫標示(列要有 data-row-id)。減少動態效果時不做平滑捲動，標示改成靜態外框(見 index.css)
export function flashRow(id) {
  if (typeof document === 'undefined' || !id) return
  setTimeout(() => {
    const el = document.querySelector(`[data-row-id="${CSS.escape(String(id))}"]`)
    if (!el) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
    el.classList.remove('row-flash')
    void el.offsetWidth // 重新觸發動畫
    el.classList.add('row-flash')
    setTimeout(() => el.classList.remove('row-flash'), 3600)
  }, 120)
}
