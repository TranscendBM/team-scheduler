// 附件流程的 A/B 量測(不是測試，不會被 npm test / test:rules 執行)：「新建需求 → 上傳(Storage 模擬器) → 回填附件」
// 與「既有 N 筆附件的待審核需求，提交人編輯/移除/替換/新增」，逐筆數列出 OK 或 FAIL。
// 同一支腳本可以複製到另一個 commit 的 worktree(例如 git worktree add --detach ../base 215681d)，在該目錄執行，
// 依該版本的 firestore.rules 是否含 pendingAttachments 自動選擇對應版本的送出流程，用來比對兩個版本。
// 注意：修正後客戶端不能寫附件清單；回填(附件寫入並解鎖)與編輯(新增/移除/替換)由後端 callable 負責，這支腳本在 branch 版本用關閉規則的寫入模擬它的結果，
// 再量提交人用全部附件編輯需求的規則預算；後端本身的驗證見 functions/test/requestUploads.test.js。
// 用法(在要量測的版本根目錄，需要 Java)：
//   npx firebase emulators:exec --project demo-team-scheduler-rules --only firestore,storage "node scripts/measure-attachment-flow.mjs"
// 環境變數：QUICK=1 只量 9、10 筆；NS=7,8,9 指定要量的筆數(此時略過編輯情境)。
// 一律連本機模擬器，不會碰正式專案。
import { readFileSync } from 'node:fs'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc, addDoc, updateDoc, collection, serverTimestamp } from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'

const PROJECT_ID = 'demo-team-scheduler-rules'
const RULES = readFileSync('firestore.rules', 'utf8')
const STORAGE_RULES = readFileSync('storage.rules', 'utf8')
const HAS_PENDING = RULES.includes('pendingAttachments')
const FLAVOR = HAS_PENDING ? 'branch' : 'baseline'

const SUBMITTER = 'planner.sd1@example.com'
const MANAGER = 'manager@example.com'

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules: RULES, host: '127.0.0.1', port: 8080 },
  storage: { rules: STORAGE_RULES, host: '127.0.0.1', port: 9199 },
})
async function reset() {
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users', MANAGER), { email: MANAGER, role: 'manager', active: true })
    await setDoc(doc(db, 'users', SUBMITTER), { email: SUBMITTER, role: 'planner', active: true, regions: ['SD1'] })
  })
}
const as = (email) => testEnv.authenticatedContext(email, { email })
const short = (e) => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 140)

const att = (id, i, extra = {}) => ({
  name: `file${i}.pdf`, url: `https://example.com/${id}/${i}`, size: 1000 + i,
  storagePath: `attachments/${id}/file${i}-x${i}.pdf`, ...extra,
})

const baseFields = () => ({
  urgent: false, region: 'SD1', projectName: 'P', docTypes: ['a'], dueDate: '2026-12-31', description: 'd',
})

// 與各版本 RequestNewPage.handleSubmit 一致的新建流程
async function createFlow(n) {
  const c = as(SUBMITTER)
  const db = c.firestore()
  const storage = c.storage()
  let step = 'create'
  try {
    const data = { ...baseFields(), attachments: [], submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp() }
    if (FLAVOR === 'branch') data.pendingAttachments = n
    const docRef = await addDoc(collection(db, 'requests'), data)
    const uploaded = []
    if (n > 0) {
      step = 'upload'
      for (let i = 0; i < n; i++) {
        const storagePath = `attachments/${docRef.id}/file${i}-x${i}.pdf`
        const r = ref(storage, storagePath)
        await uploadBytes(r, new Uint8Array(1000 + i), { contentType: 'application/pdf' })
        const url = await getDownloadURL(r)
        uploaded.push({ name: `file${i}.pdf`, url, size: 1000 + i, storagePath })
      }
      step = 'settle(update)'
      if (FLAVOR === 'branch') {
        // 修正後的回填由可信後端(callable)寫入，用關閉規則的寫入模擬它的結果(後端引用的是 final/ 複本，這裡路徑只是示意)；
        // 接著量提交人編輯其他欄位(附件原樣送回)的規則預算——客戶端不能再改附件清單，附件的新增/移除/替換見 functions/test/requestUploads.test.js
        await testEnv.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'requests', docRef.id), { attachments: uploaded, pendingAttachments: 0 }, { merge: true }) })
        step = 'edit-after-settle(update)'
        await updateDoc(doc(db, 'requests', docRef.id), { projectName: 'P2', attachments: uploaded })
      } else {
        await updateDoc(doc(db, 'requests', docRef.id), { attachments: uploaded })
      }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, step, err: short(e) }
  }
}

async function editFlow(existing, kind) {
  await reset()
  const id = `edit-${kind}-${existing}`
  const seed = { ...baseFields(), submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', attachments: Array.from({ length: existing }, (_, i) => att(id, i)) }
  if (FLAVOR === 'branch') seed.pendingAttachments = 0
  await testEnv.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'requests', id), seed) })
  const db = as(SUBMITTER).firestore()
  const cur = seed.attachments
  let attachments
  if (kind === 'edit-fields') attachments = cur
  else if (kind === 'remove-one') attachments = cur.slice(1)
  else if (kind === 'replace-one') attachments = [...cur.slice(1), att(id, 99)]
  else if (kind === 'add-one') attachments = [...cur, att(id, 99)]
  try {
    await updateDoc(doc(db, 'requests', id), { ...baseFields(), projectName: 'P2', attachments })
    return { ok: true }
  } catch (e) { return { ok: false, err: short(e) } }
}

console.log(`\n== flavor=${FLAVOR}  node=${process.version} ==`)
console.log('-- 新建 → 上傳 → 回填')
for (const n of (process.env.NS ? process.env.NS.split(',').map(Number) : process.env.QUICK ? [9, 10] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])) {
  await reset()
  const r = await createFlow(n)
  console.log(`N=${String(n).padStart(2)}  ${r.ok ? 'OK ' : 'FAIL'}${r.ok ? '' : ` @${r.step}: ${r.err}`}`)
}
console.log('-- 既有 N 筆附件的待審核需求(提交人)編輯')
for (const existing of (process.env.NS ? [] : process.env.QUICK ? [10] : [1, 3, 6, 7, 8, 9, 10])) {
  const row = []
  for (const kind of ['edit-fields', 'remove-one', 'replace-one', 'add-one']) {
    if (FLAVOR === 'branch' && kind !== 'edit-fields') { row.push(`${kind}=backend-only`); continue } // 修正後客戶端不能直接改附件清單
    if (kind === 'add-one' && existing >= 10) { row.push(`${kind}=n/a`); continue }
    const r = await editFlow(existing, kind)
    row.push(`${kind}=${r.ok ? 'OK' : 'FAIL'}`)
  }
  console.log(`existing=${String(existing).padStart(2)}  ${row.join('  ')}`)
}
await testEnv.cleanup()
