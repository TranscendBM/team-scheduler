// Firestore 安全規則測試 —— 一律連本機 Firebase Emulator，絕不連正式專案。
// initializeTestEnvironment 這個函式本身就是 emulator-only 設計（無法指向正式 Firebase），
// 加上 `npm run test:rules` 是透過 `firebase emulators:exec` 啟動本機模擬器後才執行本檔，
// 從機制上就避免誤連/誤寫正式資料庫。
//
// 執行方式：npm run test:rules（需要本機已安裝 Java，供 Firestore Emulator 使用）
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

describe('業務聯絡簿', () => {
  const overseas = { office: 'LA', kind: 'general-manager', name: 'LA 總經理', email: 'manager-la@example.com', departments: [] }
  const taiwan = { office: 'TW', kind: 'marketing-group', name: '台灣行銷', email: 'marketing@example.com', departments: ['SD1', 'SD3'] }
  const overseasId = 'LA-general-manager-1'
  const taiwanId = 'TW-Abcdefghijklmnopqrst'
  const contact = (db, id = overseasId) => doc(db, 'businessContacts', id)

  it('主管可新增、編輯及移除海外與台灣聯絡資料', async () => {
    const db = dbAs(MANAGER)
    await assertSucceeds(setDoc(contact(db), overseas))
    await assertSucceeds(setDoc(contact(db, taiwanId), taiwan))
    await assertSucceeds(updateDoc(contact(db), { email: 'new-la@example.com' }))
    await assertFails(updateDoc(contact(db, taiwanId), { extra: [] }))
    await assertSucceeds(updateDoc(contact(db, taiwanId), { departments: [] }))
    await assertSucceeds(deleteDoc(contact(db)))
  })

  it('台灣五位處長與兩位總經理各只允許既定 ID，既有群組仍可讀寫', async () => {
    const db = dbAs(MANAGER)
    await assertSucceeds(setDoc(contact(db, taiwanId), taiwan))
    for (const department of ['SD1', 'SD2', 'SD3', 'SD4', 'SD5']) {
      const director = { ...taiwan, kind: 'department-director', departments: [department] }
      await assertSucceeds(setDoc(contact(db, `TW-${department}-director`), director))
    }
    for (const kind of ['general-manager', 'deputy-general-manager']) {
      const executive = { ...taiwan, kind, departments: [] }
      await assertSucceeds(setDoc(contact(db, `TW-${kind}-1`), executive))
      await assertFails(setDoc(contact(db, `TW-${kind}-2`), executive))
    }
    await assertFails(updateDoc(contact(db, 'TW-SD1-director'), { departments: ['SD2'] }))
    await assertFails(updateDoc(contact(db, 'TW-SD1-director'), { departments: [] }))
    await assertFails(updateDoc(contact(db, 'TW-SD1-director'), { departments: ['SD1', 'SD2'] }))
    await assertSucceeds(updateDoc(contact(db, 'TW-SD1-director'), { email: 'sd1@example.com' }))
    await assertSucceeds(getDoc(contact(dbAs(DESIGNER_A), 'TW-SD1-director')))
    await assertFails(updateDoc(contact(dbAs(DESIGNER_A), 'TW-SD1-director'), { email: 'unallowed@example.com' }))
    await assertSucceeds(updateDoc(contact(db, taiwanId), { email: 'marketing-group@example.com' }))
    await assertSucceeds(getDoc(contact(dbAs(PLANNER_SD1), taiwanId)))
  })

  it('白名單的設計師、Planner 和他部門申請人可瀏覽，但不可維護', async () => {
    const requester = 'contacts-requester@example.com'
    await testEnv.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'users', requester), { role: 'requester', active: true })
    })
    await assertSucceeds(setDoc(contact(dbAs(MANAGER)), overseas))
    for (const email of [DESIGNER_A, PLANNER_SD1, requester]) {
      const db = dbAs(email)
      await assertSucceeds(getDocs(collection(db, 'businessContacts')))
      await assertFails(setDoc(contact(db, taiwanId), taiwan))
      await assertFails(updateDoc(contact(db), { email: 'other@example.com' }))
      await assertFails(deleteDoc(contact(db)))
    }
  })

  it('未登入、非白名單與停用帳號一律不能讀寫', async () => {
    for (const db of [dbAnon(), dbAs(STRANGER), dbAs(DEACTIVATED)]) {
      await assertFails(getDocs(collection(db, 'businessContacts')))
      await assertFails(setDoc(contact(db), overseas))
    }
  })

  it('規則拒絕超出名額、不合法類別、額外欄位、不合法信箱與部門', async () => {
    const db = dbAs(MANAGER)
    await assertFails(setDoc(contact(db, 'LA-general-manager-2'), overseas))
    await assertFails(setDoc(contact(db, 'LA-marketing-contact-4'), { ...overseas, kind: 'marketing-contact' }))
    await assertFails(setDoc(contact(db, 'LA-sales-group-3'), { ...overseas, kind: 'sales-group' }))
    await assertFails(setDoc(contact(db, taiwanId), { ...taiwan, kind: 'general-manager' }))
    await assertFails(setDoc(contact(db, taiwanId), { ...taiwan, departments: ['SD6'] }))
    await assertFails(setDoc(contact(db, taiwanId), { ...taiwan, departments: ['SD1', 'SD1'] }))
    await assertFails(setDoc(contact(db, taiwanId), { ...taiwan, extra: 'x' }))
    await assertFails(setDoc(contact(db), { ...overseas, email: 'a@example.com,b@example.com' }))
  })
})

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
    dueDate: '2026-08-01', description: '', attachments: [],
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

describe('requests 狀態機 — manager 核准/駁回', () => {
  it('核准（pending → assigned）帶正確欄位成功', async () => {
    await seedRequest('to-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('核准時一併帶 ccPlanners(選填的 CC 名單)成功', async () => {
    await seedRequest('to-approve-cc', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve-cc'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
      ccPlanners: [PLANNER_SD1, PLANNER_SD2],
    }))
  })

  it('核准卻沒有指派任何設計師 → 擋', async () => {
    await seedRequest('to-approve2', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve2'), {
      status: 'assigned', assignedDesigners: [], reviewedBy: MANAGER, reviewedAt: serverTimestamp(),
    }))
  })

  it('駁回（pending → rejected）帶原因成功', async () => {
    await seedRequest('to-reject', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-reject'), {
      status: 'rejected', reviewedBy: MANAGER, reviewedAt: serverTimestamp(), rejectReason: '資訊不足',
    }))
  })

  it('manager 把 status 改成不存在的 enum 值 → 擋', async () => {
    await seedRequest('to-hack', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-hack'), { status: 'archived' }))
  })

  it('manager 事後編輯已發稿需求的指派/交期（不改狀態）成功', async () => {
    await seedRequest('to-edit', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit'), {
      assignedDesigners: [DESIGNER_A, DESIGNER_B], assignedDesignersNames: ['A', 'B'], dueDate: '2026-09-01', comment: 'hi', reviewNote: '',
    }))
  })

  it('manager 事後編輯時可以調整 ccPlanners 成功', async () => {
    await seedRequest('to-edit-cc', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertSucceeds(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit-cc'), {
      assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'], dueDate: '2026-09-01', comment: '', reviewNote: '',
      ccPlanners: [PLANNER_SD2],
    }))
  })

  it('manager 事後編輯時 ccPlanners 型別錯誤（不是 list）→ 擋', async () => {
    await seedRequest('to-edit-cc-bad', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'assigned', projectName: 'x', assignedDesigners: [DESIGNER_A] })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-edit-cc-bad'), {
      assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'], dueDate: '2026-09-01', comment: '', reviewNote: '',
      ccPlanners: 'not-a-list',
    }))
  })

  it('核准時 ccPlanners 超過 10 筆上限 → 擋', async () => {
    await seedRequest('to-approve-cc-too-many', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    const ccPlanners = Array.from({ length: 11 }, (_, i) => `planner${i}@example.com`)
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve-cc-too-many'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
      ccPlanners,
    }))
  })

  it('核准時 ccPlanners 元素不是字串 → 擋', async () => {
    await seedRequest('to-approve-cc-bad-el', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(MANAGER), 'requests', 'to-approve-cc-bad-el'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['Designer A'],
      reviewedBy: MANAGER, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
      ccPlanners: [12345],
    }))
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

  it('沒有代理指派時，designer 不能核准/駁回', async () => {
    await seedRequest('no-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'no-delegation'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('未過期的代理人可以核准（reviewedBy 記錄的是代理人自己的 email，留下審核紀錄）', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-approve', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'delegated-approve'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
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
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('起始日排在未來（尚未開始）的代理指派還不能核准', async () => {
    await seedDelegation(DESIGNER_A, FUTURE, FUTURE)
    await seedRequest('not-started-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'not-started-delegation'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('起始日已過（區間內）的代理指派可以核准', async () => {
    await seedDelegation(DESIGNER_A, FUTURE, PAST)
    await seedRequest('started-delegation', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertSucceeds(updateDoc(doc(dbAs(DESIGNER_A), 'requests', 'started-delegation'), {
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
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
      status: 'assigned', assignedDesigners: [DESIGNER_A], assignedDesignersNames: ['A'],
      reviewedBy: DESIGNER_A, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
    }))
  })

  it('代理指派給別人時，不會連帶開放給其他 designer', async () => {
    await seedDelegation(DESIGNER_A, FUTURE)
    await seedRequest('delegated-to-a-only', { submittedBy: PLANNER_SD1, region: 'SD1', status: 'pending', projectName: 'x' })
    await assertFails(updateDoc(doc(dbAs(DESIGNER_B), 'requests', 'delegated-to-a-only'), {
      status: 'assigned', assignedDesigners: [DESIGNER_B], assignedDesignersNames: ['B'],
      reviewedBy: DESIGNER_B, reviewedAt: serverTimestamp(), reviewNote: '', comment: '', dueDate: '2026-08-01',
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
    dueDate: '2026-08-01', description: '', attachments: [],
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
