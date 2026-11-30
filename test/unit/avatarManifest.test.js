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
