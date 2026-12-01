// 疑似重複的場次/專案偵測(純函式，只讀、不改任何資料)。
//
// 為什麼會重複：秀展由 Google Sheet 每 30 分鐘同步，比對方式是「類型 + 年份 + 名稱完全相同」。
// Sheet 上把名稱改掉(例如 DSEI Germany → DSEI Germany 2027)，或名稱多了空白、換行、不可見字元，就會新增一筆新的，
// 舊名稱那一筆留在網站上(只被標成 sheetMissing，不刪除)。手動新增時沒有檢查，也可能重複。
//
// 判斷依據(同年才比)：
//   名稱相同   = 忽略大小寫、全形半形、多餘空白、換行、零寬字元與其他不可見字元之後完全相同
//   只差年份   = 把名稱裡的年份(2027 等)拿掉後相同，例如「DSEI Germany」與「DSEI Germany 2027」
//   名稱互包含 = 一個名稱包含另一個(各至少 4 個字)，而且開始/結束日期與分公司都相同(信心最低)
//   信心 high = 名稱相同或只差年份，且開始日期相同；medium = 同上但開始日期不同；low = 名稱互包含
import { isProjectClosed } from './badges'
import { isSheetRemoved } from './tradeshowStats'

// 零寬字元、方向控制字元、軟連字號、BOM 等看不見的字元
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g
// 控制字元(0~31、127：含換行、定位字元)
const CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`, 'g')

// 整理名稱：NFKC(全形→半形、NBSP/全形空白→空白)、去掉不可見字元、換行與定位字元當空白、連續空白合成一個、去頭尾
export function cleanName(name) {
  return String(name ?? '').normalize('NFKC').replace(INVISIBLE, '')
    .replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
}
export const normalizeName = (name) => cleanName(name).toLowerCase()

// 再把年份拿掉(2027 這種四位數)，頭尾的符號也去掉：「DSEI Germany - 2027」→「dsei germany」
export function nameKey(name) {
  return normalizeName(name).replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ')
    .replace(/^[\s\-–—_:：,，.、/]+|[\s\-–—_:：,，.、/]+$/g, '').trim()
}

// 名稱本身有多餘空白、換行或不可見字元(整理後跟原本不一樣)
export const hasHiddenChars = (name) => typeof name === 'string' && name !== cleanName(name)

// 這筆資料「算哪一年」：年份欄位與開始日期的年份都算(新增時年份欄預設是今年，常常忘了改成展期那一年，
// 所以兩邊只要有一個年份相同就當同年比對)
const yearsOf = (p) => [Number(p?.year), Number(String(p?.startDate || '').slice(0, 4))].filter(Boolean)
const sameYear = (a, b) => yearsOf(a).some(y => yearsOf(b).includes(y))
const LEVEL_RANK = { low: 1, medium: 2, high: 3 }
export const LEVEL_LABEL = { high: '很可能重複', medium: '可能重複', low: '請留意' }

// 兩筆是否疑似重複 → null | { level, reasons: [] }
export function matchPair(a, b) {
  if (!a || !b) return null
  if (!sameYear(a, b)) return null
  const na = normalizeName(a.name), nb = normalizeName(b.name)
  if (!na || !nb) return null
  const sameStart = !!a.startDate && a.startDate === b.startDate
  const sameEnd = !!a.endDate && a.endDate === b.endDate
  // 兩筆都是 Google Sheet 上「還在」的獨立一列、開始日期又不同：Sheet 自己就把它們當成兩場(例如 Advanced Engineering (AES)
  // 在 Ghent 與 Birmingham 各辦一場)，不是重複。Sheet 改名留下的舊那筆有 sheetMissing，所以仍會被抓到。
  if (a.source === 'google-sheet' && b.source === 'google-sheet' && !a.sheetMissing && !b.sheetMissing && !sameStart) return null
  const reasons = []
  let level = null
  const ka = nameKey(a.name), kb = nameKey(b.name)
  if (na === nb) {
    level = sameStart ? 'high' : 'medium'
    reasons.push('名稱相同(忽略大小寫、多餘空白、換行與不可見字元)')
  } else if (ka && ka === kb) {
    level = sameStart ? 'high' : 'medium'
    reasons.push(`名稱只差年份(「${cleanName(a.name)}」與「${cleanName(b.name)}」)`)
  } else if (ka.length >= 4 && kb.length >= 4 && (ka.includes(kb) || kb.includes(ka)) && sameStart && sameEnd
    && (!a.office || !b.office || a.office === b.office)) {
    level = 'low'
    reasons.push(`名稱互相包含(「${cleanName(a.name)}」與「${cleanName(b.name)}」)，而且開始、結束日期都相同`)
  }
  if (!level) return null
  reasons.push(sameStart ? `開始日期相同(${a.startDate})` : `開始日期不同(${a.startDate || '未填'} / ${b.startDate || '未填'})`)
  if (hasHiddenChars(a.name) || hasHiddenChars(b.name)) reasons.push('其中一筆名稱含有多餘空白、換行或不可見字元')
  return { level, reasons }
}

const sourceLabel = (p) => (p.source === 'google-sheet' ? 'Google Sheet 同步' : '手動建立')

// 全部資料裡的疑似重複分組(只看 tradeshow；其他類型請先自行過濾)。
// → [{ key, level, reasons, items: [{ project, sourceLabel, hiddenChars }] }]，信心高的在前
export function findDuplicateGroups(projects) {
  const list = (projects || []).filter(p => p && p.type === 'tradeshow')
  const parent = list.map((_, i) => i)
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const pairInfo = []
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const m = matchPair(list[i], list[j])
      if (!m) continue
      parent[find(i)] = find(j)
      pairInfo.push({ i, ...m })
    }
  }
  const byRoot = new Map()
  list.forEach((_, i) => { const r = find(i); byRoot.set(r, [...(byRoot.get(r) || []), i]) })
  const groups = []
  for (const idxs of byRoot.values()) {
    if (idxs.length < 2) continue
    const infos = pairInfo.filter(p => idxs.includes(p.i))
    const reasons = [...new Set(infos.flatMap(p => p.reasons))]
    const level = infos.reduce((best, p) => (LEVEL_RANK[p.level] > LEVEL_RANK[best] ? p.level : best), 'low')
    const items = idxs.map(i => list[i])
      .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || '') || String(a.name).localeCompare(String(b.name)))
      .map(p => ({ project: p, sourceLabel: sourceLabel(p), hiddenChars: hasHiddenChars(p.name) }))
    // Sheet 同步標了「Sheet 已沒有」的那一筆，通常就是 Sheet 改名後網站留下的舊名稱
    const missing = items.filter(it => it.project.sheetMissing)
    if (missing.length > 0 && missing.length < items.length) {
      reasons.push(`「${missing.map(it => cleanName(it.project.name)).join('」「')}」已被同步標記為「Google Sheet 已經沒有」，通常是 Sheet 上把名稱改掉後，網站留下的舊名稱那一筆`)
    }
    groups.push({ key: items.map(it => it.project.id).join('|'), level, reasons, items })
  }
  return groups.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]
    || (a.items[0].project.startDate || '').localeCompare(b.items[0].project.startDate || ''))
}

// 新增時：這筆候選資料跟既有資料像不像(依名稱、年份、日期)。candidate 要有 name、year、startDate、endDate、office；
// existing 是同類型的既有資料；excludeId 編輯時排除自己。→ [{ project, level, reasons }]，信心高的在前
export function findPossibleDuplicates(candidate, existing, { excludeId } = {}) {
  if (!candidate || !String(candidate.name || '').trim()) return []
  return (existing || [])
    .filter(p => p && p.id !== excludeId)
    .map(p => ({ project: p, ...(matchPair(candidate, p) || {}) }))
    .filter(m => m.level)
    .sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level])
}

// 這一組重複對統計與紀念章的影響(只是估算說明，不會改任何資料)：
//   extraShows            場次統計、「已報名」數會多算幾場(同一組只該算 1 場；Google Sheet 已刪除的那筆本來就不計入統計，不算多算)
//   excludedFromStats     已經不計入統計的筆數(Sheet 已刪除、且原本是 Sheet 同步來的)
//   doubleAssigned        在 2 筆以上都有指派的同仁(人名 id)
//   duplicateBadgePeople  這些同仁裡，會因為 2 筆以上都已結案而拿到重複紀念章的人(一個專案一枚章)
export function duplicateImpact(group, today) {
  const projects = group.items.map(it => it.project)
  const count = (list) => {
    const c = new Map()
    for (const p of list) for (const id of new Set((p.assignments || []).map(a => a.personId).filter(Boolean))) c.set(id, (c.get(id) || 0) + 1)
    return [...c].filter(([, n]) => n >= 2).map(([id]) => id)
  }
  return {
    extraShows: Math.max(0, projects.filter(p => !isSheetRemoved(p)).length - 1),
    excludedFromStats: projects.filter(isSheetRemoved).length,
    doubleAssigned: count(projects),
    duplicateBadgePeople: count(projects.filter(p => isProjectClosed(p, today))),
  }
}
