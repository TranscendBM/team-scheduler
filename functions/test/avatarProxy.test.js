// 3D 頭像中繼的網址白名單測試(純函式，不連網路)。這個 endpoint 是公開的，白名單是唯一的防線：
// 一旦放寬就會變成能抓任意網站的通用代理(SSRF)，所以每種繞過手法都要有測試。
import test from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedAvatarUrl } from '../index.js'

const OK = 'https://www.transcend-info.com/pr/download/elvis/3d/tingwei.glb'

test('白名單資料夾底下的 https .glb 通過，帶 ?v= 版本號也可以', () => {
  assert.equal(isAllowedAvatarUrl(OK), OK)
  assert.equal(isAllowedAvatarUrl(OK + '?v=2'), OK + '?v=2')
  assert.ok(isAllowedAvatarUrl('https://WWW.transcend-info.com/pr/download/elvis/3d/Sub/Ecco.GLB'))
})

test('非 https、其他網站、其他資料夾一律拒絕', () => {
  assert.equal(isAllowedAvatarUrl(OK.replace('https', 'http')), null)
  assert.equal(isAllowedAvatarUrl('https://example.com/pr/download/elvis/3d/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/other/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/x.glb'), null)
})

test('用主機名稱混淆的繞過手法拒絕(子網域、@、port、帳號密碼)', () => {
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com.evil.com/pr/download/elvis/3d/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com@evil.com/pr/download/elvis/3d/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://user:pw@www.transcend-info.com/pr/download/elvis/3d/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com:8443/pr/download/elvis/3d/x.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://evil.com/#@www.transcend-info.com/pr/download/elvis/3d/x.glb'), null)
})

test('路徑穿越(../、%2e、%2f、反斜線)拒絕', () => {
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/../../secret.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/%2e%2e/%2e%2e/secret.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/..%2fsecret.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/..%5csecret.glb'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/..' + String.fromCharCode(92) + 'secret.glb'), null)
})

test('副檔名不是 .glb、#fragment、空值、亂碼一律拒絕', () => {
  assert.equal(isAllowedAvatarUrl(OK.replace('.glb', '.html')), null)
  assert.equal(isAllowedAvatarUrl(OK + '.exe'), null)
  assert.equal(isAllowedAvatarUrl('https://www.transcend-info.com/pr/download/elvis/3d/x?f=a.glb'), null)
  assert.equal(isAllowedAvatarUrl(OK + '#x'), null)
  assert.equal(isAllowedAvatarUrl(''), null)
  assert.equal(isAllowedAvatarUrl(undefined), null)
  assert.equal(isAllowedAvatarUrl(['a', 'b']), null)
  assert.equal(isAllowedAvatarUrl('not a url'), null)
  assert.equal(isAllowedAvatarUrl('javascript:alert(1)'), null)
  assert.equal(isAllowedAvatarUrl('file:///etc/passwd'), null)
})
