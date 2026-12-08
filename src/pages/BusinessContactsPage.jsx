import { useEffect, useId, useRef, useState } from 'react'
import { collection, deleteDoc, doc, onSnapshot, runTransaction, setDoc, updateDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import {
  OFFICES, TAIWAN_DEPARTMENTS, CONTACT_KINDS, contactKinds, availableOfficeSlot,
  TAIWAN_GROUP_KINDS, TAIWAN_EXECUTIVE_KINDS,
  normalizeContact, matchesContact, copyableEmails,
} from '../utils/businessContacts'

const COLLECTION = 'businessContacts'
const INPUT = 'w-full min-w-0 rounded-lg border border-gray-300 px-3 py-2 text-sm'
const BUTTON = 'rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50'
const HEAD = 'px-3 py-2 font-semibold text-gray-700'
const CELL = 'px-3 py-2 text-gray-700'
const emptyDraft = (office, kind = office === 'TW' ? 'sales-group' : contactKinds(office)[0], departments = []) =>
  ({ office, kind, name: '', email: '', departments })

function ContactTable({ title, groups, editable, busy, onCopy, onEdit, onDelete }) {
  const headingId = useId()
  if (!groups.length) return null
  return (
    <section className="min-w-0 space-y-2">
      <h2 id={headingId} className="font-semibold text-gray-900">{title}</h2>
      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white" tabIndex={0} role="region" aria-label={`${title}表格`}>
        {/* 隱藏的絕對定位 caption 可能脫離內容捲動容器；用可見標題為表格命名。 */}
        <table aria-labelledby={headingId} className="w-full min-w-[580px] text-left text-sm">
          <thead className="bg-gray-100">
            <tr>
              <th className={HEAD} scope="col">職務／類別</th>
              <th className={HEAD} scope="col">姓名／群組</th>
              <th className={HEAD} scope="col">Email</th>
              <th className={HEAD} scope="col">適用部門</th>
              <th className={HEAD} scope="col">操作</th>
            </tr>
          </thead>
          {groups.map(group => (
            <tbody key={group.label} className="divide-y divide-gray-100 border-t border-gray-200">
              <tr className="bg-blue-50">
                <th className={HEAD} colSpan={5} scope="rowgroup">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>{group.label}</span>
                    <div className="flex flex-wrap gap-2">
                      {group.records.length > 1 && <button type="button" className={BUTTON}
                        onClick={() => onCopy(copyableEmails(group.records))}
                        aria-label={`複製 ${group.label} 表格所列的 Email`}>複製本組 Email</button>}
                      {editable && group.onAdd && <button type="button" className={BUTTON} disabled={busy}
                        onClick={group.onAdd} aria-label={`${group.label}：${group.addLabel}`}>{group.addLabel}</button>}
                    </div>
                  </div>
                </th>
              </tr>
              {group.rows.map(({ label, contact, key, onAdd }) => (
                <tr key={key} className="hover:bg-gray-50">
                  <th className={`${CELL} whitespace-nowrap font-medium`} scope="row">{label}</th>
                  <td className={`${CELL} min-w-24 break-words`}>{contact?.name || '尚未填寫'}</td>
                  <td className={`${CELL} min-w-40 break-all`}>{contact?.email || '—'}</td>
                  <td className={CELL}>{contact?.departments.length ? contact.departments.join('、')
                    : contact?.office === 'TW' && TAIWAN_GROUP_KINDS.includes(contact.kind) ? 'SD1–SD5 共用' : '—'}</td>
                  <td className={CELL}>
                    <div className="flex flex-wrap gap-1.5">
                      {contact ? <>
                        <button type="button" className={BUTTON} onClick={() => onCopy(copyableEmails([contact]))}
                          aria-label={`複製 ${contact.name} 的 Email`}>複製</button>
                        {editable && <>
                          <button type="button" className={BUTTON} disabled={busy} onClick={() => onEdit(contact)} aria-label={`編輯 ${contact.name}`}>編輯</button>
                          <button type="button" className={`${BUTTON} text-red-700`} disabled={busy} onClick={() => onDelete(contact)} aria-label={`移除 ${contact.name}`}>移除</button>
                        </>}
                      </> : editable && onAdd && <button type="button" className={BUTTON} disabled={busy}
                        onClick={onAdd} aria-label={`新增 ${label} 信箱`}>新增信箱</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  )
}

export default function BusinessContactsPage() {
  const { isManager } = useAuth()
  const [contacts, setContacts] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [manualCopy, setManualCopy] = useState('')
  const nameInput = useRef(null)
  const editorKey = draft?.id || (draft && [draft.office, draft.kind, ...draft.departments].join(':'))

  useEffect(() => {
    if (editorKey) nameInput.current?.focus()
  }, [editorKey])

  useEffect(() => onSnapshot(
    collection(db, COLLECTION),
    snapshot => {
      setContacts(snapshot.docs.map(item => ({ ...item.data(), id: item.id })))
      setLoadError(false)
      setLoading(false)
    },
    () => {
      setContacts([])
      setLoadError(true)
      setLoading(false)
    },
  ), [])

  const ordered = [...contacts].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || a.id.localeCompare(b.id))
  const allRecipients = copyableEmails(ordered)
  const notify = (text, error = false) => setNotice({ text, error })

  async function copy(recipients) {
    if (!recipients) return
    try {
      await navigator.clipboard.writeText(recipients)
      setManualCopy('')
      notify(`已複製 ${recipients.split('; ').length} 個 Email，可貼到 Outlook 收件人欄。`)
    } catch {
      setManualCopy(recipients)
      notify('瀏覽器不允許自動複製，請選取下方的收件人清單後手動複製。', true)
    }
  }

  async function save(event) {
    event.preventDefault()
    if (!isManager || busy || loadError || !draft) return
    setNotice(null)
    let data
    try {
      data = normalizeContact(draft)
    } catch (error) {
      notify(error.message, true)
      return
    }
    setBusy(true)
    try {
      const ref = draft.id && doc(db, COLLECTION, draft.id)
      if (ref) {
        await updateDoc(ref, data)
      } else if (data.office === 'TW' && TAIWAN_GROUP_KINDS.includes(data.kind)) {
        await setDoc(doc(db, COLLECTION, `TW-${doc(collection(db, COLLECTION)).id}`), data)
      } else {
        await runTransaction(db, async transaction => {
          const slot = availableOfficeSlot(data.office, data.kind, contacts, data.departments)
          if (!slot) throw new Error('slot-full')
          const target = doc(db, COLLECTION, slot)
          if ((await transaction.get(target)).exists()) throw new Error('slot-full')
          transaction.set(target, data)
        })
      }
      setDraft(null)
      notify('聯絡資料已儲存。')
    } catch (error) {
      notify(error.message === 'slot-full' ? '這個類別已滿，或有同仁先存好了。請確認清單後再試。' : '儲存失敗，請稍後再試。', true)
    } finally {
      setBusy(false)
    }
  }

  async function remove(contact) {
    if (!isManager || busy || loadError || !window.confirm(`確定從聯絡簿移除「${contact.name}」？`)) return
    setBusy(true)
    setNotice(null)
    try {
      await deleteDoc(doc(db, COLLECTION, contact.id))
      if (draft?.id === contact.id) setDraft(null)
      notify('已移除聯絡資料。')
    } catch {
      notify('移除失敗，請稍後再試。', true)
    } finally {
      setBusy(false)
    }
  }

  function edit(contact) {
    setDraft(contact)
    setNotice(null)
  }

  function makeGroup(office, label, slots, onAdd, addLabel) {
    const records = ordered.filter(contact => contact.office === office)
    const query = search.trim().toLowerCase()
    const showAll = !query || label.toLowerCase().includes(query) || office.toLowerCase() === query
      || (office === 'TW' && '台灣外銷通路'.includes(query))
    const rows = slots.flatMap(({ kind, department }) => {
      const slotLabel = department ? `${department} 處長` : CONTACT_KINDS[kind]
      const items = records.filter(contact => contact.kind === kind && (!department || contact.departments.includes(department)))
      const showSlot = showAll || slotLabel.toLowerCase().includes(query)
      const visible = items.filter(contact => showSlot || matchesContact(contact, search))
      if (items.length) return visible.map(contact => ({ label: slotLabel, contact, key: contact.id }))
      if (!showSlot) return []
      const hasFixedSlot = office === 'TW' && (TAIWAN_EXECUTIVE_KINDS.includes(kind) || !!department)
      return [{ label: slotLabel, key: department || kind,
        onAdd: hasFixedSlot ? () => edit(emptyDraft(office, kind, department ? [department] : [])) : null }]
    })
    return rows.length ? { label, rows, records: rows.map(row => row.contact).filter(Boolean), onAdd, addLabel } : null
  }

  const overseas = OFFICES.map(office => makeGroup(office, office, contactKinds(office).map(kind => ({ kind })),
    () => edit(emptyDraft(office)), '新增聯絡方式')).filter(Boolean)
  const taiwan = [
    makeGroup('TW', '主管信箱', [
      ...TAIWAN_EXECUTIVE_KINDS.map(kind => ({ kind })),
      ...TAIWAN_DEPARTMENTS.map(department => ({ kind: 'department-director', department })),
    ]),
    makeGroup('TW', '群組信箱', TAIWAN_GROUP_KINDS.map(kind => ({ kind })), () => edit(emptyDraft('TW')), '新增群組信箱'),
  ].filter(Boolean)
  const tableActions = { editable: isManager, busy, onCopy: copy, onEdit: edit, onDelete: remove }

  return (
    <div className="min-w-0 space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">業務聯絡簿</h1>
        <p className="mt-1 text-sm text-gray-600">查找海外分公司窗口及台灣外銷通路的主管與群組信箱。</p>
      </div>
      {isManager && draft && !loadError && (
        <form onSubmit={save} className="space-y-3 rounded-xl border border-blue-200 bg-white p-4">
          <h2 className="font-semibold text-gray-900">{draft.id ? '編輯' : '新增'}聯絡方式 · {draft.office === 'TW' ? '台灣外銷通路' : draft.office}</h2>
          <fieldset disabled={busy} className="grid min-w-0 gap-3 lg:grid-cols-3">
            <label className="space-y-1 text-sm">類別
              <select className={INPUT} value={draft.kind}
                disabled={!!draft.id || (draft.office === 'TW' && !TAIWAN_GROUP_KINDS.includes(draft.kind))}
                onChange={e => setDraft({ ...draft, kind: e.target.value })}>
                {(draft.office !== 'TW' ? contactKinds(draft.office)
                  : TAIWAN_GROUP_KINDS.includes(draft.kind) ? TAIWAN_GROUP_KINDS : [draft.kind])
                  .map(kind => <option key={kind} value={kind}>{kind === 'department-director'
                    ? `${draft.departments[0]} 處長` : CONTACT_KINDS[kind]}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-sm">姓名或群組名稱
              <input ref={nameInput} className={INPUT} required maxLength={100} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="space-y-1 text-sm">Email
              <input className={INPUT} type="email" required maxLength={254} value={draft.email} onChange={e => setDraft({ ...draft, email: e.target.value })} />
            </label>
            {draft.office === 'TW' && TAIWAN_GROUP_KINDS.includes(draft.kind) && (
              <fieldset className="min-w-0 lg:col-span-3">
                <legend className="mb-2 text-sm text-gray-700">適用部門（不選表示 SD1–SD5 共用）</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {TAIWAN_DEPARTMENTS.map(department => (
                    <label key={department} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={draft.departments.includes(department)} onChange={e =>
                        setDraft({ ...draft, departments: e.target.checked
                          ? [...draft.departments, department]
                          : draft.departments.filter(item => item !== department) })} />
                      {department}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={`${BUTTON} border-blue-300 text-blue-700`} disabled={busy}>{busy ? '儲存中…' : '儲存'}</button>
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setDraft(null)}>取消</button>
          </div>
        </form>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="block w-full max-w-md space-y-1 text-sm font-medium text-gray-700">
          搜尋聯絡資料
          <input className={INPUT} type="search" placeholder="輸入分公司、部門、姓名或 Email" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <div>
          <button type="button" disabled={loading || loadError || !allRecipients} onClick={() => copy(allRecipients)}
            aria-describedby="copy-all-hint" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            複製全部 Email
          </button>
          <p id="copy-all-hint" className="mt-1 text-xs text-gray-600">含海外與台灣，不受搜尋影響，可貼到 Outlook。</p>
        </div>
      </div>
      {notice && <p role={notice.error ? 'alert' : 'status'} className={notice.error ? 'text-sm text-red-700' : 'text-sm text-blue-700'}>{notice.text}</p>}
      {manualCopy && !loadError && <label className="block space-y-1 text-sm">
        Outlook 收件人清單
        <textarea className={INPUT} rows={3} readOnly value={manualCopy} onFocus={e => e.currentTarget.select()} />
      </label>}
      {loading ? <p role="status" className="text-sm text-gray-600">讀取聯絡簿中…</p>
        : loadError ? <p role="alert" className="text-sm text-red-700">無法讀取聯絡簿，請確認權限或重新整理。</p>
        : <>
          <ContactTable title="海外分公司" groups={overseas} {...tableActions} />
          <ContactTable title="台灣外銷通路" groups={taiwan} {...tableActions} />
          {!overseas.length && !taiwan.length && <p className="text-sm text-gray-600">找不到符合條件的聯絡資料。</p>}
        </>}
    </div>
  )
}
