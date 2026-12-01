import { useEffect, useState } from 'react'
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore'
import { ACTIVE_STATUSES } from './requestConstants'
import { db } from '../firebase'
import { loadAvatarManifest, EMPTY_MANIFEST } from './avatarManifest'
import { NP_PLANNER_PATH } from './newProductPlanner'

// 部門工作室與首頁小預覽共用的資料訂閱：人員、專案、休假、外出(團隊成員都讀得到)，
// 主管另外多讀 users(用登入帳號對應 3D 頭像)——非主管讀不到 users，所以不訂閱，避免 permission-denied。
// enabled=false 時什麼都不訂閱(例如他部門申請人)。
// detail=true(部門工作室頁)才多讀新品、產品線負責人、地區 Planner 設定、設計輪值，給成員面板顯示負責範圍、新品與輪值；首頁小預覽不需要。
// 主管另外多讀「進行中的需求」(用來算星號客製化需求與本週需求件數)：需求只有主管能讀全部(設計師只讀得到指派給自己的)，所以這些只有主管看得到。
export function useStudioData({ enabled = true, isManager = false, detail = false } = {}) {
  const [people, setPeople] = useState([])
  const [projects, setProjects] = useState([])
  const [leaves, setLeaves] = useState([])
  const [outings, setOutings] = useState([])
  const [users, setUsers] = useState([])
  const [newProducts, setNewProducts] = useState([])
  const [ownerDocs, setOwnerDocs] = useState([])
  const [regionConfig, setRegionConfig] = useState(null)
  const [npPlanner, setNpPlanner] = useState(null) // 新品上官網負責 Planner(settings/newProductPlanner)
  const [rotations, setRotations] = useState([])
  const [activeRequests, setActiveRequests] = useState([])
  const [pendingRequests, setPendingRequests] = useState([]) // 待審核的需求(只有主管讀得到，首頁「待處理」要算件數)
  const [manifest, setManifest] = useState(EMPTY_MANIFEST)

  useEffect(() => {
    if (!enabled) return
    const rows = (snap) => snap.docs.map(d => ({ id: d.id, ...d.data() }))
    const unsubs = [
      onSnapshot(collection(db, 'people'), s => setPeople(rows(s))),
      onSnapshot(collection(db, 'projects'), s => setProjects(rows(s))),
      onSnapshot(collection(db, 'leaves'), s => setLeaves(rows(s))),
      onSnapshot(collection(db, 'outings'), s => setOutings(rows(s))),
    ]
    if (isManager) unsubs.push(onSnapshot(collection(db, 'users'), s => setUsers(rows(s))))
    if (detail) {
      unsubs.push(onSnapshot(collection(db, 'newProducts'), s => setNewProducts(rows(s))))
      unsubs.push(onSnapshot(collection(db, 'productLineOwners'), s => setOwnerDocs(rows(s))))
      unsubs.push(onSnapshot(doc(db, 'settings', 'regionPlanners'), s => setRegionConfig(s.exists() ? s.data() : {})))
      unsubs.push(onSnapshot(doc(db, ...NP_PLANNER_PATH), s => setNpPlanner(s.exists() ? s.data() : null)))
      unsubs.push(onSnapshot(collection(db, 'designRotations'), s => setRotations(rows(s))))
      if (isManager) {
        unsubs.push(onSnapshot(query(collection(db, 'requests'), where('status', 'in', ACTIVE_STATUSES)), s => setActiveRequests(rows(s))))
        unsubs.push(onSnapshot(query(collection(db, 'requests'), where('status', '==', 'pending')), s => setPendingRequests(rows(s))))
      }
    }
    return () => unsubs.forEach(u => u())
  }, [enabled, isManager, detail])

  useEffect(() => {
    let alive = true
    if (enabled) loadAvatarManifest().then(m => alive && setManifest(m))
    return () => { alive = false }
  }, [enabled])

  return { people, projects, leaves, outings, users, manifest, newProducts, ownerDocs, regionConfig, npPlanner, rotations, activeRequests, pendingRequests }
}
