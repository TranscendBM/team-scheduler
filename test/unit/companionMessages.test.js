import { describe, it, expect } from 'vitest'
import { buildCompanionMessages, avatarKey, avatarKeys, initialsOf, greeting } from '../../src/utils/companionMessages.js'

const today = '2026-11-27'

describe('avatarKey / initialsOf / greeting', () => {
  it('頭像 key：取第一個有值的信箱 @ 前面那段，轉小寫', () => {
    expect(avatarKey('Rachel.Chen@transcend-info.com', 'x@y.com')).toBe('rachel.chen')
    expect(avatarKey('', null, 'Ecco@gmail.com')).toBe('ecco')
    expect(avatarKey(undefined, '')).toBe('')
  })
  it('一個人的所有信箱前綴都列出(公司信箱、登入 Gmail)，去重、略過空值', () => {
    expect(avatarKeys('Elvis_Cheng@transcend-info.com', undefined, 'tselvis814@gmail.com')).toEqual(['elvis_cheng', 'tselvis814'])
    expect(avatarKeys('a@x.com', 'A@y.com')).toEqual(['a'])
    expect(avatarKeys()).toEqual([])
  })
  it('縮寫：英文前兩個字母、中文第一個字、空白給 ?', () => {
    expect(initialsOf('Rachel Chen')).toBe('RC')
    expect(initialsOf('ecco')).toBe('EC')
    expect(initialsOf('王小明')).toBe('王')
    expect(initialsOf('')).toBe('?')
  })
  it('問候依時段', () => {
    expect(greeting(8)).toBe('早安')
    expect(greeting(13)).toBe('午安')
    expect(greeting(20)).toBe('辛苦了')
    expect(greeting(2)).toBe('夜深了')
  })
})

describe('buildCompanionMessages', () => {
  it('什麼資料都沒有 → 只有問候', () => {
    const m = buildCompanionMessages({ name: 'Amy', role: 'planner', today, hour: 9 })
    expect(m).toHaveLength(1)
    expect(m[0].text).toContain('早安')
    expect(m[0].text).toContain('Amy')
  })
  it('進行中的秀展排在最前面，顯示第幾天', () => {
    const m = buildCompanionMessages({
      role: 'planner', today,
      ongoingShows: [{ name: 'CES', startDate: '2026-11-26', endDate: '2026-11-29' }],
      upcomingShows: [{ name: 'MWC', startDate: '2026-12-10' }],
    })
    expect(m[0].text).toContain('第 2 天')
    expect(m[1].text).toContain('13 天')
    expect(m[1].tone).toBe('warn')
  })
  it('超過兩週的秀展只輕描淡寫；今天開展特別提醒', () => {
    const far = buildCompanionMessages({ role: 'planner', today, upcomingShows: [{ name: 'A', startDate: '2027-01-20' }] })
    expect(far[0].tone).toBe('info')
    const now = buildCompanionMessages({ role: 'planner', today, upcomingShows: [{ name: 'A', startDate: today }] })
    expect(now[0].text).toContain('今天開展')
  })
  it('設計師：逾期、3 天內到期、沒事各有訊息(逾期定義跟總表一致：已發稿與設計中、交期隔天才算)', () => {
    const m = buildCompanionMessages({
      role: 'designer', today,
      assignedRequests: [
        { status: 'in_progress', dueDate: '2026-11-20' },
        { status: 'assigned', dueDate: '2026-11-29' },
        { status: 'in_progress', dueDate: '2026-12-30' },
      ],
    })
    expect(m[0].text).toContain('1 件需求已經超過交期')
    expect(m[1].text).toContain('1 件需求 3 天內到期')
    expect(buildCompanionMessages({ role: 'designer', today })[0].tone).toBe('good')
    const calm = buildCompanionMessages({ role: 'designer', today, assignedRequests: [{ status: 'in_progress', dueDate: '2026-12-30' }] })
    expect(calm[0].text).toContain('目前沒有快到期的')
  })
  it('設計師：交期就是今天不算逾期，說「今天到期」，不混進「3 天內」；沒填交期不算逾期也不算快到期', () => {
    const m = buildCompanionMessages({ role: 'designer', today, assignedRequests: [{ status: 'in_progress', dueDate: today }, { status: 'in_progress' }] })
    const t = m.map(x => x.text).join('|')
    expect(t).not.toContain('超過交期')
    expect(t).toContain('1 件需求今天到期')
    expect(t).not.toContain('3 天內到期')
  })
  it('設計師：逾期、今天到期、3 天內到期分開計', () => {
    const d = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
    const m = buildCompanionMessages({ role: 'designer', today, assignedRequests: [
      { status: 'in_progress', dueDate: d(-1) }, { status: 'assigned', dueDate: d(0) }, { status: 'assigned', dueDate: d(2) }, { status: 'assigned', dueDate: d(9) }] })
    const t = m.map(x => x.text).join('|')
    expect(t).toContain('1 件需求已經超過交期')
    expect(t).toContain('1 件需求今天到期')
    expect(t).toContain('1 件需求 3 天內到期')
  })
  it('設計師：已送出設計稿(設計確認中)等 planner，不算逾期，也不會說「沒有進行中」', () => {
    const m = buildCompanionMessages({ role: 'designer', today, assignedRequests: [{ status: 'reviewing', dueDate: '2026-11-01' }] })
    const t = m.map(x => x.text).join('|')
    expect(t).not.toContain('超過交期')
    expect(t).not.toContain('可以喘口氣')
    expect(t).toContain('1 件已送出設計稿，等 planner 確認')
  })
  it('設計師：剛指派、還沒開始的案子(已發稿)也算手上有案子', () => {
    const m = buildCompanionMessages({ role: 'designer', today, assignedRequests: [{ status: 'assigned', dueDate: '2026-12-30' }] })
    expect(m[0].text).toContain('手上有 1 件需求進行中')
  })
  it('需求人：等確認、最近 7 天結案、待審核', () => {
    const recent = { seconds: Date.parse('2026-11-25T03:00:00Z') / 1000 }
    const old = { seconds: Date.parse('2026-10-01T03:00:00Z') / 1000 }
    const m = buildCompanionMessages({
      role: 'planner', today,
      myRequests: [{ status: 'reviewing' }, { status: 'completed', completedAt: recent }, { status: 'completed', completedAt: recent },
        { status: 'completed', completedAt: old }, { status: 'completed' }, { status: 'pending' }],
    })
    expect(m.map(x => x.text).join('|')).toMatch(/1 件需求的設計稿等你確認.*最近 7 天有 2 件需求已經結案.*1 件需求正在等主管審核/)
  })
  it('需求人：很久以前結案的不算「最近」', () => {
    const old = { seconds: Date.parse('2026-10-01T03:00:00Z') / 1000 }
    const m = buildCompanionMessages({ role: 'planner', today, myRequests: [{ status: 'completed', completedAt: old }] })
    expect(m.map(x => x.text).join('|')).not.toContain('結案')
  })
  it('主管：全公司重點，數量為 0 的不顯示', () => {
    const m = buildCompanionMessages({ role: 'manager', today, manager: { newProductAttention: { overdue: 1, soon: 2 }, showsSoon: 0, onLeaveSoon: 3 } })
    const t = m.map(x => x.text).join('|')
    expect(t).toContain('1 項新品上官網已逾期')
    expect(t).toContain('2 項新品上官網即將上線')
    expect(t).not.toContain('逾期或即將')
    expect(t).toContain('3 筆休假預排')
    expect(t).not.toContain('秀展')
  })
})

describe('日期待定的秀展', () => {
  it('不拿「該月 1 日」算倒數，改成提醒日期還在確認；真正有日期的下一場照常倒數', () => {
    const m = buildCompanionMessages({
      role: 'planner', today: '2026-11-27',
      upcomingShows: [
        { name: 'ROBOT WORLD', startDate: '2027-01-01', endDate: '2027-01-31', dateTbd: true },
        { name: 'AIMEX', startDate: '2027-01-20' },
      ],
    })
    const t = m.map(x => x.text)
    expect(t[0]).toContain('AIMEX')
    expect(t.some(x => x.includes('ROBOT WORLD') && x.includes('1月待定'))).toBe(true)
    expect(t.some(x => x.includes('ROBOT WORLD') && x.includes('天開展'))).toBe(false)
  })
})

describe('他部門申請人(requester)的訊息', () => {
  it('跟 Planner 一樣看自己送出的需求，但不會被要求「確認設計稿」(申請人沒有結案權限)', () => {
    const m = buildCompanionMessages({
      role: 'requester', today, myRequests: [{ status: 'reviewing' }, { status: 'pending' }],
    })
    const t = m.map(x => x.text).join('|')
    expect(t).toContain('1 件需求的設計稿已送出，正在確認中')
    expect(t).not.toContain('等你確認')
    expect(t).toContain('1 件需求正在等主管審核')
  })
  it('Planner 仍然是「設計稿等你確認」', () => {
    const m = buildCompanionMessages({ role: 'planner', today, myRequests: [{ status: 'reviewing' }] })
    expect(m.map(x => x.text).join('|')).toContain('1 件需求的設計稿等你確認')
  })
  it('沒有任何需求時只有問候，不會出現設計師或主管的訊息', () => {
    const m = buildCompanionMessages({ role: 'requester', name: 'Evon', today, hour: 9 })
    expect(m).toHaveLength(1)
    expect(m[0].text).toContain('Evon')
  })
})
