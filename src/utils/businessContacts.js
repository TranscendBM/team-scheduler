export const OFFICES = ['LA', 'MD', 'GM', 'NL', 'UK', 'JP', 'KR', 'BJ', 'SH', 'SZ', 'HK']
export const TAIWAN_DEPARTMENTS = ['SD1', 'SD2', 'SD3', 'SD4', 'SD5']

export const CONTACT_KINDS = {
  'general-manager': '總經理',
  'deputy-general-manager': '副總經理',
  'department-director': '處長',
  'marketing-contact': '行銷窗口',
  'sales-group': '業務群組信箱',
  'marketing-group': '行銷群組信箱',
}

const OFFICE_SLOTS = { 'general-manager': 1, 'marketing-contact': 3, 'sales-group': 2 }
export const TAIWAN_GROUP_KINDS = ['sales-group', 'marketing-group']
export const TAIWAN_EXECUTIVE_KINDS = ['general-manager', 'deputy-general-manager']
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

export function contactKinds(office) {
  return office === 'TW' ? [...TAIWAN_EXECUTIVE_KINDS, 'department-director', ...TAIWAN_GROUP_KINDS] : Object.keys(OFFICE_SLOTS)
}

export function availableOfficeSlot(office, kind, contacts, departments = []) {
  const occupied = new Set(contacts.map(contact => contact.id))
  if (office === 'TW') {
    const id = TAIWAN_EXECUTIVE_KINDS.includes(kind) && departments.length === 0 ? `TW-${kind}-1`
      : kind === 'department-director' && departments.length === 1 && TAIWAN_DEPARTMENTS.includes(departments[0])
        ? `TW-${departments[0]}-director` : null
    return id && !occupied.has(id) ? id : null
  }
  if (!OFFICES.includes(office) || !Object.hasOwn(OFFICE_SLOTS, kind)) return null
  for (let slot = 1; slot <= OFFICE_SLOTS[kind]; slot++) {
    const id = `${office}-${kind}-${slot}`
    if (!occupied.has(id)) return id
  }
  return null
}

export function normalizeContact({ office, kind, name, email, departments }) {
  const normalizedName = name.trim()
  const normalizedEmail = email.trim()
  if (!(office === 'TW' || OFFICES.includes(office)) || !contactKinds(office).includes(kind)) {
    throw new Error('請選擇有效的分公司與聯絡類別。')
  }
  if (!normalizedName || normalizedName.length > 100) throw new Error('請輸入姓名或群組名稱（最多 100 字）。')
  if (normalizedEmail.length > 254 || !EMAIL.test(normalizedEmail)) throw new Error('請輸入一個有效的 Email。')
  if (office === 'TW' && kind === 'department-director'
    && (departments.length !== 1 || !TAIWAN_DEPARTMENTS.includes(departments[0]))) {
    throw new Error('處長信箱只能指定一個部門。')
  }
  return {
    office, kind, name: normalizedName, email: normalizedEmail,
    departments: office === 'TW' && !TAIWAN_EXECUTIVE_KINDS.includes(kind)
      ? TAIWAN_DEPARTMENTS.filter(d => departments.includes(d)) : [],
  }
}

export function matchesContact(contact, search) {
  const fields = [contact.office, CONTACT_KINDS[contact.kind], contact.name, contact.email, ...contact.departments]
  if (contact.office === 'TW') {
    fields.push('台灣 外銷通路')
    if (TAIWAN_GROUP_KINDS.includes(contact.kind) && contact.departments.length === 0) fields.push(...TAIWAN_DEPARTMENTS, '通用')
  }
  const searchable = fields.join(' ').toLowerCase()
  return search.trim().toLowerCase().split(/\s+/).every(term => searchable.includes(term))
}

export function copyableEmails(contacts) {
  const seen = new Set()
  const addresses = []
  for (const contact of contacts) {
    const email = typeof contact?.email === 'string' ? contact.email.trim() : ''
    const key = email.toLowerCase()
    if (!EMAIL.test(email) || seen.has(key)) continue
    seen.add(key)
    addresses.push(email)
  }
  return addresses.join('; ')
}
