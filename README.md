# OpenAgentBrowser

开源的 AI 原生主浏览器（对标 Tabbit）：你描述目标，它带着你的登录态完成跨网页与本地文件的任务，并交付可下载的结果。

- 独立浏览器：Electron，不是 Chrome 的附属控制器
- 模型自由：纯 BYOK，直连各厂商接口，不经过任何项目服务器
- 本地优先：会话、截图、产物默认留在本机
- 开源可审计：AGPL-3.0

## 当前状态

文档已定稿，M0 闭环完成并做了能力深化：monorepo、pi SDK 接入、Playwright 经 CDP 控制标签页、地址栏与右侧任务面板、对话 / 本机双模式与终点动作门、docx / xlsx 交付物；三个 M0 基准任务与九个复杂页面任务（嵌套 iframe、虚拟列表、canvas 终端）在重复运行中 120/120 通过。在此基础上已具备日常使用所需的底座：登录态持久化（主会话 + 临时窗口）、任务历史落盘与「继续对话」、设置页（模型 / Key 走系统钥匙串 / 交付目录 / AI 不可访问的网站名单）。下一步是 MVP。

## 开发环境

- **Node 24.x**：版本由根目录 `.nvmrc` 钉定，进入项目目录后执行 `nvm use`。若你的环境把 `NVM_NODEJS_ORG_MIRROR` 指向了镜像，安装 Node 前请取消该变量。
- **pnpm**：由 corepack 提供，版本由根 `package.json` 的 `packageManager` 钉定。首次使用前执行 `corepack enable`；corepack 不读项目 `.npmrc` 的 registry，若你的用户级 npm 配置了镜像，先执行 `export COREPACK_NPM_REGISTRY=https://registry.npmjs.org`
- **依赖源**：一律走官方源，由根目录 `.npmrc` 固定；Electron 二进制从 GitHub 官方发布下载
- **模型 Key**：启动后在「设置」页填入（DeepSeek 或任意 OpenAI 兼容接口），Key 经系统钥匙串加密保存在本机。验证脚本从环境变量 `DEEPSEEK_API_KEY` 读取，可复制 `.env.example` 为 `.env` 填入

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖并下载 Electron 二进制 |
| `pnpm dev` | 启动开发模式（Vite 开发服务器 + Electron） |
| `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm test` | 构建、类型检查、lint（含包边界规则）、边界规则测试 |

完整的源码地图与进程模型见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。

## 文档

从 [`docs/README.md`](docs/README.md) 进入文档地图。

| 文档 | 回答什么问题 |
|---|---|
| [需求文档 PRD](docs/product/开源Agent浏览器-需求文档-v0.1.md) | 做什么、为什么 |
| [Tabbit 技术调研报告](docs/research/Tabbit-技术调研报告.md) | 对标产品怎么做 |
| [MVP 技术架构设计](docs/architecture/开源Agent浏览器-MVP技术架构设计.md) | 怎么落地 |

## 参与协作

AI Coding Agent 从根目录 [`AGENTS.md`](AGENTS.md) 开始阅读。
