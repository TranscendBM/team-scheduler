import { useEffect, useRef, useState } from 'react'
import Icon from '../components/Icon'
import { useNavigate, useParams } from 'react-router-dom'
import { collection, addDoc, getDoc, doc, serverTimestamp } from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage'
import { httpsCallable } from 'firebase/functions'
import { db, storage, functions } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { REGIONS, DOC_TYPES, MAX_ATTACHMENT_MB, MAX_ATTACHMENT_COUNT } from '../utils/requestConstants'
import { attachmentKey, markRemoved, unmarkRemoved, keptAttachments, removedAttachments } from '../utils/attachmentDraft'
import { getSafeAttachmentUrl, resolveSafeAttachmentPath } from '../utils/attachmentUrl'
import { URGENT_LEAD_DAYS, dateStr, toLocalDateStr, leadDays, isAutoUrgent } from '../utils/requestUrgency'
import { createUploadTracker, uploadAttachments, submitNewRequest, resolveUnfinished, safeStorageFileName, pendingUploadState, describeUploadError } from '../utils/requestUpload'

// 所有「寫入附件清單」都由可信後端處理(見 functions/requestUploads.js)：新需求只能以空清單建立，完成回填、取消、確認、編輯(新增/移除/替換)都走 callable；
// 客戶端不能自己寫 attachments 或歸零 pendingAttachments，也不自己刪已引用的檔案或刪未完成的需求
const completeAttachmentsFn = httpsCallable(functions, 'completeRequestAttachments')
const cancelUploadFn = httpsCallable(functions, 'cancelRequestUpload')
const confirmSubmissionFn = httpsCallable(functions, 'confirmRequestSubmission')
const editRequestFn = httpsCallable(functions, 'editRequest')
const MAX_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024
const empty = { urgent: false, region: '', projectName: '', docTypes: [], dueDate: '', description: '' }

export default function RequestNewPage() {
  const { user, email } = useAuth()
  const navigate = useNavigate()
  const { id: editId } = useParams() // /request/edit/:id 進來時有值
  const [form, setForm] = useState(empty)
  const [files, setFiles] = useState([])                 // 新選的檔案
  const [existingAtts, setExistingAtts] = useState([])   // 編輯模式:既有附件(這份清單本身不會因為使用者按「移除」而變動)
  const [removedKeys, setRemovedKeys] = useState([])     // 使用者標記要移除的既有附件(storagePath/url) —— 只是草稿狀態，還沒真的刪檔
  const [loading, setLoading] = useState(!!editId)
  const [blocked, setBlocked] = useState('')             // 編輯被拒原因
  const [saving, setSaving] = useState(false)
  const [uploadMsg, setUploadMsg] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  // 上一次送出失敗、而且連取消也失敗時，留下來的 { id, storagePaths }。下一次送出前先請後端處理它(取消，或確認其實已完成)，
  // 處理不掉就停下來，不會再建立第二筆(避免重試產生重複需求)。
  const leftoverRef = useRef(null)
  // 發稿時間 = 提交日(新需求是今天；編輯舊需求沿用當初提交日，不會因為改交期而重新起算)
  const [publishDate, setPublishDate] = useState(() => dateStr(new Date()))
  const autoUrgent = isAutoUrgent(publishDate, form.dueDate)
  const gapDays = leadDays(publishDate, form.dueDate)

  // 編輯模式:載入既有需求
  useEffect(() => {
    if (!editId || !email) return
    getDoc(doc(db, 'requests', editId)).then(snap => {
      if (!snap.exists()) { setBlocked('找不到這筆需求'); setLoading(false); return }
      const r = snap.data()
      if (r.submittedBy !== email) { setBlocked('只能編輯自己送出的需求'); setLoading(false); return }
      if (r.status !== 'pending') { setBlocked('此需求已審核(已指派或駁回),無法再編輯。如需調整請聯絡主管。'); setLoading(false); return }
      // 新需求的附件還沒存完(pendingAttachments > 0)：主管暫時不能審核。這裡不能存，不然會一直鎖著；
      // 太久沒完成(關掉分頁或斷線)的話，在「我的需求」可以刪除這筆未完成的需求再重新送出。
      if (pendingUploadState(r, Date.now()) !== 'none') { setBlocked('這筆需求的附件還沒上傳完成，暫時不能編輯。請回「我的需求」查看；如果是上次上傳中斷，可以刪除後重新送出。'); setLoading(false); return }
      setForm({
        urgent: !!r.urgent, region: r.region || '', projectName: r.projectName || '',
        docTypes: r.docTypes || [], dueDate: r.dueDate || '', description: r.description || '',
      })
      setPublishDate(toLocalDateStr(r.createdAt) || dateStr(new Date()))
      setExistingAtts(r.attachments || [])
      setRemovedKeys([])
      setLoading(false)
    }).catch(e => { setBlocked('讀取失敗：' + (e.code || e.message)); setLoading(false) })
  }, [editId, email])

  function toggleDocType(t) {
    setForm(f => ({
      ...f,
      docTypes: f.docTypes.includes(t) ? f.docTypes.filter(x => x !== t) : [...f.docTypes, t],
    }))
  }

  function onFilesPicked(e) {
    setError('')
    const picked = Array.from(e.target.files || [])
    const tooBig = picked.find(f => f.size > MAX_BYTES)
    if (tooBig) {
      setError(`「${tooBig.name}」超過 ${MAX_ATTACHMENT_MB}MB 上限`)
      e.target.value = ''
      return
    }
    setFiles(prev => {
      const kept = keptAttachments(existingAtts, removedKeys)
      const names = new Set([...prev.map(f => f.name), ...kept.map(a => a.name)])
      const fresh = picked.filter(f => !names.has(f.name))
      const room = Math.max(0, MAX_ATTACHMENT_COUNT - prev.length - kept.length)
      if (fresh.length > room) setError(`附件最多 ${MAX_ATTACHMENT_COUNT} 個，超過的檔案沒有加入；可以把多個檔案壓縮成一個再上傳`)
      return [...prev, ...fresh.slice(0, room)]
    })
    e.target.value = ''
  }

  const removeFile = (name) => setFiles(prev => prev.filter(f => f.name !== name))

  // 點「移除」只是標記草稿狀態，不會立刻刪 Storage 檔案 —— 使用者可能接著按「取消」離開頁面、
  // 或送出時 Firestore 更新失敗，這兩種情況都不該把檔案刪掉(Firestore 那邊還在引用它)。
  // 真正的刪除動作留到 handleSubmit 裡 Firestore 更新成功「之後」才做。
  const removeExisting = (att) => setRemovedKeys(prev => markRemoved(prev, att))
  // 使用者反悔，把標記移除的附件加回來
  const restoreExisting = (att) => setRemovedKeys(prev => unmarkRemoved(prev, att))

  // 上傳這次選的檔案。tracker 記錄「這次真的寫進 Storage 的物件」(uploadBytes 一成功就記，早於取下載連結)，
  // 後面任何一步失敗都由呼叫端 tracker.cleanup() 一次清掉；編輯時原本就有的附件不在 tracker 裡，不會被刪到。
  function uploadFiles(requestId, tracker) {
    return uploadAttachments({
      files,
      tracker,
      makePath: (file, i) => `attachments/${requestId}/${safeStorageFileName(file.name, i)}`,
      storageApi: {
        upload: (path, file) => uploadBytes(ref(storage, path), file),
        getUrl: (path) => getDownloadURL(ref(storage, path)),
      },
      onProgress: (i, file) => setUploadMsg(`上傳附件 ${i + 1}/${files.length}：${file.name}`),
    })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    if (!form.region) { setError('請選擇地區'); return }
    if (!form.projectName.trim()) { setError('請填寫專案名稱'); return }
    if (form.docTypes.length === 0) { setError('請至少勾選一個稿件類型'); return }
    if (!form.dueDate) { setError('請選擇交期'); return }
    setSaving(true)
    // 上一次失敗留下的未完成需求：先請後端處理(取消；取消被拒時確認是不是這次提交其實已經完成)，處理不掉就停下來(不再多建一筆)
    if (leftoverRef.current) {
      const left = leftoverRef.current
      const r = await resolveUnfinished({ id: left.id, storagePaths: left.storagePaths, cancel: (id) => cancelUploadFn({ requestId: id }), confirm: (id, storagePaths) => confirmSubmissionFn({ requestId: id, storagePaths }).then((x) => x.data) })
      if (r.state === 'completed') { // 上一次其實已經完成(回應遺失)，確認過是同一次提交，不要再建第二筆
        leftoverRef.current = null
        setDone(true)
        setTimeout(() => navigate('/my-requests'), 1200)
        return
      }
      if (r.state === 'cancelled' || r.state === 'gone') {
        leftoverRef.current = null
      } else {
        console.error('處理上一次失敗留下的未完成需求失敗', r)
        setError('上一次送出失敗留下了一筆未完成的需求，目前無法處理：' + describeUploadError(r.error) + ' 請稍後再按一次送出，或到「我的需求」查看；若一直失敗請通知主管。')
        setSaving(false)
        return
      }
    }
    const fields = {
      urgent: form.urgent || autoUrgent, // 發稿到交期不滿 7 天一律自動標示為急件
      region: form.region,
      projectName: form.projectName.trim(),
      docTypes: form.docTypes,
      dueDate: form.dueDate,
      description: form.description.trim(),
    }
    const newTracker = (id) => createUploadTracker(id, (path) => deleteObject(ref(storage, path)))

    if (editId) {
      // 編輯：新上傳的檔案先放到 attachments/{id}/ (客戶端能寫的位置)，再呼叫後端 editRequest：
      // 欄位與附件(新增、移除、替換)在同一個交易裡寫入；後端驗證並複製檔案，附件清單只有後端能寫。
      // 任何一步失敗，原附件與欄位都不變；這次上傳的檔案由 tracker 清掉(只記這次上傳的，既有附件完全不動)。
      // expected = 載入時看到的附件路徑，後端用它偵測另一個視窗先改過附件(整個放棄，不覆蓋對方)。
      const tracker = newTracker(editId)
      try {
        const uploaded = await uploadFiles(editId, tracker)
        setUploadMsg('儲存中…')
        const pathOf = (a) => resolveSafeAttachmentPath(a, editId)
        const removed = removedAttachments(existingAtts, removedKeys).map(pathOf).filter(Boolean)
        const payload = { requestId: editId, fields }
        if (uploaded.length > 0 || removed.length > 0) {
          payload.attachments = {
            expected: existingAtts.map(pathOf).filter(Boolean),
            remove: removed,
            add: uploaded.map(({ name, storagePath }) => ({ name, storagePath })),
          }
        }
        await editRequestFn(payload)
        setDone(true)
        setTimeout(() => navigate('/my-requests'), 1200)
      } catch (e) {
        console.error(e)
        const { failed } = await tracker.cleanup()
        if (failed.length > 0) console.error('回收上傳失敗的附件時發生錯誤(可能留下孤兒檔案)', failed)
        setError('更新失敗：' + friendlyError(e))
        setSaving(false)
        setUploadMsg('')
      }
      return
    }

    // 新需求:先建立(pendingAttachments = 要上傳的檔數，附件存好之前主管/代理人不能審核)→ 上傳 → 呼叫後端完成回填。
    // 任何一步失敗都請後端取消(先取得取消權、再清這次上傳的檔案、最後刪需求)，見 submitNewRequest。
    const result = await submitNewRequest({
      fileCount: files.length,
      createRequest: async (pending) => (await addDoc(collection(db, 'requests'), {
        ...fields,
        attachments: [],
        pendingAttachments: pending,
        submittedBy: email,
        submittedByName: user?.displayName || email,
        status: 'pending',
        createdAt: serverTimestamp(),
      })).id,
      // 只記路徑(確保都在這筆需求的資料夾底下)；刪檔案由後端取消流程負責，客戶端不刪
      makeTracker: (id) => createUploadTracker(id, async () => {}),
      uploadAll: (id, tracker) => uploadFiles(id, tracker),
      complete: (id, uploaded) => {
        setUploadMsg('儲存中…')
        return completeAttachmentsFn({ requestId: id, attachments: uploaded.map(({ name, storagePath }) => ({ name, storagePath })) })
      },
      cancel: (id) => cancelUploadFn({ requestId: id }),
      confirm: (id, storagePaths) => confirmSubmissionFn({ requestId: id, storagePaths }).then((x) => x.data),
    })
    if (result.ok) {
      setDone(true)
      setTimeout(() => navigate('/my-requests'), 1200)
      return
    }
    console.error(result.error)
    if (result.leftover) {
      console.error('取消未完成的需求失敗(需求保留，下一次送出會先處理它)', result.cancelError)
      leftoverRef.current = result.leftover // 下一次送出會先處理它，不會再多建一筆
    }
    if (result.unresolvedRequestId) {
      // 取消被拒(已完成或已審核)，但無法確認是這次提交完成的：不當成功、不重複建立
      setError('送出時發生錯誤，而且無法確認這筆需求是否已經送出。請先到「我的需求」查看，沒有看到再重新送出。')
      setSaving(false)
      setUploadMsg('')
      return
    }
    // 取消沒有清乾淨：明確顯示「清理未完成」(不是已取消)，需求保留，下一次送出會先處理它而不是另建一筆
    if (result.cleanupIncomplete) {
      setError('送出失敗：' + friendlyError(result.error) + '　清理未完成：' + describeUploadError(result.cancelError))
    } else {
      setError('送出失敗：' + friendlyError(result.error))
    }
    setSaving(false)
    setUploadMsg('')
  }

  const friendlyError = (e) => (e?.details?.code ? describeUploadError(e) : (e?.code || e?.message))

  if (loading) return <div className="p-8 text-gray-500 text-sm">載入中…</div>

  if (blocked) {
    return (
      <div className="p-4 sm:p-8">
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-8 text-center">
          <div className="text-4xl mb-3"><Icon name="lock" bare /></div>
          <p className="text-sm text-amber-700">{blocked}</p>
          <button onClick={() => navigate('/my-requests')}
            className="mt-4 text-sm text-blue-600 hover:underline">回我的需求</button>
        </div>
      </div>
    )
  }

  if (done) {
    return (
      <div className="p-4 sm:p-8">
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-8 text-center">
          <div className="text-4xl mb-3"><Icon name="done" bare /></div>
          <h2 className="text-lg font-semibold text-emerald-800">{editId ? '需求已更新' : '需求已送出'}</h2>
          <p className="text-sm text-emerald-600 mt-1">狀態：待審核，正在前往「我的需求」…</p>
        </div>
      </div>
    )
  }

  const inputCls = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-200 focus:border-blue-400 outline-none'

  return (
    <div className="p-4 sm:p-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-1">{editId ? '編輯設計需求' : '提交設計需求'}</h1>
      <p className="text-sm text-gray-500 mb-6">
        {editId ? '需求仍在「待審核」狀態,可修改內容;審核後即無法編輯' : '送出後會進入主管審核,狀態預設為「待審核」'}
      </p>

      <form onSubmit={handleSubmit} className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm space-y-5">
        {/* 發稿類型 / 急件 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">發稿類型</label>
          <label className="flex items-center gap-2 text-sm text-gray-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 cursor-pointer">
            <input type="checkbox" checked={form.urgent || autoUrgent} disabled={autoUrgent}
              onChange={e => setForm(f => ({ ...f, urgent: e.target.checked }))} />
            <span><Icon name="flame" />急件</span>
            <span className="text-xs text-amber-600">
              {autoUrgent
                ? `（發稿到交期僅 ${Math.max(gapDays, 0)} 天，不滿 ${URGENT_LEAD_DAYS} 天，系統已自動標示為急件）`
                : `（發稿到交期不滿 ${URGENT_LEAD_DAYS} 天會自動標示為急件；其他情況需要趕件也可自行勾選）`}
            </span>
          </label>
        </div>

        {/* 地區 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">地區 <span className="text-red-500">*</span></label>
          <select value={form.region} onChange={e => setForm(f => ({ ...f, region: e.target.value }))} className={inputCls}>
            <option value="">請選擇地區…</option>
            {REGIONS.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>

        {/* 專案名稱 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">專案名稱 <span className="text-red-500">*</span></label>
          <input type="text" value={form.projectName}
            onChange={e => setForm(f => ({ ...f, projectName: e.target.value }))}
            className={inputCls} placeholder="區域_案名_類型，ex: LA_FathersDay_Banner" />
        </div>

        {/* 稿件類型（可複選） */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">稿件類型（可複選）<span className="text-red-500">*</span></label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {DOC_TYPES.map(t => (
              <label key={t}
                className={`flex items-center gap-2 text-sm rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                  form.docTypes.includes(t) ? 'border-blue-400 bg-blue-50 text-blue-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                }`}>
                <input type="checkbox" checked={form.docTypes.includes(t)} onChange={() => toggleDocType(t)} />
                {t}
              </label>
            ))}
          </div>
        </div>

        {/* 交期 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">交期 <span className="text-red-500">*</span></label>
          <input type="date" value={form.dueDate}
            onChange={e => setForm(f => ({ ...f, dueDate: e.target.value }))} className={inputCls} />
          <p className="text-xs text-gray-500 mt-1">
            發稿日 {publishDate}{gapDays !== null && `，距交期 ${gapDays} 天`}{autoUrgent && <span className="text-red-500 font-medium">（急件）</span>}
          </p>
        </div>

        {/* 需求簡述 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">需求簡述</label>
          <textarea value={form.description} rows={3}
            onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            className={inputCls}
            placeholder="如果是既有稿件修稿，請加註原設計師" />
        </div>

        {/* 上傳提案 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">上傳提案</label>
          <label className="flex items-center justify-center gap-2 border border-dashed border-gray-300 rounded-lg p-4 text-sm text-gray-500 bg-gray-50 hover:bg-gray-100 cursor-pointer transition-colors">
            <span><Icon name="clip" />點此選擇檔案（可多選）</span>
            <input type="file" multiple className="hidden"
              accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.key,.pages,.numbers,image/*"
              onChange={onFilesPicked} />
          </label>
          <p className="text-xs text-gray-500 mt-1">簡報 / 試算表 / Word / PDF，單檔上限 {MAX_ATTACHMENT_MB}MB，最多 {MAX_ATTACHMENT_COUNT} 個</p>
          {(existingAtts.length > 0 || files.length > 0) && (
            <ul className="mt-2 space-y-1">
              {existingAtts.map(a => {
                const isRemoved = removedKeys.includes(attachmentKey(a))
                const safeUrl = getSafeAttachmentUrl(a, editId)
                return (
                  <li key={attachmentKey(a)}
                    className={`flex items-center justify-between text-xs rounded-lg px-3 py-1.5 ${isRemoved ? 'bg-red-50 text-red-300' : 'bg-gray-100 text-gray-600'}`}>
                    {isRemoved ? (
                      <span className="truncate line-through"><Icon name="file-text" />{a.name}（將於儲存後移除）</span>
                    ) : safeUrl ? (
                      <a href={safeUrl} target="_blank" rel="noreferrer noopener" className="truncate hover:underline"><Icon name="file-text" />{a.name}（已上傳）</a>
                    ) : (
                      <span className="truncate text-red-400" title="連結驗證失敗"><Icon name="file-text" />{a.name}（連結無效）</span>
                    )}
                    {isRemoved ? (
                      <button type="button" onClick={() => restoreExisting(a)} className="text-blue-400 hover:text-blue-600 ml-2">復原</button>
                    ) : (
                      <button type="button" onClick={() => removeExisting(a)} className="text-gray-500 hover:text-red-500 ml-2">移除</button>
                    )}
                  </li>
                )
              })}
              {files.map(f => (
                <li key={f.name} className="flex items-center justify-between text-xs bg-blue-50 text-blue-700 rounded-lg px-3 py-1.5">
                  <span className="truncate"><Icon name="file-text" />{f.name}（{(f.size / 1024 / 1024).toFixed(2)}MB）</span>
                  <button type="button" onClick={() => removeFile(f.name)} className="text-blue-400 hover:text-red-500 ml-2">移除</button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="text-xs text-gray-500">提交人：{user?.displayName || email}（自動帶入）</div>

        {error && <p className="text-sm text-red-500">{error}</p>}
        {saving && uploadMsg && <p className="text-sm text-blue-500">{uploadMsg}</p>}

        <div className="flex gap-2">
          <button type="submit" disabled={saving}
            className="flex-1 bg-blue-600 text-white py-2.5 rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors">
            {saving ? (editId ? '更新中…' : '送出中…') : (editId ? '儲存變更' : '送出需求')}
          </button>
          {editId && (
            <button type="button" onClick={() => navigate('/my-requests')}
              className="px-5 py-2.5 rounded-lg text-sm text-gray-500 hover:bg-gray-100">取消</button>
          )}
        </div>
      </form>
    </div>
  )
}
