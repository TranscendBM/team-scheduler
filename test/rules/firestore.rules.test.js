// Firestore 安全規則測試 —— 一律連本機 Firebase Emulator，絕不連正式專案。
// initializeTestEnvironment 這個函式本身就是 emulator-only 設計（無法指向正式 Firebase），
// 加上 `npm run test:rules` 是透過 `firebase emulators:exec` 啟動本機模擬器後才執行本檔，
// 從機制上就避免誤連/誤寫正式資料庫。
//
// 執行方式：npm run test:rules（需要本機已安裝 Java，供 Firestore Emulator 使用）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing'
import {
  doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp, Timestamp,
} from 'firebase/firestore'

// 必須跟 storage.rules.test.js、functions/test/renameUserLogin.test.js、
// functions/test/resolveActivePlannerCcEmails.test.js，以及 package.json test:rules 裡
// `firebase emulators:exec --project` 用的是同一個 project id —— Storage Rules 的
// firestore.get()/firestore.exists() 跨服務查詢是綁在 emulator suite 啟動時的那個 project，
// project id 對不上時，Storage 那邊查到的會是空的 Firestore 空間，導致本該成功的操作被誤判 permission-denied。
// 用 demo- 開頭是 Firebase 保留給模擬器測試、保證不會撞到任何正式專案 id 的慣例前綴。
const PROJECT_ID = 'demo-team-scheduler-rules'
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')

const MANAGER = 'manager@example.com'
const DESIGNER_A = 'designer.a@example.com'
const DESIGNER_B = 'designer.b@example.com'
const PLANNER_SD1 = 'planner.sd1@example.com'
const PLANNER_SD2 = 'planner.sd2@example.com'
const DEACTIVATED = 'deactivated@example.com'
const STRANGER = 'stranger@example.com' // 未在 users 白名單內

let testEnv

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 },
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users', MANAGER), { email: MANAGER, role: 'manager', active: true })
    await setDoc(doc(db, 'users', DESIGNER_A), { email: DESIGNER_A, role: 'designer', active: true })
    await setDoc(doc(db, 'users', DESIGNER_B), { email: DESIGNER_B, role: 'designer', active: true })
    await setDoc(doc(db, 'users', PLANNER_SD1), { email: PLANNER_SD1, role: 'planner', active: true, regions: ['SD1'] })
    await setDoc(doc(db, 'users', PLANNER_SD2), { email: PLANNER_SD2, role: 'planner', active: true, regions: ['SD2'] })
    await setDoc(doc(db, 'users', DEACTIVATED), { email: DEACTIVATED, role: 'planner', active: false, regions: ['SD1'] })
  })
})

function dbAs(email) {
  return testEnv.authenticatedContext(email, { email }).firestore()
}
function dbAnon() {
  return testEnv.unauthenticatedContext().firestore()
}
async function seedRequest(id, data) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'requests', id), data)
  })
}

describe('whitelisted() — 白名單與停用帳號', () => {
  it('未登入不能讀 requests', async () => {
    await seedRequest('r1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(getDoc(doc(dbAnon(), 'requests', 'r1')))
  })

  it('不在白名單（users 文件不存在）不能讀 requests', async () => {
    await seedRequest('r1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(getDoc(doc(dbAs(STRANGER), 'requests', 'r1')))
  })

  it('帳號已停用（active:false）即使角色/regions 正確也不能讀 requests', async () => {
    await seedRequest('r1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(getDoc(doc(dbAs(DEACTIVATED), 'requests', 'r1')))
  })

  it('白名單內、啟用中、負責區域相符的 planner 可以讀', async () => {
    await seedRequest('r1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(getDoc(doc(dbAs(PLANNER_SD1), 'requests', 'r1')))
  })

  it('manager 可寫 users；其他角色不行', async () => {
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'users', 'new@example.com'), { email: 'new@example.com', role: 'designer', active: true }))
    await assertFails(setDoc(doc(dbAs(DESIGNER_A), 'users', 'new2@example.com'), { email: 'new2@example.com', role: 'designer', active: true }))
  })
})

describe('requests create — 必要欄位/型別/允許欄位驗證', () => {
  const base = {
    urgent: false, region: 'SD1', projectName: '測試專案', docTypes: ['Banner'],
    dueDate: '2026-08-01', description: '', attachments: [], pendingAttachments: 0,
    submittedByName: 'Planner SD1', status: 'pending', createdAt: serverTimestamp(),
  }

  it('提交人建立自己的需求成功', async () => {
    await assertSucceeds(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1 }))
  })

  it('偽造他人的 submittedBy 會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD2 }))
  })

  it('建立時 status 不是 pending 會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, status: 'assigned' }))
  })

  it('缺少必要欄位（projectName 空字串）會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, projectName: '' }))
  })

  it('夾帶允許清單以外的欄位會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, hacked: true }))
  })

  it('attachments 型別錯誤（不是 list）會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, attachments: 'not-a-list' }))
  })

  it('attachments 合法(name/url/size 齊全且型別正確)成功', async () => {
    await assertSucceeds(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024 }],
    }))
  })

  // 附件元素允許夾帶額外欄位(不再用 a.keys().size() 擋掉多餘 key)——這是刻意的取捨，見
  // firestore.rules isValidAttachment 的說明：驗證 10 筆附件 x storagePath/requestId 綁定，
  // 已經逼近 Firestore「單次請求最多 1000 個運算式」的上限，每個 a.keys() 呼叫都會再吃掉
  // 僅存的一點預算，導致合法的 10 筆附件寫入被拒。額外欄位本身不是安全漏洞(前端/Cloud Function
  // 都只會讀取 name/url/size/storagePath 這幾個已知欄位，不會信任或執行任何未知欄位的內容)，
  // 只是資料整潔度考量，因此在兩者衝突時選擇犧牲這項檢查。
  it('attachments 元素夾帶額外欄位不影響合法性(不再檢查多餘 key，這是為了在 10 筆附件時符合 Firestore 1000-expression 上限的取捨)', async () => {
    await assertSucceeds(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, evil: 'x' }],
    }))
  })

  it('attachments 元素缺少必要欄位(沒有 size)會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf' }],
    }))
  })

  it('attachments 元素 size 型別錯誤(字串而非數字)會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: '1024' }],
    }))
  })

  it('attachments 元素 size 超過合理範圍(> 10MB)會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 20 * 1024 * 1024 }],
    }))
  })

  it('attachments 超過 10 筆上限會被擋', async () => {
    const attachments = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.pdf`, url: 'https://example.com/f.pdf', size: 100 }))
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, attachments }))
  })

  it('attachments 剛好 10 筆(上限)成功', async () => {
    const attachments = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.pdf`, url: 'https://example.com/f.pdf', size: 100 }))
    await assertSucceeds(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), { ...base, submittedBy: PLANNER_SD1, attachments }))
  })

  // storagePath 是選填欄位，若存在必須精確符合 attachments/{這個 request 的 id}/{檔名}——
  // 用 setDoc(已知 doc id)而不是 addDoc：addDoc 建立前不知道自動產生的 id，無法組出應該相符的 storagePath。
  it('attachments storagePath 符合 attachments/{這個 request 的 id}/{檔名} 成功', async () => {
    await assertSucceeds(setDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-known-1'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, storagePath: 'attachments/req-known-1/a-123.pdf' }],
    }))
  })

  it('attachments storagePath 指向別的 requestId 會被擋', async () => {
    await assertFails(setDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-known-2'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, storagePath: 'attachments/some-other-request/a-123.pdf' }],
    }))
  })

  it('attachments storagePath 型別錯誤(不是字串)會被擋', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, storagePath: 12345 }],
    }))
  })

  it('attachments storagePath 多一層子目錄（attachments/{id}/sub/a.pdf）會被擋', async () => {
    await assertFails(setDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-known-3'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, storagePath: 'attachments/req-known-3/sub/a.pdf' }],
    }))
  })

  it('attachments storagePath 檔名區段為空字串（attachments/{id}/）會被擋', async () => {
    await assertFails(setDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-known-4'), {
      ...base, submittedBy: PLANNER_SD1,
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1024, storagePath: 'attachments/req-known-4/' }],
    }))
  })

})

describe('requests — 附件還沒存完不能審核(pendingAttachments)', () => {
  const base = {
    urgent: false, region: 'SD1', projectName: '測試專案', docTypes: ['Banner'],
    dueDate: '2026-08-01', description: '', attachments: [],
    submittedByName: 'Planner SD1', status: 'pending', createdAt: serverTimestamp(),
  }
  const att = (id, n) => ({ name: `a${n}.pdf`, url: 'https://example.com/a.pdf', size: 100, storagePath: `attachments/${id}/a${n}.pdf` })

  it('建立時一定要帶 pendingAttachments(沒帶 → 擋)；是 0 到 10 的整數', async () => {
    const col = () => collection(dbAs(PLANNER_SD1), 'requests')
    await assertFails(addDoc(col(), { ...base, submittedBy: PLANNER_SD1 }))
    await assertFails(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: -1 }))
    await assertFails(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: 11 }))
    await assertFails(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: 1.5 }))
    await assertFails(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: '2' }))
    await assertSucceeds(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: 0 }))
    await assertSucceeds(addDoc(col(), { ...base, submittedBy: PLANNER_SD1, pendingAttachments: 3 }))
  })

  // 附件鎖只能由可信後端(callable completeRequestAttachments / cancelRequestUpload，見 functions/test/requestUploads.test.js)解除：
  // 客戶端不能把 pendingAttachments 歸零、改成別的數字，也不能在鎖住時寫附件或改任何欄位。
  const lockedSeed = (id, extra = {}) => seedRequest(id, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 2, ...extra })
  const submitterUpdate = (id, data) => updateDoc(doc(dbAs(PLANNER_SD1), 'requests', id), data)

  it('客戶端不能自己把鎖解除：附件寫回+歸零、只歸零、改成別的數字、加上取消標記，全部被擋', async () => {
    await lockedSeed('lock-a')
    await assertFails(submitterUpdate('lock-a', { attachments: [att('lock-a', 1), att('lock-a', 2)], pendingAttachments: 0 }))
    await assertFails(submitterUpdate('lock-a', { attachments: [att('lock-a', 1)], pendingAttachments: 0 }))
    await assertFails(submitterUpdate('lock-a', { pendingAttachments: 0 }))
    await assertFails(submitterUpdate('lock-a', { pendingAttachments: 5 }))
    await assertFails(submitterUpdate('lock-a', { cancelRequestedAt: serverTimestamp() }))
    await assertFails(submitterUpdate('lock-a', { attachmentsCompletedAt: serverTimestamp() }))
  })

  it('已解鎖(0)的需求也不能被客戶端重新加鎖或改旗標', async () => {
    await lockedSeed('lock-zero', { pendingAttachments: 0 })
    await assertFails(submitterUpdate('lock-zero', { pendingAttachments: 3 }))
    await assertFails(submitterUpdate('lock-zero', { pendingAttachments: 0, attachments: [att('lock-zero', 1)], cancelRequestedAt: serverTimestamp() }))
  })

  it('鎖住(上傳中、取消中、異常旗標)時提交人整份都不能改：附件、其他欄位都擋', async () => {
    for (const [id, extra] of [['lock-up', {}], ['lock-cancel', { cancelRequestedAt: Timestamp.now() }], ['lock-null', { pendingAttachments: null }], ['lock-str', { pendingAttachments: '0' }], ['lock-neg', { pendingAttachments: -1 }]]) {
      await lockedSeed(id, extra)
      await assertFails(submitterUpdate(id, { attachments: [att(id, 1)] }))
      await assertFails(submitterUpdate(id, { projectName: '改名' }))
    }
  })

  it('提交人不能自己刪除鎖住的需求(取消只能走後端)，已解鎖且沒有附件的才能刪；主管仍可刪', async () => {
    for (const [id, extra] of [['del-up', {}], ['del-cancel', { cancelRequestedAt: Timestamp.now() }], ['del-null', { pendingAttachments: null }], ['del-str', { pendingAttachments: '0' }]]) {
      await lockedSeed(id, extra)
      await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', id)))
    }
    await lockedSeed('del-zero', { pendingAttachments: 0 })
    await assertSucceeds(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'del-zero')))
    await seedRequest('del-legacy', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
    await assertSucceeds(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'del-legacy')))
    await lockedSeed('del-mgr')
    await assertSucceeds(deleteDoc(doc(dbAs(MANAGER), 'requests', 'del-mgr')))
  })

  it('後端完成後(解鎖，等同 callable 寫入的結果)：提交人可以照常編輯，10 筆附件的編輯仍在運算式上限內', async () => {
    await lockedSeed('after-complete', { pendingAttachments: 0, attachments: Array.from({ length: 10 }, (_, i) => att('after-complete', i)) })
    await assertSucceeds(submitterUpdate('after-complete', { projectName: '改過', attachments: Array.from({ length: 10 }, (_, i) => att('after-complete', i)) }))
  })

  it('編輯舊需求(沒有 pendingAttachments 欄位)換附件仍然成功；別人不能動它', async () => {
    await seedRequest('settle-legacy', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'settle-legacy'), { attachments: [att('settle-legacy', 1)] }))
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD2), 'requests', 'settle-legacy'), { pendingAttachments: 0 }))
  })

  it('代理人(有效期間內)也不能直接核准——核准只能走 callable', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'settings', 'reviewDelegation'), {
        loginEmail: DESIGNER_A, personName: 'A', startsAt: Timestamp.fromMillis(Date.now() - 3600000), expiresAt: Timestamp.fromMillis(Date.now() + 3600000),
        grantedBy: MANAGER, grantedAt: Timestamp.now(),
      })
    })
    await seedRequest('delegate-direct-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', pendingAttachments: 0 })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegate-direct-approve'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegate-direct-approve'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })
})

describe('requests 狀態機 — designer 只能單步推進', () => {
  beforeEach(async () => {
    await seedRequest('req-assigned', {
      submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned',
      assignedDesigners: [DESIGNER_A], projectName: 'x', dueDate: '2026-08-01',
    })
  })

  it('assigned → in_progress（合法單步）成功', async () => {
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'req-assigned'), {
      status: 'in_progress', startedAt: serverTimestamp(),
    }))
  })

  it('assigned → completed（跳階）被擋', async () => {
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'req-assigned'), {
      status: 'completed', completedAt: serverTimestamp(),
    }))
  })

  it('assigned → 任意亂填字串被擋', async () => {
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'req-assigned'), { status: 'archived' }))
  })

  it('未被指派的設計師（DESIGNER_B）不能改狀態', async () => {
    await assertFails(updateDoc(doc(dbAs(DESIGNER_B), 'requests', 'req-assigned'), {
      status: 'in_progress', startedAt: serverTimestamp(),
    }))
  })

  it('推進時寫入不相符的時間欄位（只允許 startedAt，卻寫 completedAt）被擋', async () => {
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'req-assigned'), {
      status: 'in_progress', completedAt: serverTimestamp(),
    }))
  })

  it('倒退（reviewing → in_progress）被擋', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'requests', 'req-assigned'), { status: 'reviewing', reviewingAt: Timestamp.now() })
    })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'req-assigned'), {
      status: 'in_progress', startedAt: serverTimestamp(),
    }))
  })
})

const rejectBody = (by) => ({ status: 'rejected', reviewedBy: by, reviewedAt: serverTimestamp(), rejectReason: '測試' })

describe('requests — 附件完整流程(新建 → 回填 → 編輯)與 10 筆上限', () => {
  const fields = { urgent: false, region: 'SD1', projectName: '測試專案', docTypes: ['Banner'], dueDate: '2026-08-01', description: '' }
  const att = (id, n, extra = {}) => ({ name: `a${n}.pdf`, url: 'https://example.com/a.pdf', size: 100, storagePath: `attachments/${id}/a${n}.pdf`, ...extra })
  const mine = () => dbAs(PLANNER_SD1)

  // 新流程：客戶端建立(pendingAttachments = 要上傳的數量)，上傳後由可信後端驗證並寫入附件、歸零(這裡用關閉規則的寫入模擬後端的結果，
  // 後端本身的驗證見 functions/test/requestUploads.test.js)，之後提交人照常可以編輯。
  async function createCompleteEdit(n) {
    const ref = await addDoc(collection(mine(), 'requests'), {
      ...fields, attachments: [], pendingAttachments: n, submittedBy: PLANNER_SD1, submittedByName: 'Planner SD1', status: 'pending', createdAt: serverTimestamp(),
    })
    const atts = Array.from({ length: n }, (_, i) => att(ref.id, i))
    // 客戶端不能自己完成
    if (n > 0) await assertFails(updateDoc(ref, { attachments: atts, pendingAttachments: 0 }))
    await testEnv.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'requests', ref.id), { attachments: atts, pendingAttachments: 0 }, { merge: true }) })
    // 完成之後：提交人可以編輯(含全部 n 筆附件)，主管可以駁回
    await updateDoc(ref, { ...fields, projectName: '改過', attachments: atts })
    await updateDoc(doc(dbAs(MANAGER), 'requests', ref.id), { status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '測試' })
  }

  for (const n of [0, 1, 3, 6, 7, 10]) {
    it(`新建需求(宣告 ${n} 個附件)→ 後端完成 → 編輯、審核：成功；客戶端自己完成被擋`, async () => {
      await assertSucceeds(createCompleteEdit(n))
    })
  }

  it('11 個附件：建立時就被擋(pendingAttachments 最多 10)，直接把 11 筆寫進已解鎖的需求也被擋', async () => {
    await assertFails(addDoc(collection(mine(), 'requests'), {
      ...fields, attachments: [], pendingAttachments: 11, submittedBy: PLANNER_SD1, submittedByName: 'Planner SD1', status: 'pending', createdAt: serverTimestamp(),
    }))
    await seedRequest('over-ten', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 0 })
    await assertFails(updateDoc(doc(mine(), 'requests', 'over-ten'), { attachments: Array.from({ length: 11 }, (_, i) => att('over-ten', i)) }))
  })

  // 既有 7~10 個附件的待審核需求(舊流程建立的，沒有 pendingAttachments 欄位；或新流程已歸零)，提交人仍可編輯/移除/替換
  for (const n of [7, 8, 9, 10]) {
    for (const legacy of [true, false]) {
      it(`既有 ${n} 個附件(${legacy ? '舊資料，沒有 pendingAttachments' : 'pendingAttachments 已歸零'})：改欄位、移除、替換${n < 10 ? '、再新增' : ''}都成功`, async () => {
        const id = `edit-${n}-${legacy}`
        const existing = Array.from({ length: n }, (_, i) => att(id, i))
        const seed = { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', ...fields, attachments: existing }
        if (!legacy) seed.pendingAttachments = 0
        await seedRequest(id, seed)
        const upd = (attachments) => updateDoc(doc(mine(), 'requests', id), { ...fields, projectName: '改過', attachments })
        await assertSucceeds(upd(existing)) // 只改欄位，附件原樣送回(UI 編輯時就是這樣送)
        await assertSucceeds(upd(existing.slice(1))) // 移除一個
        await assertSucceeds(upd([...existing.slice(1), att(id, 99)])) // 替換一個
        if (n < 10) await assertSucceeds(upd([...existing, att(id, 99)])) // 再新增一個
      })
    }
  }

  // 附件結構、requestId、擁有者、狀態驗證沒有因為降低運算式成本而放寬
  describe('結構驗證', () => {
    const ID = 'att-struct'
    beforeEach(async () => {
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
    })
    const put = (a, as = PLANNER_SD1, id = ID) => updateDoc(doc(dbAs(as), 'requests', id), { attachments: [a] })
    const good = () => att(ID, 1)

    it('合法的邊界值：名稱 300 字(含中文與換行)、url 2000 字、size 剛好 10MB、沒有 storagePath、夾帶額外欄位', async () => {
      await assertSucceeds(put({ ...good(), name: '附'.repeat(300) }))
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertSucceeds(put({ ...good(), name: 'a\nb.pdf' }))
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertSucceeds(put({ ...good(), url: 'https://example.com/' + 'x'.repeat(2000 - 20) }))
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertSucceeds(put({ ...good(), size: 10485760 }))
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertSucceeds(put({ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 1 })) // storagePath 選填
      await seedRequest(ID, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertSucceeds(put({ ...good(), evil: 'x' }))
    })

    const bad = {
      'name 空字串': { name: '' },
      'name 超過 300 字': { name: 'a'.repeat(301) },
      'name 不是字串': { name: 5 },
      'url 空字串': { url: '' },
      'url 超過 2000 字': { url: 'https://example.com/' + 'x'.repeat(2000 - 19) },
      'url 不是字串': { url: 5 },
      'size 為 0': { size: 0 },
      'size 為負數': { size: -1 },
      'size 超過 10MB': { size: 10485761 },
      'size 是字串': { size: '100' },
      'size 是布林': { size: true },
      'storagePath 指向別的 requestId': { storagePath: 'attachments/other-request/a.pdf' },
      'storagePath 不在 attachments/ 底下': { storagePath: `branding/${ID}/a.pdf` },
      'storagePath 多一層子目錄': { storagePath: `attachments/${ID}/sub/a.pdf` },
      'storagePath 檔名為空': { storagePath: `attachments/${ID}/` },
      'storagePath 不是字串': { storagePath: 12345 },
      'storagePath 是 null': { storagePath: null },
      'storagePath 前綴相同但 id 只有一部分相符': { storagePath: `attachments/${ID}x/a.pdf` },
    }
    for (const [label, patch] of Object.entries(bad)) {
      it(`${label} → 擋`, async () => {
        await assertFails(put({ ...good(), ...patch }))
      })
    }
    for (const field of ['name', 'url', 'size']) {
      it(`缺少 ${field} → 擋`, async () => {
        const a = good()
        delete a[field]
        await assertFails(put(a))
      })
    }
    it('附件元素不是物件 → 擋', async () => {
      await assertFails(put('a.pdf'))
    })

    it('擁有者與狀態：別的 planner 不能寫、需求已審核(非 pending)提交人也不能再改附件', async () => {
      await assertFails(put(good(), PLANNER_SD2))
      await seedRequest('att-assigned', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertFails(updateDoc(doc(mine(), 'requests', 'att-assigned'), { attachments: [att('att-assigned', 1)] }))
    })

    it('需求 id 含 [A-Za-z0-9_-] 以外的字元(正常流程用 Firestore 自動 id，不會出現)：不能寫附件，避免 storagePath 比對的正規式被 id 內容干擾', async () => {
      await seedRequest('a.b', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', ...fields, attachments: [], pendingAttachments: 0 })
      await assertFails(put({ ...att('a.b', 1) }, PLANNER_SD1, 'a.b'))
      await assertFails(put({ ...att('axb', 1), storagePath: 'attachments/axb/a1.pdf' }, PLANNER_SD1, 'a.b'))
    })
  })
})

describe('requests 狀態機 — planner 只能把「非 pending/rejected」的負責區域需求結案', () => {
  it('pending 直接被 planner 結案 → 擋（不能跳過審核）', async () => {
    await seedRequest('req-pending', { submittedBy: DESIGNER_A, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-pending'), {
      status: 'completed', completedAt: serverTimestamp(),
    }))
  })

  it('rejected 被 planner 結案 → 擋', async () => {
    await seedRequest('req-rejected', { submittedBy: DESIGNER_A, region: 'SD1', status: 'rejected', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-rejected'), {
      status: 'completed', completedAt: serverTimestamp(),
    }))
  })

  it('reviewing 被負責區域的 planner 結案 → 成功', async () => {
    await seedRequest('req-reviewing', { submittedBy: DESIGNER_A, region: 'SD1', status: 'reviewing', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'req-reviewing'), {
      status: 'completed', completedAt: serverTimestamp(),
    }))
  })

  it('非負責區域（SD2 的 planner 對 SD1 需求）結案 → 擋', async () => {
    await seedRequest('req-sd1', { submittedBy: DESIGNER_A, region: 'SD1', status: 'reviewing', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD2), 'requests', 'req-sd1'), {
      status: 'completed', completedAt: serverTimestamp(),
    }))
  })
})

describe('requests — 提交人只能在 pending 時編輯自己的需求', () => {
  it('提交人編輯自己的 pending 需求成功', async () => {
    await seedRequest('own-pending', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending'), { projectName: 'y' }))
  })

  it('已審核（assigned）後提交人不能再編輯', async () => {
    await seedRequest('own-assigned', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-assigned'), { projectName: 'y' }))
  })

  it('不能編輯別人的 pending 需求', async () => {
    await seedRequest('other-pending', { submittedBy: PLANNER_SD2, region: 'SD2', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'other-pending'), { projectName: 'y' }))
  })

  it('提交人不能藉編輯偷改 status', async () => {
    await seedRequest('own-pending2', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending2'), { status: 'assigned' }))
  })

  // 舊資料相容性：docTypes 是後來才加的欄位，既有需求可能完全沒有這個欄位。
  // request.resource.data.docTypes 直接存取在這種情況下會讓整條規則求值出錯，
  // 必須用 .get('docTypes', []) 給預設值(見 firestore.rules 的說明)。
  it('舊文件沒有 docTypes 欄位，提交人只修改允許欄位時仍成功', async () => {
    await seedRequest('own-pending-no-doctypes', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending-no-doctypes'), { projectName: 'y' }))
  })

  it('docTypes 是合法 list 時編輯成功', async () => {
    await seedRequest('own-pending-doctypes-list', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', docTypes: ['Banner'] })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending-doctypes-list'), { docTypes: ['Banner', 'DM'] }))
  })

  it('docTypes 改成字串（不是 list）會被擋', async () => {
    await seedRequest('own-pending-doctypes-string', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', docTypes: ['Banner'] })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending-doctypes-string'), { docTypes: 'Banner' }))
  })

  it('docTypes 改成 map（不是 list）會被擋', async () => {
    await seedRequest('own-pending-doctypes-map', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', docTypes: ['Banner'] })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-pending-doctypes-map'), { docTypes: { a: 1 } }))
  })
})

describe('requests 狀態機 — 核准、事後編輯只能走 callable(reviewRequest)，客戶端直寫被擋；駁回仍在規則', () => {
  // 核准與事後編輯要驗證每位設計師、交期、附件與並行修改，規則做不到，改由 Cloud Function(Admin SDK) 寫入。
  // 規則不再允許客戶端直接寫這些欄位，才不會讓舊畫面或自行呼叫 SDK 繞過伺服器端驗證。
  it('manager 直接核准（pending → assigned）被擋，即使欄位都正確', async () => {
    await seedRequest('to-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('manager 直接核准並帶 ccPlanners 也被擋', async () => {
    await seedRequest('to-approve-cc', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve-cc'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
      ccPlanners: [PLANNER_SD1, PLANNER_SD2],
    }))
  })

  it('直接核准且指派的人不是設計師/不存在(偽造)也被擋(沒有任何客戶端路徑能寫入指派名單來核准)', async () => {
    await seedRequest('to-approve-fake', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve-fake'), {
      status: 'assigned', assignedDesigners: ['nobody@evil.example'], assignedDesignersNames: ['x'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('駁回（pending → rejected）帶原因成功', async () => {
    await seedRequest('to-reject', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-reject'), {
      status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('附件還沒存完(pendingAttachments > 0)，manager 不能駁回；存完歸零後才可以', async () => {
    await seedRequest('reject-pending-att', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 2 })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'reject-pending-att'), {
      status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
    await seedRequest('reject-settled-att', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 0 })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'reject-settled-att'), {
      status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('異常旗標與取消中的需求：manager 與代理人都不能駁回(與核准一致，只有確實沒有該欄位的舊資料才相容)', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'settings', 'reviewDelegation'), {
        loginEmail: DESIGNER_A, personName: 'A', startsAt: Timestamp.fromMillis(Date.now() - 3600000), expiresAt: Timestamp.fromMillis(Date.now() + 3600000),
        grantedBy: MANAGER, grantedAt: Timestamp.now(),
      })
    })
    const cases = [['odd-null', { pendingAttachments: null }], ['odd-str0', { pendingAttachments: '0' }], ['odd-neg', { pendingAttachments: -1 }], ['odd-frac', { pendingAttachments: 0.5 }],
      ['odd-bool', { pendingAttachments: false }], ['odd-big', { pendingAttachments: 11 }], ['cancelling', { pendingAttachments: 2, cancelRequestedAt: Timestamp.now() }]]
    for (const [id, extra] of cases) {
      await seedRequest(id, { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], ...extra })
      await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', id), rejectBody(MANAGER)))
      await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', id), rejectBody(DESIGNER_A)))
    }
    await seedRequest('settled-zero', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 0 })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'settled-zero'), rejectBody(DESIGNER_A)))
  })

  it('沒有 pendingAttachments 欄位的舊需求視為附件已存好，可以駁回(相容既有資料)', async () => {
    await seedRequest('reject-legacy', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'reject-legacy'), {
      status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('manager 把 status 改成不存在的 enum 值 → 擋', async () => {
    await seedRequest('to-hack', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-hack'), { status: 'archived' }))
  })

  it('manager 直接事後編輯已發稿需求的指派/交期被擋(改走 callable reviewRequest)', async () => {
    await seedRequest('to-edit', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit'), {
      assignedDesigners: [DESIGNER_A, DESIGNER_B], assignedDesignersNames: ['A', 'B'], dueDate: '2026-09-01', comment: 'hi', reviewNote: '',
    }))
  })

  it('manager 直接事後編輯 ccPlanners、或把設計師名單清空也被擋', async () => {
    await seedRequest('to-edit-cc', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit-cc'), { ccPlanners: [PLANNER_SD2] }))
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit-cc'), { assignedDesigners: [], assignedDesignersNames: [] }))
  })

  it('manager 可以把任何狀態的需求標記為重要（不限 assigned/in_progress/reviewing/completed）', async () => {
    await seedRequest('to-mark-important-pending', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-mark-important-pending'), { important: true }))
  })

  it('manager 可以取消標記重要', async () => {
    await seedRequest('to-unmark-important', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', important: true })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-unmark-important'), { important: false }))
  })

  it('標記重要時 important 型別錯誤（不是布林）→ 擋', async () => {
    await seedRequest('to-mark-important-bad-type', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-mark-important-bad-type'), { important: 'yes' }))
  })

  it('標記重要時夾帶其他欄位一起改 → 擋（只能單獨改 important）', async () => {
    await seedRequest('to-mark-important-with-extra', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-mark-important-with-extra'), { important: true, projectName: 'hacked' }))
  })

  it('非 manager 不能標記需求為重要', async () => {
    await seedRequest('to-mark-important-non-manager', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'to-mark-important-non-manager'), { important: true }))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'to-mark-important-non-manager'), { important: true }))
  })

  it('manager 可刪除需求；跟這筆需求無關的角色不行', async () => {
    await seedRequest('to-delete', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
    await assertFails(deleteDoc(doc(dbAs(DESIGNER_A), 'requests', 'to-delete'))) // 不是提交人、也不是 manager
    await assertSucceeds(deleteDoc(doc(dbAs(MANAGER), 'requests', 'to-delete')))
  })

  // 提交人自刪權限只給 RequestNewPage「建立需求失敗後回滾半成品文件」這個場景用，
  // 範圍刻意收得很窄:只有自己、pending、且完全沒有附件的需求才能自己刪
  describe('提交人自刪半成品需求(僅供建立失敗回滾，範圍極窄)', () => {
    it('提交人可以刪除自己「pending 且沒有附件」的需求(回滾場景)', async () => {
      await seedRequest('own-empty-pending', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
      await assertSucceeds(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-empty-pending')))
    })

    it('提交人不能刪除自己「已經有附件」的需求', async () => {
      await seedRequest('own-with-attachment', {
        submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x',
        attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 100 }],
      })
      await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-with-attachment')))
    })

    it('提交人不能刪除自己「已審核(非 pending)」的需求，即使沒有附件', async () => {
      await seedRequest('own-assigned-empty', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', attachments: [] })
      await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'own-assigned-empty')))
    })

    it('提交人不能刪除「別人的」pending、沒有附件的需求', async () => {
      await seedRequest('other-empty-pending', { submittedBy: PLANNER_SD2, region: 'SD2', status: 'pending', projectName: 'x', attachments: [] })
      await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'other-empty-pending')))
    })
  })
})

describe('臨時審核代理人（settings/reviewDelegation）', () => {
  const FUTURE = Timestamp.fromDate(new Date(Date.now() + 24 * 3600 * 1000))
  const PAST = Timestamp.fromDate(new Date(Date.now() - 24 * 3600 * 1000))

  // startsAt 預設是「已經開始」(PAST)，維持既有測試案例(只在意到期時間)不用逐一改寫；
  // 需要測「還沒開始」的案例再明確傳未來的 startsAt
  async function seedDelegation(loginEmail, expiresAt, startsAt = PAST) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'settings', 'reviewDelegation'), {
        loginEmail, personName: loginEmail, startsAt, expiresAt, grantedBy: MANAGER, grantedAt: Timestamp.now(),
      })
    })
  }

  it('只有 manager 能寫 settings/reviewDelegation；designer 不能自己指派自己', async () => {
    await assertFails(setDoc(doc(dbAs(DESIGNER_A), 'settings', 'reviewDelegation'), {
      loginEmail: DESIGNER_A, personName: 'A', expiresAt: FUTURE, grantedBy: DESIGNER_A, grantedAt: Timestamp.now(),
    }))
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'settings', 'reviewDelegation'), {
      loginEmail: DESIGNER_A, personName: 'A', expiresAt: FUTURE, grantedBy: MANAGER, grantedAt: Timestamp.now(),
    }))
  })

  it('沒有代理指派時，designer 不能駁回/駁回', async () => {
    await seedRequest('no-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'no-delegation'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('未過期的代理人可以駁回（reviewedBy 記錄的是代理人自己的 email，留下審核紀錄）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegated-approve'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('未過期的代理人可以駁回', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-reject', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegated-reject'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('已過期的代理指派不能再核准（到期自動失效，不用手動收回）', async () => {
    await seedDelegation(DESIGNER_A, PAST)
    await seedRequest('expired-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'expired-delegation'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('起始日排在未來（尚未開始）的代理指派還不能駁回', async () => {
    await seedDelegation(DESIGNER_A, FUTURE, FUTURE)
    await seedRequest('not-started-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'not-started-delegation'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('起始日已過（區間內）的代理指派可以駁回', async () => {
    await seedDelegation(DESIGNER_A, FUTURE, PAST)
    await seedRequest('started-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'started-delegation'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('沒有 startsAt 欄位的舊資料（這個欄位加入之前建立的）視為沒有起始限制，仍可核准', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'settings', 'reviewDelegation'), {
        loginEmail: DESIGNER_A, personName: DESIGNER_A, expiresAt: FUTURE, grantedBy: MANAGER, grantedAt: Timestamp.now(),
      })
    })
    await seedRequest('legacy-no-startsat', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'legacy-no-startsat'), {
      status: 'rejected', reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('代理指派給別人時，不會連帶開放給其他 designer', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-to-a-only', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_B), 'requests', 'delegated-to-a-only'), {
      status: 'rejected', reviewedBy: DESIGNER_B, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('代理人不能事後編輯已審核需求（範圍只到核准/駁回，不含 manager 的事後編輯）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-cannot-meta-edit', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_B] })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegated-cannot-meta-edit'), {
      assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'], dueDate: '2026-09-01', comment: '', reviewNote: '',
    }))
  })

  it('代理人不能標記需求為重要（manager 專屬）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-cannot-important', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegated-cannot-important'), { important: true }))
  })

  it('代理人可以讀取跟自己完全無關的需求（審核期間要看得到全表）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('unrelated-to-delegate', { submittedBy: PLANNER_SD2, region: 'SD2', status: 'pending', projectName: 'x' })
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'requests', 'unrelated-to-delegate')))
  })

  it('代理人可以讀取 users 全表（指派設計師/CC planner 的下拉選單需要）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'users', PLANNER_SD1)))
  })

  it('沒有代理指派時，designer 不能讀取跟自己無關的需求（維持原本權限邊界）', async () => {
    await seedRequest('unrelated-no-delegation', { submittedBy: PLANNER_SD2, region: 'SD2', status: 'pending', projectName: 'x' })
    await assertFails(getDoc(doc(dbAs(DESIGNER_A), 'requests', 'unrelated-no-delegation')))
  })
})

describe('requests — 設計師自行新增工作(selfCreated，繞過審核指派)', () => {
  const selfDoc = (email, over = {}) => ({
    projectName: 'LA_Test_Banner', region: 'HQ', docTypes: ['Banner'], dueDate: '2026-12-01',
    description: '', urgent: false, attachments: [],
    submittedBy: email, submittedByName: 'Designer', status: 'in_progress',
    createdAt: serverTimestamp(), startedAt: serverTimestamp(),
    assignedDesigners: [email], assignedDesignersNames: ['Designer'], selfCreated: true,
    ...over,
  })

  it('設計師可以建立「指派給自己」的進行中工作', async () => {
    await assertSucceeds(addDoc(collection(dbAs(DESIGNER_A), 'requests'), selfDoc(DESIGNER_A)))
  })

  it('不能把自建工作指派給別人', async () => {
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'),
      selfDoc(DESIGNER_A, { assignedDesigners: [DESIGNER_B] })))
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'),
      selfDoc(DESIGNER_A, { assignedDesigners: [DESIGNER_A, DESIGNER_B], assignedDesignersNames: ['A', 'B'] })))
  })

  it('不能冒用別人當提交人，也不能直接建成已結案或夾帶多餘欄位/附件', async () => {
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'), selfDoc(DESIGNER_A, { submittedBy: DESIGNER_B })))
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'), selfDoc(DESIGNER_A, { status: 'completed' })))
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'), selfDoc(DESIGNER_A, { extra: 1 })))
    await assertFails(addDoc(collection(dbAs(DESIGNER_A), 'requests'),
      selfDoc(DESIGNER_A, { attachments: [{ name: 'a', url: 'https://x', size: 1 }] })))
  })

  it('planner 不能用自建路徑繞過審核(只有 designer 可以)', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), selfDoc(PLANNER_SD1)))
  })

  it('建立者本人可以改內容，但不能改指派/狀態以外的欄位', async () => {
    await seedRequest('s1', { ...selfDoc(DESIGNER_A, { createdAt: new Date(), startedAt: new Date() }) })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 's1'), { projectName: 'LA_Renamed', dueDate: '2026-12-15' }))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 's1'), { assignedDesigners: [DESIGNER_B] }))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 's1'), { selfCreated: false }))
  })

  it('別的設計師不能改或刪別人的自建工作，建立者本人可以刪', async () => {
    await seedRequest('s2', { ...selfDoc(DESIGNER_A, { createdAt: new Date(), startedAt: new Date() }) })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_B), 'requests', 's2'), { projectName: 'hack' }))
    await assertFails(deleteDoc(doc(dbAs(DESIGNER_B), 'requests', 's2')))
    await assertSucceeds(deleteDoc(doc(dbAs(DESIGNER_A), 'requests', 's2')))
  })

  it('一般(非自建)被指派的需求，設計師仍然不能刪也不能改內容', async () => {
    await seedRequest('n1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertFails(deleteDoc(doc(dbAs(DESIGNER_A), 'requests', 'n1')))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'n1'), { projectName: 'y' }))
  })

  it('自建工作仍可走設計師狀態機單步推進(設計中→確認中)', async () => {
    await seedRequest('s3', { ...selfDoc(DESIGNER_A, { createdAt: new Date(), startedAt: new Date() }) })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 's3'), { status: 'reviewing', reviewingAt: serverTimestamp() }))
  })
})

describe('newProducts — 白名單可讀、manager/planner 可新增修改、僅 manager 可刪', () => {
  const seed = async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'newProducts', 'seed'), { model: 'MTE775A', stage: 'rd' })
    })
  }

  it('白名單使用者(designer)可讀', async () => {
    await seed()
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'newProducts', 'seed')))
  })

  it('不在白名單的人不能讀', async () => {
    await seed()
    await assertFails(getDoc(doc(dbAs(STRANGER), 'newProducts', 'seed')))
  })

  it('designer 不能新增也不能修改', async () => {
    await seed()
    await assertFails(setDoc(doc(dbAs(DESIGNER_A), 'newProducts', 'x'), { model: 'x' }))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'newProducts', 'seed'), { stage: 'prep' }))
  })

  it('planner 可以新增與更新進度(負責更新進度的角色)', async () => {
    await seed()
    await assertSucceeds(setDoc(doc(dbAs(PLANNER_SD1), 'newProducts', 'x'), { model: 'x', stage: 'rd' }))
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'newProducts', 'seed'), { stage: 'prep' }))
  })

  it('planner 不能刪除，manager 可以', async () => {
    await seed()
    await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'newProducts', 'seed')))
    await assertSucceeds(deleteDoc(doc(dbAs(MANAGER), 'newProducts', 'seed')))
  })

  it('manager 可新增', async () => {
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'newProducts', 'x'), { model: 'x' }))
  })
})

describe('productLineOwners — 白名單可讀、僅 manager 可寫', () => {
  const seed = async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'productLineOwners', 'seed'), { line: 'consumer', category: 'usb', sub: '', owners: [] })
    })
  }

  it('白名單的 designer、planner 都可讀', async () => {
    await seed()
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'productLineOwners', 'seed')))
    await assertSucceeds(getDoc(doc(dbAs(PLANNER_SD1), 'productLineOwners', 'seed')))
  })

  it('不在白名單、已停用、未登入都不能讀', async () => {
    await seed()
    await assertFails(getDoc(doc(dbAs(STRANGER), 'productLineOwners', 'seed')))
    await assertFails(getDoc(doc(dbAs(DEACTIVATED), 'productLineOwners', 'seed')))
    await assertFails(getDoc(doc(dbAnon(), 'productLineOwners', 'seed')))
  })

  it('designer 與 planner 不能新增、修改、刪除', async () => {
    await seed()
    for (const who of [DESIGNER_A, PLANNER_SD1]) {
      await assertFails(setDoc(doc(dbAs(who), 'productLineOwners', 'x'), { owners: [] }))
      await assertFails(updateDoc(doc(dbAs(who), 'productLineOwners', 'seed'), { confirmed: true }))
      await assertFails(deleteDoc(doc(dbAs(who), 'productLineOwners', 'seed')))
    }
  })

  it('manager 可新增、修改、刪除', async () => {
    await seed()
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'productLineOwners', 'x'), { owners: [] }))
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'productLineOwners', 'seed'), { confirmed: true }))
    await assertSucceeds(deleteDoc(doc(dbAs(MANAGER), 'productLineOwners', 'seed')))
  })
})

describe('productLineOwnerHistory — 只增不改，且只能由 manager 以本人身分新增', () => {
  const seed = async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'productLineOwnerHistory', 'h1'), { rowId: 'r', kind: 'owners', by: MANAGER })
    })
  }

  it('白名單可讀；不在白名單不能讀', async () => {
    await seed()
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'productLineOwnerHistory', 'h1')))
    await assertFails(getDoc(doc(dbAs(STRANGER), 'productLineOwnerHistory', 'h1')))
  })

  it('manager 可新增，且 by 必須是自己', async () => {
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'productLineOwnerHistory', 'a'), { rowId: 'r', kind: 'owners', by: MANAGER }))
    await assertFails(setDoc(doc(dbAs(MANAGER), 'productLineOwnerHistory', 'b'), { rowId: 'r', kind: 'owners', by: DESIGNER_A }))
    await assertFails(setDoc(doc(dbAs(MANAGER), 'productLineOwnerHistory', 'c'), { rowId: 'r', kind: 'owners' })) // 沒有 by
  })

  it('designer 與 planner 不能新增', async () => {
    for (const who of [DESIGNER_A, PLANNER_SD1]) {
      await assertFails(setDoc(doc(dbAs(who), 'productLineOwnerHistory', 'x'), { rowId: 'r', kind: 'owners', by: who }))
    }
  })

  it('任何人(包含 manager)都不能修改或刪除歷史', async () => {
    await seed()
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'productLineOwnerHistory', 'h1'), { kind: 'x' }))
    await assertFails(deleteDoc(doc(dbAs(MANAGER), 'productLineOwnerHistory', 'h1')))
    await assertFails(deleteDoc(doc(dbAs(DESIGNER_A), 'productLineOwnerHistory', 'h1')))
  })
})

describe('designRotations — 白名單可讀、僅 manager 可寫', () => {
  const seed = async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'designRotations', '2026-11'), { month: '2026-11', ig: [] })
    })
  }

  it('白名單的 designer、planner 可讀；不在白名單、已停用、未登入不能讀', async () => {
    await seed()
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'designRotations', '2026-11')))
    await assertSucceeds(getDoc(doc(dbAs(PLANNER_SD1), 'designRotations', '2026-11')))
    await assertFails(getDoc(doc(dbAs(STRANGER), 'designRotations', '2026-11')))
    await assertFails(getDoc(doc(dbAs(DEACTIVATED), 'designRotations', '2026-11')))
    await assertFails(getDoc(doc(dbAnon(), 'designRotations', '2026-11')))
  })

  it('designer 與 planner 不能新增、修改、刪除', async () => {
    await seed()
    for (const who of [DESIGNER_A, PLANNER_SD1]) {
      await assertFails(setDoc(doc(dbAs(who), 'designRotations', '2026-12'), { month: '2026-12' }))
      await assertFails(updateDoc(doc(dbAs(who), 'designRotations', '2026-11'), { ig: [] }))
      await assertFails(deleteDoc(doc(dbAs(who), 'designRotations', '2026-11')))
    }
  })

  it('manager 可新增、修改、刪除', async () => {
    await seed()
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'designRotations', '2026-12'), { month: '2026-12' }))
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'designRotations', '2026-11'), { ig: [] }))
    await assertSucceeds(deleteDoc(doc(dbAs(MANAGER), 'designRotations', '2026-11')))
  })
})

describe('projects / people / leaves / settings — 讀白名單、寫僅 manager', () => {
  const collections = ['projects', 'people', 'leaves', 'outings']

  for (const col of collections) {
    it(`${col}: 白名單使用者可讀`, async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), col, 'seed'), { name: 'x' })
      })
      await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), col, 'seed')))
    })

    it(`${col}: designer 不能寫（不能把前端隱藏按鈕當唯一防線）`, async () => {
      await assertFails(setDoc(doc(dbAs(DESIGNER_A), col, 'x'), { name: 'x' }))
    })

    it(`${col}: manager 可寫`, async () => {
      await assertSucceeds(setDoc(doc(dbAs(MANAGER), col, 'x'), { name: 'x' }))
    })
  }

  it('settings/permissions 只有 manager 能寫', async () => {
    await assertFails(setDoc(doc(dbAs(DESIGNER_A), 'settings', 'permissions'), { pages: {} }))
    await assertSucceeds(setDoc(doc(dbAs(MANAGER), 'settings', 'permissions'), { pages: {} }))
  })
})

// ── 他部門申請人(role == 'requester')：只能發稿、看自己送的需求，團隊內部資料一律讀不到 ──
describe("role 'requester' — 他部門申請人", () => {
  const REQUESTER = 'requester@example.com'
  const REQUESTER_2 = 'requester2@example.com'
  const base = {
    urgent: false, region: 'SD1', projectName: '他部門專案', docTypes: ['Banner'],
    dueDate: '2026-08-01', description: '', attachments: [], pendingAttachments: 0,
    submittedByName: 'Evon', status: 'pending', createdAt: serverTimestamp(),
  }

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, 'users', REQUESTER), { email: REQUESTER, role: 'requester', active: true, regions: [] })
      await setDoc(doc(db, 'users', REQUESTER_2), { email: REQUESTER_2, role: 'requester', active: true, regions: [] })
      await setDoc(doc(db, 'settings', 'permissions'), { pages: {} })
      await setDoc(doc(db, 'settings', 'reviewDelegation'), { loginEmail: 'x@example.com' })
      await setDoc(doc(db, 'settings', 'tradeshowTargets'), { 2027: { US: 3 } })
      await setDoc(doc(db, 'settings', 'regionPlanners'), { 2027: {} })
    })
  })

  it('可以讀自己的 users 文件(登入判斷角色用)，不能讀別人的', async () => {
    await assertSucceeds(getDoc(doc(dbAs(REQUESTER), 'users', REQUESTER)))
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'users', DESIGNER_A)))
  })

  it('可以建立自己的需求並讀回；不能偽造別人的 submittedBy', async () => {
    const ref = await assertSucceeds(addDoc(collection(dbAs(REQUESTER), 'requests'), { ...base, submittedBy: REQUESTER }))
    await assertSucceeds(getDoc(doc(dbAs(REQUESTER), 'requests', ref.id)))
    await assertFails(addDoc(collection(dbAs(REQUESTER), 'requests'), { ...base, submittedBy: REQUESTER_2 }))
  })

  it('看不到別人送的需求，即使地區相同；planner 負責區域的需求也看不到', async () => {
    await seedRequest('r-planner', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await seedRequest('r-other', { submittedBy: REQUESTER_2, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'requests', 'r-planner')))
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'requests', 'r-other')))
  })

  it('不能把需求改成結案、不能動別人的需求(沒有 planner 的區域權限)', async () => {
    await seedRequest('r1', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'reviewing', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(REQUESTER), 'requests', 'r1'), { status: 'completed', completedAt: serverTimestamp() }))
  })

  const teamCollections = ['projects', 'people', 'leaves', 'outings', 'newProducts', 'productLineOwners', 'designRotations']
  for (const col of teamCollections) {
    it(`${col}: 申請人讀不到(秀展預算、人員、休假等團隊內部資料)；設計師和 planner 仍讀得到`, async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), col, 'seed'), { name: 'x' })
      })
      await assertFails(getDoc(doc(dbAs(REQUESTER), col, 'seed')))
      await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), col, 'seed')))
      await assertSucceeds(getDoc(doc(dbAs(PLANNER_SD1), col, 'seed')))
    })
  }

  it('整個 collection 的列表查詢(projects / people)也被擋', async () => {
    await assertFails(getDocs(collection(dbAs(REQUESTER), 'projects')))
    await assertFails(getDocs(collection(dbAs(REQUESTER), 'people')))
  })

  it('settings：只能讀 permissions 和 reviewDelegation，其他設定(秀展目標、地區 Planner)讀不到；其他角色照舊', async () => {
    await assertSucceeds(getDoc(doc(dbAs(REQUESTER), 'settings', 'permissions')))
    await assertSucceeds(getDoc(doc(dbAs(REQUESTER), 'settings', 'reviewDelegation')))
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'settings', 'tradeshowTargets')))
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'settings', 'regionPlanners')))
    await assertSucceeds(getDoc(doc(dbAs(DESIGNER_A), 'settings', 'tradeshowTargets')))
    await assertSucceeds(getDoc(doc(dbAs(PLANNER_SD1), 'settings', 'regionPlanners')))
  })

  it('不能寫任何團隊資料(newProducts、projects、settings、users)', async () => {
    await assertFails(setDoc(doc(dbAs(REQUESTER), 'newProducts', 'n1'), { name: 'x' }))
    await assertFails(setDoc(doc(dbAs(REQUESTER), 'projects', 'p1'), { name: 'x' }))
    await assertFails(setDoc(doc(dbAs(REQUESTER), 'settings', 'permissions'), { pages: {} }))
    await assertFails(setDoc(doc(dbAs(REQUESTER), 'users', 'evil@example.com'), { email: 'evil@example.com', role: 'manager', active: true }))
  })

  it('帳號停用後什麼都讀不到', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', REQUESTER), { email: REQUESTER, role: 'requester', active: false })
    })
    await assertFails(getDoc(doc(dbAs(REQUESTER), 'settings', 'permissions')))
  })
})

describe('isTeam() — 帳號文件缺少 role 欄位時不會誤擋', () => {
  it('既有帳號(沒有 role 欄位)照舊讀得到團隊資料，不會因為欄位不存在而被整條規則拒絕', async () => {
    const LEGACY = 'legacy@example.com'
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', LEGACY), { email: LEGACY, active: true })
      await setDoc(doc(ctx.firestore(), 'projects', 'seed'), { name: 'x' })
      await setDoc(doc(ctx.firestore(), 'settings', 'tradeshowTargets'), { 2027: {} })
    })
    await assertSucceeds(getDoc(doc(dbAs(LEGACY), 'projects', 'seed')))
    await assertSucceeds(getDoc(doc(dbAs(LEGACY), 'settings', 'tradeshowTargets')))
  })
})

// ── 舊版頁面(基準 215681d 的 RequestNewPage / ReviewPage)送出的寫入 payload：新規則上線後仍開著舊分頁的人會遇到的情況 ──────────
// payload 逐字取自 215681d 的原始碼。結論：新建與核准/事後編輯被擋(必須重新整理拿到新版)，其餘舊流程不受影響。
describe('舊版頁面(215681d)的寫入在新規則下的行為', () => {
  const oldCreate = () => ({
    urgent: false, region: 'SD1', projectName: '舊頁面', docTypes: ['Banner'], dueDate: '2026-12-31', description: '',
    attachments: [], submittedBy: PLANNER_SD1, submittedByName: 'Planner SD1', status: 'pending', createdAt: serverTimestamp(),
  })
  const oldApprove = (by) => ({
    status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'], ccPlanners: [],
    reviewedBy: by, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-12-31',
  })
  const oldMetaEdit = { assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'], ccPlanners: [], dueDate: '2026-12-31', comment: 'x', reviewNote: 'y' }

  it('舊頁面新建需求(沒有 pendingAttachments)：被擋，而且不會留下任何文件', async () => {
    await assertFails(addDoc(collection(dbAs(PLANNER_SD1), 'requests'), oldCreate()))
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      assert.equal((await getDocs(collection(ctx.firestore(), 'requests'))).size, 0)
    })
  })

  it('舊頁面核准：manager 與有效代理人都被擋，需求狀態不變', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'settings', 'reviewDelegation'), {
        loginEmail: DESIGNER_A, personName: 'A', startsAt: Timestamp.fromMillis(Date.now() - 3600000), expiresAt: Timestamp.fromMillis(Date.now() + 3600000),
        grantedBy: MANAGER, grantedAt: Timestamp.now(),
      })
    })
    await seedRequest('old-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', dueDate: '2026-12-31', attachments: [], pendingAttachments: 0 })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'old-approve'), oldApprove(MANAGER)))
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'old-approve'), oldApprove(DESIGNER_A)))
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      assert.equal((await getDoc(doc(ctx.firestore(), 'requests', 'old-approve'))).data().status, 'pending')
    })
  })

  it('舊頁面事後編輯(設計師/交期/注意事項)：被擋', async () => {
    await seedRequest('old-edit', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A], dueDate: '2026-12-01' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'old-edit'), oldMetaEdit))
  })

  it('舊頁面仍可用的操作：駁回(附件已存好或舊資料)、提交人編輯待審核需求(含換附件)、部署當下已建立的舊流程需求寫回附件', async () => {
    await seedRequest('old-reject', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'old-reject'), { status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '舊頁面駁回' }))
    // 舊頁面在部署前已 addDoc(attachments: [])，部署後才上傳完成、寫回 { attachments: uploaded }：沒有鎖，照常成功
    await seedRequest('old-inflight', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [] })
    await assertSucceeds(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'old-inflight'), {
      attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 100, storagePath: 'attachments/old-inflight/a-1.pdf' }],
    }))
  })

  it('舊頁面不認得鎖：新流程鎖住的需求，舊頁面的駁回、編輯、刪除都被擋(規則保護的是 pendingAttachments，與頁面版本無關)', async () => {
    await seedRequest('old-locked', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x', attachments: [], pendingAttachments: 2 })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'old-locked'), { status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '舊頁面駁回' }))
    await assertFails(updateDoc(doc(dbAs(PLANNER_SD1), 'requests', 'old-locked'), { attachments: [{ name: 'a.pdf', url: 'https://example.com/a.pdf', size: 100 }] }))
    await assertFails(deleteDoc(doc(dbAs(PLANNER_SD1), 'requests', 'old-locked')))
  })
})
