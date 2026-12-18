import type { Tokens, TokensList } from 'marked'
import type { PackagesChangelog, PackageSync, PackageType, PullRequestData, PullRequestFiles, ReleasePackage } from '../types'
import type { Package } from './get-packages'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import * as core from '@actions/core'
import * as github from '@actions/github'
import camelcase from 'camelcase'
import { marked } from 'marked'
import { globSync } from 'tinyglobby'
import { parse } from 'yaml'
import { CHANGELOG_REG, NEW_VERSION_REG, OLD_VERSION_REG, SKIP_CHANGELOG_REG } from '../consts'
import { getPackages, getSinglePackage } from './get-packages'
import useGithub from './github'

export { getPackages, getSinglePackage }

export function getMode(): 'single' | 'monorepo' {
  return core.getInput('mode', { trimWhitespace: true }) === 'single' ? 'single' : 'monorepo'
}

export function isSingleMode(): boolean {
  return getMode() === 'single'
}

function getEnglishChangelogPath(path: string): string {
  return path.endsWith('.md') ? path.replace(/\.md$/, '.en-US.md') : `${path}.en-US.md`
}

export function getChangelogFilePath(release: ReleasePackage, lang: 'zh' | 'en'): string {
  const customPath = core.getInput('changelog-path', { trimWhitespace: true })
  if (customPath) {
    if (lang === 'en') {
      return getEnglishChangelogPath(customPath)
    }
    return customPath
  }
  const fileName = lang === 'en' ? 'CHANGELOG.en-US.md' : 'CHANGELOG.md'
  return `${release.dir}/${fileName}`
}

const USE_PASCAL_CASE_REG = /^Use(?=[A-Z])/
const T_PREFIXED_PASCAL_CASE_REG = /^[tT](?=[A-Z])/
const RN_TO_LF_REG = /\r\n/g
const COMMON_PR_REG = /\[(?:common|icons)#\d+\]/
const CONTRIBUTOR_WITH_SPACE_REG = /@.*\s$/
const GITHUB_COMMENT_MAX_LENGTH = 65536
type ReleaseHeading = '🎉 Release' | '🎉 发布'

export function pascalCase(str: string) {
  if (str.toLowerCase() === 'qrcode') {
    return 'QRCode'
  }
  // T 开头且第二个字母为大写（如 TActionSheet / tActionSheet）时，仅固定开头 T 为大写，其余保持原样
  if (T_PREFIXED_PASCAL_CASE_REG.test(str)) {
    return `T${str.slice(1)}`
  }
  const pascalCaseStr = camelcase(str, { pascalCase: true })
  if (pascalCaseStr.startsWith('Use')) {
    return pascalCaseStr.replace(USE_PASCAL_CASE_REG, 'use')
  }
  return pascalCaseStr
}

export function parseMarkdown(markdown: string): TokensList {
  return marked.lexer(markdown)
}

function getChangelogHeading() {
  return parseMarkdown('### 📝 更新日志')[0] as Tokens.Heading
}

export function isExtractPRLog(prData: PullRequestData) {
  if (prData.user.type === 'Bot') {
    return false
  }

  if (prData.labels.some(label => label.name === 'skip-changelog')) {
    return false
  }

  if (prData.head.ref.startsWith('release/')) {
    return false
  }

  if (prData.body && SKIP_CHANGELOG_REG.test(prData.body)) {
    return false
  }

  return true
}

export function isReleasePR(prData: PullRequestData) {
  return prData.head.ref.startsWith('release/')
}

/**
 * 提取 PR 日志
 */
export function extractChangelog(markdown: string, pkgNames: string[]) {
  const md = parseMarkdown(markdown)
  const changelogHeading = getChangelogHeading()
  const pkgDepth = changelogHeading.depth + 1
  let pkgName = ''
  const pkgLogs: Record<string, string[]> = {}
  pkgNames.forEach((name) => {
    pkgLogs[name] = []
  })
  let collectLogs = false
  /** body 中出现的包名 heading（不含 `all`），用于限定 `all` 的分发范围 */
  const mentionedPkgNames = new Set<string>()
  /** 暂存 `all` 的列表项，两趟处理：先收集中出现的 heading，再分发 */
  const allListItems: string[] = []

  md.forEach((token) => {
    if (token.type === changelogHeading.type && token.depth === changelogHeading.depth) {
      collectLogs = token.text === changelogHeading.text
    }

    if (collectLogs && token.type === 'heading' && token.depth === pkgDepth) {
      pkgName = token.text
      if (pkgName !== 'all') {
        mentionedPkgNames.add(pkgName)
      }
    }
    if (collectLogs && token.type === 'list' && (pkgName === 'all' || pkgNames.includes(pkgName))) {
      const items = token.items as Tokens.ListItem[]
      items.forEach((item) => {
        if (item.type === 'list_item' && item.tokens.length) {
          const token = item.tokens[0] as Tokens.Text
          if (pkgName === 'all') {
            allListItems.push(token.text)
          }
          else {
            pkgLogs[pkgName].push(token.text)
          }
        }
      })
    }
  })

  // 第二趟：将 `all` 中暂存的条目分发到 body 中显式出现的包
  if (allListItems.length) {
    const targetPkgNames = mentionedPkgNames.size > 0 ? pkgNames.filter(n => mentionedPkgNames.has(n)) : pkgNames
    allListItems.forEach((text) => {
      targetPkgNames.forEach(name => pkgLogs[name].push(text))
    })
  }

  return pkgLogs
}

/**
 * 提取 release 日志
 */
export function extractReleaseLog(markdown: string) {
  return extractReleaseLogs(markdown)[0] || { pkgName: '', changelog: '' }
}

/**
 * 提取单条或合并后的 release 日志
 */
export function extractReleaseLogs(markdown: string, expectedHeading?: ReleaseHeading) {
  const releaseLogs: Array<{ pkgName: string, version: string, changelog: string }> = []
  let currentLog: { pkgName: string, version: string, changelog: string } | undefined

  parseMarkdown(markdown.replace(RN_TO_LF_REG, '\n')).forEach((token) => {
    if (token.type === 'heading') {
      const heading: ReleaseHeading | undefined = token.text.startsWith('🎉 Release')
        ? '🎉 Release'
        : token.text.startsWith('🎉 发布')
          ? '🎉 发布'
          : undefined
      if (heading && token.depth !== 1) {
        throw new Error(`Release package heading must be level 1: ${token.raw.trim()}`)
      }
      if (heading && expectedHeading && heading !== expectedHeading) {
        throw new Error('Release log contains mixed languages')
      }
      if (token.depth !== 1) {
        if (currentLog) {
          if (token.depth === 2 && token.text.startsWith('🌈'))
            currentLog.version = token.text.slice('🌈'.length).trim().split(/\s+/)[0] || ''
          currentLog.changelog += `${token.raw.trimEnd()}\n\n`
        }
        return
      }

      const pkgName = heading ? token.text.replace(heading, '').trim() : ''
      if (heading && !pkgName) {
        throw new Error('Release package heading is missing a package name')
      }
      currentLog = pkgName ? { pkgName, version: '', changelog: '' } : undefined
      if (currentLog) {
        releaseLogs.push(currentLog)
      }
      return
    }

    if (currentLog && token.type !== 'space' && token.type !== 'hr') {
      currentLog.changelog += `${token.raw.trimEnd()}\n\n`
    }
  })

  return releaseLogs
}

export function buildReleaseComments(logHead: string, sections: string[], maxLength = GITHUB_COMMENT_MAX_LENGTH) {
  const separator = '\n\n---\n\n'
  const comments: string[] = []
  let body = logHead

  sections.forEach((section) => {
    const addition = body === logHead ? section : `${separator}${section}`
    if (body.length + addition.length <= maxLength) {
      body += addition
      return
    }
    if (body === logHead) {
      throw new Error('A release changelog section exceeds the GitHub comment length limit')
    }
    comments.push(body)
    body = `${logHead}${section}`
    if (body.length > maxLength) {
      throw new Error('A release changelog section exceeds the GitHub comment length limit')
    }
  })

  if (body !== logHead) {
    comments.push(body)
  }
  return comments
}

export function stashPackageChangelog(prData: PullRequestData, packages: Package[], prChangelog: PackagesChangelog) {
  packages.forEach((pkg) => {
    const changelogData = prChangelog[pkg.name]
    if (!changelogData)
      return

    const changelogDir = `${pkg.dir}/.changelog`
    if (!existsSync(changelogDir)) {
      mkdirSync(changelogDir, { recursive: true })
    }

    const logs = changelogData
      .map((log) => {
        const contributor = prData.user.login === 'tdesign-bot' || CONTRIBUTOR_WITH_SPACE_REG.test(log) ? '' : ` @${prData.user.login}`
        const prLink = COMMON_PR_REG.test(log) ? '' : ` ([#${prData.number}](${prData.html_url}))`
        return `- ${log}${contributor}${prLink}`
      })
      .filter(Boolean)
      .join('\n')

    const logFilePath = `${changelogDir}/pr-${prData.number}.md`
    const skipChangelog = !isExtractPRLog(prData)
    if (!logs || skipChangelog) {
      if (existsSync(logFilePath)) {
        unlinkSync(logFilePath)
      }
      return
    }
    const logHead = [
      '---',
      `pr_number: ${prData.number}`,
      `contributor: ${prData.user.login}`,
      '---',
      '\n',
    ].join('\n')
    const logContent = `${logHead}${logs}\n`

    core.info(`Attempting to write to ${logFilePath}`)
    writeFileSync(logFilePath, logContent, 'utf8')
    core.info(`Successfully wrote changelog to ${logFilePath}`)
  })
}

function getManifestType(filename: string): PackageType | undefined {
  const manifestName = basename(filename)
  if (manifestName === 'package.json')
    return 'node'
  if (manifestName === 'pubspec.yaml')
    return 'flutter'
}

function getPubspecVersion(patch: string, marker: '+' | '-') {
  for (const line of patch.split('\n')) {
    if (!line.startsWith(marker) || !/^version\s*:/.test(line.slice(1)))
      continue

    const data = parse(line.slice(1))
    if (data && typeof data === 'object' && 'version' in data && (typeof data.version === 'string' || typeof data.version === 'number'))
      return String(data.version)
  }
}

function getChangedVersions(patch: string, type: PackageType) {
  if (type === 'node') {
    return {
      oldVersion: patch.match(OLD_VERSION_REG)?.[1],
      newVersion: patch.match(NEW_VERSION_REG)?.[1],
    }
  }

  return {
    oldVersion: getPubspecVersion(patch, '-'),
    newVersion: getPubspecVersion(patch, '+'),
  }
}

function readPackageManifest(path: string, type: PackageType, manifestContents?: Record<string, string>): Record<string, unknown> {
  const content = manifestContents?.[path] ?? readFileSync(path, 'utf8')
  const data = type === 'node' ? JSON.parse(content) : parse(content)
  if (!data || typeof data !== 'object')
    throw new Error(`Package manifest "${path}" must contain an object`)
  return data
}

export function getPullRequestReleaseDirs(prFiles: PullRequestFiles, packages?: Package[], manifestContents?: Record<string, string>): ReleasePackage[] {
  const zhChangelogs: Record<string, string> = {}
  const enChangelogs: Record<string, string> = {}
  const customChangelogPath = isSingleMode() ? core.getInput('changelog-path', { trimWhitespace: true }).replace(/^\.\//, '') : ''
  const customEnChangelogPath = customChangelogPath
    ? getEnglishChangelogPath(customChangelogPath)
    : ''
  const singleChangelogKey = '__single__'

  return prFiles.filter((file) => {
    const changelogKey = customChangelogPath ? singleChangelogKey : dirname(file.filename)
    const isZhChangelog = customChangelogPath ? file.filename === customChangelogPath : file.filename.includes('CHANGELOG.md')
    const isEnChangelog = customEnChangelogPath ? file.filename === customEnChangelogPath : file.filename.includes('CHANGELOG.en-US.md')

    if ((isZhChangelog || isEnChangelog) && !file.patch)
      throw new Error(`Cannot determine release changelog because the patch for "${file.filename}" is unavailable`)

    if (isZhChangelog && file.patch) {
      const logs: string[] = []
      let isSkip = false
      let hasNewReleaseLog = false
      file.patch.split('\n').forEach((item) => {
        if (isSkip)
          return
        if (item.startsWith('+')) {
          const log = item.slice(1)
          if (hasNewReleaseLog && log.includes('## 🌈')) {
            isSkip = true
            return
          }
          if (log.includes('## 🌈')) {
            hasNewReleaseLog = true
          }
          logs.push(log.trimEnd())
        }
      })
      zhChangelogs[changelogKey] = logs.join('\n')
    }

    if (isEnChangelog && file.patch) {
      const logs: string[] = []
      let isSkip = false
      let hasNewReleaseLog = false
      file.patch.split('\n').forEach((item) => {
        if (isSkip)
          return
        if (item.startsWith('+')) {
          const log = item.slice(1)
          if (hasNewReleaseLog && log.includes('## 🌈')) {
            isSkip = true
            return
          }
          if (log.includes('## 🌈')) {
            hasNewReleaseLog = true
          }
          logs.push(log.trimEnd())
        }
      })
      enChangelogs[changelogKey] = logs.slice(1).join('\n')
    }

    if (file.status !== 'modified') {
      return false
    }
    const type = getManifestType(file.filename)
    if (!type) {
      return false
    }
    if (manifestContents && !(file.filename in manifestContents)) {
      return false
    }
    if (packages && !packages.some(pkg => pkg.type === type && pkg.dir === resolve(dirname(file.filename)))) {
      return false
    }
    if (!file.patch) {
      throw new Error(`Cannot determine version changes because the patch for "${file.filename}" is unavailable`)
    }
    if (!file.patch.includes('version')) {
      return false
    }
    const { newVersion, oldVersion } = getChangedVersions(file.patch, type)
    if (!newVersion || !oldVersion) {
      return false
    }
    if (newVersion === oldVersion) {
      return false
    }

    return true
  }).map((file) => {
    const type = getManifestType(file.filename) as PackageType
    const packageData = readPackageManifest(file.filename, type, manifestContents)
    const { newVersion: version, oldVersion } = getChangedVersions(file.patch || '', type)
    if (typeof packageData.name !== 'string')
      throw new Error(`Package manifest "${file.filename}" is missing a valid "name" field`)
    if (typeof packageData.version !== 'string' && typeof packageData.version !== 'number')
      throw new Error(`Package manifest "${file.filename}" is missing a valid "version" field`)
    if (String(packageData.version) !== version)
      throw new Error(`Package manifest "${file.filename}" has version "${packageData.version}", expected "${version}" from the pull request diff`)

    const prereleaseTag = version.match(/-([0-9A-Z-]+)(?:\.|$)/i)?.[1]?.toLowerCase()
    let tag = prereleaseTag || 'latest'
    if (!prereleaseTag && version.includes('beta'))
      tag = 'beta'
    if (!prereleaseTag && version.includes('alpha'))
      tag = 'alpha'
    const changelogKey = customChangelogPath ? singleChangelogKey : dirname(file.filename)
    let changelog = zhChangelogs[changelogKey] || ''
    if (changelog && enChangelogs[changelogKey]) {
      changelog = [...changelog, '\n---\n', enChangelogs[changelogKey]].join('')
    }
    return {
      dir: dirname(file.filename),
      name: packageData.name,
      private: type === 'node' ? packageData.private === true : packageData.publish_to === 'none',
      version,
      oldVersion: oldVersion as string,
      type,
      tag,
      changelog,
    }
  })
}

export function getStashChangelog(path: string, type: PackageType) {
  const files = globSync(`${path}/.changelog/*.md`)
  const manifestPath = `${path}/${type === 'node' ? 'package.json' : 'pubspec.yaml'}`
  const manifest = readPackageManifest(manifestPath, type)
  if (typeof manifest.name !== 'string')
    throw new Error(`Package manifest "${manifestPath}" is missing a valid "name" field`)
  if (typeof manifest.version !== 'string' && typeof manifest.version !== 'number')
    throw new Error(`Package manifest "${manifestPath}" is missing a valid "version" field`)
  const changelogs: string[] = []
  files.forEach((file) => {
    readFileSync(file, 'utf8').split('\n').forEach((line) => {
      if (line && line.startsWith('- ')) {
        changelogs.push(line)
      }
    },
    )
  })
  return { pkg: manifest.name, version: String(manifest.version), changelogs }
}

export function renderChangelogMarkdown(changelogs: string[]) {
  const featList: Record<string, string[]> = {}
  const fixList: Record<string, string[]> = {}
  const docsList: Record<string, string[]> = {}
  const perfList: Record<string, string[]> = {}
  const breakingList: Record<string, string[]> = {}
  const otherList: Record<string, string[]> = {}

  changelogs.forEach((log) => {
    const type = log.match(CHANGELOG_REG)?.[1] || ''
    const scope = pascalCase(log.match(CHANGELOG_REG)?.[2] || '')
    const message = log.match(CHANGELOG_REG)?.[3] || ''
    if (!message) {
      return
    }

    switch (type) {
      case 'feat':
        Reflect.has(featList, scope) ? featList[scope].push(message) : featList[scope] = [message]
        break
      case 'fix':
        Reflect.has(fixList, scope) ? fixList[scope].push(message) : fixList[scope] = [message]
        break
      case 'docs':
      case 'doc':
        Reflect.has(docsList, scope) ? docsList[scope].push(message) : docsList[scope] = [message]
        break
      case 'perf':
      case 'refactor':
        Reflect.has(perfList, scope) ? perfList[scope].push(message) : perfList[scope] = [message]
        break
      case 'breaking':
      case 'break':
        Reflect.has(breakingList, scope) ? breakingList[scope].push(message) : breakingList[scope] = [message]
        break
      default:
        Reflect.has(otherList, scope) ? otherList[scope].push(message) : otherList[scope] = [message]
    }
  })

  return [
    renderChangelog('### 🚨 Breaking Changes', breakingList),
    renderChangelog('### 🚀 Features', featList),
    renderChangelog('### 🐞 Bug Fixes', fixList),
    renderChangelog('### 📈 Performance', perfList),
    renderChangelog('### 📝 Documentation', docsList),
    renderChangelog('### 🚧 Others', otherList),
  ].filter(n => n).join('\n')
}

/**
 * 从 PR body 提取「基于 tag 区间」的发布日志(单仓扁平格式):
 * 直接贴在 `### 📝 更新日志` 标题下的列表(无 `#### package` 分段),
 * 以及 `#### all` / `#### <pkgName>` 分段。返回纯日志条目(不含 `- ` 前缀)。
 */
function extractTagChangelogLogs(markdown: string, pkgNames: string[]): string[] {
  const md = parseMarkdown(markdown)
  const changelogHeading = getChangelogHeading()
  const pkgDepth = changelogHeading.depth + 1
  let collectLogs = false
  let pkgName = ''
  const logs: string[] = []
  /** body 中出现的包名 heading（不含 `all`），用于限定 `all` 的分发范围 */
  const mentionedPkgNames = new Set<string>()
  /** 暂存 `all` 的列表项 */
  const allListItems: string[] = []

  md.forEach((token) => {
    if (token.type === changelogHeading.type && token.depth === changelogHeading.depth) {
      collectLogs = token.text === changelogHeading.text
      pkgName = ''
      return
    }
    if (!collectLogs) {
      return
    }
    if (token.type === 'heading') {
      if (token.depth === pkgDepth) {
        pkgName = token.text
        if (pkgName !== 'all') {
          mentionedPkgNames.add(pkgName)
        }
      }
      else {
        // 离开更新日志区块
        collectLogs = false
      }
      return
    }
    if (token.type === 'list') {
      const items = token.items as Tokens.ListItem[]
      if (pkgName === 'all' || pkgNames.includes(pkgName) || pkgName === '') {
        if (pkgName === 'all') {
          items.forEach((item) => {
            if (item.type === 'list_item' && item.tokens.length) {
              allListItems.push((item.tokens[0] as Tokens.Text).text)
            }
          })
        }
        else {
          items.forEach((item) => {
            if (item.type === 'list_item' && item.tokens.length) {
              logs.push((item.tokens[0] as Tokens.Text).text)
            }
          })
        }
      }
    }
  })

  // 第二趟：将 `all` 中暂存的条目按实际出现的包数分发
  if (allListItems.length) {
    const targetCount = mentionedPkgNames.size > 0 ? pkgNames.filter(n => mentionedPkgNames.has(n)).length : pkgNames.length
    allListItems.forEach((text) => {
      for (let i = 0; i < targetCount; i++) {
        logs.push(text)
      }
    })
  }

  return logs
}

function isRenderableChangelogLog(log: string): boolean {
  return CHANGELOG_REG.test(`- ${log}`)
}

function getPullRequestTitleLog(title: string): string | undefined {
  const normalizedTitle = title.trim()
  if (!normalizedTitle)
    return undefined
  return isRenderableChangelogLog(normalizedTitle) ? normalizedTitle : `other: ${normalizedTitle}`
}

export function getPackageNamesForFiles(files: Array<{ filename: string }>, packages: Package[]): string[] {
  const matchedPackageNames = new Set<string>()

  files.forEach(({ filename }) => {
    let matchedPackage: Package | undefined
    let matchedDirLength = -1
    packages.forEach((pkg) => {
      const relativeDir = pkg.relativeDir.replace(/^\.\//, '')
      const dir = relativeDir === '.' ? '' : relativeDir.replace(/\/$/, '')
      const isMatched = dir === '' || filename === dir || filename.startsWith(`${dir}/`)
      if (isMatched && dir.length > matchedDirLength) {
        matchedPackage = pkg
        matchedDirLength = dir.length
      }
    })
    if (matchedPackage) {
      matchedPackageNames.add(matchedPackage.name)
    }
  })

  return packages.filter(pkg => matchedPackageNames.has(pkg.name)).map(pkg => pkg.name)
}

/**
 * monorepo 模式下，PR body 未提供有效日志时，回退使用 PR 标题作为日志，
 * 并按 PR 修改文件所属包确定目标包。
 */
export async function applyPullRequestTitleFallback(
  prLog: PackagesChangelog,
  prData: PullRequestData,
  packages: Package[],
  token: string,
  prNumber = prData.number,
): Promise<PackagesChangelog> {
  if (isSingleMode()) {
    return prLog
  }
  if (Object.values(prLog).some(logs => logs.some(isRenderableChangelogLog))) {
    return prLog
  }
  if (!isExtractPRLog(prData)) {
    return prLog
  }
  const titleLog = getPullRequestTitleLog(prData.title || '')
  if (!titleLog || !packages.length) {
    return prLog
  }

  let files: PullRequestFiles
  try {
    files = await useGithub(token).getPullRequestFiles(prNumber)
  }
  catch (error) {
    core.warning(`applyPullRequestTitleFallback: 获取 PR #${prNumber} 文件失败: ${error instanceof Error ? error.message : String(error)}`)
    return prLog
  }

  const targetPkgNames = getPackageNamesForFiles(files, packages)
  if (!targetPkgNames.length) {
    return prLog
  }

  const fallbackLog: PackagesChangelog = { ...prLog }
  targetPkgNames.forEach((pkgName) => {
    const existingLogs = fallbackLog[pkgName] || []
    fallbackLog[pkgName] = existingLogs.some(isRenderableChangelogLog) ? existingLogs : [...existingLogs, titleLog]
  })
  core.info(`applyPullRequestTitleFallback: PR #${prNumber} 未提供有效更新日志,使用 PR 标题回退到 ${targetPkgNames.join(', ')}`)
  return fallbackLog
}

/**
 * 基于两个 tag(或 ref)之间已合并 PR 的 body 生成发布日志(单仓)。
 * fromRef 为空时扫描 toRef 的全部历史。
 */
export async function getTagChangelog(token: string, pkgNames: string[], fromRef: string | undefined, toRef: string): Promise<string> {
  const { getMergedPrNumbersBetweenRefs, getPullRequestData } = useGithub(token)
  const prNumbers = await getMergedPrNumbersBetweenRefs(fromRef, toRef)
  const logs: string[] = []
  let failedPullRequests = 0

  for (const prNumber of prNumbers) {
    try {
      const prData = await getPullRequestData(prNumber)
      if (!isExtractPRLog(prData)) {
        continue
      }
      const prLogs = extractTagChangelogLogs(prData.body || '', pkgNames).filter(isRenderableChangelogLog)
      if (!prLogs.length) {
        const titleLog = getPullRequestTitleLog(prData.title)
        if (titleLog) {
          prLogs.push(titleLog)
          core.info(`getTagChangelog: PR #${prNumber} 未提供有效更新日志,使用 PR 标题`)
        }
      }
      prLogs.forEach((log) => {
        const contributor = prData.user.login === 'tdesign-bot' || CONTRIBUTOR_WITH_SPACE_REG.test(log) ? '' : ` @${prData.user.login}`
        const prLink = COMMON_PR_REG.test(log) ? '' : ` ([#${prNumber}](${prData.html_url}))`
        logs.push(`- ${log}${contributor}${prLink}`)
      })
    }
    catch (error) {
      failedPullRequests++
      core.warning(`getTagChangelog: 跳过 PR #${prNumber}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  core.info(`getTagChangelog: 扫描 ${prNumbers.length} 个 PR,生成 ${logs.length} 条日志`)
  if (failedPullRequests)
    core.warning(`getTagChangelog: ${failedPullRequests} 个 PR 查询失败,发布日志可能不完整`)

  return renderChangelogMarkdown(logs)
}

function renderChangelog(heading: string, changelogs: Record<string, string[]>) {
  let content = ''
  const keys = Object.keys(changelogs).sort()
  if (!keys.length) {
    return ''
  }
  content += `${heading}\n\n`
  keys.forEach((key) => {
    if (key && changelogs[key].length > 1) {
      content += `- \`${key}\`: \n`
      changelogs[key].forEach((log) => {
        content += `  - ${log}\n`
      })
    }
    else {
      changelogs[key].forEach((log) => {
        content += '-'
        content += key ? ` \`${key}\`:` : ''
        content += ` ${log}\n`
      })
    }
  })
  return content
}

export function getPullRequestNumber() {
  if (github.context.eventName === 'pull_request') {
    return Number(github.context.payload.number)
  }
  if (github.context.eventName === 'pull_request_review') {
    return Number(github.context.payload.pull_request?.number)
  }
  if (github.context.eventName === 'issue_comment' && github.context.payload.issue?.pull_request) {
    return Number(github.context.payload.issue.number)
  }
  return 0
}

export function getPullRequestBody() {
  let body = ''
  if (github.context.eventName === 'pull_request') {
    body = github.context.payload.pull_request?.body || ''
  }
  if (github.context.eventName === 'issue_comment' && github.context.payload.issue?.pull_request) {
    body = github.context.payload.comment?.body || ''
  }
  return body
}

export function saveReleaseLog(path: string, log: string) {
  if (!existsSync(path)) {
    writeFileSync(path, log, 'utf8')
  }
}

export async function getPrCommentWhitelist() {
  const response = await fetch('https://raw.githubusercontent.com/Tencent/tdesign/refs/heads/main/.github/.pr-comment-ci-whitelist')
  const whitelist = await response.text()
  return whitelist.split('\n')
}

export function getInputPkgs() {
  return core.getMultilineInput('packages', { trimWhitespace: true })
    .flatMap(line => line.split(','))
    .map(pkg => pkg.trim())
    .filter(Boolean)
}

/**
 * 解析 `sync-packages` 输入(`源包:目标包1,目标包2`,每行一条)。
 * 同一源包出现在多行时合并目标;不校验包名是否是已配置的包。
 */
export function parseSyncPackages(): PackageSync[] {
  const lines = core.getMultilineInput('sync-packages', { trimWhitespace: true })
  const syncMap = new Map<string, Set<string>>()
  lines.forEach((line) => {
    const separatorIndex = line.indexOf(':')
    if (separatorIndex <= 0) {
      throw new Error(`sync-packages line must be in the "source:target1,target2" format: ${line}`)
    }
    const source = line.slice(0, separatorIndex).trim()
    const targets = line.slice(separatorIndex + 1).split(',').map(target => target.trim()).filter(Boolean)
    if (!source || !targets.length) {
      throw new Error(`sync-packages line must specify a source package and at least one target package: ${line}`)
    }
    const merged = syncMap.get(source) || new Set<string>()
    targets.forEach(target => merged.add(target))
    syncMap.set(source, merged)
  })
  return [...syncMap.entries()].map(([source, targets]) => ({ source, targets: [...targets] }))
}

/**
 * 返回校验过的日志同步关系;源包或目标包不是已配置的包时抛错。
 */
export function getSyncPackages(packageNames: string[]): PackageSync[] {
  const syncs = parseSyncPackages()
  const knownNames = new Set(packageNames)
  syncs.forEach(({ source, targets }) => {
    const unknownPackages = [source, ...targets].filter(name => !knownNames.has(name))
    if (unknownPackages.length) {
      throw new Error(`sync-packages references unknown packages: ${unknownPackages.join(', ')}`)
    }
    if (targets.includes(source)) {
      throw new Error(`sync-packages source package cannot be its own target: ${source}`)
    }
  })
  return syncs
}

/**
 * 将源包日志追加到各目标包(目标包已有的相同条目不重复追加)。
 * 源包条目取自同步前的结果,因此不做 a→b、b→c 的传递同步。
 */
export function syncChangelog(changelog: PackagesChangelog, syncs: PackageSync[]): PackagesChangelog {
  if (!syncs.length) {
    return changelog
  }
  const originalLogs = new Map(Object.entries(changelog))
  const syncedChangelog = { ...changelog }
  syncs.forEach(({ source, targets }) => {
    const sourceLogs = originalLogs.get(source)
    if (!sourceLogs?.length) {
      return
    }
    targets.forEach((target) => {
      const targetLogs = originalLogs.get(target)
      if (!targetLogs) {
        return
      }
      syncedChangelog[target] = [...targetLogs, ...sourceLogs.filter(log => !targetLogs.includes(log))]
    })
  })
  return syncedChangelog
}

/**
 * 普通 PR 预览评论的同步提示:仅在 body 中源包下确有日志时返回提示文案。
 */
export function getSyncHint(prLog: PackagesChangelog): string {
  const hints = parseSyncPackages()
    .filter(({ source }) => prLog[source]?.length)
    .map(({ source, targets }) => `\`${source}\` 的日志会同步到 ${targets.map(target => `\`${target}\``).join('、')}`)
  return hints.length ? `（${hints.join('；')}）` : ''
}

export function getSingleManifestPath(): string {
  return core.getInput('manifest-path', { trimWhitespace: true }).replace(/^\.\//, '') || 'package.json'
}

export function getConfiguredPackages(path: string) {
  if (isSingleMode()) {
    return [getSinglePackage(path, resolve(path, getSingleManifestPath()))]
  }
  const packageNames = getInputPkgs()
  const packages = getPackages(path)
  return packageNames.length ? packages.filter(pkg => packageNames.includes(pkg.name)) : packages
}

export function checkReleaseBranch(prData: PullRequestData) {
  return prData.head.ref.startsWith('release/')
}
export function checkIsForkPr(prData: PullRequestData) {
  return !prData.head.repo || prData.head.repo.full_name !== prData.base.repo.full_name
}
