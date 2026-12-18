import { describe, expect, it } from 'vitest'
import { CHANGELOG_REG, NEW_VERSION_REG, OLD_VERSION_REG } from '../src/consts'

describe('reg', () => {
  describe(':NEW_VERSION_REG & OLD_VERSION_REG', () => {
    it('版本号无修改', () => {
      const text = `
      - "version": "1.0.0",
      + "version": "1.0.0"
      `
      const oldVersion = text.match(OLD_VERSION_REG)?.[1]
      const newVersion = text.match(NEW_VERSION_REG)?.[1]
      expect(oldVersion === '1.0.0').toBe(true)
      expect(newVersion === '1.0.0').toBe(true)
      expect(oldVersion === newVersion).toBe(true)
    })

    it('版本号有修改，带换行的格式', () => {
      const text = `
- "version": "1.0.0",
+ "version": "1.0.1",
`
      const oldVersion = text.match(OLD_VERSION_REG)?.[1]
      const newVersion = text.match(NEW_VERSION_REG)?.[1]
      expect(oldVersion === '1.0.0').toBe(true)
      expect(newVersion === '1.0.1').toBe(true)
      expect(oldVersion === newVersion).toBe(false)
    })

    it('版本号有修改,无换行格式', () => {
      const text = `\n-  "version": "1.0.0",\n+  "version": "1.0.1",`
      const oldVersion = text.match(OLD_VERSION_REG)?.[1]
      const newVersion = text.match(NEW_VERSION_REG)?.[1]
      expect(oldVersion === '1.0.0').toBe(true)
      expect(newVersion === '1.0.1').toBe(true)
      expect(oldVersion === newVersion).toBe(false)
    })
    it('新版本版本号带beta', () => {
      const text = `\n-  "version": "1.0.0",\n+  "version": "1.0.1.beta",`
      const oldVersion = text.match(OLD_VERSION_REG)?.[1]
      const newVersion = text.match(NEW_VERSION_REG)?.[1]
      expect(oldVersion === '1.0.0').toBe(true)
      expect(newVersion === '1.0.1.beta').toBe(true)
      expect(oldVersion === newVersion).toBe(false)
    })
    it('新版本版本号带beta.1', () => {
      const text = `\n-  "version": "1.0.0",\n+  "version": "1.0.1.beta.1",`
      const oldVersion = text.match(OLD_VERSION_REG)?.[1]
      const newVersion = text.match(NEW_VERSION_REG)?.[1]
      expect(oldVersion === '1.0.0').toBe(true)
      expect(newVersion === '1.0.1.beta.1').toBe(true)
      expect(oldVersion === newVersion).toBe(false)
    })
  })

  describe(':CHANGELOG_REG', () => {
    it('支持半角和全角冒号', () => {
      expect(CHANGELOG_REG.exec('- fix(Button): 修复问题')?.slice(1)).toEqual(['fix', 'Button', '修复问题'])
      expect(CHANGELOG_REG.exec('- fix(Button)：修复问题')?.slice(1)).toEqual(['fix', 'Button', '修复问题'])
      expect(CHANGELOG_REG.exec('- fix：修复问题')?.slice(1)).toEqual(['fix', undefined, '修复问题'])
    })

    it('支持全角括号包裹 scope', () => {
      expect(CHANGELOG_REG.exec('- fix（仪表盘）：修复深色模式下内环进度条底色过暗的问题')?.slice(1)).toEqual([
        'fix',
        '仪表盘',
        '修复深色模式下内环进度条底色过暗的问题',
      ])
    })
  })
})
