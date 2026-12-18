import type { ReleasePackage } from '../src/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { pull_request } from '../src/github-event/pull-request'

const mocks = vi.hoisted(() => ({
  addComment: vi.fn(),
  applyPullRequestTitleFallback: vi.fn(),
  checkoutBranch: vi.fn(),
  checkoutCommit: vi.fn(),
  cloneRepo: vi.fn(),
  createRelease: vi.fn(),
  extractChangelog: vi.fn(),
  getSyncHint: vi.fn(),
  inputs: { mode: 'single' } as Record<string, string>,
  getInput: vi.fn((name: string) => mocks.inputs[name] || ''),
  getLatestTag: vi.fn(),
  getRepositoryFile: vi.fn(),
  hasRelease: vi.fn(),
  getPullRequestFiles: vi.fn(),
  getPullRequestReleaseDirs: vi.fn(),
  getTagChangelog: vi.fn(),
  publishRelease: vi.fn(),
  setOutput: vi.fn(),
  context: {
    eventName: 'pull_request',
    payload: {} as any,
  },
}))

vi.mock('@actions/core', () => ({
  getInput: mocks.getInput,
  info: vi.fn(),
  setOutput: mocks.setOutput,
  warning: vi.fn(),
}))
vi.mock('@actions/github', () => ({ context: mocks.context }))
vi.mock('../src/utils', () => ({
  applyPullRequestTitleFallback: mocks.applyPullRequestTitleFallback,
  buildReleaseComments: (head: string, sections: string[]) => sections.map(section => `${head}${section}`),
  extractChangelog: mocks.extractChangelog,
  getConfiguredPackages: () => [{ name: 'pkg-a' }],
  getInputPkgs: () => [],
  getPullRequestNumber: () => 42,
  getPullRequestReleaseDirs: mocks.getPullRequestReleaseDirs,
  getSingleManifestPath: () => mocks.inputs['manifest-path'] || 'package.json',
  getStashChangelog: vi.fn(),
  getSyncHint: mocks.getSyncHint,
  getTagChangelog: mocks.getTagChangelog,
  isSingleMode: () => mocks.inputs.mode === 'single',
  publishRelease: mocks.publishRelease,
  renderChangelogMarkdown: vi.fn(),
  sortReleasePackages: (releases: ReleasePackage[]) => releases,
}))
vi.mock('../src/utils/git', () => ({
  default: () => ({
    checkoutBranch: mocks.checkoutBranch,
    checkoutCommit: mocks.checkoutCommit,
    cloneRepo: mocks.cloneRepo,
    getLatestTag: mocks.getLatestTag,
  }),
}))
vi.mock('../src/utils/github', () => ({
  default: () => ({
    addComment: mocks.addComment,
    createRelease: mocks.createRelease,
    getPullRequestFiles: mocks.getPullRequestFiles,
    getLatestTag: mocks.getLatestTag,
    getRepositoryFile: mocks.getRepositoryFile,
    hasRelease: mocks.hasRelease,
  }),
}))
vi.mock('../src/utils/translate', () => ({ translateText: vi.fn() }))

const baseRelease: ReleasePackage = {
  dir: '.',
  name: 'pkg-a',
  version: '1.1.0',
  oldVersion: '1.0.0',
  type: 'node',
  private: false,
  tag: 'latest',
  changelog: '',
}

function pullRequestPayload(action: 'opened' | 'closed') {
  return {
    action,
    number: 42,
    pull_request: {
      base: { ref: 'main', repo: { full_name: 'owner/repo' } },
      head: { ref: 'release/1.1.0', sha: 'head-sha', repo: { full_name: 'owner/repo' } },
      merge_commit_sha: action === 'closed' ? 'merge-sha' : undefined,
      merged: action === 'closed',
    },
  }
}

describe('pull_request normal pr preview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inputs = { mode: 'monorepo' }
    mocks.context.eventName = 'pull_request'
    mocks.context.payload = {
      action: 'opened',
      number: 42,
      pull_request: {
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { ref: 'feat/button', sha: 'head-sha', repo: { full_name: 'owner/repo' } },
      },
    }
    mocks.extractChangelog.mockReturnValue({ 'pkg-a': ['feat(Button): add loading state'] })
    mocks.getSyncHint.mockReturnValue('')
    mocks.applyPullRequestTitleFallback.mockImplementation(async (changelog: Record<string, string[]>) => changelog)
  })

  it('outputs the changelog preview and appends the sync hint when configured', async () => {
    mocks.getSyncHint.mockReturnValue('（`pkg-a` 的日志会同步到 `pkg-b`、`pkg-c`）')

    await pull_request('token')

    expect(mocks.getSyncHint).toHaveBeenCalledWith({ 'pkg-a': ['feat(Button): add loading state'] })
    expect(mocks.setOutput).toHaveBeenCalledWith('changelog', expect.stringContaining('日志暂存区（`pkg-a` 的日志会同步到 `pkg-b`、`pkg-c`）'))
  })

  it('outputs the changelog preview without a sync hint by default', async () => {
    await pull_request('token')

    expect(mocks.setOutput).toHaveBeenCalledWith('changelog', expect.stringContaining('日志暂存区\n### 📝 更新日志'))
  })

  it('applies the PR title fallback in preview when body has no logs', async () => {
    mocks.extractChangelog.mockReturnValue({ 'pkg-a': [] })
    mocks.applyPullRequestTitleFallback.mockResolvedValue({ 'pkg-a': ['fix(仪表盘)：修复问题'] })

    await pull_request('token')

    expect(mocks.applyPullRequestTitleFallback).toHaveBeenCalledWith(
      { 'pkg-a': [] },
      expect.objectContaining({ head: expect.any(Object) }),
      [{ name: 'pkg-a' }],
      'token',
      42,
    )
    expect(mocks.setOutput).toHaveBeenCalledWith(
      'changelog',
      expect.stringContaining('- fix(仪表盘)：修复问题'),
    )
  })
})

describe('pull_request single mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inputs = { mode: 'single' }
    mocks.context.eventName = 'pull_request'
    mocks.context.payload = pullRequestPayload('opened')
    mocks.getPullRequestFiles.mockResolvedValue([])
    mocks.getPullRequestReleaseDirs.mockReturnValue([baseRelease])
    mocks.getLatestTag.mockResolvedValue('1.0.0')
    mocks.getRepositoryFile.mockResolvedValue('{"name":"pkg-a","version":"1.1.0"}')
    mocks.getTagChangelog.mockResolvedValue('### 🚀 Features\n')
    mocks.createRelease.mockResolvedValue(undefined)
    mocks.hasRelease.mockResolvedValue(false)
  })

  it('uses the latest stable tag for a stable release', async () => {
    await pull_request('token')

    expect(mocks.cloneRepo).not.toHaveBeenCalled()
    expect(mocks.checkoutBranch).not.toHaveBeenCalled()
    expect(mocks.getRepositoryFile).toHaveBeenCalledWith('package.json', 'head-sha')
    expect(mocks.getLatestTag).toHaveBeenCalledWith('main', true)
    expect(mocks.getTagChangelog).toHaveBeenCalledWith('token', ['pkg-a'], '1.0.0', 'main')
  })

  it('reads the manifest configured via manifest-path', async () => {
    mocks.inputs['manifest-path'] = 'packages/pkg-a/pubspec.yaml'

    await pull_request('token')

    expect(mocks.getRepositoryFile).toHaveBeenCalledWith('packages/pkg-a/pubspec.yaml', 'head-sha')
  })

  it('uses the latest tag and creates a comment for a prerelease', async () => {
    mocks.getPullRequestReleaseDirs.mockReturnValue([{
      ...baseRelease,
      version: '1.1.0-beta.1',
      tag: 'beta',
    }])

    await pull_request('token')

    expect(mocks.getLatestTag).toHaveBeenCalledWith('main', false)
    expect(mocks.getTagChangelog).toHaveBeenCalledWith('token', ['pkg-a'], '1.0.0', 'main')
    expect(mocks.addComment).toHaveBeenCalledOnce()
  })

  it('prefers an explicitly configured from tag', async () => {
    mocks.inputs['from-tag'] = '0.8.0'

    await pull_request('token')

    expect(mocks.getLatestTag).not.toHaveBeenCalled()
    expect(mocks.getTagChangelog).toHaveBeenCalledWith('token', ['pkg-a'], '0.8.0', 'main')
  })

  it('uses an explicitly configured target ref', async () => {
    mocks.inputs['to-tag'] = 'release-candidate'

    await pull_request('token')

    expect(mocks.getLatestTag).toHaveBeenCalledWith('release-candidate', true)
    expect(mocks.getTagChangelog).toHaveBeenCalledWith('token', ['pkg-a'], '1.0.0', 'release-candidate')
  })

  it('scans the complete history when no tag exists', async () => {
    mocks.getLatestTag.mockResolvedValue(undefined)

    await pull_request('token')

    expect(mocks.getTagChangelog).toHaveBeenCalledWith('token', ['pkg-a'], undefined, 'main')
  })

  it('creates a prerelease with a plain version tag', async () => {
    mocks.context.payload = pullRequestPayload('closed')
    mocks.getPullRequestReleaseDirs.mockReturnValue([{
      ...baseRelease,
      version: '1.1.0-beta.1',
      tag: 'beta',
    }])

    await pull_request('token')

    expect(mocks.publishRelease).toHaveBeenCalledWith(expect.objectContaining({ name: 'pkg-a' }), true)
    expect(mocks.createRelease).toHaveBeenCalledWith(
      '1.1.0-beta.1',
      '1.1.0-beta.1',
      '',
      'merge-sha',
      true,
    )
  })

  it('fails when a single-mode release cannot be created', async () => {
    mocks.context.payload = pullRequestPayload('closed')
    mocks.createRelease.mockRejectedValue(new Error('release failed'))

    await expect(pull_request('token')).rejects.toThrow('release failed')
  })

  it('fails when a monorepo release cannot be created', async () => {
    mocks.inputs.mode = 'monorepo'
    mocks.context.payload = pullRequestPayload('closed')
    mocks.getPullRequestReleaseDirs.mockReturnValue([{ ...baseRelease, changelog: '## changelog' }])
    mocks.createRelease.mockRejectedValue(new Error('release failed'))

    await expect(pull_request('token')).rejects.toThrow('release failed')
  })

  it('skips a GitHub release that already exists', async () => {
    mocks.context.payload = pullRequestPayload('closed')
    mocks.getPullRequestReleaseDirs.mockReturnValue([{ ...baseRelease, changelog: '## changelog' }])
    mocks.hasRelease.mockResolvedValue(true)

    await pull_request('token')

    expect(mocks.createRelease).not.toHaveBeenCalled()
  })
})
