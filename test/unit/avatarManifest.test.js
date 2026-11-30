import { describe, it, expect } from 'vitest'
import { resolveGlbKey, glbUrl, EMPTY_MANIFEST } from '../../src/utils/avatarManifest.js'

const manifest = { v: 4, glb: ['ashley_lin', 'tingwei'], aliases: { tingwei135: 'tingwei' } }

describe('resolveGlbKey', () => {
  it('信箱前綴直接在清單裡 → 該檔名', () => {
    expect(resolveGlbKey(['ashley_lin'], manifest)).toBe('ashley_lin')
  })
  it('別名(登入 Gmail 前綴)對到同一個檔名', () => {
    expect(resolveGlbKey(['tingwei135'], manifest)).toBe('tingwei')
  })
  it('一個人有多個信箱：第一個找得到的為準，找不到的略過', () => {
    expect(resolveGlbKey(['nobody', 'tingwei135'], manifest)).toBe('tingwei')
  })
  it('都找不到 / 沒資料 / 清單空 → 空字串，不會當掉', () => {
    expect(resolveGlbKey(['nobody'], manifest)).toBe('')
    expect(resolveGlbKey([], manifest)).toBe('')
    expect(resolveGlbKey(undefined, manifest)).toBe('')
    expect(resolveGlbKey(['ashley_lin'], undefined)).toBe('')
    expect(resolveGlbKey(['ashley_lin'], EMPTY_MANIFEST)).toBe('')
  })
  it('別名指到不存在的檔 → 視為沒有(避免載入不存在的模型)', () => {
    expect(resolveGlbKey(['x'], { v: 1, glb: [], aliases: { x: 'ghost' } })).toBe('')
  })
})

describe('glbUrl', () => {
  it('網址帶版本號，換模型時瀏覽器才不會用到舊快取', () => {
    expect(glbUrl('tingwei', manifest)).toBe('/avatars/tingwei.glb?v=4')
    expect(glbUrl('tingwei', undefined)).toBe('/avatars/tingwei.glb?v=0')
  })
})

import { personModelUrl } from '../../src/utils/avatarManifest.js'

describe('personModelUrl', () => {
  const m = { v: 5, glb: ['ashley_lin', 'tingwei'], aliases: { tingwei135: 'tingwei' } }
  it('自己填的連結優先', () => {
    expect(personModelUrl({ avatarUrl: 'https://a.com/x.glb', email: 'ashley_lin@x.com' }, null, m)).toBe('https://a.com/x.glb')
  })
  it('沒填連結 → 用公司信箱前綴對專案內清單', () => {
    expect(personModelUrl({ email: 'Ashley_Lin@transcend-info.com' }, null, m)).toBe('/avatars/ashley_lin.glb?v=5')
  })
  it('公司信箱對不到，用登入 Gmail(別名)對得到', () => {
    expect(personModelUrl({ email: 'tingwei_x@x.com' }, { id: 'tingwei135@gmail.com', notifyEmail: 'tingwei_x@x.com' }, m)).toBe('/avatars/tingwei.glb?v=5')
  })
  it('都對不到 → 空字串', () => {
    expect(personModelUrl({ email: 'nobody@x.com' }, null, m)).toBe('')
    expect(personModelUrl(undefined, undefined, m)).toBe('')
  })
})
