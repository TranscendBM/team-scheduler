// 純函式測試，不連任何 Firebase 服務、不打真的網路請求。
// 涵蓋秀展 Google Sheet 同步的 CSV 解析／日期解析／表頭防呆／欄位對應邏輯。
// 部分測試用例直接取自對正式 Sheet 實測 curl 抓到的真實資料格式(見開發時的 curl 紀錄)，
// 不是憑空捏造的邊界案例。
// 執行：npm test（functions 目錄下）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseCsv,
  looksLikeTradeshowHeader,
  parseSheetDateRange,
  parseTbdMonth,
  mapSheetRowToProject,
  findSheetOrphans,
  showNameKey,
  findRenameCandidate,
  duplicateNameSet,
  pickExistingDoc,
  runScheduledTradeshowSheetSync,
} from '../index.js'

const SHEET_HEADER = '"","Status","Date","Office","Location","Show Type"'
function testSheet(tabs) {
  return async (url) => {
    const year = Number(new URL(url).searchParams.get('sheet')?.match(/\d{4}$/)?.[0])
    if (!tabs[year]) return { ok: false, status: 404 }
    return { ok: true, text: async () => [SHEET_HEADER, ...tabs[year]].join('\n') }
  }
}

function testProjects(docs = {}) {
  const values = new Map(Object.entries(structuredClone(docs)))
  const writes = []
  function snapshot(id, value) {
    const ref = {
      async set(data, options) {
        assert.equal(options.merge, true)
        writes.push({ id, data })
        values.set(id, { ...values.get(id), ...data })
      },
      async update(data) {
        assert.ok(values.has(id))
        await ref.set(data, { merge: true })
      },
    }
    return { id, ref, data: () => structuredClone(value) }
  }
  const query = (filters = []) => ({
    where(key, op, value) {
      assert.equal(op, '==')
      return query([...filters, [key, value]])
    },
    async get() {
      return { docs: [...values].filter(([, data]) => filters.every(([key, value]) => data[key] === value))
        .map(([id, data]) => snapshot(id, data)) }
    },
    async add(data) {
      const id = `created-${writes.length}`
      values.set(id, data)
      writes.push({ id, data })
      return { id }
    },
  })
  return { values, writes, collection: name => {
    assert.equal(name, 'projects')
    return query()
  } }
}

const sheetRow = (name, status, date, office = 'JP') =>
  `"${name}","${status}","${date}","${office}","Tokyo","Retail"`
function oldImport(name, date = '03-10', office = 'JP', year = 2027) {
  return {
    name, type: 'tradeshow', year, office, source: 'google-sheet', status: '提案通過',
    startDate: `${year}-${date}`, endDate: `${year}-${date}`,
    assignments: [{ personId: 'assigned-1', role: 'designer' }], artworkDone: true,
  }
}

test('排程同步：2027 空白或評估中不新增；明確狀態與其他年度維持原行為', async () => {
  const fakeDb = testProjects()
  const summary = await runScheduledTradeshowSheetSync(fakeDb, { currentYear: 2026, fetchFn: testSheet({
    2026: [sheetRow('2026 舊規則', '', '3/10')],
    2027: [
      sheetRow('未填', '   ', '3/10'), sheetRow('在評估', '評估中', '3/11'),
      sheetRow('已通過', '提案通過', '3/12'), sheetRow('英文核准', 'PR Approved', '3/13'),
    ],
  }) })
  assert.equal(summary.pendingRows, 2)
  assert.deepEqual([...fakeDb.values.values()].map(({ name, status }) => [name, status]), [
    ['2026 舊規則', '提案通過'], ['已通過', '提案通過'], ['英文核准', 'PR Approved'],
  ])
})

test('已匯入的 2027 場次只加可逆標記；重跑不重寫，後續核准沿用原筆與指派', async () => {
  const original = oldImport('同一場')
  const fakeDb = testProjects({ original })
  const sync = async (status) => runScheduledTradeshowSheetSync(fakeDb, {
    currentYear: 2026, fetchFn: testSheet({ 2027: [sheetRow('同一場', status, '3/10')] }),
  })
  assert.equal((await sync('')).hiddenPending, 1)
  assert.deepEqual(fakeDb.values.get('original'), { ...original, sheetPending: true })
  assert.deepEqual(fakeDb.writes, [{ id: 'original', data: { sheetPending: true } }])
  assert.equal((await sync('評估中')).hiddenPending, 0)
  assert.equal(fakeDb.writes.length, 1)
  const approved = await sync('PR Approved')
  assert.equal(approved.created, 0)
  assert.equal(fakeDb.values.size, 1)
  assert.equal(fakeDb.values.get('original').status, 'PR Approved')
  assert.equal(fakeDb.values.get('original').sheetPending, false)
  assert.deepEqual(fakeDb.values.get('original').assignments, original.assignments)
  assert.equal(fakeDb.values.get('original').artworkDone, true)
})

test('同名同日但不同辦公室、手動建立或無法唯一對上的資料不會誤標', async () => {
  const jp = oldImport('同名')
  const uk = oldImport('同名', '03-10', 'UK')
  const manual = { ...oldImport('手動建立'), source: 'manual' }
  const unclear = oldImport('兩筆不明')
  const noDate = oldImport('現在沒日期')
  const fakeDb = testProjects({ jp, uk, manual, unclearA: unclear, unclearB: unclear, noDate })
  await runScheduledTradeshowSheetSync(fakeDb, { currentYear: 2026, fetchFn: testSheet({
    2027: [
      sheetRow('同名', '評估中', '3/10'), sheetRow('同名', '提案通過', '3/10', 'UK'),
      sheetRow('手動建立', '', '3/10'), sheetRow('兩筆不明', '', '3/10'), sheetRow('現在沒日期', '', ''),
    ],
  }) })
  assert.deepEqual(fakeDb.values.get('jp'), { ...jp, sheetPending: true })
  assert.equal(fakeDb.values.get('uk').sheetPending, undefined)
  assert.equal(fakeDb.values.get('uk').office, 'UK')
  assert.deepEqual(fakeDb.values.get('uk').assignments, uk.assignments)
  for (const [id, expected] of Object.entries({ manual, unclearA: unclear, unclearB: unclear, noDate })) {
    assert.deepEqual(fakeDb.values.get(id), expected)
  }
  assert.equal(fakeDb.values.size, 6)
})

test('parseCsv：一般欄位用逗號分隔，欄位內含逗號用引號包住不會被拆開', () => {
  const rows = parseCsv('a,b,c\n"6,300,000",x,y')
  assert.deepEqual(rows, [['a', 'b', 'c'], ['6,300,000', 'x', 'y']])
})

test('parseCsv：欄位內有換行(Sheet 表頭真實情況)仍算同一個欄位，不會多切一列', () => {
  const rows = parseCsv('"Office\nin charge","Date"\n"US","1/11~1/13"')
  assert.deepEqual(rows, [['Office\nin charge', 'Date'], ['US', '1/11~1/13']])
})

test('parseCsv：引號內的雙引號用 "" 跳脫', () => {
  const rows = parseCsv('"say ""hi""",b')
  assert.deepEqual(rows[0], ['say "hi"', 'b'])
})

test('parseCsv：CRLF 換行不會多算出一列空白', () => {
  const rows = parseCsv('a,b\r\nc,d\r\n')
  assert.deepEqual(rows, [['a', 'b'], ['c', 'd']])
})

test('parseCsv：空字串回傳空陣列，不會噴錯', () => {
  assert.deepEqual(parseCsv(''), [])
})

test('parseCsv：最後一行沒有結尾換行也會被收進去', () => {
  const rows = parseCsv('a,b\nc,d')
  assert.deepEqual(rows, [['a', 'b'], ['c', 'd']])
})

test('looksLikeTradeshowHeader：正常表頭(第二欄 Status、第三欄 Date)通過', () => {
  assert.equal(looksLikeTradeshowHeader(['', 'Status', 'Date', 'Office']), true)
})

test('looksLikeTradeshowHeader：分頁不存在時 Google 端 fallback 回別的分頁內容，表頭對不上要擋下來', () => {
  // 實測「TS Attend 2099」(不存在)會 fallback 回「秀展數量與目標」分頁，表頭長這樣：
  assert.equal(
    looksLikeTradeshowHeader(['', '', 'HQ\nCOMPUTEX ', '分公司 TW', 'US']),
    false,
  )
})

test('looksLikeTradeshowHeader：表頭是 undefined/空陣列也安全回傳 false，不會噴錯', () => {
  assert.equal(looksLikeTradeshowHeader(undefined), false)
  assert.equal(looksLikeTradeshowHeader([]), false)
})

test('parseSheetDateRange：波浪號分隔(1/11~1/13)', () => {
  assert.deepEqual(parseSheetDateRange('1/11~1/13', 2026), { startDate: '2026-01-11', endDate: '2026-01-13' })
})

test('parseSheetDateRange：連字號分隔(10/1-10/2，正式 Sheet 實測兩種分隔符都有出現)', () => {
  assert.deepEqual(parseSheetDateRange('10/1-10/2', 2026), { startDate: '2026-10-01', endDate: '2026-10-02' })
})

test('parseSheetDateRange：全形波浪號也接受', () => {
  assert.deepEqual(parseSheetDateRange('3/10～3/12', 2026), { startDate: '2026-03-10', endDate: '2026-03-12' })
})

test('parseSheetDateRange：單一日期(沒有範圍)，起訖日相同', () => {
  assert.deepEqual(parseSheetDateRange('5/1', 2026), { startDate: '2026-05-01', endDate: '2026-05-01' })
})

test('parseSheetDateRange：跨年(結束月份小於起始月份)，結束日期算下一年', () => {
  assert.deepEqual(parseSheetDateRange('12/30~1/2', 2026), { startDate: '2026-12-30', endDate: '2027-01-02' })
})

test('parseSheetDateRange：格式不符/空字串一律回傳 null，不會噴錯', () => {
  assert.equal(parseSheetDateRange('', 2026), null)
  assert.equal(parseSheetDateRange(undefined, 2026), null)
  assert.equal(parseSheetDateRange('目標', 2026), null) // 表頭防呆失效時可能混進來的髒資料
  assert.equal(parseSheetDateRange('1', 2026), null)
  assert.equal(parseSheetDateRange('13/1~13/5', 2026), null) // 月份不合法
})

test('parseSheetDateRange：容忍分隔符前後有空白', () => {
  assert.deepEqual(parseSheetDateRange(' 1/11 ~ 1/13 ', 2026), { startDate: '2026-01-11', endDate: '2026-01-13' })
})

test('parseSheetDateRange：結束日只有「日」沒有「月」的簡寫，沿用起始月份(正式 Sheet 2025 分頁有實際案例)', () => {
  assert.deepEqual(parseSheetDateRange('4/23~24', 2025), { startDate: '2025-04-23', endDate: '2025-04-24' })
  assert.deepEqual(parseSheetDateRange('5/13-15', 2025), { startDate: '2025-05-13', endDate: '2025-05-15' })
})

// 對應正式 Sheet「TS Attend 2026」實測抓到的第一列真實資料
const REAL_ROW = [
  'NRF Retail’s Big Show 2026 ', '已結束', '1/11~1/13', 'US', 'New York ,US', 'Retail',
  'Show Kit', '3m x 3m', '9', '1',
  '7,800', '7,800', '2,500', '2,500', '19,800', '19,800', '40,000', '1,000',
]

test('mapSheetRowToProject：正常一列資料完整對應到 App 既有的 project schema 欄位名稱', () => {
  const data = mapSheetRowToProject(REAL_ROW, 2026)
  assert.equal(data.name, 'NRF Retail’s Big Show 2026') // 前後空白已清掉
  assert.equal(data.type, 'tradeshow')
  assert.equal(data.startDate, '2026-01-11')
  assert.equal(data.endDate, '2026-01-13')
  assert.equal(data.office, 'US')
  assert.equal(data.location, 'New York ,US')
  assert.equal(data.showType, 'Retail')
  assert.equal(data.boothFormat, 'Show Kit')
  assert.equal(data.boothDimensions, '3m x 3m')
  assert.equal(data.boothSqm, 9)
  assert.equal(data.year, 2026)
  assert.equal(data.status, '已結束')
  assert.equal(data.currency, 'USD') // office=US 對應 OFFICE_CURRENCY
  assert.equal(data.rentLocal, 7800)
  assert.equal(data.rentUSD, 7800)
  assert.equal(data.decorLocal, 2500)
  assert.equal(data.decorUSD, 2500)
  assert.equal(data.prLocal, 19800)
  assert.equal(data.prUSD, 19800)
  assert.equal(data.visitors, 40000)
  assert.equal(data.exhibitors, 1000)
  // 明確不該出現的欄位(App 專屬、Sheet 沒有對應資料)
  assert.equal('assignments' in data, false)
  assert.equal('artworkDone' in data, false)
})

test('mapSheetRowToProject：沒有名稱的列回傳 null，不會產生沒有名字的秀展', () => {
  assert.equal(mapSheetRowToProject(['', '已結束', '1/11~1/13', 'US'], 2026), null)
  assert.equal(mapSheetRowToProject([undefined, '已結束', '1/11~1/13'], 2026), null)
})

test('parseTbdMonth：「11月待定」→ 該月 1 日到最後一天，標 dateTbd', () => {
  assert.deepEqual(parseTbdMonth('11月待定', 2027), { startDate: '2027-11-01', endDate: '2027-11-30', dateTbd: true })
  assert.deepEqual(parseTbdMonth('7月待定', 2027), { startDate: '2027-07-01', endDate: '2027-07-31', dateTbd: true })
  assert.deepEqual(parseTbdMonth(' 2 月 待定 ', 2028), { startDate: '2028-02-01', endDate: '2028-02-29', dateTbd: true }) // 閏年
  assert.deepEqual(parseTbdMonth('3月', 2027), { startDate: '2027-03-01', endDate: '2027-03-31', dateTbd: true })
  assert.equal(parseTbdMonth('9月TBD', 2027).startDate, '2027-09-01')
})

test('parseTbdMonth：不是「N月待定」的格式一律回傳 null', () => {
  assert.equal(parseTbdMonth('', 2027), null)
  assert.equal(parseTbdMonth(undefined, 2027), null)
  assert.equal(parseTbdMonth('待定', 2027), null)
  assert.equal(parseTbdMonth('13月待定', 2027), null)
  assert.equal(parseTbdMonth('0月待定', 2027), null)
  assert.equal(parseTbdMonth('1/10-1/12', 2027), null)
})

test('mapSheetRowToProject：「11月待定」的列不再被跳過，標 dateTbd，其餘欄位照常對應(正式 Sheet 的 ROBOT WORLD 2027)', () => {
  const data = mapSheetRowToProject(['ROBOT WORLD 2027', '提案通過', '11月待定', 'KR'], 2027)
  assert.equal(data.name, 'ROBOT WORLD 2027')
  assert.equal(data.office, 'KR')
  assert.equal(data.status, '提案通過')
  assert.equal(data.currency, 'KRW')
  assert.equal(data.startDate, '2027-11-01')
  assert.equal(data.endDate, '2027-11-30')
  assert.equal(data.dateTbd, true)
})

test('mapSheetRowToProject：日期確定的列 dateTbd 明確寫 false(待定轉確定時才會把旗標清掉)', () => {
  assert.equal(mapSheetRowToProject(['AIMEX 2027', '提案通過', '3/3-3/5', 'KR'], 2027).dateTbd, false)
})

test('mapSheetRowToProject：日期格式不合法的列回傳 null(例如表頭防呆失效時混進來的髒資料列)', () => {
  assert.equal(mapSheetRowToProject(['某秀展', '目標', '1', '4'], 2026), null)
})

test('mapSheetRowToProject：數字欄位是空字串時該欄位直接不寫入，不會變成 0 或 NaN(正式 Sheet 有實際案例)', () => {
  // 對應「EE intelligent Tech Con 2026」實測資料：rentUSD/decorUSD 欄位是空字串
  const row = [
    'EE intelligent Tech Con 2026', '進行中', '10/1-10/2', 'TW', 'Taipei, TW', 'Forum',
    'Counter Booth', '3m*1m', '3', '2',
    '136,773', '', '0', '', '160,000', '', '2,000 ', '100 ',
  ]
  const data = mapSheetRowToProject(row, 2026)
  assert.equal(data.rentLocal, 136773)
  assert.equal('rentUSD' in data, false) // 空字串 -> 不寫入這個欄位
  assert.equal(data.decorLocal, 0)
  assert.equal('decorUSD' in data, false)
  assert.equal(data.visitors, 2000) // 數字帶千分位逗號 + 尾端空白都要正確解析
  assert.equal(data.exhibitors, 100)
})

test('mapSheetRowToProject：地點欄位內有換行(正式 Sheet 有實際案例)會清成單行文字', () => {
  // 對應「SECON 2026」實測資料
  const row = ['SECON 2026', '已結束', '3/18~3/20', 'KR', 'Gyeonggi-do\n, KR', 'Security']
  const data = mapSheetRowToProject(row, 2026)
  assert.equal(data.location, 'Gyeonggi-do , KR')
})

test('mapSheetRowToProject：狀態欄位不限於 App 下拉選單的三個固定值，原樣保留(正式 Sheet 有 "PR Approved" 這種英文值)', () => {
  const row = ['embedded world 2027', 'PR Approved', '3/16-3/18', 'GM', 'Nuremberg, GM', 'Embedded']
  const data = mapSheetRowToProject(row, 2027)
  assert.equal(data.status, 'PR Approved')
})

test('mapSheetRowToProject：office 不在 OFFICE_CURRENCY 對照表裡(或空白)時，不寫入 currency 欄位，不會寫入 undefined', () => {
  const row = ['某秀展', '進行中', '1/1~1/2', '', '某地']
  const data = mapSheetRowToProject(row, 2026)
  assert.equal('currency' in data, false)
})

test('mapSheetRowToProject：跨年秀展(12月開始隔年1月結束)日期正確跨到隔年', () => {
  const row = ['跨年展', '進行中', '12/30~1/2', 'TW', '台北']
  const data = mapSheetRowToProject(row, 2026)
  assert.equal(data.startDate, '2026-12-30')
  assert.equal(data.endDate, '2027-01-02')
})

test('findSheetOrphans：網站有、Sheet 沒有的場次被找出來(Sheet 改名後舊名稱那筆)；名稱完全相同的不算', () => {
  const sheet = new Set(['CFMS 2027', 'CITE 2027'])
  const docs = [
    { id: 'a', name: 'CFMS 2027' },
    { id: 'b', name: 'CITE 2027' },
    { id: 'c', name: 'IOTE 2027' }, // Sheet 上已改名成別的
  ]
  assert.deepEqual(findSheetOrphans(docs, sheet).map(d => d.id), ['c'])
})

test('findSheetOrphans：名稱只差空白也算不同(跟同步比對的「名稱完全相同」一致，這種舊資料就是重複的那一筆)', () => {
  const sheet = new Set(['CFMS 2027'])
  assert.deepEqual(findSheetOrphans([{ id: 'a', name: 'CFMS 2027 ' }, { id: 'b', name: 'CFMS 2027' }], sheet).map(d => d.id), ['a'])
})

test('findSheetOrphans：沒資料、沒有名稱的文件不會噴錯也不會被當成孤兒', () => {
  assert.deepEqual(findSheetOrphans(undefined, new Set(['x'])), [])
  assert.deepEqual(findSheetOrphans([null, { id: 'z' }, { id: 'y', name: 5 }], new Set(['x'])), [])
  assert.deepEqual(findSheetOrphans([{ id: 'a', name: 'X' }], new Set()), [{ id: 'a', name: 'X' }])
})

// ── 改名辨識(真實案例：Sheet 把 Factory Innovation Week [Feb] 2027 改成 Factory Innovation Week 2027) ──
const doc = (id, name, o = {}) => ({ id, name, office: 'JP', startDate: '2027-02-17', endDate: '2027-02-19', ...o })
const row = (name, o = {}) => ({ name, office: 'JP', startDate: '2027-02-17', endDate: '2027-02-19', ...o })

test('showNameKey：忽略大小寫、全形、多餘空白、不可見字元、年份與頭尾符號', () => {
  const ZW = String.fromCharCode(0x200B) // 零寬空白
  const NL = String.fromCharCode(10) // 換行
  assert.equal(showNameKey('  Factory' + ZW + '  Innovation' + NL + 'Week 2027 '), 'factory innovation week')
  assert.equal(showNameKey('ＤＳＥＩ Germany - 2027'), 'dsei germany')
})

test('findRenameCandidate：Sheet 把「Factory Innovation Week [Feb] 2027」改名成「Factory Innovation Week 2027」→ 沿用舊的那一筆', () => {
  const old = doc('old', 'Factory Innovation Week [Feb] 2027')
  const sheetNames = new Set(['Factory Innovation Week 2027', '其他展'])
  const hit = findRenameCandidate(row('Factory Innovation Week 2027'), [old, doc('x', '其他展', { startDate: '2027-05-01', endDate: '2027-05-02' })], sheetNames)
  assert.equal(hit?.id, 'old')
})

test('findRenameCandidate：只差年份、或舊名稱含不可見字元，也認得出來', () => {
  const sheetNames = new Set(['DSEI Germany 2027'])
  assert.equal(findRenameCandidate(row('DSEI Germany 2027', { office: 'GM' }), [doc('a', 'DSEI Germany', { office: 'GM' })], sheetNames)?.id, 'a')
  assert.equal(findRenameCandidate(row('CFMS 2027'), [doc('b', 'CFMS' + String.fromCharCode(0x200B) + ' 2027 ')], new Set(['CFMS 2027']))?.id, 'b')
})

test('findRenameCandidate：日期不同、分公司不同、名稱無關、日期待定 → 不認(照舊新增，寧可多一筆也不誤併)', () => {
  const names = new Set(['Factory Innovation Week 2027'])
  const r = row('Factory Innovation Week 2027')
  assert.equal(findRenameCandidate(r, [doc('d', 'Factory Innovation Week [Feb] 2027', { startDate: '2027-02-18', endDate: '2027-02-20' })], names), null)
  assert.equal(findRenameCandidate(r, [doc('d', 'Factory Innovation Week [Feb] 2027', { office: 'US' })], names), null)
  assert.equal(findRenameCandidate(r, [doc('d', '完全不同的展覽')], names), null)
  assert.equal(findRenameCandidate({ ...r, dateTbd: true }, [doc('d', 'Factory Innovation Week [Feb] 2027')], names), null)
  assert.equal(findRenameCandidate(r, [doc('d', 'Factory Innovation Week [Feb] 2027', { dateTbd: true })], names), null)
})

test('findRenameCandidate：名稱還在 Sheet 上的文件、已被別列認走的文件，都不能被認成改名', () => {
  const r = row('Factory Innovation Week 2027')
  const old = doc('old', 'Factory Innovation Week [Feb] 2027')
  assert.equal(findRenameCandidate(r, [old], new Set(['Factory Innovation Week 2027', 'Factory Innovation Week [Feb] 2027'])), null)
  assert.equal(findRenameCandidate(r, [old], new Set(['Factory Innovation Week 2027']), new Set(['old'])), null)
})

test('findRenameCandidate：同時有兩筆符合就不確定，不認', () => {
  const names = new Set(['Factory Innovation Week 2027'])
  const hit = findRenameCandidate(row('Factory Innovation Week 2027'), [doc('a', 'Factory Innovation Week [Feb] 2027'), doc('b', 'Factory Innovation Week (Tokyo)')], names)
  assert.equal(hit, null)
})

test('findRenameCandidate：名稱太短、缺資料、沒有既有資料都回 null 不噴錯', () => {
  assert.equal(findRenameCandidate(row('AB'), [doc('a', 'AB 2027')], new Set(['AB'])), null)
  assert.equal(findRenameCandidate(null, [], new Set()), null)
  assert.equal(findRenameCandidate(row('X Show 2027'), undefined, new Set()), null)
  assert.equal(findRenameCandidate({ name: 'X Show 2027' }, [doc('a', 'X Show')], new Set()), null)
})

// ── 同名的多列(真實案例：Advanced Engineering (AES) 在 Ghent 5/26 與 Birmingham 11/3 各辦一場) ──
const aesNL = { name: 'Advanced Engineering (AES)', office: 'NL', startDate: '2027-05-26', endDate: '2027-05-27' }
const aesUK = { name: 'Advanced Engineering (AES)', office: 'UK', startDate: '2027-11-03', endDate: '2027-11-04' }

test('duplicateNameSet：找出同一個分頁裡名稱重複的列，null 列略過', () => {
  const dup = duplicateNameSet([aesNL, { name: 'DroneX' }, null, aesUK, { name: 'SIFER' }])
  assert.deepEqual([...dup], ['Advanced Engineering (AES)'])
  assert.equal(duplicateNameSet(undefined).size, 0)
})

test('pickExistingDoc：名稱唯一的列照舊用名稱對應文件(日期改了也對得到)', () => {
  const docs = [{ id: 'd1', name: 'DroneX', startDate: '2027-09-01' }]
  const hit = pickExistingDoc({ name: 'DroneX', startDate: '2027-09-28' }, docs, new Set())
  assert.equal(hit?.id, 'd1')
  assert.equal(pickExistingDoc({ name: 'SIFER', startDate: '2027-06-22' }, docs, new Set()), null)
})

test('pickExistingDoc：同名的兩列各自用「名稱 + 開始日期」對到自己的文件，不會互相覆蓋', () => {
  const dup = new Set(['Advanced Engineering (AES)'])
  const docs = [{ id: 'nl', ...aesNL }, { id: 'uk', ...aesUK }]
  assert.equal(pickExistingDoc(aesNL, docs, dup)?.id, 'nl')
  assert.equal(pickExistingDoc(aesUK, docs, dup)?.id, 'uk')
})

test('pickExistingDoc：同名的兩列、網站只有其中一場 → 對得到的更新，另一列對不到(= 新增一筆)', () => {
  const dup = new Set(['Advanced Engineering (AES)'])
  const docs = [{ id: 'uk', ...aesUK }] // 網站原本只有被蓋成 UK 11/3 的那一份
  assert.equal(pickExistingDoc(aesUK, docs, dup)?.id, 'uk')
  assert.equal(pickExistingDoc(aesNL, docs, dup), null)
})

test('pickExistingDoc：已被別列認走的文件不會再被認領', () => {
  const dup = new Set(['X Show'])
  const docs = [{ id: 'a', name: 'X Show', startDate: '2027-01-01' }]
  assert.equal(pickExistingDoc({ name: 'X Show', startDate: '2027-01-01' }, docs, dup, new Set(['a'])), null)
  assert.equal(pickExistingDoc({ name: 'X Show', startDate: '2027-01-01' }, docs, new Set(), new Set(['a'])), null)
})

test('pickExistingDoc：沒有資料不噴錯', () => {
  assert.equal(pickExistingDoc({ name: 'A', startDate: '2027-01-01' }, undefined, undefined), null)
})

test('findSheetOrphans：同名的列，網站上同名卻沒被任何列對到的舊文件也算孤兒；有對到的不算', () => {
  const dupNames = new Set(['Advanced Engineering (AES)'])
  const sheet = new Set(['Advanced Engineering (AES)', 'DroneX'])
  const docs = [
    { id: 'nl', name: 'Advanced Engineering (AES)' }, { id: 'uk', name: 'Advanced Engineering (AES)' },
    { id: 'old', name: 'Advanced Engineering (AES)' }, { id: 'dx', name: 'DroneX' },
  ]
  const orphans = findSheetOrphans(docs, sheet, { dupNames, touchedIds: new Set(['nl', 'uk', 'dx']) })
  assert.deepEqual(orphans.map(d => d.id), ['old'])
})

test('findSheetOrphans：沒傳同名資訊時行為不變(只看名稱)', () => {
  const docs = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
  assert.deepEqual(findSheetOrphans(docs, new Set(['A'])).map(d => d.id), ['b'])
})
