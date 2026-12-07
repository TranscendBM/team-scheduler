import { describe, it, expect } from 'vitest'
import { syncResultMessage, syncErrorMessage } from '../../src/utils/tradeshowSyncMessage'

const okTabs = [{ tab: 'TS Attend 2026', status: 'ok' }, { tab: 'TS Attend 2027', status: 'ok' }, { tab: 'TS Attend 2028', status: 'skipped', reason: '表頭不符預期或分頁不存在' }]

describe('syncResultMessage', () => {
  it('成功：顯示新增/更新場數', () => {
    expect(syncResultMessage({ ok: true, created: 2, updated: 5, skippedRows: 0, tabs: okTabs }))
      .toEqual({ type: 'success', text: '同步完成：新增 2 場，更新 5 場。' })
  })
  it('明年度分頁還不存在是正常情況，不當成警告', () => {
    expect(syncResultMessage({ ok: true, created: 0, updated: 3, skippedRows: 0, tabs: okTabs }).type).toBe('success')
  })
  it('有格式不符被略過的列要告知', () => {
    expect(syncResultMessage({ ok: true, created: 0, updated: 1, skippedRows: 4, tabs: okTabs }).text).toContain('4 列因格式不符被略過')
  })
  it('某個分頁讀取失敗(不是不存在)：警告並指出是哪一頁', () => {
    const tabs = [{ tab: 'TS Attend 2026', status: 'ok' }, { tab: 'TS Attend 2027', status: 'skipped', reason: '讀取失敗(HTTP 500)' }]
    const m = syncResultMessage({ ok: true, created: 0, updated: 1, skippedRows: 0, tabs })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('TS Attend 2027 讀取失敗')
  })
  it('全部讀不到：不能顯示成功', () => {
    const m = syncResultMessage({ ok: false, created: 0, updated: 0, skippedRows: 0, tabs: [] })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('沒有更新任何資料')
  })
  it('回傳是空的也不會壞掉', () => {
    expect(syncResultMessage(undefined).type).toBe('warning')
  })
})

describe('syncErrorMessage', () => {
  it('冷卻中/同步中/沒權限：直接顯示後端給的中文訊息', () => {
    expect(syncErrorMessage({ code: 'functions/resource-exhausted', message: '剛同步過，請 10 秒後再試' })).toBe('剛同步過，請 10 秒後再試')
    expect(syncErrorMessage({ code: 'functions/permission-denied', message: '只有啟用中的主管可以執行同步' })).toBe('只有啟用中的主管可以執行同步')
  })
  it('其他錯誤只顯示通用訊息，不露內部細節', () => {
    expect(syncErrorMessage({ code: 'functions/internal', message: 'stack trace…' })).toBe('同步失敗，請稍後再試。')
    expect(syncErrorMessage(new Error('boom'))).toBe('同步失敗，請稍後再試。')
  })
})
