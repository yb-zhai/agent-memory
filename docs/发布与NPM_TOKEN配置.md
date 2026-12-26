# 发布与 NPM_TOKEN 配置（2026-12-27 起）

> 适用：`dsh-nebula-memory`（本仓库）与 `nebula-workbuddy-mcp`（同级的 `nebula-workbuddy` 仓库）。
> 两个仓库的 `.github/workflows/release.yml` 都支持在 GitHub Actions 里执行 `npm publish`。

## 1. NPM_TOKEN 配置（GitHub Actions secret）

两个仓库分别配置：

- `yb-zhai/agent-memory` → Settings → Secrets and variables → Actions → New repository secret，名称 **`NPM_TOKEN`**
- `yb-zhai/nebula-workbuddy` → 同上，名称 **`NPM_TOKEN`**

Token 在 npmjs.com → Access Tokens 生成，推荐参数：

| 项 | 建议值 |
|---|---|
| 类型 | Granular Access Token（或 Automation） |
| Permissions | **Read and write (publish and stage)**；不要选 `stage only`（workflow 用的是 `npm publish`） |
| Packages and scopes | `All packages`，或 Only select packages 同时选中 `dsh-nebula-memory` 和 `nebula-workbuddy-mcp` |
| Bypass two-factor authentication (2FA) | 勾选（npm 计划 2027-01 撤销这类 token 的直接发布能力；长期改用 Trusted Publishing / OIDC） |
| Allowed IP ranges | **留空**（GitHub-hosted runner 出口 IP 不固定） |
| Expiration | 90 days 等短期值，到期前更换 |

注意：

- **不要把 token 写进仓库文件、命令历史或对话**；只放在 GitHub Actions secret 或本地临时 npmrc。
- Secret 是每个仓库独立的，两个仓库都要配置；配完可以在 Actions → Release → Run workflow 触发。
- Secret 为空时 workflow 会尝试 npm Trusted Publishing（OIDC；需要 `id-token: write`，已在 workflow 里声明）。前提是 npmjs 包的 Trusted Publisher 已指向对应仓库 + workflow；未配置会报 `ENEEDAUTH`。
- 本机 `C:\Users\Administrator\.npmrc` 里的 token 可能不是最新一条（2026-12-27 曾出现本地仍是旧 token、`npm whoami` 401 的情况）。不要假设 `.npmrc` 与 GitHub secret 同步；用 `npm whoami` 和仓库 secret 实际运行结果为准。

## 2. `agent-memory` 的 Actions 发布流程

`.github/workflows/release.yml` 的触发：

- push 修改 `.github/workflows/release.yml`（用于触发一次发布/同步）
- Actions 页面手动 **Run workflow**（`workflow_dispatch`，`tag` 留空 = `git describe --tags --abbrev=0` 取最近 tag）

workflow 做四件事：

1. 解析 tag，校验 `package.json` 的 `version` 必须等于 tag（去掉 `v`）
2. 先 `npm view <pkg>@<version>`：**已存在就跳过 publish**（重复触发安全）
3. 不存在时：有 `NPM_TOKEN` secret → `npm publish --access public`；为空 → `npm publish --access public --provenance`（OIDC）
4. 创建/同步 GitHub Release（已存在则更新标题与正文）

下次发版的推荐顺序：

```powershell
cd D:\DSHN\agent-memory

# 0. 发版前：5 仓库对齐检查 + 本地检查
node scripts/check-upstream-sync.mjs
node scripts/check-encoding.mjs --all --strict

# 1. release-it：升 package.json / package-lock、写 CHANGELOG、commit、打 tag、push
#    它不会 npm publish（.release-it.json 的 npm.publish=false）
npx release-it patch --ci      # 或 npm run release:patch（若已装 devDependencies）

# 2. 触发 Release workflow 发布 npm：改一行 .github/workflows/release.yml 的注释并 push，
#    或在 GitHub Actions → Release → Run workflow
#    等 registry 出现新版本（npm staged 窗口可能几分钟；以 registry packument 为准）

# 3. npm 发布成功后补文档（release-it 不会改 README / market-index）：
#    README 的版本表、market-index.json（versions 追加新版本 + publishTimestamp），
#    必要时同步 WorkBuddy 的版本表

# 4. 提交并推送文档
git add README.md market-index.json ... && git commit -m "docs: 同步 x.y.z ..." && git push

# 5. 复核
node scripts/check-readme-version.mjs --strict
node scripts/check-encoding.mjs --all --strict
node scripts/check-upstream-sync.mjs
```

### 2.1 release-it 与 tag 顺序的坑（2026-12-27 实测）

仓库里历史 tag `v1.6.0` 是 MCP Registry 版本，指向的 commit 在 `v2.12.2` **之后**；`git describe --tags --match='v*'` 会选最近的 `v1.6.0`，导致 release-it 生成错误的 compare 链接、CHANGELOG 少收提交。本次 `2.12.3` 的做法（仅本地、可恢复）：

```powershell
git tag -d v1.6.0
git config remote.origin.tagOpt --no-tags   # 防止 release-it 的 git fetch 重新拉回该 tag
node node_modules\release-it\bin\release-it.js patch --ci
git config --unset remote.origin.tagOpt
git tag v1.6.0 67697f76d314c9a1cfd5c1af237c6cdd9cb5c493   # 原样恢复，远程未动
```

现在最新 release tag 是 `v2.12.3`（在 `v1.6.0` 之后），下次 release-it 会正常取 `v2.12.3`。如果以后又出现非发布 tag 落在 release tag 之后，重复上面的本地隐藏/恢复即可，**不要删除或移动远程 tag**。

### 2.2 本地手工发布（Actions secret 不可用时的兜底）

```powershell
$npm = 'C:\Users\Administrator\.workbuddy\binaries\node\versions\22.23.4-6\npm.cmd'
# 把有效 token 写到 %TEMP%\npmrc-release-tmp（只放临时文件，不放仓库；别打印 token）
# 形如：//registry.npmjs.org/:_authToken=<token>
& $npm whoami --userconfig $tmp                     # 应返回 npm 用户名
& $npm publish --access public --userconfig $tmp    # 在仓库根目录执行
```

发布成功（exit 0）后，registry 还有几分钟 staged 窗口；不要重复 publish。用
`Invoke-RestMethod https://registry.npmjs.org/<包名>` 轮询 `dist-tags.latest` 和 `versions`，确认后再把文档标成「已发布」。

## 3. `nebula-workbuddy` 的 Actions 发布流程

`D:\DSHN\upstream-repos\nebula-workbuddy` 新增 `.github/workflows/release.yml`：

- 触发：push tag `v*`，或 Actions → Release → Run workflow
- 校验 `package.json` 版本 == tag；`npm view nebula-workbuddy-mcp@<version>` 已存在则跳过 publish；否则用 `NPM_TOKEN` 或 OIDC 发布；最后 `gh release create --generate-notes`
- 版本号四处同步（见 `RELEASE.md` 第五节）：`package.json`、`mcp-server.mjs VERSION`、`connector-submission/connector-meta.json`、文档；用 `node scripts/check-versions.mjs --strict`
- 引擎同步：`node scripts/sync-engine.mjs --check`（应「与引擎源完全一致」）；发版前 `node verify.mjs`、`node verify-shared-scope.mjs`、`node scripts/check-external-append-race.mjs`
- 发布顺序：改版本+文档 → `npm pack --dry-run` 确认内容 → 提交 `chore(release): x.y.z` → 打/推 `vx.y.z` tag → tag 触发的 workflow 发布 npm + 建 GitHub Release → 等 registry latest 更新后复核

WorkBuddy 的 `NPM_TOKEN` secret 同样配在 `yb-zhai/nebula-workbuddy` 仓库（见第 1 节）。

## 4. 2026-12-27 发布记录（2.12.3 / 1.2.1）

- `dsh-nebula-memory@2.12.3` 已发布，latest=2.12.3，发布时间 2026-12-26T17:33:47Z，tag `v2.12.3`（commit `bf2a64c`）
  - 内容：`d8354b0` memory 工具透传 `scope`/`agentId` + `NEBULA_AGENT_ID` 缺省；`bdffb3e` 外部追加未吸收先同步再落盘（偏移量吞没修复）；`index.js` 的两处改动已在包内
  - README 版本表、market-index 已同步（`39cb451`）
- `nebula-workbuddy-mcp@1.2.1` 已发布，latest=1.2.1，发布时间 2026-12-26T17:34:09Z，tag `v1.2.1`（commit `a128848`）
  - 内容：MCP `scope`/`agentId` 透传；同步引擎 `bdffb3e`；新增 `verify-shared-scope.mjs`；README/RELEASE/NAMING/connector-meta/版本号同步
- 当次 GitHub Actions 的 `NPM_TOKEN` secret **为空**：workflow 的 `npm-auth` 注解记录了 `NPM_TOKEN secret is empty; trying OIDC` → `ENEEDAUTH`；因此实际发布是用有效 npm token 在本机执行的（临时 npmrc，已清理），随后用 push 修改 workflow 再次触发 Release 时因 registry 已有版本而跳过 publish、成功同步 GitHub Release
- WorkBuddy tag `v1.2.1` 触发的 Release workflow 成功；其 `Publish to npm` 步骤因 registry 已有 `1.2.1` 而跳过
- 下次发版前请在两个仓库配置有效的 `NPM_TOKEN` secret，之后就直接由 Actions 发布，不必手工发布

