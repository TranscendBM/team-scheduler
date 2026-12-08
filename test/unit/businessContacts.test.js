import { describe, it, expect } from 'vitest'
import {
  OFFICES, TAIWAN_DEPARTMENTS, availableOfficeSlot, contactKinds,
  normalizeContact, matchesContact, copyableEmails,
} from '../../src/utils/businessContacts.js'

const sales = { office: 'TW', kind: 'sales-group', name: '外銷業務', email: 'Sales@example.com', departments: ['SD2', 'SD4'] }

describe('業務聯絡簿', () => {
  it('涵蓋 11 個海外分公司與 SD1–SD5，台灣有主管與原本兩種群組信箱', () => {
    expect(OFFICES).toEqual(['LA', 'MD', 'GM', 'NL', 'UK', 'JP', 'KR', 'BJ', 'SH', 'SZ', 'HK'])
    expect(TAIWAN_DEPARTMENTS).toEqual(['SD1', 'SD2', 'SD3', 'SD4', 'SD5'])
    expect(contactKinds('TW')).toEqual(['general-manager', 'deputy-general-manager', 'department-director', 'sales-group', 'marketing-group'])
  })

  it('台灣 7 個主管信箱各有固定且唯一的席位，群組格式維持不變', () => {
    for (const department of TAIWAN_DEPARTMENTS) {
      const id = `TW-${department}-director`
      expect(availableOfficeSlot('TW', 'department-director', [], [department])).toBe(id)
      expect(availableOfficeSlot('TW', 'department-director', [{ id }], [department])).toBeNull()
    }
    for (const kind of ['general-manager', 'deputy-general-manager']) {
      const id = `TW-${kind}-1`
      expect(availableOfficeSlot('TW', kind, [])).toBe(id)
      expect(availableOfficeSlot('TW', kind, [{ id }])).toBeNull()
    }
    expect(normalizeContact({ ...sales, kind: 'department-director', departments: ['SD2'] }).departments).toEqual(['SD2'])
    expect(() => normalizeContact({ ...sales, kind: 'department-director' })).toThrow('一個部門')
    expect(normalizeContact({ ...sales, kind: 'deputy-general-manager' }).departments).toEqual([])
    expect(normalizeContact(sales)).toEqual(sales)
  })

  it('各海外分公司最多 1 位總經理、3 位行銷窗口與 2 個業務群組信箱', () => {
    for (const [kind, limit] of [['general-manager', 1], ['marketing-contact', 3], ['sales-group', 2]]) {
      const filled = Array.from({ length: limit }, (_, i) => ({ id: `LA-${kind}-${i + 1}` }))
      expect(availableOfficeSlot('LA', kind, filled)).toBeNull()
      expect(availableOfficeSlot('LA', kind, filled.slice(0, -1))).toBe(`LA-${kind}-${limit}`)
      expect(availableOfficeSlot('MD', kind, filled)).toBe(`MD-${kind}-1`)
    }
  })

  it('驗證單一 Email 與各區允許的類別，整理台灣的部門選擇', () => {
    expect(normalizeContact({ ...sales, name: ' 外銷業務 ', departments: ['SD4', 'SD2', 'SD2'] })).toEqual(sales)
    expect(() => normalizeContact({ ...sales, office: 'LA', kind: 'marketing-group' })).toThrow()
    expect(() => normalizeContact({ ...sales, email: 'a@example.com, b@example.com' })).toThrow()
    expect(() => normalizeContact({ ...sales, email: 'a@example.com\nb@example.com' })).toThrow()
  })

  it('可搜尋部門、類別、名稱和 Email；台灣共用信箱可由任一 SD 部門找到', () => {
    expect(matchesContact(sales, 'SD2 業務 SALES@')).toBe(true)
    expect(matchesContact(sales, 'SD1')).toBe(false)
    expect(matchesContact({ ...sales, departments: [] }, '台灣 SD1')).toBe(true)
    expect(matchesContact(sales, '不存在')).toBe(false)
  })

  it('台灣及海外的個人和群組信箱以 Outlook 分號格式合併，大小寫不同也去重', () => {
    expect(copyableEmails([
      { ...sales, office: 'LA', kind: 'general-manager', email: 'la@example.com' },
      sales,
      { ...sales, office: 'NL', email: ' sales@example.com ' },
      { ...sales, kind: 'department-director', departments: ['SD2'], email: 'sd2@example.com' },
      { ...sales, kind: 'marketing-group', email: 'marketing@example.com' },
    ])).toBe('la@example.com; Sales@example.com; sd2@example.com; marketing@example.com')
  })

  it('沒有收件人時回傳空字串，不輸出空白或不合法的地址', () => {
    expect(copyableEmails([])).toBe('')
    expect(copyableEmails([{ email: '' }, {}, { email: 'not an address' }, { email: 'x@example.com;y@example.com' }])).toBe('')
    expect(copyableEmails([{ email: 'one@example.com' }, { email: '' }])).toBe('one@example.com')
  })
})
