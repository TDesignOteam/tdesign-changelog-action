import type { PullRequestData } from '../src/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { issue_comment } from '../src/github-event/issue-comment'

vi.mock('node:fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readFileSync: vi.fn().mockReturnValue(''),
  unlinkSync: vi.fn(),
}))

vi.mock('tinyglobby', () => ({
  globSync: vi.fn().mockReturnValue([]),
}))

interface IssueCommentPayload {
  action: string
  changes?: { body: { from: string } }
  comment: { body: string }
  issue: { number: number, pull_request?: Record<string, never> }
}

const mocks = vi.hoisted(() => ({
  addComment: vi.fn(),
  addRemote: vi.fn(),
  checkoutBranch: vi.fn(),
  checkoutPr: vi.fn(),
  cloneRepo: vi.fn(),
  createBranch: vi.fn(),
  createPullRequest: vi.fn(),
  context: {
    actor: 'maintainer',
    eventName: 'issue_comment',
    payload: {
      action: 'created',
      comment: { body: '/changelog' },
      issue: { number: 42, pull_request: {} },
    } as IssueCommentPayload,
    repo: { owner: 'owner', repo: 'repo' },
  },
  exec: vi.fn(),
  extractChangelog: vi.fn(),
  getCommentList: vi.fn(),
  getInput: vi.fn((name: string) => mocks.inputs[name] || ''),
  getPrCommentWhitelist: vi.fn(),
  getOpenPullRequestByHead: vi.fn(),
  getPullRequestData: vi.fn(),
  getPullRequestFiles: vi.fn(),
  getSyncPackages: vi.fn(),
  gitPush: vi.fn(),
  inputs: {} as Record<string, string>,
  isNeedCommit: vi.fn(),
  isSingleMode: vi.fn(),
  stashPackageChangelog: vi.fn(),
  syncChangelog: vi.fn(),
  translateText: vi.fn(),
  updateComment: vi.fn(),
}))

vi.mock('@actions/core', () => ({ getInput: mocks.getInput, info: vi.fn(), warning: vi.fn() }))
vi.mock('@actions/exec', () => ({ exec: mocks.exec }))
vi.mock('@actions/github', () => ({ context: mocks.context }))
vi.mock('../src/utils/common', () => ({
  // 与真实实现一致:多个包的段落合并进一条评论
  buildReleaseComments: (head: string, sections: string[]) => (sections.length ? [`${head}${sections.join('\n\n---\n\n')}`] : []),
  checkIsForkPr: () => false,
  extractChangelog: mocks.extractChangelog,
  extractReleaseLogs: vi.fn().mockReturnValue([]),
  getChangelogFilePath: (release: { dir: string }, lang: 'zh' | 'en') => `${release.dir}/${lang === 'en' ? 'CHANGELOG.en-US.md' : 'CHANGELOG.md'}`,
  getConfiguredPackages: vi.fn().mockReturnValue([]),
  getInputPkgs: () => ['pkg-a'],
  getPrCommentWhitelist: mocks.getPrCommentWhitelist,
  getPullRequestNumber: () => 42,
  getPullRequestReleaseDirs: vi.fn().mockReturnValue([]),
  getSyncPackages: mocks.getSyncPackages,
  isSingleMode: mocks.isSingleMode,
  stashPackageChangelog: mocks.stashPackageChangelog,
  syncChangelog: mocks.syncChangelog,
}))
vi.mock('../src/utils/git', () => ({
  default: () => ({
    addRemote: mocks.addRemote,
    checkoutBranch: mocks.checkoutBranch,
    checkoutPr: mocks.checkoutPr,
    cloneRepo: mocks.cloneRepo,
    createBranch: mocks.createBranch,
    gitPush: mocks.gitPush,
    isNeedCommit: mocks.isNeedCommit,
  }),
}))
vi.mock('../src/utils/github', () => ({
  default: () => ({
    addComment: mocks.addComment,
    createPullRequest: mocks.createPullRequest,
    getCommentList: mocks.getCommentList,
    getOpenPullRequestByHead: mocks.getOpenPullRequestByHead,
    getPullRequestData: mocks.getPullRequestData,
    getPullRequestFiles: mocks.getPullRequestFiles,
    updateComment: mocks.updateComment,
  }),
}))
vi.mock('../src/utils/translate', () => ({ translateText: mocks.translateText }))

const prData = {
  body: '### 📝 更新日志\n\n#### pkg-a\n- feat(Button): add loading state',
  base: { ref: 'develop', repo: { full_name: 'owner/repo' } },
  head: {
    ref: 'feat/loading',
    repo: { clone_url: 'https://github.com/owner/repo.git', full_name: 'owner/repo' },
    user: { login: 'owner' },
  },
  number: 42,
  state: 'open',
} as unknown as PullRequestData

describe('issue_comment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.exec.mockResolvedValue(0)
    mocks.context.actor = 'maintainer'
    mocks.context.eventName = 'issue_comment'
    mocks.context.payload = {
      action: 'created',
      comment: { body: '/changelog' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPrCommentWhitelist.mockResolvedValue(['maintainer'])
    mocks.getPullRequestData.mockResolvedValue(prData)
    mocks.extractChangelog.mockReturnValue({ 'pkg-a': ['feat(Button): add loading state'] })
    mocks.getSyncPackages.mockReturnValue([])
    mocks.isSingleMode.mockReturnValue(false)
    mocks.isNeedCommit.mockResolvedValue(false)
    mocks.getOpenPullRequestByHead.mockResolvedValue(undefined)
    mocks.createPullRequest.mockResolvedValue({ html_url: 'https://github.com/owner/repo/pull/43' })
    mocks.syncChangelog.mockImplementation((changelog: Record<string, string[]>) => changelog)
    mocks.inputs = {}
    mocks.getCommentList.mockResolvedValue([])
    mocks.translateText.mockResolvedValue('### 🚀 Features\n\n- feat: add loading state')
  })

  it('submits the PR body changelog when /changelog is created', async () => {
    mocks.context.payload.comment.body = '  /changelog\n'

    await expect(issue_comment('token')).resolves.toBe(true)

    expect(mocks.getPullRequestData).toHaveBeenCalledWith(42)
    expect(mocks.extractChangelog).toHaveBeenNthCalledWith(1, prData.body, ['pkg-a'])
    expect(mocks.extractChangelog).toHaveBeenNthCalledWith(
      2,
      '### 📝 更新日志\n\n#### pkg-a\n- feat(Button): add loading state\n\n\n',
      ['pkg-a'],
    )
    expect(mocks.stashPackageChangelog).toHaveBeenCalledWith(
      prData,
      [],
      { 'pkg-a': ['feat(Button): add loading state'] },
    )
    expect(mocks.cloneRepo).toHaveBeenCalledOnce()
  })

  it('passes actual disk packages (excluding deleted ones) to extractChangelog when \"all\" is used', async () => {
    const { getConfiguredPackages } = await import('../src/utils/common')
    // pkg-b 被删除，磁盘只剩下 pkg-a 和 pkg-c
    vi.mocked(getConfiguredPackages).mockReturnValue([
      { name: 'pkg-a', relativeDir: 'packages/pkg-a', type: 'node' as const, private: false, dependencies: [], dir: 'packages/pkg-a' },
      { name: 'pkg-c', relativeDir: 'packages/pkg-c', type: 'node' as const, private: false, dependencies: [], dir: 'packages/pkg-c' },
    ])

    mocks.context.payload.comment.body = '  /changelog\n'

    await expect(issue_comment('token')).resolves.toBe(true)

    // 第一次调用（confirmPullRequestChangelog）仍然用 getInputPkgs() → ['pkg-a']
    expect(mocks.extractChangelog).toHaveBeenNthCalledWith(1, prData.body, ['pkg-a'])
    // 第二次调用（confirmChangelog 修复后）应使用磁盘实际存在的包名 → ['pkg-a', 'pkg-c']
    expect(mocks.extractChangelog).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      ['pkg-a', 'pkg-c'],
    )
    // stashPackageChangelog 也传入来自 getConfiguredPackages 的包列表
    expect(mocks.stashPackageChangelog).toHaveBeenCalledWith(
      prData,
      [
        { name: 'pkg-a', relativeDir: 'packages/pkg-a', type: 'node', private: false, dependencies: [], dir: 'packages/pkg-a' },
        { name: 'pkg-c', relativeDir: 'packages/pkg-c', type: 'node', private: false, dependencies: [], dir: 'packages/pkg-c' },
      ],
      expect.any(Object),
    )
  })

  it('expands synced packages before stashing', async () => {
    const { getConfiguredPackages } = await import('../src/utils/common')
    vi.mocked(getConfiguredPackages).mockReturnValue([])
    const syncs = [{ source: 'pkg-a', targets: ['pkg-b'] }]
    mocks.getSyncPackages.mockReturnValue(syncs)
    mocks.syncChangelog.mockImplementation((changelog: Record<string, string[]>) => ({
      ...changelog,
      'pkg-b': [...changelog['pkg-b'] || [], ...changelog['pkg-a']],
    }))

    mocks.context.payload.comment.body = '  /changelog\n'

    await expect(issue_comment('token')).resolves.toBe(true)

    expect(mocks.getSyncPackages).toHaveBeenCalledWith(['pkg-a'])
    expect(mocks.syncChangelog).toHaveBeenCalledWith(
      { 'pkg-a': ['feat(Button): add loading state'] },
      syncs,
    )
    expect(mocks.stashPackageChangelog).toHaveBeenCalledWith(
      prData,
      [],
      { 'pkg-a': ['feat(Button): add loading state'], 'pkg-b': ['feat(Button): add loading state'] },
    )
  })

  it('expands synced packages when an edited comment confirms the changelog', async () => {
    const { getConfiguredPackages } = await import('../src/utils/common')
    vi.mocked(getConfiguredPackages).mockReturnValue([])
    mocks.getSyncPackages.mockReturnValue([{ source: 'pkg-a', targets: ['pkg-b'] }])
    mocks.syncChangelog.mockImplementation((changelog: Record<string, string[]>) => ({
      ...changelog,
      'pkg-b': [...changelog['pkg-b'] || [], ...changelog['pkg-a']],
    }))
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'old body' } },
      comment: { body: '### 📝 更新日志\n\n#### pkg-a\n- feat(Button): add loading state' },
      issue: { number: 42, pull_request: {} },
    }

    await issue_comment('token')

    expect(mocks.stashPackageChangelog).toHaveBeenCalledWith(
      prData,
      [],
      expect.objectContaining({ 'pkg-b': ['feat(Button): add loading state'] }),
    )
  })

  it('skips syncing in single mode', async () => {
    const { getConfiguredPackages } = await import('../src/utils/common')
    vi.mocked(getConfiguredPackages).mockReturnValue([])
    mocks.isSingleMode.mockReturnValue(true)

    mocks.context.payload.comment.body = '  /changelog\n'

    await expect(issue_comment('token')).resolves.toBe(true)

    expect(mocks.getSyncPackages).not.toHaveBeenCalled()
    expect(mocks.syncChangelog).toHaveBeenCalledWith(expect.any(Object), [])
    expect(mocks.stashPackageChangelog).toHaveBeenCalledWith(
      prData,
      [],
      { 'pkg-a': ['feat(Button): add loading state'] },
    )
  })

  it('ignores unrelated created comments before loading the whitelist', async () => {
    mocks.context.payload.comment.body = '/approve'

    await expect(issue_comment('token')).resolves.toBe(false)

    expect(mocks.getPrCommentWhitelist).not.toHaveBeenCalled()
    expect(mocks.getPullRequestData).not.toHaveBeenCalled()
  })

  it('ignores comments on issues', async () => {
    mocks.context.payload.issue = { number: 42 }

    await expect(issue_comment('token')).resolves.toBe(false)

    expect(mocks.getPrCommentWhitelist).not.toHaveBeenCalled()
  })

  it('requires a whitelisted actor for /changelog', async () => {
    mocks.context.actor = 'contributor'

    await expect(issue_comment('token')).resolves.toBe(false)

    expect(mocks.getPullRequestData).not.toHaveBeenCalled()
    expect(mocks.cloneRepo).not.toHaveBeenCalled()
  })

  it('does not submit changelogs for release pull requests', async () => {
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.0' },
    })

    await expect(issue_comment('token')).resolves.toBe(false)

    expect(mocks.extractChangelog).not.toHaveBeenCalled()
    expect(mocks.cloneRepo).not.toHaveBeenCalled()
  })

  it('creates a changelog pull request when the original PR is already merged', async () => {
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      base: { ...prData.base, ref: 'main' },
      merged: true,
    })
    mocks.isNeedCommit.mockResolvedValue(true)

    await expect(issue_comment('token')).resolves.toBe(true)

    expect(mocks.getOpenPullRequestByHead).toHaveBeenCalledWith('changelog/pr-42')
    expect(mocks.checkoutBranch).toHaveBeenCalledWith('main')
    expect(mocks.createBranch).toHaveBeenCalledWith('changelog/pr-42')
    expect(mocks.gitPush).toHaveBeenCalledWith('changelog/pr-42')
    expect(mocks.createPullRequest).toHaveBeenCalledWith(
      'chore: add changelog for #42',
      'changelog/pr-42',
      'main',
      '补充已合并 PR #42 的 Changelog。',
    )
  })

  it('updates an existing changelog pull request for a merged PR', async () => {
    mocks.getPullRequestData.mockResolvedValue({ ...prData, merged: true })
    mocks.getOpenPullRequestByHead.mockResolvedValue({ number: 43 })
    mocks.isNeedCommit.mockResolvedValue(true)

    await expect(issue_comment('token')).resolves.toBe(true)

    expect(mocks.checkoutBranch).toHaveBeenCalledWith('changelog/pr-42')
    expect(mocks.createBranch).not.toHaveBeenCalled()
    expect(mocks.gitPush).toHaveBeenCalledWith('changelog/pr-42')
    expect(mocks.createPullRequest).not.toHaveBeenCalled()
  })

  it('keeps processing edited changelog confirmations', async () => {
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'old body' } },
      comment: { body: '### 📝 更新日志\n\n#### pkg-a\n- feat(Button): add loading state' },
      issue: { number: 42, pull_request: {} },
    }

    await issue_comment('token')

    expect(mocks.cloneRepo).toHaveBeenCalledOnce()
    expect(mocks.stashPackageChangelog).toHaveBeenCalledOnce()
  })

  it('confirms merged release log with multiple packages', async () => {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')

    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '1.0.1', changelog: '## 🌈 1.0.1\n\n### 🚀 Features\n\n- feat: add loading\n\n' },
      { pkgName: 'pkg-b', version: '2.0.0', changelog: '## 🌈 2.0.0\n\n### 🐞 Bug Fixes\n\n- fix: input border\n\n' },
    ])

    vi.mocked(getPullRequestReleaseDirs).mockReturnValue([
      { dir: 'packages/pkg-a', name: 'pkg-a', private: false, version: '1.0.1', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
      { dir: 'packages/pkg-b', name: 'pkg-b', private: false, version: '2.0.0', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
    ])

    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n## 🌈 1.0.1\n\n### 🚀 Features\n- feat: add loading\n\n---\n\n# 🎉 发布 pkg-b\n\n## 🌈 2.0.0\n\n### 🐞 Bug Fixes\n- fix: input border' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/2.0.0' },
    })

    mocks.isNeedCommit.mockResolvedValue(true)

    await issue_comment('token')

    expect(mocks.exec).toHaveBeenCalledWith('git', ['add', '-A', '--', 'packages/pkg-a'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['commit', '-m', 'chore: update pkg-a CHANGELOG.md'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['add', '-A', '--', 'packages/pkg-b'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['commit', '-m', 'chore: update pkg-b CHANGELOG.md'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['push', 'origin', 'release/2.0.0'], { ignoreReturnCode: true })
  })

  it('confirms single release log (backward compat)', async () => {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')

    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '1.0.1', changelog: '## 🌈 1.0.1\n\n### 🚀 Features\n\n- feat: add loading\n\n' },
    ])

    vi.mocked(getPullRequestReleaseDirs).mockReturnValue([
      { dir: 'packages/pkg-a', name: 'pkg-a', private: false, version: '1.0.1', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
      { dir: 'packages/pkg-b', name: 'pkg-b', private: false, version: '2.0.0', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
    ])

    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n## 🌈 1.0.1\n\n### 🚀 Features\n- feat: add loading' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.1' },
    })

    mocks.isNeedCommit.mockResolvedValue(true)

    await issue_comment('token')

    expect(mocks.exec).toHaveBeenCalledWith('git', ['add', '-A', '--', 'packages/pkg-a'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['commit', '-m', 'chore: update pkg-a CHANGELOG.md'])
    expect(mocks.exec).not.toHaveBeenCalledWith('git', ['commit', '-m', 'chore: update pkg-b CHANGELOG.md'])
    expect(mocks.exec).toHaveBeenCalledWith('git', ['push', 'origin', 'release/1.0.1'], { ignoreReturnCode: true })
  })

  function releaseConfirmPayload(body: string): IssueCommentPayload {
    return {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body },
      issue: { number: 42, pull_request: {} },
    }
  }

  interface ReleaseLog {
    pkgName: string
    version: string
    changelog: string
  }
  const zhLogA: ReleaseLog = { pkgName: 'pkg-a', version: '1.0.1', changelog: '## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n\n- feat: 新增加载状态\n\n' }
  const zhLogB: ReleaseLog = { pkgName: 'pkg-b', version: '2.0.0', changelog: '## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n\n- fix: 修复输入框边框\n\n' }
  const enLogA: ReleaseLog = { pkgName: 'pkg-a', version: '1.0.1', changelog: '## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n\n- feat: add loading state\n\n' }
  const enLogB: ReleaseLog = { pkgName: 'pkg-b', version: '2.0.0', changelog: '## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n\n- fix: input border\n\n' }

  /** 模拟编辑确认一条中文发布评论;`enLogs` 为解析已有英文评论(以 `# 🎉 Release` 开头)得到的段落 */
  async function mockChineseReleaseConfirmation(logs: ReleaseLog[] = [zhLogA], enLogs: ReleaseLog[] = []) {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')

    vi.mocked(extractReleaseLogs).mockImplementation((_markdown, expectedHeading) => expectedHeading === '🎉 Release' ? enLogs : logs)
    vi.mocked(getPullRequestReleaseDirs).mockReturnValue(logs.map(log => ({
      dir: `packages/${log.pkgName}`,
      name: log.pkgName,
      private: false,
      version: log.version,
      oldVersion: '1.0.0',
      type: 'node',
      tag: 'latest',
      changelog: '',
    })))
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.1' },
    })
    mocks.isNeedCommit.mockResolvedValue(true)
    mocks.context.payload = releaseConfirmPayload(logs.map(log => `# 🎉 发布 ${log.pkgName}\n${log.changelog.trimEnd()}`).join('\n\n---\n\n'))
  }

  it('translates the confirmed Chinese release log and posts an English confirmation comment', async () => {
    await mockChineseReleaseConfirmation()
    mocks.inputs['translate-api-key'] = 'api-key'

    await issue_comment('token')

    expect(mocks.translateText).toHaveBeenCalledWith(
      'api-key',
      '### 🚀 Features\n\n- feat: 新增加载状态\n\n',
      { baseURL: '', model: '' },
    )
    expect(mocks.addComment).toHaveBeenCalledOnce()
    expect(mocks.addComment).toHaveBeenCalledWith(42, expect.stringContaining('# 🎉 Release pkg-a\n## 🌈 1.0.1 `2026-11-05`'))
    expect(mocks.addComment).toHaveBeenCalledWith(42, expect.stringContaining('CHANGELOG.en-US.md'))
    expect(mocks.updateComment).not.toHaveBeenCalled()
  })

  it('re-translates and updates the existing English comment when the Chinese log is confirmed again', async () => {
    await mockChineseReleaseConfirmation()
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.getCommentList.mockResolvedValue([
      { id: 90, body: '# 🎉 发布 pkg-a\n\n## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n- feat: 新增加载状态' },
      { id: 100, body: '(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的 CHANGELOG.en-US.md 文件中\n# 🎉 Release pkg-a\n## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n- feat: add loading state' },
    ])

    await issue_comment('token')

    expect(mocks.translateText).toHaveBeenCalledOnce()
    expect(mocks.updateComment).toHaveBeenCalledWith(100, expect.stringContaining('# 🎉 Release pkg-a'))
    expect(mocks.addComment).not.toHaveBeenCalled()
  })

  it('skips the English comment without failing when translation fails', async () => {
    await mockChineseReleaseConfirmation()
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.translateText.mockRejectedValue(new Error('api down'))

    await issue_comment('token')

    expect(mocks.addComment).not.toHaveBeenCalled()
    expect(mocks.updateComment).not.toHaveBeenCalled()
  })

  it('does not translate when confirming the English release log', async () => {
    await mockChineseReleaseConfirmation([zhLogA], [enLogA])
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.context.payload = releaseConfirmPayload('# 🎉 Release pkg-a\n\n## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n- feat: add loading state')

    await issue_comment('token')

    expect(mocks.translateText).not.toHaveBeenCalled()
    expect(mocks.addComment).not.toHaveBeenCalled()
  })

  it('does not translate without an API key', async () => {
    await mockChineseReleaseConfirmation()

    await issue_comment('token')

    expect(mocks.translateText).not.toHaveBeenCalled()
    expect(mocks.addComment).not.toHaveBeenCalled()
  })

  it('does not translate the version heading when it is the only content', async () => {
    await mockChineseReleaseConfirmation([{ pkgName: 'pkg-a', version: '1.0.1', changelog: '## 🌈 1.0.1 `2026-11-05`' }])
    mocks.inputs['translate-api-key'] = 'api-key'

    await issue_comment('token')

    expect(mocks.translateText).not.toHaveBeenCalled()
    expect(mocks.addComment).toHaveBeenCalledWith(42, expect.stringContaining('# 🎉 Release pkg-a\n## 🌈 1.0.1 `2026-11-05`'))
  })

  it('merges a newly confirmed package into the existing English comment', async () => {
    // 中文评论被拆分时逐条确认:第二次确认不能覆盖掉第一次已翻译的包
    await mockChineseReleaseConfirmation([zhLogA], [enLogB])
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.getCommentList.mockResolvedValue([
      { id: 100, body: '# 🎉 Release pkg-b\n## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n- fix: input border' },
    ])

    await issue_comment('token')

    expect(mocks.translateText).toHaveBeenCalledOnce()
    expect(mocks.addComment).not.toHaveBeenCalled()
    expect(mocks.updateComment).toHaveBeenCalledOnce()
    // 已确认过的英文评论重置为待确认,原 pkg-b 段落保留且顺序不变
    const body = mocks.updateComment.mock.calls[0][1] as string
    expect(body.startsWith('(删除此行代表确认该日志)')).toBe(true)
    expect(body.indexOf('# 🎉 Release pkg-b')).toBeLessThan(body.indexOf('# 🎉 Release pkg-a'))
    expect(body).toContain('# 🎉 Release pkg-a\n## 🌈 1.0.1 `2026-11-05`')
    expect(body).toContain('- fix: input border')
  })

  it('replaces only the re-translated package and keeps the others in place', async () => {
    await mockChineseReleaseConfirmation([zhLogA], [enLogA, enLogB])
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.translateText.mockResolvedValue('### 🚀 Features\n\n- feat: add loading (re-translated)')
    mocks.getCommentList.mockResolvedValue([
      { id: 100, body: '(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的 CHANGELOG.en-US.md 文件中\n# 🎉 Release pkg-a\n## 🌈 1.0.1 `2026-11-05`\n\n### 🚀 Features\n- feat: add loading state\n\n---\n\n# 🎉 Release pkg-b\n## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n- fix: input border' },
    ])

    await issue_comment('token')

    expect(mocks.translateText).toHaveBeenCalledOnce()
    expect(mocks.addComment).not.toHaveBeenCalled()
    expect(mocks.updateComment).toHaveBeenCalledOnce()
    const body = mocks.updateComment.mock.calls[0][1] as string
    expect(body).toContain('- feat: add loading (re-translated)')
    expect(body).not.toContain('- feat: add loading state')
    expect(body.indexOf('# 🎉 Release pkg-a')).toBeLessThan(body.indexOf('# 🎉 Release pkg-b'))
    expect(body).toContain('- fix: input border')
  })

  it('keeps the previous translation of a package whose re-translation fails', async () => {
    await mockChineseReleaseConfirmation([zhLogA, zhLogB], [enLogB])
    mocks.inputs['translate-api-key'] = 'api-key'
    mocks.translateText
      .mockResolvedValueOnce('### 🚀 Features\n\n- feat: add loading state')
      .mockRejectedValueOnce(new Error('api down'))
    mocks.getCommentList.mockResolvedValue([
      { id: 100, body: '(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的 CHANGELOG.en-US.md 文件中\n# 🎉 Release pkg-b\n## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n- fix: input border' },
    ])

    await issue_comment('token')

    expect(mocks.translateText).toHaveBeenCalledTimes(2)
    expect(mocks.addComment).not.toHaveBeenCalled()
    expect(mocks.updateComment).toHaveBeenCalledOnce()
    const body = mocks.updateComment.mock.calls[0][1] as string
    expect(body).toContain('- feat: add loading state')
    expect(body).toContain('- fix: input border')
  })

  it('replaces the whole English comment when the existing one cannot be parsed', async () => {
    await mockChineseReleaseConfirmation()
    mocks.inputs['translate-api-key'] = 'api-key'
    const { extractReleaseLogs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockImplementation((_markdown, expectedHeading) => {
      if (expectedHeading === '🎉 Release')
        throw new Error('Release log contains mixed languages')
      return [zhLogA]
    })
    mocks.getCommentList.mockResolvedValue([
      { id: 100, body: '# 🎉 Release pkg-b\n## 🌈 2.0.0 `2026-11-05`\n\n### 🐞 Bug Fixes\n- fix: input border' },
    ])

    await issue_comment('token')

    expect(mocks.updateComment).toHaveBeenCalledOnce()
    expect(mocks.updateComment).toHaveBeenCalledWith(100, expect.stringContaining('# 🎉 Release pkg-a'))
    expect(mocks.updateComment).toHaveBeenCalledWith(100, expect.not.stringContaining('# 🎉 Release pkg-b'))
  })

  it('rejects duplicate package release logs', async () => {
    const { extractReleaseLogs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '1.0.0', changelog: 'first log' },
      { pkgName: 'pkg-a', version: '1.0.0', changelog: 'second log' },
    ])
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n# 🎉 发布 pkg-a' },
      issue: { number: 42, pull_request: {} },
    }

    await expect(issue_comment('token')).rejects.toThrow('duplicate package names')
    expect(mocks.cloneRepo).not.toHaveBeenCalled()
  })

  it('rejects unknown packages before changing files', async () => {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-unknown', version: '1.0.0', changelog: '## 🌈 1.0.0\n\n- feature\n\n' },
    ])
    vi.mocked(getPullRequestReleaseDirs).mockReturnValue([
      { dir: 'packages/pkg-a', name: 'pkg-a', private: false, version: '1.0.0', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
    ])
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-unknown\n\n## 🌈 1.0.0\n\n- feature' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.0' },
    })

    await expect(issue_comment('token')).rejects.toThrow('unknown packages: pkg-unknown')
    expect(mocks.exec).not.toHaveBeenCalledWith('git', expect.arrayContaining(['add']))
  })

  it('rejects release logs on a normal pull request', async () => {
    const { extractReleaseLogs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '1.0.0', changelog: '## 🌈 1.0.0\n\n- feature\n\n' },
    ])
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n## 🌈 1.0.0\n\n- feature' },
      issue: { number: 42, pull_request: {} },
    }

    await expect(issue_comment('token')).rejects.toThrow('open, same-repository release pull request')
    expect(mocks.cloneRepo).not.toHaveBeenCalled()
  })

  it('rejects a release log version that differs from the manifest', async () => {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '9.0.0', changelog: '## 🌈 9.0.0\n\n- feature\n\n' },
    ])
    vi.mocked(getPullRequestReleaseDirs).mockReturnValue([
      { dir: 'packages/pkg-a', name: 'pkg-a', private: false, version: '1.0.0', oldVersion: '0.9.0', type: 'node', tag: 'latest', changelog: '' },
    ])
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n## 🌈 9.0.0\n\n- feature' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.0' },
    })

    await expect(issue_comment('token')).rejects.toThrow('version does not match')
  })

  it('rebases and retries a rejected push', async () => {
    const { extractReleaseLogs, getPullRequestReleaseDirs } = await import('../src/utils/common')
    vi.mocked(extractReleaseLogs).mockReturnValue([
      { pkgName: 'pkg-a', version: '1.0.0', changelog: '## 🌈 1.0.0\n\n- feature\n\n' },
    ])
    vi.mocked(getPullRequestReleaseDirs).mockReturnValue([
      { dir: 'packages/pkg-a', name: 'pkg-a', private: false, version: '1.0.0', oldVersion: '1.0.0', type: 'node', tag: 'latest', changelog: '' },
    ])
    let pushAttempts = 0
    mocks.exec.mockImplementation(async (_command, args) => {
      if (args?.[0] === 'push') {
        pushAttempts++
        return pushAttempts === 1 ? 1 : 0
      }
      return 0
    })
    mocks.isNeedCommit.mockResolvedValue(true)
    mocks.context.payload = {
      action: 'edited',
      changes: { body: { from: 'draft body' } },
      comment: { body: '# 🎉 发布 pkg-a\n\n## 🌈 1.0.0\n\n- feature' },
      issue: { number: 42, pull_request: {} },
    }
    mocks.getPullRequestData.mockResolvedValue({
      ...prData,
      head: { ...prData.head, ref: 'release/1.0.0' },
    })

    await issue_comment('token')

    expect(mocks.exec).toHaveBeenCalledTimes(8)
    expect(mocks.exec).toHaveBeenNthCalledWith(5, 'git', ['pull', '--rebase', 'origin', 'release/1.0.0'])
    expect(mocks.exec).toHaveBeenNthCalledWith(7, 'git', ['pull', '--rebase', 'origin', 'release/1.0.0'])
    expect(pushAttempts).toBe(2)
  })
})
