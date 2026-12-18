import type { PullRequestData } from '../types'
import { cwd } from 'node:process'
import { getInput, info, setOutput, warning } from '@actions/core'
import * as github from '@actions/github'
import { applyPullRequestTitleFallback, buildReleaseComments, extractChangelog, getConfiguredPackages, getInputPkgs, getPullRequestNumber, getPullRequestReleaseDirs, getSingleManifestPath, getStashChangelog, getSyncHint, getTagChangelog, isSingleMode, publishRelease, renderChangelogMarkdown, sortReleasePackages } from '../utils'
import useGit from '../utils/git'
import useGithub from '../utils/github'
import { translateText } from '../utils/translate'

export async function pull_request(token: string) {
  if (github.context.eventName !== 'pull_request') {
    return false
  }
  const pullRequestData = github.context.payload.pull_request as PullRequestData

  const isRelease = pullRequestData.head.ref.startsWith('release/')

  if (github.context.payload.action === 'opened') {
    if (!isRelease) {
      let logs = ''
      let prLog = extractChangelog(pullRequestData.body || '', getInputPkgs())
      if (!isSingleMode()) {
        try {
          const packages = getConfiguredPackages(cwd())
          prLog = await applyPullRequestTitleFallback(prLog, pullRequestData, packages, token, getPullRequestNumber())
        }
        catch (error) {
          warning(`monorepo 获取包信息失败，跳过 PR 标题回退: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      info(`pr_log: ${JSON.stringify(prLog, null, 2)}`)
      Object.keys(prLog).forEach((pkgName) => {
        if (!prLog[pkgName].length) {
          return
        }
        logs += `#### ${pkgName}\n`
        prLog[pkgName].forEach((log) => {
          logs += `- ${log}\n`
        },
        )
      })
      if (logs) {
        const syncHint = getSyncHint(prLog)
        const logHead = `(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的日志暂存区${syncHint}\n`
        const body = `${logHead}### 📝 更新日志\n\n${logs}\n\n <!-- FLOW-PR-CHANGELOG -->`

        setOutput('changelog', body)
      }
    }
    const isForkPr = pullRequestData.base.repo.full_name !== pullRequestData.head.repo.full_name

    if (isRelease && !isForkPr && github.context.payload.action === 'opened') {
      const prNumber = getPullRequestNumber()
      const useTagChangelog = isSingleMode()
      const { addComment, getLatestTag, getPullRequestFiles, getRepositoryFile } = useGithub(token)
      if (!useTagChangelog) {
        const { cloneRepo, checkoutBranch } = useGit(token)
        await cloneRepo()
        await checkoutBranch(pullRequestData.head.ref)
      }
      const changeFiles = await getPullRequestFiles(prNumber)
      info(`changeFiles: ${JSON.stringify(changeFiles, null, 2)}`)
      let releaseDirs
      if (useTagChangelog) {
        const manifestPath = getSingleManifestPath()
        const manifestContent = await getRepositoryFile(manifestPath, pullRequestData.head.sha)
        releaseDirs = getPullRequestReleaseDirs(changeFiles, undefined, { [manifestPath]: manifestContent })
      }
      else {
        const configuredPackages = getConfiguredPackages(cwd())
        releaseDirs = getPullRequestReleaseDirs(changeFiles, configuredPackages)
      }
      info(`releaseDirs: ${JSON.stringify(releaseDirs, null, 2)}`)
      setOutput('changelog', '')
      if (!releaseDirs.length) {
        info('没有更新发布版本')
        return
      }
      const zhComments: string[] = []
      const enComments: string[] = []
      const logHead = '(删除此行代表确认该日志): 修改并确认日志后删除这一行，机器人会提交到 本 PR 的 CHANGELOG.md 文件中\n'
      const currentDate = new Date()
      const year = currentDate.getFullYear()
      const month = String(currentDate.getMonth() + 1).padStart(2, '0')
      const day = String(currentDate.getDate()).padStart(2, '0')

      for (const release of releaseDirs) {
        if (release.tag === 'latest' || useTagChangelog) {
          let md: string
          if (useTagChangelog) {
            const configuredFromTag = getInput('from-tag', { trimWhitespace: true })
            const toRef = getInput('to-tag', { trimWhitespace: true }) || pullRequestData.base.ref
            const fromTag = configuredFromTag || await getLatestTag(toRef, release.tag === 'latest')
            const strategy = configuredFromTag ? 'configured' : fromTag ? release.tag === 'latest' ? 'stable' : 'prerelease' : 'full-history'
            info(`tag changelog: strategy=${strategy}, from=${fromTag || '<repository-start>'}, to=${toRef}`)
            if (!fromTag)
              warning(`未找到历史 tag,将扫描 ${toRef} 的全部提交`)
            md = await getTagChangelog(token, [release.name], fromTag, toRef)
          }
          else {
            const changelogs = getStashChangelog(release.dir, release.type)
            md = renderChangelogMarkdown(changelogs.changelogs)
          }
          info(`markdownChangelogs: ${md}`)
          // 中文日志
          const zhBody = `# 🎉 发布 ${release.name}\n## 🌈 ${release.version} \`${year}-${month}-${day}\` \n\n${md}`
          zhComments.push(zhBody)

          const apiKey = getInput('translate-api-key', { trimWhitespace: true })
          const baseURL = getInput('translate-base-url', { trimWhitespace: true })
          const model = getInput('translate-model', { trimWhitespace: true })
          if (apiKey && md) {
            try {
              const text = await translateText(apiKey, md, { baseURL, model })
              info(`en_md: ${text}`)
              const enBody = `# 🎉 Release ${release.name}\n## 🌈 ${release.version} \`${year}-${month}-${day}\` \n\n${text}`
              enComments.push(enBody)
            }
            catch (err) {
              info(`翻译失败，${err}`)
            }
          }
        }
      }

      for (const comment of buildReleaseComments(logHead, zhComments)) {
        await addComment(prNumber, comment)
      }
      for (const comment of buildReleaseComments(logHead.replace('CHANGELOG.md', 'CHANGELOG.en-US.md'), enComments)) {
        await addComment(prNumber, comment)
      }
    }
  }

  if (github.context.payload.action === 'closed') {
    if (!isRelease) {
      return false
    }
    if (github.context.payload.action === 'closed' && github.context.payload.pull_request?.merged) {
      const prNumber = getPullRequestNumber()
      const { createRelease, getPullRequestFiles, hasRelease } = useGithub(token)
      if (!pullRequestData.merge_commit_sha)
        throw new Error('The merged pull request does not have a merge commit SHA')
      await useGit(token).checkoutCommit(pullRequestData.merge_commit_sha)
      const changeFiles = await getPullRequestFiles(prNumber)
      info(`changeFiles: ${JSON.stringify(changeFiles, null, 2)}`)
      const packages = getConfiguredPackages(cwd())
      const releaseDirs = sortReleasePackages(getPullRequestReleaseDirs(changeFiles, packages), packages)
      info(`releaseDirs: ${JSON.stringify(releaseDirs, null, 2)}`)
      if (!releaseDirs.length) {
        info('没有更新发布版本')
        return
      }
      for (const release of releaseDirs) {
        const usePlainTag = isSingleMode()
        const title = usePlainTag ? release.version : `${release.name}@${release.version}`
        const shouldCreateRelease = usePlainTag || release.type === 'flutter' || Boolean(release.changelog && release.tag === 'latest')

        if (release.private) {
          info(`${release.name} is private package, skip publish`)
        }
        else if (release.type === 'node') {
          await publishRelease(release, usePlainTag)
        }

        if (shouldCreateRelease) {
          if (await hasRelease(title)) {
            info(`${release.name} release already exists: ${title}`)
          }
          else {
            info(`Creating release for ${release.name}: ${title}`)
            await createRelease(title, title, release.changelog, pullRequestData.merge_commit_sha, usePlainTag && release.tag !== 'latest')
            info(`${release.name} release created: ${title}`)
          }
        }
      }
    }
  }
}
