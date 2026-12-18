import type { Tokens } from 'marked'
import type { PullRequestData, ReleasePackage } from '../src/types'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { flutter_pull_request_files, merged_pull_request_files, merged_pull_request_files2, merged_pull_request_files3, pull_request_data, pull_request_files } from '../fixtures/pull_request_data'
import {
  buildReleaseComments,
  extractChangelog,
  extractReleaseLog,
  extractReleaseLogs,
  getChangelogFilePath,
  getConfiguredPackages,
  getInputPkgs,
  getPackages,
  getPullRequestReleaseDirs,
  getSingleManifestPath,
  getStashChangelog,
  getSyncPackages,
  isExtractPRLog,
  parseMarkdown,
  pascalCase,
  renderChangelogMarkdown,
  stashPackageChangelog,
  syncChangelog,
} from '../src/utils/common'

describe('utils', () => {
  it('getInputPkgs supports comma and multiline formats', () => {
    process.env.INPUT_PACKAGES = 'pkg-a,pkg-b\npkg-c\r\n\npkg-d'

    try {
      expect(getInputPkgs()).toEqual(['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d'])
    }
    finally {
      delete process.env.INPUT_PACKAGES
    }
  })

  it('parseMarkdown', () => {
    const list = parseMarkdown('### 📝 更新日志')
    const data = list[0] as Tokens.Heading
    expect(list.length).toBe(1)
    expect(data.type).toBe('heading')
    expect(data.depth).toBe(3)
    expect(data.text).toBe('📝 更新日志')
  })

  describe('pascalCase', () => {
    it('t 开头的组件名仅固定开头 T 为大写，其余保持原样', () => {
      expect(pascalCase('TActionSheet')).toBe('TActionSheet')
      expect(pascalCase('tActionSheet')).toBe('TActionSheet')
      expect(pascalCase('TQRCode')).toBe('TQRCode')
    })

    it('带分隔符的 scope 仍按 PascalCase 转换', () => {
      expect(pascalCase('t-action-sheet')).toBe('TActionSheet')
      expect(pascalCase('T-ACTION-SHEET')).toBe('TActionSheet')
      expect(pascalCase('action-sheet')).toBe('ActionSheet')
      expect(pascalCase('button')).toBe('Button')
    })

    it('保留既有特例', () => {
      expect(pascalCase('qrcode')).toBe('QRCode')
      expect(pascalCase('use-count-down')).toBe('useCountDown')
      expect(pascalCase('useCountDown')).toBe('useCountDown')
    })
  })

  it('getPackages', () => {
    const packages = getPackages('fixtures/repo1')
    expect(packages.length).toBe(3)
    expect(packages[0].name).toBe('pkg-a')
    expect(packages[0].relativeDir).toBe('packages/pkg-a')
    expect(packages[1].name).toBe('pkg-b')
    expect(packages[1].relativeDir).toBe('packages/pkg-b')
    expect(packages[2].name).toBe('pkg-c')
    expect(packages[2].relativeDir).toBe('packages/pkg-c')
  })
  describe('isExtractPRLog', () => {
    it('labels 包含 skip-changelog', () => {
      const prData: PullRequestData = JSON.parse(JSON.stringify(pull_request_data))
      prData.labels = [{
        id: 1,
        node_id: '123',
        name: 'skip-changelog',
        url: 'q3',
        color: '123',
        default: true,
        description: '123',
      }]
      expect(isExtractPRLog(prData)).toBe(false)
    })
    it('发布版本PR，release/ 开头', () => {
      const prData: PullRequestData = JSON.parse(JSON.stringify(pull_request_data))
      prData.head.ref = 'release/1.0.0'
      expect(isExtractPRLog(prData)).toBe(false)
    })
    it('pr body 申明不纳入 Changelog', () => {
      const prData: PullRequestData = JSON.parse(JSON.stringify(pull_request_data))
      prData.body = '### 📝 更新日志 \n\n - [x] 本条 PR 不需要纳入 Changelog'
      expect(isExtractPRLog(prData)).toBe(false)
    })
    it('pr user type 是 Bot', () => {
      const prData: PullRequestData = JSON.parse(JSON.stringify(pull_request_data))
      prData.user.type = 'Bot'
      expect(isExtractPRLog(prData)).toBe(false)
    })
    it('正常PR 数据', () => {
      expect(isExtractPRLog(pull_request_data)).toBe(true)
    })
  })

  describe('extractChangelog', () => {
    it('repo1 pkg-b是私有包，不收集日志', () => {
      const packages = getPackages('fixtures/repo1')
      expect(packages.length).toBe(3)
      expect(packages[0].relativeDir).toBe('packages/pkg-a')
      expect(packages[1].relativeDir).toBe('packages/pkg-b')
      const body = readFileSync('fixtures/pull_request_body/pr_body1.md', 'utf8').replaceAll('\n', '\r\n')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      expect(log).toMatchSnapshot()
    })

    it('repo2 无私有包', () => {
      const packages = getPackages('fixtures/repo2')
      expect(packages.length).toBe(3)
      expect(packages[0].relativeDir).toBe('packages/pkg-a')
      expect(packages[1].relativeDir).toBe('packages/pkg-b')
      expect(packages[2].relativeDir).toBe('packages/pkg-c')
      const body = readFileSync('fixtures/pull_request_body/pr_body1.md', 'utf8').replaceAll('\n', '\r\n')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      expect(log).toMatchSnapshot()
    })

    it('all 日志应用到所有包', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body4.md', 'utf8')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      expect(log).toMatchSnapshot()
    })

    it('all 日志只分发给 body 中显式出现的包，缺少 heading 的包不获得 all 条目', () => {
      const packages = getPackages('fixtures/repo2')
      // pr_body9 有 all + pkg-a + pkg-c，但没有 pkg-b heading
      const body = readFileSync('fixtures/pull_request_body/pr_body9.md', 'utf8')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      // pkg-b 没有 heading，all 条目不应发给它
      expect(log['pkg-a']).toEqual([
        'feat(Button): New Component',
        'chore(utils): add `isString` function',
      ])
      expect(log['pkg-b']).toEqual([])
      expect(log['pkg-c']).toEqual([
        'feat(Button): New Component',
        'chore(utils): add `isString` function',
      ])
      expect(log).toMatchSnapshot()
    })

    // it('本条 PR 不需要纳入 Changelog', () => {
    //   const packages = getPackages('fixtures/repo1')

    //   const body = readFileSync('fixtures/pull_request_body/pr_body2.md', 'utf8').replaceAll('\n', '\r\n')
    //   const log = extractChangelog(body, packages.map(pkg => pkg.name))
    //   expect(log).toBe(null)
    // })
  })
  describe('getSyncPackages', () => {
    it('未配置 sync-packages 时返回空数组', () => {
      expect(getSyncPackages(['pkg-a'])).toEqual([])
    })

    it('解析逗号分隔与空白，同一源包多行合并', () => {
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a:pkg-b, pkg-c\npkg-a:pkg-d\n pkg-e : pkg-f '
      try {
        expect(getSyncPackages(['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d', 'pkg-e', 'pkg-f'])).toEqual([
          { source: 'pkg-a', targets: ['pkg-b', 'pkg-c', 'pkg-d'] },
          { source: 'pkg-e', targets: ['pkg-f'] },
        ])
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })

    it('引用未知包名时抛错', () => {
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a:pkg-unknown'
      try {
        expect(() => getSyncPackages(['pkg-a'])).toThrow('sync-packages references unknown packages: pkg-unknown')
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })

    it('源包指向自己时抛错', () => {
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a:pkg-a'
      try {
        expect(() => getSyncPackages(['pkg-a'])).toThrow('cannot be its own target: pkg-a')
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })

    it('缺少源包或目标时抛错', () => {
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a'
      try {
        expect(() => getSyncPackages(['pkg-a'])).toThrow('source:target1,target2')
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })
  })

  describe('syncChangelog', () => {
    it('源包日志追加到目标包，目标包自己的条目在前，不修改原结果', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body10.md', 'utf8')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      expect(log).toEqual({
        'pkg-a': ['feat(Button): New Component', 'chore(utils): add `isString` function'],
        'pkg-b': ['fix(link): fix link'],
        'pkg-c': [],
      })
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a:pkg-b,pkg-c'
      try {
        const synced = syncChangelog(log, getSyncPackages(packages.map(pkg => pkg.name)))
        expect(synced).toEqual({
          'pkg-a': ['feat(Button): New Component', 'chore(utils): add `isString` function'],
          'pkg-b': ['fix(link): fix link', 'feat(Button): New Component', 'chore(utils): add `isString` function'],
          'pkg-c': ['feat(Button): New Component', 'chore(utils): add `isString` function'],
        })
        expect(log['pkg-b']).toEqual(['fix(link): fix link'])
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })

    it('与 all 叠加时不产生重复条目', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body4.md', 'utf8')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      process.env['INPUT_SYNC-PACKAGES'] = 'pkg-a:pkg-b,pkg-c'
      try {
        const synced = syncChangelog(log, getSyncPackages(packages.map(pkg => pkg.name)))
        expect(synced['pkg-b']).toEqual(['fix(link): fix link', 'feat(Button): New Component', 'chore(utils): add `isString` function'])
        expect(synced['pkg-c']).toEqual(['feat(Button): New Component', 'chore(utils): add `isString` function'])
      }
      finally {
        delete process.env['INPUT_SYNC-PACKAGES']
      }
    })

    it('链式配置不传递', () => {
      const synced = syncChangelog({
        'pkg-a': ['feat(Button): New Component'],
        'pkg-b': ['fix(link): fix link'],
        'pkg-c': [],
      }, [
        { source: 'pkg-a', targets: ['pkg-b'] },
        { source: 'pkg-b', targets: ['pkg-c'] },
      ])
      expect(synced['pkg-b']).toEqual(['fix(link): fix link', 'feat(Button): New Component'])
      expect(synced['pkg-c']).toEqual(['fix(link): fix link'])
    })

    it('同步后写入各包暂存文件', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body10.md', 'utf8')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      const prData = { ...pull_request_data, number: 8 }
      stashPackageChangelog(prData, packages, syncChangelog(log, [{ source: 'pkg-a', targets: ['pkg-b', 'pkg-c'] }]))

      try {
        packages.forEach((pkg) => {
          const text = readFileSync(`${pkg.dir}/.changelog/pr-${prData.number}.md`, 'utf8')
          expect(text).toMatchSnapshot()
        })
      }
      finally {
        // 清理临时暂存文件,避免影响 getStashChangelog 等依赖 fixtures/repo2 已提交内容的快照
        packages.forEach((pkg) => {
          const file = `${pkg.dir}/.changelog/pr-${prData.number}.md`
          if (existsSync(file)) {
            unlinkSync(file)
          }
        })
      }
    })
  })

  describe('stashPackageChangelog', () => {
    it('stashPackageChangelog1', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body1.md', 'utf8').replaceAll('\n', '\r\n')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      stashPackageChangelog(pull_request_data, packages, log)

      packages.forEach((pkg) => {
        const text = readFileSync(`${pkg.dir}/.changelog/pr-${pull_request_data.number}.md`, 'utf8')
        expect(text).toMatchSnapshot()
      })
    })
    it('stashPackageChangelog2', () => {
      const packages = getPackages('fixtures/repo2')
      const body = readFileSync('fixtures/pull_request_body/pr_body3.md', 'utf8').replaceAll('\n', '\r\n')
      const log = extractChangelog(body, packages.map(pkg => pkg.name))
      pull_request_data.number = 7
      stashPackageChangelog(pull_request_data, packages, log)

      packages.forEach((pkg) => {
        if (!existsSync(`${pkg.dir}/.changelog/pr-${pull_request_data.number}.md`)) {
          return
        }

        const text = readFileSync(`${pkg.dir}/.changelog/pr-${pull_request_data.number}.md`, 'utf8')
        expect(text).toMatchSnapshot()
      })
    })
  })

  it('getPullRequestReleaseDirs', () => {
    const paths = getPullRequestReleaseDirs(pull_request_files)
    expect(paths.length).toBe(2)
    expect(paths[0].dir).toBe('fixtures/repo1/packages/pkg-a')
    expect(paths[0].name).toBe('pkg-a')
    expect(paths[0].version).toBe('1.0.1')
    expect(paths[0].type).toBe('node')
    expect(paths[0].tag).toBe('latest')
    expect(paths[1].dir).toBe('fixtures/repo1/packages/pkg-c')
    expect(paths[1].version).toBe('1.0.1')
    expect(paths[1].name).toBe('pkg-c')
    expect(paths[1].tag).toBe('latest')
  })

  it('reads and filters a release manifest from supplied repository content', () => {
    const file = {
      filename: 'package.json',
      status: 'modified',
      patch: '@@ -2,3 +2,3 @@\n-  "version": "1.0.0",\n+  "version": "1.1.0",',
    } as any

    expect(getPullRequestReleaseDirs([file], undefined, {
      'package.json': '{"name":"pkg-a","version":"1.1.0"}',
    })).toMatchObject([{ name: 'pkg-a', version: '1.1.0' }])
  })

  it('associates a configured changelog path with the single package release', () => {
    process.env.INPUT_MODE = 'single'
    process.env['INPUT_CHANGELOG-PATH'] = 'docs/RELEASES.md'

    try {
      const packages = getPackages('fixtures/repo1').filter(pkg => pkg.name === 'pkg-a')
      const paths = getPullRequestReleaseDirs([
        ...pull_request_files,
        {
          filename: 'docs/RELEASES.md',
          status: 'modified',
          patch: '@@ -0,0 +1,3 @@\n+## 🌈 1.0.1\n+\n+- feature',
        } as any,
      ], packages)

      expect(paths).toHaveLength(1)
      expect(paths[0].changelog).toContain('## 🌈 1.0.1')
    }
    finally {
      delete process.env.INPUT_MODE
      delete process.env['INPUT_CHANGELOG-PATH']
    }
  })

  it('returns localized custom changelog paths', () => {
    process.env['INPUT_CHANGELOG-PATH'] = 'docs/RELEASES.md'
    const release = { dir: '.' } as ReleasePackage

    try {
      expect(getChangelogFilePath(release, 'zh')).toBe('docs/RELEASES.md')
      expect(getChangelogFilePath(release, 'en')).toBe('docs/RELEASES.en-US.md')
    }
    finally {
      delete process.env['INPUT_CHANGELOG-PATH']
    }
  })

  it('uses the configured manifest in single mode', () => {
    process.env.INPUT_MODE = 'single'
    process.env['INPUT_MANIFEST-PATH'] = 'packages/pkg-a/package.json'

    try {
      expect(getConfiguredPackages('fixtures/repo1')).toMatchObject([
        { name: 'pkg-a', relativeDir: 'packages/pkg-a', type: 'node' },
      ])
    }
    finally {
      delete process.env.INPUT_MODE
      delete process.env['INPUT_MANIFEST-PATH']
    }
  })

  it('getSingleManifestPath defaults to package.json and strips the ./ prefix', () => {
    expect(getSingleManifestPath()).toBe('package.json')

    process.env['INPUT_MANIFEST-PATH'] = './packages/pkg-a/pubspec.yaml'

    try {
      expect(getSingleManifestPath()).toBe('packages/pkg-a/pubspec.yaml')
    }
    finally {
      delete process.env['INPUT_MANIFEST-PATH']
    }
  })

  it('getFlutterPullRequestReleaseDirs', () => {
    const paths = getPullRequestReleaseDirs(flutter_pull_request_files)
    expect(paths).toMatchObject([
      {
        dir: 'fixtures/repo3/packages/flutter-a',
        name: 'flutter_a',
        version: '1.0.0',
        type: 'flutter',
        private: false,
        tag: 'latest',
      },
      {
        dir: 'fixtures/repo3/packages/flutter-private',
        name: 'flutter_private',
        version: '1.0.0',
        type: 'flutter',
        private: true,
        tag: 'latest',
      },
    ])
  })

  it('filters release manifests to discovered packages', () => {
    const packages = getPackages('fixtures/repo3').filter(pkg => pkg.name === 'flutter_a')
    const paths = getPullRequestReleaseDirs(flutter_pull_request_files, packages)

    expect(paths).toHaveLength(1)
    expect(paths[0].name).toBe('flutter_a')
  })

  it('fails when a release manifest patch is unavailable', () => {
    const file = { ...flutter_pull_request_files[0], patch: undefined }

    expect(() => getPullRequestReleaseDirs([file])).toThrow(/patch for .*pubspec\.yaml.* is unavailable/)
  })

  it('fails when a release changelog patch is unavailable', () => {
    const file = { filename: 'fixtures/repo1/packages/pkg-a/CHANGELOG.md', status: 'modified', patch: undefined } as any

    expect(() => getPullRequestReleaseDirs([file])).toThrow(/release changelog.*patch.*is unavailable/)
  })

  it('uses the prerelease identifier as the npm dist-tag', () => {
    const file = {
      filename: 'fixtures/repo4/package.json',
      status: 'modified',
      patch: '@@ -2,3 +2,3 @@\n-  "version": "1.0.0",\n+  "version": "1.0.1-rc.1",',
    } as any

    expect(getPullRequestReleaseDirs([file])[0].tag).toBe('rc')
  })

  it('fails when the checked-out manifest version does not match the diff', () => {
    const file = {
      ...flutter_pull_request_files[0],
      patch: flutter_pull_request_files[0].patch?.replace('+version: "1.0.0"', '+version: "2.0.0"'),
    }

    expect(() => getPullRequestReleaseDirs([file])).toThrow(/has version "1\.0\.0", expected "2\.0\.0"/)
  })

  it('ignores nested pubspec dependency version changes', () => {
    const file = {
      ...flutter_pull_request_files[0],
      patch: '@@ -5,4 +5,4 @@\n dependencies:\n   hosted_package:\n-    version: 1.0.0\n+    version: 2.0.0',
    }

    expect(getPullRequestReleaseDirs([file])).toEqual([])
  })

  it('getMergedPullRequestReleaseDirs', () => {
    const paths = getPullRequestReleaseDirs(merged_pull_request_files)
    expect(paths).toMatchSnapshot()

    const paths2 = getPullRequestReleaseDirs(merged_pull_request_files2)
    expect(paths2).toMatchSnapshot()

    const paths3 = getPullRequestReleaseDirs(merged_pull_request_files3)
    expect(paths3).toMatchSnapshot()
  })

  it('getStashChangelog', () => {
    const changelog = getStashChangelog('./fixtures/repo2/packages/pkg-a', 'node')

    expect(changelog).toMatchSnapshot()
  })

  it('getFlutterStashChangelog', () => {
    const changelog = getStashChangelog('./fixtures/repo3/packages/flutter-a', 'flutter')

    expect(changelog).toEqual({ pkg: 'flutter_a', version: '1.0.0', changelogs: [] })
  })

  it('renderChangelogMarkdown', () => {
    const changelog = getStashChangelog('./fixtures/repo2/packages/pkg-a', 'node')
    const md = renderChangelogMarkdown(changelog.changelogs)
    expect(md).toMatchSnapshot()
  })

  it('renderChangelogMarkdown supports Chinese scopes', () => {
    const md = renderChangelogMarkdown([
      '- fix(滚动条): 修复容器隐藏时无法滚动',
      '- feat(Button): support loading',
    ])

    expect(md).toContain('- `滚动条`: 修复容器隐藏时无法滚动')
    expect(md).toContain('- `Button`: support loading')
  })

  it('renderChangelogMarkdown supports full-width colon in logs', () => {
    const md = renderChangelogMarkdown([
      '- fix(仪表盘)：修复深色模式下内环进度条底色过暗、与背景难以区分的问题',
    ])

    expect(md).toContain('### 🐞 Bug Fixes')
    expect(md).toContain('- `仪表盘`: 修复深色模式下内环进度条底色过暗、与背景难以区分的问题')
  })

  it('extractReleaseLog', () => {
    const body = readFileSync('fixtures/release_comment/confirm.md', 'utf8').replaceAll('\n', '\r\n')
    const releaseLog = extractReleaseLog(body)
    expect(releaseLog).toMatchSnapshot()
  })

  it('extractReleaseLogs (merged)', () => {
    const body = readFileSync('fixtures/release_comment/confirm-merged.md', 'utf8').replaceAll('\n', '\r\n')
    const releaseLogs = extractReleaseLogs(body)
    expect(releaseLogs).toMatchSnapshot()
    expect(releaseLogs).toHaveLength(3)
    expect(releaseLogs.map(l => l.pkgName)).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
  })

  it('extractReleaseLogs (single - backward compat)', () => {
    const body = readFileSync('fixtures/release_comment/confirm.md', 'utf8').replaceAll('\n', '\r\n')
    const releaseLogs = extractReleaseLogs(body)
    expect(releaseLogs).toHaveLength(1)
    expect(releaseLogs[0].pkgName).toBe('pkg-a')
  })

  it('extractReleaseLogs tolerates edited separators', () => {
    const body = '# 🎉 发布 pkg-a\n## 🌈 1.0.0\n\n- feature a\n---\n# 🎉 发布 pkg-b\n## 🌈 2.0.0\n\n- feature b'

    expect(extractReleaseLogs(body)).toEqual([
      { pkgName: 'pkg-a', version: '1.0.0', changelog: '## 🌈 1.0.0\n\n- feature a\n\n' },
      { pkgName: 'pkg-b', version: '2.0.0', changelog: '## 🌈 2.0.0\n\n- feature b\n\n' },
    ])
  })

  it('extractReleaseLogs preserves prose and code blocks', () => {
    const body = '# 🎉 发布 pkg-a\n## 🌈 1.0.0\n\nMigration required.\n\n```ts\nupgrade()\n```'

    expect(extractReleaseLogs(body)[0].changelog).toContain('Migration required.\n\n```ts\nupgrade()\n```')
  })

  it('extractReleaseLogs rejects a nested package heading', () => {
    const body = '# 🎉 发布 pkg-a\n## 🌈 1.0.0\n\n- feature a\n\n## 🎉 发布 pkg-b\n## 🌈 2.0.0\n\n- feature b'

    expect(() => extractReleaseLogs(body)).toThrow('must be level 1')
  })

  it('extractReleaseLogs rejects mixed languages', () => {
    const body = '# 🎉 发布 pkg-a\n## 🌈 1.0.0\n\n- feature a\n\n# 🎉 Release pkg-b\n## 🌈 2.0.0\n\n- feature b'

    expect(() => extractReleaseLogs(body, '🎉 发布')).toThrow('mixed languages')
  })

  it('extractReleaseLogs rejects a missing package name', () => {
    const body = '# 🎉 发布 pkg-a\n## 🌈 1.0.0\n\n- feature a\n\n# 🎉 发布\n## 🌈 2.0.0\n\n- feature b'

    expect(() => extractReleaseLogs(body, '🎉 发布')).toThrow('missing a package name')
  })

  it('buildReleaseComments merges sections within the limit', () => {
    expect(buildReleaseComments('head\n', ['section-a', 'section-b'], 40)).toEqual([
      'head\nsection-a\n\n---\n\nsection-b',
    ])
  })

  it('buildReleaseComments splits comments at section boundaries', () => {
    expect(buildReleaseComments('head\n', ['section-a', 'section-b'], 20)).toEqual([
      'head\nsection-a',
      'head\nsection-b',
    ])
  })

  it('buildReleaseComments rejects an oversized package section', () => {
    expect(() => buildReleaseComments('head\n', ['section-a'], 10)).toThrow('exceeds the GitHub comment length limit')
  })
})
