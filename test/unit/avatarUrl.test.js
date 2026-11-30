import { describe, it, expect } from 'vitest'
import { normalizeAvatarUrl, MAX_AVATAR_URL_LENGTH } from '../../src/utils/avatarUrl.js'

describe('normalizeAvatarUrl', () => {
  it('空白或沒填 → 通過，網址為空字串(代表不使用連結)', () => {
    expect(normalizeAvatarUrl('')).toEqual({ ok: true, url: '' })
    expect(normalizeAvatarUrl('   ')).toEqual({ ok: true, url: '' })
    expect(normalizeAvatarUrl(undefined)).toEqual({ ok: true, url: '' })
  })
  it('https 的 .glb 網址通過，前後空白去掉，大小寫副檔名、帶版本參數都可以', () => {
    expect(normalizeAvatarUrl('  https://assets.example.com/avatars/tingwei.glb ').url).toBe('https://assets.example.com/avatars/tingwei.glb')
    expect(normalizeAvatarUrl('https://a.com/x/Tingwei.GLB?v=2')).toMatchObject({ ok: true })
  })
  it('http、非網址、其他副檔名、帶帳號密碼一律拒絕', () => {
    expect(normalizeAvatarUrl('http://a.com/x.glb').ok).toBe(false)
    expect(normalizeAvatarUrl('not a url').ok).toBe(false)
    expect(normalizeAvatarUrl('https://a.com/x.png').ok).toBe(false)
    expect(normalizeAvatarUrl('https://a.com/x.glb.exe').ok).toBe(false)
    expect(normalizeAvatarUrl('https://user:pw@a.com/x.glb').ok).toBe(false)
    expect(normalizeAvatarUrl('javascript:alert(1)//x.glb').ok).toBe(false)
    expect(normalizeAvatarUrl('data:text/html,x.glb').ok).toBe(false)
  })
  it('副檔名只出現在參數裡不算(必須是路徑結尾)', () => {
    expect(normalizeAvatarUrl('https://a.com/download?file=x.glb').ok).toBe(false)
  })
  it('太長的網址拒絕', () => {
    expect(normalizeAvatarUrl('https://a.com/' + 'a'.repeat(MAX_AVATAR_URL_LENGTH) + '.glb').ok).toBe(false)
  })
  it('拒絕時有給錯誤訊息', () => {
    expect(normalizeAvatarUrl('http://a.com/x.glb').error).toContain('https')
  })
})
