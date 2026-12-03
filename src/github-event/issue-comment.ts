import type { PullRequestData } from '../types'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { cwd } from 'node:process'
import * as core from '@actions/core'
import { exec } from '@actions/exec'
import * as github from '@actions/github'
import { globSync } from 'tinyglobby'
import { buildReleaseComments, checkIsForkPr, extractChangelog, extractReleaseLogs, getChangelogFilePath, getConfiguredPackages, getInputPkgs, getPrCommentWhitelist, getPullRequestNumber, getPullRequestReleaseDirs, getSyncPackages, isSingleMode, stashPackageChangelog, syncChangelog } from '../utils/common'
import useGit from '../utils/git'
import useGithub from '../utils/github'
import { translateText } from '../utils/translate'

const PUSH_MAX_ATTEMPTS = 3
const EN_LOG_HEAD = '(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的 CHANGELOG.en-US.md 文件中\n'
const EN_RELEASE_HEADING = '# 🎉 Release '

export async function issue_comment(token: string) {
  if (github.context.eventName !== 'issue_comment') {
    return false
  }
  if (!github.context.payload.issue?.pull_request) {
    return false
  }

  const action = github.context.payload.action
  const confirmLog = github.context.payload.comment?.body || ''
  const isChangelogCommand = action === 'created' && confirmLog.trim() === '/changelog'
  if (action !== 'edited' && !isChangelogCommand) {
    return false
  }

  if (action === 'edited' && github.context.payload.changes?.body === github.context.payload.comment?.body) {
    return false
  }
  const whitelist = await getPrCommentWhitelist()
  if (!whitelist.includes(github.context.actor)) {
    return false
  }

  const prNumber = getPullRequestNumber()

  if (isChangelogCommand) {
    const { getPullRequestData } = useGithub(token)
    const prData = await getPullRequestData(prNumber) as PullRequestData
    return confirmPullRequestChangelog(prNumber, prData, token)
  }

  await confirmChangelog(prNumber, confirmLog, token)

  await confirmReleaseLog(prNumber, confirmLog, token)
}

export async function confirmPullRequestChangelog(prNumber: number, prData: PullRequestData, token: string) {
  if (prData.head.ref.startsWith('release/')) {
    return false
  }

  let logs = ''
  const prLog = extractChangelog(prData.body || '', getInputPkgs())
  core.info(`pr_log: ${JSON.stringify(prLog, null, 2)}`)
  Object.keys(prLog).forEach((pkgName) => {
    if (!prLog[pkgName].length) {
      return
    }
    logs += `#### ${pkgName}\n`
    prLog[pkgName].forEach((log) => {
      logs += `- ${log}\n`
    })
  })
  if (!logs) {
    return false
  }

  const body = `### 📝 更新日志\n\n${logs}\n\n`
  await confirmChangelog(prNumber, body, token)
  return true
}

export async function confirmChangelog(prNumber: number, log: string, token: string) {
  if (!log.startsWith('### 📝 更新日志')) {
    return false
  }

  const { createPullRequest, getOpenPullRequestByHead, getPullRequestData } = useGithub(token)
  const prData = await getPullRequestData(prNumber) as PullRequestData

  const { cloneRepo, addRemote, checkoutPr, checkoutBranch, createBranch, gitPush, isNeedCommit } = useGit(token)
  const isMerged = prData.merged === true
  const changelogBranch = `changelog/pr-${prNumber}`
  const openChangelogPr = isMerged ? await getOpenPullRequestByHead(changelogBranch) : undefined
  await cloneRepo()
  const isForkPr = checkIsForkPr(prData)
  if (isMerged) {
    if (openChangelogPr) {
      await checkoutBranch(changelogBranch)
    }
    else {
      await checkoutBranch(prData.base.ref)
      await createBranch(changelogBranch)
    }
  }
  else if (isForkPr) {
    await addRemote(prData.head.user.login, prData.head?.repo?.clone_url || '')
    await checkoutPr(prNumber)
    await exec('git', [
      'branch',
      '--set-upstream-to',
      `refs/remotes/${prData.head.user.login}/${prData.head.ref}`,
      `pr-${prNumber}`,
    ])
  }
  else {
    await checkoutBranch(prData.head.ref)
  }
  const pkgs = getConfiguredPackages(cwd())
  core.info(`pkgs: ${JSON.stringify(pkgs, null, 2)}`)
  const pkgNames = pkgs.map(p => p.name)
  const changelogNames = pkgNames.length ? pkgNames : getInputPkgs()
  const changelog = extractChangelog(log || '', changelogNames)

  const syncs = isSingleMode() ? [] : getSyncPackages(changelogNames)
  const syncedChangelog = syncChangelog(changelog, syncs)

  core.info(`stash_changelog: ${JSON.stringify(syncedChangelog, null, 2)}`)
  if (syncs.length) {
    core.info(`sync_packages: ${JSON.stringify(syncs, null, 2)}`)
  }

  stashPackageChangelog(prData, pkgs, syncedChangelog)
  await exec('git', ['add', '**/pr-*.md'])
  await exec('git', ['status'])
  if (!await isNeedCommit()) {
    core.info('无需提交')
    return true
  }
  await exec('git', ['commit', '-m', 'chore: stash changelog [ci skip]'])
  if (isMerged) {
    await gitPush(changelogBranch)
    if (!openChangelogPr) {
      const pullRequest = await createPullRequest(
        `chore: add changelog for #${prNumber}`,
        changelogBranch,
        prData.base.ref,
        `补充已合并 PR #${prNumber} 的 Changelog。`,
      )
      core.info(`Created changelog pull request: ${pullRequest.html_url}`)
    }
  }
  else if (isForkPr) {
    await exec('git', ['push', prData.head.user.login, `HEAD:${prData.head.ref}`])
  }
  else {
    await exec('git', ['push', 'origin', prData.head.ref])
  }
}

async function confirmReleaseLog(prNumber: number, log: string, token: string) {
  const isReleaseHead = log.startsWith('# 🎉 发布') || log.startsWith('# 🎉 Release')
  core.info(`isReleaseHead: ${isReleaseHead}`)
  if (!isReleaseHead) {
    return false
  }
  const releaseHeading = log.startsWith('# 🎉 Release') ? '🎉 Release' : '🎉 发布'

  const releaseLogs = extractReleaseLogs(log, releaseHeading)
  core.info(`releaseLogs: ${JSON.stringify(releaseLogs, null, 2)}`)
  if (!releaseLogs.length) {
    throw new Error('Release log does not contain any valid package sections')
  }
  const changelogMap = new Map(releaseLogs.map(item => [item.pkgName, item.changelog]))
  if (changelogMap.size !== releaseLogs.length) {
    throw new Error('Release log contains duplicate package names')
  }

  const { getPullRequestData, getPullRequestFiles } = useGithub(token)
  const prData = await getPullRequestData(prNumber) as PullRequestData
  if (prData.state !== 'open' || !prData.head.ref.startsWith('release/') || checkIsForkPr(prData)) {
    throw new Error('Release changelog confirmation requires an open, same-repository release pull request')
  }
  const { cloneRepo, checkoutBranch, isNeedCommit } = useGit(token)
  const defaultBranch = prData.base.ref
  await cloneRepo()
  await checkoutBranch(prData.head.ref)
  const changeFiles = await getPullRequestFiles(prNumber)
  core.info(`changeFiles: ${JSON.stringify(changeFiles, null, 2)}`)
  const releaseDirs = await getPullRequestReleaseDirs(changeFiles, getConfiguredPackages(cwd()))
  core.info(`releaseDirs: ${JSON.stringify(releaseDirs, null, 2)}`)
  const releaseNames = new Set(releaseDirs.map(release => release.name))
  const unknownPackages = releaseLogs.filter(item => !releaseNames.has(item.pkgName)).map(item => item.pkgName)
  if (unknownPackages.length) {
    throw new Error(`Release log contains unknown packages: ${unknownPackages.join(', ')}`)
  }
  const emptyPackages = releaseLogs.filter(item => !item.changelog.trim()).map(item => item.pkgName)
  if (emptyPackages.length) {
    throw new Error(`Release log is empty for packages: ${emptyPackages.join(', ')}`)
  }
  const invalidVersions = releaseLogs
    .filter(item => releaseDirs.find(release => release.name === item.pkgName)?.version !== item.version)
    .map(item => item.pkgName)
  if (invalidVersions.length) {
    throw new Error(`Release log version does not match the package manifest for: ${invalidVersions.join(', ')}`)
  }

  for (const release of releaseDirs) {
    const changelog = changelogMap.get(release.name)
    if (!changelog) {
      continue
    }
    const changelogFilePath = getChangelogFilePath(release, releaseHeading === '🎉 Release' ? 'en' : 'zh')

    const files = globSync(`${release.dir}/.changelog/*.md`)
    files.forEach((file) => {
      unlinkSync(file)
      core.info(`delete file: ${file}`)
    })
    if (!existsSync(changelogFilePath)) {
      mkdirSync(dirname(changelogFilePath), { recursive: true })
      writeFileSync(changelogFilePath, '', 'utf8')
    }
    else {
      await exec('git', ['fetch', 'origin', defaultBranch])
      await exec('git', ['checkout', `origin/${defaultBranch}`, '--', changelogFilePath])
    }

    const pkgChangelog = readFileSync(changelogFilePath, 'utf8')
    const index = pkgChangelog.indexOf('## 🌈')
    let newData = ''
    if (index === -1) {
      newData = pkgChangelog + changelog
    }
    else {
      newData = pkgChangelog.slice(0, index) + changelog + pkgChangelog.slice(index)
    }
    writeFileSync(changelogFilePath, newData, 'utf8')

    await exec('git', ['add', '-A', '--', release.dir])
    await exec('git', ['add', '--', changelogFilePath])
    await exec('git', ['status'])
    if (await isNeedCommit()) {
      const commitMsg = `chore: update ${release.name} ${basename(changelogFilePath)}`
      await exec('git', ['commit', '-m', commitMsg])
    }
  }

  await pushReleaseBranch(prData.head.ref)

  if (releaseHeading === '🎉 发布') {
    await publishReleaseTranslation(prNumber, releaseLogs, token)
  }
}

function isEnReleaseComment(body: string) {
  return body.startsWith(EN_RELEASE_HEADING) || body.startsWith(EN_LOG_HEAD)
}

/**
 * 拆出 `## 🌈` 版本标题(含日期)。翻译只处理正文,标题在英文评论中原样保留。
 */
function splitReleaseChangelog(changelog: string) {
  const match = changelog.match(/^## 🌈[^\n]*(?:\n+|$)/)
  if (!match) {
    return { heading: '', body: changelog }
  }
  return { heading: `${match[0].trimEnd()}\n\n`, body: changelog.slice(match[0].length) }
}

/**
 * 中文发布日志确认提交后,翻译已确认的中文内容并生成英文确认评论。
 * 已有英文评论时在原评论上合并更新(重置为待确认状态),避免中文日志多次修改确认后产生重复评论,
 * 没有英文评论时创建新评论。单个包翻译失败仅 warning,不影响其余包。
 */
async function publishReleaseTranslation(prNumber: number, releaseLogs: Array<{ pkgName: string, changelog: string }>, token: string) {
  const apiKey = core.getInput('translate-api-key', { trimWhitespace: true })
  if (!apiKey) {
    return
  }

  const baseURL = core.getInput('translate-base-url', { trimWhitespace: true })
  const model = core.getInput('translate-model', { trimWhitespace: true })
  /** pkgName → 翻译成功的英文段落 */
  const translatedSections = new Map<string, string>()

  for (const releaseLog of releaseLogs) {
    if (!releaseLog.changelog.trim()) {
      continue
    }
    try {
      const { heading, body } = splitReleaseChangelog(releaseLog.changelog)
      const text = body.trim() ? await translateText(apiKey, body, { baseURL, model }) : ''
      core.info(`en_md: ${text}`)
      translatedSections.set(releaseLog.pkgName, `${EN_RELEASE_HEADING}${releaseLog.pkgName}\n${heading}${text}`)
    }
    catch (err) {
      core.warning(`翻译 ${releaseLog.pkgName} 发布日志失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!translatedSections.size) {
    return
  }

  const { addComment, getCommentList, updateComment } = useGithub(token)
  const enCommentList = (await getCommentList(prNumber)).filter(comment => isEnReleaseComment(comment.body || ''))
  const lastEnComment = enCommentList[enCommentList.length - 1]
  // 合并后超过单条评论长度限制时退回创建新评论
  const comments = buildReleaseComments(EN_LOG_HEAD, mergeEnReleaseSections(lastEnComment?.body, translatedSections))
  if (lastEnComment && comments.length === 1) {
    await updateComment(lastEnComment.id, comments[0])
    return
  }
  for (const comment of comments) {
    await addComment(prNumber, comment)
  }
}

/**
 * 合并已有英文发布评论:本次翻译成功的包替换原段落并保持原顺序,
 * 其余包(不在本次确认范围或翻译失败)保留原翻译,新出现的包追加在末尾。
 */
function mergeEnReleaseSections(existingBody: string | undefined, translatedSections: Map<string, string>) {
  let existingLogs: Array<{ pkgName: string, changelog: string }> = []
  if (existingBody) {
    try {
      existingLogs = extractReleaseLogs(existingBody, '🎉 Release')
    }
    catch (err) {
      core.warning(`解析已有英文发布评论失败,将整体替换: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const existingNames = new Set(existingLogs.map(item => item.pkgName))
  const sections = existingLogs.map(item => translatedSections.get(item.pkgName) ?? `${EN_RELEASE_HEADING}${item.pkgName}\n${item.changelog}`)
  translatedSections.forEach((section, pkgName) => {
    if (!existingNames.has(pkgName)) {
      sections.push(section)
    }
  })
  return sections
}

async function pushReleaseBranch(branch: string) {
  for (let attempt = 1; attempt <= PUSH_MAX_ATTEMPTS; attempt++) {
    await exec('git', ['pull', '--rebase', 'origin', branch])
    const exitCode = await exec('git', ['push', 'origin', branch], { ignoreReturnCode: true })
    if (exitCode === 0) {
      return
    }
    core.info(`Push attempt ${attempt} failed, rebasing and retrying`)
  }
  throw new Error(`Failed to push ${branch} after ${PUSH_MAX_ATTEMPTS} attempts`)
}
