// 回滾到基準版(215681d)的 Firestore Rules 之後，含 final/ 附件的待審核需求還能不能用「舊版畫面」編輯？
// 用 test/rules/fixtures/firestore.rules.215681d(= `git show 215681d:firestore.rules` 的原樣複本)在本機 Emulator 實際跑，不連正式專案。
// 結論(見 docs/request-flow-rollout.md「回滾影響」)：基準版 Rules 的提交人編輯規則會對「寫入後的整份附件清單」重新驗證，
// 而且只接受三段式路徑 attachments/{requestId}/{檔名}；所以只要附件清單裡有 final/ 四段式路徑，
// 即使只改說明、附件完全沒動，整筆更新也會被拒。這不是新版的 bug，是回滾後舊 Rules 的行為，要靠「恢復相容版本」才能再編輯。
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { doc, setDoc, updateDoc } from 'firebase/firestore'

const PROJECT_ID = 'demo-team-scheduler-rules'
const BASELINE_RULES = readFileSync(new URL('./fixtures/firestore.rules.215681d', import.meta.url), 'utf8')
const PLANNER = 'planner.sd1@example.com'

let testEnv
beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: BASELINE_RULES, host: '127.0.0.1', port: 8080 } })
})
afterAll(async () => { await testEnv.cleanup() })
beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', PLANNER), { email: PLANNER, role: 'planner', active: true, regions: ['SD1'] })
  })
})

const att = (id, path) => ({ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 100, storagePath: path })
const seed = (id, attachments) => testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'requests', id), {
  projectName: 'P', region: 'SD1', docTypes: ['Banner'], dueDate: '2026-12-01', description: '舊說明', urgent: false,
  submittedBy: PLANNER, status: 'pending', attachments,
}))
const planner = () => testEnv.authenticatedContext('planner-uid', { email: PLANNER }).firestore()

describe('回滾到 215681d 的 Firestore Rules 之後的編輯行為(隔離環境，本機 Emulator)', () => {
  it('對照組：附件都是三段式舊路徑的待審核需求，提交人只改說明可以', async () => {
    await seed('legacy', [att('legacy', 'attachments/legacy/a.pdf')])
    await assertSucceeds(updateDoc(doc(planner(), 'requests', 'legacy'), { description: '新說明' }))
  })

  it('附件清單含 final/ 四段式路徑：只改說明(附件完全沒動)也被拒', async () => {
    await seed('with-final', [att('with-final', 'attachments/with-final/final/0123456789ab-0-a.pdf')])
    await assertFails(updateDoc(doc(planner(), 'requests', 'with-final'), { description: '新說明' }))
  })

  it('附件清單含 final/ 的需求：改其他欄位、或連附件原封不動寫回去，也都被拒', async () => {
    const list = [att('with-final', 'attachments/with-final/final/0123456789ab-0-a.pdf')]
    await seed('with-final', list)
    await assertFails(updateDoc(doc(planner(), 'requests', 'with-final'), { projectName: '新名稱', urgent: true }))
    await assertFails(updateDoc(doc(planner(), 'requests', 'with-final'), { attachments: list, description: '新說明' }))
  })

  it('混合清單：只要有一個 final/ 路徑，整份清單的更新就被拒(舊路徑那幾個也跟著不能編輯)', async () => {
    await seed('mixed', [att('mixed', 'attachments/mixed/old.pdf'), att('mixed', 'attachments/mixed/final/0123456789ab-1-b.pdf')])
    await assertFails(updateDoc(doc(planner(), 'requests', 'mixed'), { description: '新說明' }))
  })
})
