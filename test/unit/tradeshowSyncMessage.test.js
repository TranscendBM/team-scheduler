import { describe, it, expect } from 'vitest'
import { syncResultMessage, syncErrorMessage } from '../../src/utils/tradeshowSyncMessage'

const tab = (name, status, code = null) => ({ tab: name, status, code })
const okTabs = [tab('TS Attend 2026', 'ok'), tab('TS Attend 2027', 'ok'), tab('TS Attend 2028', 'missing', 'tab-missing')]

describe('syncResultMessage', () => {
  it('全部成功：顯示新增/更新場數', () => {
    expect(syncResultMessage({ ok: true, outcome: 'success', created: 2, updated: 5, skippedRows: 0, failedWrites: 0, tabs: okTabs }))
      .toEqual({ type: 'success', text: '同步完成：新增 2 場，更新 5 場。' })
  })
  it('明年度分頁還不存在(tab-missing)是正常情況，不當成警告', () => {
    expect(syncResultMessage({ ok: true, outcome: 'success', created: 0, updated: 3, skippedRows: 0, failedWrites: 0, tabs: okTabs }).type).toBe('success')
  })
  it('有格式不符被略過的列要告知', () => {
    expect(syncResultMessage({ ok: true, outcome: 'success', created: 0, updated: 1, skippedRows: 4, failedWrites: 0, tabs: okTabs }).text).toContain('4 列因格式不符被略過')
  })
  it('某個分頁讀取失敗：部分成功，警告並指出是哪一頁', () => {
    const tabs = [tab('TS Attend 2026', 'ok'), tab('TS Attend 2027', 'failed', 'fetch-failed')]
    const m = syncResultMessage({ ok: false, outcome: 'partial', created: 0, updated: 1, skippedRows: 0, failedWrites: 0, tabs })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('TS Attend 2027 讀取失敗')
    expect(m.text).not.toMatch(/^同步完成/)
  })
  it('有寫入失敗：部分成功，成功數只算已確認的，並顯示失敗筆數', () => {
    const tabs = [tab('TS Attend 2026', 'partial', 'write-failed')]
    const m = syncResultMessage({ ok: false, outcome: 'partial', created: 1, updated: 0, skippedRows: 0, failedWrites: 2, tabs })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('新增 1 場')
    expect(m.text).toContain('2 筆寫入失敗')
    expect(m.text).not.toMatch(/^同步完成/)
  })
  it('全部讀不到：顯示錯誤，不能顯示成功', () => {
    const tabs = [tab('TS Attend 2026', 'failed', 'fetch-failed'), tab('TS Attend 2027', 'failed', 'fetch-error')]
    const m = syncResultMessage({ ok: false, outcome: 'failed', created: 0, updated: 0, skippedRows: 0, failedWrites: 0, tabs })
    expect(m.type).toBe('error')
    expect(m.text).toContain('沒有成功更新任何資料')
    expect(m.text).toContain('讀取失敗')
  })
  it('所有寫入都失敗：顯示錯誤並提到寫入失敗', () => {
    const m = syncResultMessage({ ok: false, outcome: 'failed', created: 0, updated: 0, skippedRows: 0, failedWrites: 3, tabs: [tab('TS Attend 2026', 'failed', 'write-failed')] })
    expect(m.type).toBe('error')
    expect(m.text).toContain('3 筆寫入失敗')
  })
  it('某分頁格式錯誤(bad-format)：部分成功，指出是哪一頁的格式錯誤，不說成分頁不存在', () => {
    const tabs = [tab('TS Attend 2026', 'ok'), tab('TS Attend 2027', 'failed', 'bad-format'), tab('TS Attend 2025', 'missing', 'tab-missing')]
    const m = syncResultMessage({ ok: false, outcome: 'partial', created: 1, updated: 0, skippedRows: 0, failedWrites: 0, tabs })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('TS Attend 2027 格式錯誤')
    expect(m.text).not.toContain('TS Attend 2025')
    expect(m.text).not.toMatch(/^同步完成/)
  })
  it('只有格式錯誤、沒有任何分頁成功：顯示錯誤並提到格式錯誤', () => {
    const m = syncResultMessage({ ok: false, outcome: 'failed', created: 0, updated: 0, skippedRows: 0, failedWrites: 0, tabs: [tab('TS Attend 2026', 'failed', 'bad-format')] })
    expect(m.type).toBe('error')
    expect(m.text).toContain('TS Attend 2026 格式錯誤')
  })
  it('結束時鎖已被其他同步接手(superseded)：不是成功，保留已確認筆數，說明結果沒有記錄、寫入不回滾', () => {
    const m = syncResultMessage({ ok: false, outcome: 'superseded', superseded: true, runOutcome: 'success', created: 2, updated: 3, skippedRows: 0, failedWrites: 0, tabs: okTabs })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('被其他同步接手')
    expect(m.text).toContain('新增 2 場')
    expect(m.text).toContain('更新 3 場')
    expect(m.text).toContain('不會回滾')
    expect(m.text).not.toMatch(/^同步完成/)
  })
  it('superseded 時有寫入失敗也要顯示筆數', () => {
    const m = syncResultMessage({ ok: false, outcome: 'superseded', superseded: true, runOutcome: 'partial', created: 1, updated: 0, failedWrites: 2, tabs: [] })
    expect(m.type).toBe('warning')
    expect(m.text).toContain('2 筆寫入失敗')
  })
  it('不認得的 outcome 一律當成失敗，不顯示成功', () => {
    expect(syncResultMessage({ ok: true, outcome: 'whatever', tabs: [] }).type).toBe('error')
  })
  it('回傳是空的也不會壞掉', () => {
    expect(syncResultMessage(undefined).type).toBe('error')
  })
})

describe('syncErrorMessage', () => {
  it('冷卻中/同步中/被中止/沒權限：直接顯示後端給的中文訊息', () => {
    expect(syncErrorMessage({ code: 'functions/resource-exhausted', message: '剛同步過，請 10 秒後再試' })).toBe('剛同步過，請 10 秒後再試')
    expect(syncErrorMessage({ code: 'functions/permission-denied', message: '只有啟用中的主管可以執行同步' })).toBe('只有啟用中的主管可以執行同步')
    expect(syncErrorMessage({ code: 'functions/aborted', message: '同步執行太久，已由新的同步接手，這次已停止，請稍後再試' })).toBe('同步執行太久，已由新的同步接手，這次已停止，請稍後再試')
  })
  it('其他錯誤只顯示通用訊息，不露內部細節', () => {
    expect(syncErrorMessage({ code: 'functions/internal', message: 'stack trace…' })).toBe('同步失敗，請稍後再試。')
    expect(syncErrorMessage(new Error('boom'))).toBe('同步失敗，請稍後再試。')
  })
})
