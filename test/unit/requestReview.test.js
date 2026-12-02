import { describe, it, expect } from 'vitest'
import {
  isValidDateString, normalizeDesignerList, designerEligibility, attachmentsReady, attachmentLockState,
  delegationWindow, isDelegatedAt, findConflicts, validateReviewDraft, buildEditChanges, buildApprovePayload,
  applySimilarDesigners, describeReviewError, editDraft, dropConflictFields, delegationStartDay, delegationEndDay, nextDelegationChangeMs,
} from '../../src/utils/requestReview'

const ts = (iso) => ({ toMillis: () => Date.parse(iso) })

describe('isValidDateString', () => {
  it('只接受真的存在的 YYYY-MM-DD', () => {
    expect(isValidDateString('2026-12-01')).toBe(true)
    expect(isValidDateString('2028-02-29')).toBe(true) // 閏年
    for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '2026-12-00', '2026/12/01', '2026-12-1', '', null, undefined, 20261201, '2026-12-01T00:00']) {
      expect(isValidDateString(bad)).toBe(false)
    }
  })
})

describe('normalizeDesignerList / designerEligibility', () => {
  it('至少一位、不得重複(忽略大小寫與空白)、型別要對', () => {
    expect(normalizeDesignerList([' A@x.com ', 'b@x.com'])).toEqual({ ok: true, emails: ['a@x.com', 'b@x.com'] })
    expect(normalizeDesignerList([]).ok).toBe(false)
    expect(normalizeDesignerList(['a@x.com', 'A@X.com']).ok).toBe(false)
    expect(normalizeDesignerList(['a@x.com', 3]).ok).toBe(false)
    expect(normalizeDesignerList(null).ok).toBe(false)
    expect(normalizeDesignerList(Array.from({ length: 11 }, (_, i) => `d${i}@x.com`)).ok).toBe(false)
  })
  it('只有「存在、啟用中、角色是設計師」才能被指派', () => {
    expect(designerEligibility({ role: 'designer' }).ok).toBe(true)
    expect(designerEligibility({ role: 'designer', active: true }).ok).toBe(true)
    expect(designerEligibility({ role: 'designer', active: false })).toEqual({ ok: false, reason: '帳號已停用' })
    expect(designerEligibility({ role: 'planner' }).ok).toBe(false)
    expect(designerEligibility(null)).toEqual({ ok: false, reason: '帳號不存在' })
  })
})

describe('attachmentsReady / attachmentLockState — 審核、完成、取消共用的附件鎖判斷', () => {
  it('只有「確實沒有 pendingAttachments 欄位的舊資料」或剛好是 0 才算已存好', () => {
    expect(attachmentsReady({ pendingAttachments: 0 })).toBe(true)
    expect(attachmentsReady({})).toBe(true)
    expect(attachmentLockState({})).toBe('settled')
    expect(attachmentLockState({ pendingAttachments: 0 })).toBe('settled')
  })
  it('1~10 的整數 = 上傳中；有取消標記 = 取消中；兩者都不能審核', () => {
    for (const n of [1, 2, 10]) {
      expect(attachmentLockState({ pendingAttachments: n })).toBe('uploading')
      expect(attachmentsReady({ pendingAttachments: n })).toBe(false)
      expect(attachmentLockState({ pendingAttachments: n, cancelRequestedAt: { seconds: 1 } })).toBe('cancelling')
      expect(attachmentsReady({ pendingAttachments: n, cancelRequestedAt: { seconds: 1 } })).toBe(false)
    }
  })
  it('異常旗標(null、字串、布林、負數、小數、超過上限)與非物件一律是 invalid，不放行 —— 跟 Firestore 規則的 attachmentsSettled 一致', () => {
    for (const bad of [null, '0', '2', true, false, -1, 0.5, 1.5, 11, 100, NaN]) {
      expect(attachmentLockState({ pendingAttachments: bad })).toBe('invalid')
      expect(attachmentsReady({ pendingAttachments: bad })).toBe(false)
    }
    expect(attachmentsReady(null)).toBe(false)
    expect(attachmentsReady(undefined)).toBe(false)
  })
})

describe('delegationWindow — 一律台北時間，結束日隔天 00:00(排他)', () => {
  it('起始日 00:00 台北開始、結束日隔天 00:00 台北結束', () => {
    const w = delegationWindow('2026-12-01', '2026-12-03')
    expect(new Date(w.startsAtMs).toISOString()).toBe('2026-11-30T16:00:00.000Z')
    expect(new Date(w.expiresAtMs).toISOString()).toBe('2026-12-03T16:00:00.000Z')
  })
  it('跨月、跨年、閏日也正確', () => {
    expect(new Date(delegationWindow('2026-12-30', '2026-12-31').expiresAtMs).toISOString()).toBe('2026-12-31T16:00:00.000Z')
    expect(new Date(delegationWindow('2028-02-28', '2028-02-29').expiresAtMs).toISOString()).toBe('2028-02-29T16:00:00.000Z')
    expect(new Date(delegationWindow('2026-03-01', '2026-03-01').expiresAtMs).toISOString()).toBe('2026-03-01T16:00:00.000Z') // 單日
  })
  it('日期不合法或結束早於起始會被擋', () => {
    expect(delegationWindow('2026-02-30', '2026-03-01').ok).toBe(false)
    expect(delegationWindow('2026-03-01', '2026-02-28').ok).toBe(false)
    expect(delegationWindow('', '2026-03-01').ok).toBe(false)
  })
  it('結果不受執行環境時區影響(用固定的 +08:00 位移)', () => {
    const w = delegationWindow('2026-06-15', '2026-06-15')
    expect(w.startsAtMs).toBe(Date.UTC(2026, 5, 14, 16, 0, 0))
    expect(w.expiresAtMs).toBe(Date.UTC(2026, 5, 15, 16, 0, 0))
  })
})

describe('isDelegatedAt — 生效與到期邊界', () => {
  const w = delegationWindow('2026-12-01', '2026-12-03')
  const d = { loginEmail: 'a@x.com', startsAt: { toMillis: () => w.startsAtMs }, expiresAt: { toMillis: () => w.expiresAtMs } }
  it('起始日 00:00(台北)起算含邊界；之前一毫秒還不行', () => {
    expect(isDelegatedAt(d, 'a@x.com', w.startsAtMs - 1)).toBe(false)
    expect(isDelegatedAt(d, 'a@x.com', w.startsAtMs)).toBe(true)
  })
  it('結束日當天 23:59:59.999(台北)還有效，隔天 00:00 整點失效', () => {
    expect(isDelegatedAt(d, 'a@x.com', w.expiresAtMs - 1)).toBe(true)
    expect(isDelegatedAt(d, 'a@x.com', w.expiresAtMs)).toBe(false)
    expect(isDelegatedAt(d, 'a@x.com', w.expiresAtMs + 86400000)).toBe(false)
  })
  it('別人、沒有登入、沒有到期時間都不算代理', () => {
    expect(isDelegatedAt(d, 'b@x.com', w.startsAtMs + 1)).toBe(false)
    expect(isDelegatedAt(d, null, w.startsAtMs + 1)).toBe(false)
    expect(isDelegatedAt({ loginEmail: 'a@x.com' }, 'a@x.com', 1)).toBe(false)
    expect(isDelegatedAt(null, 'a@x.com', 1)).toBe(false)
  })
  it('舊代理紀錄：沒有 startsAt 視為沒有起始限制；沿用原本存的到期時間(不重新解讀)', () => {
    const legacy = { loginEmail: 'a@x.com', expiresAt: ts('2026-12-03T15:59:59Z') }
    expect(isDelegatedAt(legacy, 'a@x.com', Date.parse('2026-12-01T00:00:00Z'))).toBe(true)
    expect(isDelegatedAt(legacy, 'a@x.com', Date.parse('2026-12-03T16:00:00Z'))).toBe(false)
  })
})

describe('代理的顯示日期與下一個變動時間點', () => {
  const w = delegationWindow('2026-12-01', '2026-12-03')
  const d = { loginEmail: 'a@x.com', startsAt: { toMillis: () => w.startsAtMs }, expiresAt: { toMillis: () => w.expiresAtMs } }
  it('結束日顯示成含當天的那一天(邊界是隔天 00:00，不能顯示成 12/4)', () => {
    expect(delegationStartDay(d)).toBe('2026-12-01')
    expect(delegationEndDay(d)).toBe('2026-12-03')
  })
  it('舊紀錄(23:59:59)也顯示成同一天', () => {
    expect(delegationEndDay({ expiresAt: ts('2026-12-03T15:59:59Z') })).toBe('2026-12-03')
  })
  it('頁面一直開著：到開始與到期的那一刻各會被排程一次', () => {
    expect(nextDelegationChangeMs(d, w.startsAtMs - 5000)).toBe(5000) // 還沒開始：等到開始
    expect(nextDelegationChangeMs(d, w.startsAtMs + 1000)).toBe(w.expiresAtMs - w.startsAtMs - 1000) // 已生效：等到到期
    expect(nextDelegationChangeMs(d, w.expiresAtMs + 1)).toBe(null) // 已到期：不用再排程
    expect(nextDelegationChangeMs(null, 0)).toBe(null)
  })
})

describe('findConflicts', () => {
  it('只比對指定欄位；名單忽略順序與大小寫', () => {
    const cur = { dueDate: '2026-12-20', comment: 'x', assignedDesigners: ['B@x.com', 'a@x.com'] }
    expect(findConflicts(cur, { dueDate: '2026-12-01' }, ['dueDate'])).toEqual(['dueDate'])
    expect(findConflicts(cur, { comment: 'x' }, ['comment'])).toEqual([])
    expect(findConflicts(cur, { assignedDesigners: ['a@x.com', 'b@x.com'] }, ['assignedDesigners'])).toEqual([])
    expect(findConflicts(cur, {}, ['dueDate'])).toEqual([]) // 沒帶舊值就不比對
  })
})

describe('validateReviewDraft', () => {
  const active = ['a@x.com', 'b@x.com']
  it('核准：至少一位、都要是目前可指派的人、交期有效', () => {
    const ok = { designers: ['a@x.com'], dueDate: '2026-12-01' }
    expect(validateReviewDraft({ draft: ok, activeDesigners: active, mode: 'approve', request: {} })).toBe('')
    expect(validateReviewDraft({ draft: { ...ok, designers: [] }, activeDesigners: active, mode: 'approve', request: {} })).toMatch(/至少選一位/)
    expect(validateReviewDraft({ draft: { ...ok, designers: ['gone@x.com'] }, activeDesigners: active, mode: 'approve', request: {} })).toMatch(/gone@x.com/)
    expect(validateReviewDraft({ draft: { ...ok, designers: ['a@x.com', 'A@x.com'] }, activeDesigners: active, mode: 'approve', request: {} })).toMatch(/重複/)
    expect(validateReviewDraft({ draft: { ...ok, dueDate: '2026-02-30' }, activeDesigners: active, mode: 'approve', request: {} })).toMatch(/交期/)
    expect(validateReviewDraft({ draft: { ...ok, dueDate: '' }, activeDesigners: active, mode: 'approve', request: {} })).toMatch(/交期/)
  })
  it('編輯：不可清空名單；交期沒改就不檢查(舊資料相容)，改了才要有效', () => {
    const req = { dueDate: '2026/12/01' } // 舊資料格式不正確
    expect(validateReviewDraft({ draft: { designers: [], dueDate: req.dueDate }, activeDesigners: active, mode: 'edit', request: req })).toMatch(/至少選一位/)
    expect(validateReviewDraft({ draft: { designers: ['a@x.com'], dueDate: req.dueDate }, activeDesigners: active, mode: 'edit', request: req })).toBe('')
    expect(validateReviewDraft({ draft: { designers: ['a@x.com'], dueDate: '2026-02-30' }, activeDesigners: active, mode: 'edit', request: req })).toMatch(/交期/)
  })
})

// 用 editDraft 模擬 ReviewPage 的操作：每個修改都以「當下的需求」呼叫，跟畫面上 setField(r, patch) 一樣
const editedBy = (request, ...edits) => edits.reduce((d, patch) => editDraft(d, request, patch), undefined)

describe('buildEditChanges — 只送使用者真的改了的欄位，base 是開始改那一刻的原始值', () => {
  const req = { assignedDesigners: ['a@x.com'], ccPlanners: [], dueDate: '2026-12-01', comment: '舊', reviewNote: '備註' }
  it('沒碰任何欄位 → 空', () => {
    expect(buildEditChanges(undefined)).toEqual({ changes: {}, base: {} })
    expect(buildEditChanges({})).toEqual({ changes: {}, base: {} })
  })
  it('只改交期 → 只有 dueDate，並帶改之前看到的舊值', () => {
    expect(buildEditChanges(editedBy(req, { dueDate: '2026-12-15' }))).toEqual({
      changes: { dueDate: '2026-12-15' }, base: { dueDate: '2026-12-01' },
    })
  })
  it('改了又改回原始值 → 不算變更，不會送出', () => {
    expect(buildEditChanges(editedBy(req, { dueDate: '2026-12-15' }, { dueDate: '2026-12-01' }))).toEqual({ changes: {}, base: {} })
  })
  it('名單只是順序不同不算變更；內容不同才算', () => {
    const two = { ...req, assignedDesigners: ['a@x.com', 'b@x.com'] }
    expect(buildEditChanges(editedBy(two, { designers: ['b@x.com', 'a@x.com'] })).changes).toEqual({})
    const r = buildEditChanges(editedBy(req, { designers: ['a@x.com', 'b@x.com'] }))
    expect(r.changes).toEqual({ assignedDesigners: ['a@x.com', 'b@x.com'] })
    expect(r.base).toEqual({ assignedDesigners: ['a@x.com'] })
  })
  it('文字欄位去頭尾空白後再比；舊資料沒有該欄位視為空字串', () => {
    expect(buildEditChanges(editedBy({ ...req, comment: undefined }, { comment: '  ' })).changes).toEqual({})
    expect(buildEditChanges(editedBy(req, { comment: ' 新 ' })).changes).toEqual({ comment: '新' })
  })
  it('原始值在第一次修改那一刻固定，之後即時更新的需求不會改掉它', () => {
    const d1 = editedBy(req, { dueDate: '2026-12-15' })
    const live = { ...req, dueDate: '2026-12-20' } // 別人在這中間改了交期，onSnapshot 更新了需求
    const d2 = editDraft(d1, live, { dueDate: '2026-12-16' }) // 使用者繼續改同一個欄位
    expect(d2.orig.dueDate).toBe('2026-12-01')
    expect(buildEditChanges(d2).base).toEqual({ dueDate: '2026-12-01' })
  })
  it('沒改過的欄位不進 orig，所以之後它變成別人的新值也不會被當成自己的修改送出', () => {
    const d = editedBy(req, { comment: '新注意事項' })
    expect(Object.keys(d.orig)).toEqual(['comment'])
    expect(Object.keys(buildEditChanges(d).changes)).toEqual(['comment'])
  })
})

describe('並行編輯(前端實際產生的 payload)：A 開始編輯、B 先存、A 收到即時更新後才存', () => {
  const live0 = { assignedDesigners: ['a@x.com'], ccPlanners: [], dueDate: '2026-12-01', comment: '舊', reviewNote: '備註' }
  it('同一欄位：A 的 base 是 B 儲存前的值，所以伺服端比得出衝突(findConflicts)，B 的值得以保留', () => {
    const draftA = editedBy(live0, { dueDate: '2026-12-15' }) // A 開始改交期
    const afterB = { ...live0, dueDate: '2026-12-20' }        // B 存了同一欄位，A 的畫面收到即時更新
    const { changes, base } = buildEditChanges(draftA)       // A 儲存：payload 由前端產生
    expect(changes).toEqual({ dueDate: '2026-12-15' })
    expect(base).toEqual({ dueDate: '2026-12-01' })
    expect(findConflicts(afterB, base, Object.keys(changes))).toEqual(['dueDate'])
  })
  it('舊寫法(儲存時才用即時資料當 base)比不出衝突 —— 這就是被修掉的錯誤', () => {
    const afterB = { ...live0, dueDate: '2026-12-20' }
    const oldBase = { dueDate: afterB.dueDate } // 以前 base 取自即時更新後的需求
    expect(findConflicts(afterB, oldBase, ['dueDate'])).toEqual([])
  })
  it('不同欄位：A 只送自己改的欄位，B 改的欄位不在 changes 裡，各自保留', () => {
    const draftA = editedBy(live0, { comment: 'A 的注意事項' })
    const afterB = { ...live0, dueDate: '2026-12-20' } // B 改了交期
    const { changes, base } = buildEditChanges(draftA)
    expect(Object.keys(changes)).toEqual(['comment'])
    expect(findConflicts(afterB, base, Object.keys(changes))).toEqual([])
  })
  it('衝突後：衝突欄位的草稿與原始值都丟掉(畫面顯示最新值)，沒衝突的欄位保留；重新修改時以最新值為新基準', () => {
    const draftA = editedBy(live0, { dueDate: '2026-12-15' }, { comment: 'A 的注意事項' })
    const dropped = dropConflictFields(draftA, ['dueDate'])
    expect(dropped.dueDate).toBeUndefined()
    expect(dropped.orig.dueDate).toBeUndefined()
    expect(dropped.comment).toBe('A 的注意事項')
    expect(dropped.orig.comment).toBe('舊')
    const afterB = { ...live0, dueDate: '2026-12-20' }
    const again = editDraft(dropped, afterB, { dueDate: '2026-12-25' })
    expect(again.orig.dueDate).toBe('2026-12-20')
  })
})

describe('buildApprovePayload', () => {
  const effective = { designers: ['a@x.com'], ccPlanners: ['p@x.com'], dueDate: '2026-12-02', comment: ' c ', note: ' n ' }
  it('送完整的審核表單；沒改過交期 → base 是目前看到的交期', () => {
    expect(buildApprovePayload({ dueDate: '2026-12-01' }, effective, undefined)).toEqual({
      changes: { assignedDesigners: ['a@x.com'], ccPlanners: ['p@x.com'], dueDate: '2026-12-02', comment: 'c', reviewNote: 'n' },
      base: { dueDate: '2026-12-01' },
    })
  })
  it('初次核准時手動改過交期：base 是開始改的那一刻的交期，之後提交人又改了交期也不會被換掉', () => {
    const req = { dueDate: '2026-12-01' }
    const raw = editedBy(req, { dueDate: '2026-12-10' })
    const live = { dueDate: '2026-12-05' } // 提交人在審核人改交期之後又把交期改成 12/05
    const p = buildApprovePayload(live, { ...effective, dueDate: '2026-12-10' }, raw)
    expect(p.base).toEqual({ dueDate: '2026-12-01' })
    expect(findConflicts(live, p.base, ['dueDate'])).toEqual(['dueDate']) // 伺服端會擋下並要求重新確認
  })
})

describe('applySimilarDesigners — 套用近期相似案件', () => {
  const active = ['a@x.com', 'b@x.com']
  it('只帶入目前可指派的人，失效的略過並回報；不重複加入', () => {
    expect(applySimilarDesigners(['a@x.com'], ['a@x.com', 'b@x.com', 'gone@x.com'], active))
      .toEqual({ designers: ['a@x.com', 'b@x.com'], skipped: ['gone@x.com'] })
  })
  it('全部失效 → 名單不變，全部列為略過', () => {
    expect(applySimilarDesigners([], ['x@x.com', 'y@x.com'], active)).toEqual({ designers: [], skipped: ['x@x.com', 'y@x.com'] })
  })
  it('大小寫不同的同一個人視為已存在', () => {
    expect(applySimilarDesigners(['A@x.com'], ['a@x.com'], active).designers).toEqual(['A@x.com'])
  })
})

describe('describeReviewError', () => {
  it('並行修改衝突：列出欄位，並回傳最新值', () => {
    const r = describeReviewError({ code: 'functions/aborted', message: 'm', details: { code: 'conflict', fields: ['dueDate'], current: { dueDate: '2026-12-20' } } })
    expect(r.conflictFields).toEqual(['dueDate'])
    expect(r.current).toEqual({ dueDate: '2026-12-20' })
    expect(r.message).toMatch(/dueDate/)
  })
  it('設計師失效、附件未存完、權限不足、其他錯誤', () => {
    expect(describeReviewError({ code: 'functions/failed-precondition', message: 'bad', details: { code: 'invalid-designers', invalid: [{ email: 'x' }] } }).invalid).toHaveLength(1)
    expect(describeReviewError({ code: 'functions/failed-precondition', details: { code: 'attachments-pending' } }).pendingAttachments).toBe(true)
    expect(describeReviewError({ code: 'functions/permission-denied', message: '沒有審核權限' }).message).toBe('沒有審核權限')
    expect(describeReviewError(new Error('boom')).message).toBe('boom')
  })
})
