import { useEffect, useState } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import { designerNameOrder, plannerNameOrder } from './peopleOrder'

// 讀人員管理的順序(people.sortOrder)，回傳設計師與 Planner 的「姓名順序」，給只有使用者帳號的頁面排序用。
// people 全部團隊成員都讀得到。讀不到或還沒載入時是空陣列，排序會退回依姓名。
export function usePeopleOrder() {
  const [people, setPeople] = useState([])
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'people'), snap => setPeople(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => setPeople([]))
    return unsub
  }, [])
  return { people, designerOrder: designerNameOrder(people), plannerOrder: plannerNameOrder(people) }
}
