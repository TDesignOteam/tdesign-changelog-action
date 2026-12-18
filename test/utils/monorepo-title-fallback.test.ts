import type { PullRequestData } from '../../src/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPullRequestTitleFallback, getPackageNamesForFiles } from '../../src/utils/common'

const mocks = vi.hoisted(() => ({
  getInput: vi.fn(() => ''),
  getPullRequestFiles: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('@actions/core', () => ({
  getInput: mocks.getInput,
  info: mocks.info,
  warning: mocks.warning,
}))

vi.mock('../../src/utils/github', () => ({
  default: () => ({
    getPullRequestFiles: mocks.getPullRequestFiles,
  }),
}))

const packages = [
  { name: 'pkg-root', dir: '/repo', relativeDir: '.', type: 'node' as const, private: false, dependencies: [] },
  { name: 'pkg-a', dir: '/repo/packages/pkg-a', relativeDir: 'packages/pkg-a', type: 'node' as const, private: false, dependencies: [] },
  { name: 'pkg-a-sub', dir: '/repo/packages/pkg-a-sub', relativeDir: 'packages/pkg-a-sub', type: 'node' as const, private: false, dependencies: [] },
  { name: 'pkg-b', dir: '/repo/packages/pkg-b', relativeDir: 'packages/pkg-b', type: 'flutter' as const, private: false, dependencies: [] },
]

function prData(overrides: Partial<PullRequestData> = {}): PullRequestData {
  return {
    number: 12,
    title: 'fix(仪表盘)：修复深色模式下内环进度条底色过暗、与背景难以区分的问题',
    html_url: 'https://github.com/owner/repo/pull/12',
    user: { login: 'alice', type: 'User' } as any,
    head: { ref: 'fix/dashboard' } as any,
    labels: [],
    body: '',
    ...overrides,
  } as PullRequestData
}

describe('monorepo title fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getInput.mockReturnValue('')
    mocks.getPullRequestFiles.mockResolvedValue([
      { filename: 'packages/pkg-a/src/dashboard.ts' },
      { filename: 'packages/pkg-a-sub/index.ts' },
    ])
  })

  it('maps changed files to the most specific package', () => {
    expect(getPackageNamesForFiles([
      { filename: 'packages/pkg-a/src/dashboard.ts' },
      { filename: 'packages/pkg-a-sub/index.ts' },
      { filename: 'packages/pkg-b/lib/main.dart' },
    ], packages)).toEqual(['pkg-a', 'pkg-a-sub', 'pkg-b'])
  })

  it('falls back to the PR title for affected monorepo packages', async () => {
    const result = await applyPullRequestTitleFallback({ 'pkg-a': [], 'pkg-b': [] }, prData(), packages, 'token')

    expect(mocks.getPullRequestFiles).toHaveBeenCalledWith(12)
    expect(result).toEqual({
      'pkg-a': ['fix(仪表盘)：修复深色模式下内环进度条底色过暗、与背景难以区分的问题'],
      'pkg-a-sub': ['fix(仪表盘)：修复深色模式下内环进度条底色过暗、与背景难以区分的问题'],
      'pkg-b': [],
    })
  })

  it('does not override valid changelog logs extracted from the PR body', async () => {
    const prLog = { 'pkg-a': ['feat(Button): add loading state'] }

    await expect(applyPullRequestTitleFallback(prLog, prData(), packages, 'token')).resolves.toBe(prLog)
    expect(mocks.getPullRequestFiles).not.toHaveBeenCalled()
  })

  it('respects explicit skip rules', async () => {
    const prLog = { 'pkg-a': [] }

    await expect(applyPullRequestTitleFallback(prLog, prData({
      body: '### 📝 更新日志\n\n- [x] 本条 PR 不需要纳入 Changelog',
    }), packages, 'token')).resolves.toBe(prLog)
    expect(mocks.getPullRequestFiles).not.toHaveBeenCalled()
  })
})
