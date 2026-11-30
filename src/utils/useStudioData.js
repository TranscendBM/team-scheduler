import { useEffect, useState } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import { loadAvatarManifest, EMPTY_MANIFEST } from './avatarManifest'

// 部門工作室與首頁小預覽共用的資料訂閱：人員、專案、休假、外出(團隊成員都讀得到)，
// 主管另外多讀 users(用登入帳號對應 3D 頭像)——非主管讀不到 users，所以不訂閱，避免 permission-denied。
// enabled=false 時什麼都不訂閱(例如他部門申請人)。
export function useStudioData({ enabled = true, isManager = false } = {}) {
  const [people, setPeople] = useState([])
  const [projects, setProjects] = useState([])
  const [leaves, setLeaves] = useState([])
  const [outings, setOutings] = useState([])
  const [users, setUsers] = useState([])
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
    return () => unsubs.forEach(u => u())
  }, [enabled, isManager])

  useEffect(() => {
    let alive = true
    if (enabled) loadAvatarManifest().then(m => alive && setManifest(m))
    return () => { alive = false }
  }, [enabled])

  return { people, projects, leaves, outings, users, manifest }
}
