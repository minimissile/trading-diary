<p align="center">
  <img src="src/renderer/public/logo.png" width="112" alt="交易日记 Logo" />
</p>

<h1 align="center">交易日记</h1>

<p align="center">
  <strong>开源 · 本地优先 · AI 增强的投资复盘与交易提醒桌面工作台</strong>
</p>

<p align="center">
  面向股票、ETF、LOF 与基金投资者，把计划、提醒、成交、持仓、复盘和研究串成一条可追踪的投资闭环。
</p>

<p align="center">
  <em>在交易中成长，每一笔成交，都值得记录。</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-43-47848F?logo=electron&logoColor=white" alt="Electron 43" />
  <img src="https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5.9" />
  <img src="https://img.shields.io/badge/SQLite-Local--first-003B57?logo=sqlite&logoColor=white" alt="SQLite Local-first" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-Desktop-116976" alt="macOS and Windows" />
  <img src="https://img.shields.io/badge/license-MIT-22C55E" alt="MIT License" />
  <a href="https://github.com/minimissile/trading-diary/stargazers"><img src="https://img.shields.io/github/stars/minimissile/trading-diary?style=flat&color=e3bb73" alt="GitHub Stars" /></a>
</p>

<p align="center">
  <a href="https://github.com/minimissile/trading-diary/releases">下载最新版本</a>
  · <a href="#核心功能">功能概览</a>
  · <a href="#界面预览">界面预览</a>
  · <a href="docs/ARCHITECTURE.md">技术架构</a>
  · <a href="#本地开发">参与开发</a>
  · <a href="#社区与支持">社区支持</a>
</p>

![交易日记今日指挥台](docs/screenshots/today-dashboard.png)

> [!NOTE]
> 文档中的账户、持仓、份额、成本和盈亏均由隔离的演示数据库生成，不包含真实用户或真实账户数据。

> [!IMPORTANT]
> 交易日记帮助你落实自己的交易系统，不提供个股推荐，不承诺收益，也不会连接券商自动下单。

## 最新更新

### 2026-09-06

- v0.1.1 修复 macOS 从程序坞或 Finder 启动后立即退出的问题。
- 新增多账户、跨市场持仓、收益日历、定投计划和本地备份恢复能力
- 新增实时行情、图表工作区、自选观察池、龙虎榜、LOF 套利和量化研究
- 新增公司助手、AI 复盘草稿及成交流水、定投计划的 AI 识别导入
- 优化 AI 选股结果展示，并支持从龙虎榜直接加入我的自选

[查看完整更新日志](CHANGELOG.md)

## 为什么做交易日记

行情软件擅长告诉你市场发生了什么，却很少追问：下单前是否有计划、盘中是否守纪律、结束后是否留下了可复用的经验。

交易日记关注的不是“下一只会涨的股票”，而是让投资过程更清晰、更可复盘：把散落在表格、备忘录、提醒 App 和券商截图里的信息收拢到一台本地桌面工作台。

| 常见问题                   | 交易日记的解决方式                                     |
| -------------------------- | ------------------------------------------------------ |
| 今天应该先处理什么？       | 今日指挥台汇总已触发提醒、待执行计划和待复盘事项       |
| 怎样减少临盘冲动？         | 盘前写清入场区间、止损、目标位、失效条件与风险预算     |
| 为什么这笔交易赚了或亏了？ | 用成交、交易回合、截图证据和纪律评分还原决策过程       |
| 如何持续优化交易系统？     | 通过错误标签、规则检查、收益统计和周期复盘寻找改进线索 |
| 如何同时管理多个账户？     | 统一查看账户费率、持仓、市值、分红与收益口径           |
| 数据能否掌握在自己手里？   | 核心记录写入本机 SQLite，并支持 ZIP 备份与恢复         |

## 产品闭环

```mermaid
flowchart LR
  A[盘前计划] --> B[价格与事件提醒]
  B --> C[成交记录]
  C --> D[持仓与交易回合]
  D --> E[单笔复盘]
  E --> F[周期分析与规则沉淀]
  F --> A
```

## 核心功能

| 工作阶段   | 已提供的能力                                                         |
| ---------- | -------------------------------------------------------------------- |
| 今日行动   | 今日指挥台、触发提醒、到期计划、待复盘队列、快捷入口                 |
| 计划与提醒 | 多空计划、入场/止损/目标位、风险金额、状态流转、价格提醒、可选提示音 |
| 行情与研究 | 自选股、观察日志、策略选股、量化扫描、龙虎榜、LOF 折溢价监控         |
| 图表工作区 | 分时与多周期 K 线、均线/BOLL/MACD/成交量、买卖点和交易事件标记       |
| 账户与持仓 | 多账户、券商与费率、成交流水、实时持仓、历史持仓、收益日历、现金分红 |
| 基金定投   | OTC / ETF / LOF 定投计划、期次日历、扣款确认、逾期跟踪、截图识别导入 |
| 交易复盘   | 交易回合、执行证据、纪律评分、错误标签、规则库、周期分析             |
| 数据与安全 | 本地 SQLite、图片仓库、ZIP 备份恢复、启动访问密码、离线 License      |

外部行情、资讯和策略平台可能受网络或服务状态影响；计划、成交、持仓和复盘等核心记录仍保存在本机。

## AI 不只是聊天入口

项目通过 OpenRouter 接入可选 AI 能力，让模型参与真正耗时的整理工作，同时保留人工判断：

- **AI 公司助手**：选择上市公司后，可询问商业模式、近期关注点、估值字段与主要风险；回答会区分近期资讯、模型知识和待核验内容。
- **AI 识图导入**：识别券商成交截图、持仓截图和基金扣款截图，先生成可编辑预览，再由用户确认写入。
- **AI 复盘草稿**：结合计划、成交和已有笔记生成结构化复盘初稿，最终内容由用户修改确认。
- **自然语言选股**：连接受支持的选股平台，将自然语言条件转换成候选池，再交给本地策略与历史数据检验。

API Key 保存在本机 `userData` 目录，不写入前端存储、SQLite 或 ZIP 备份。AI 输出可能出错，重要信息应以公司公告和定期报告为准。

## 界面预览

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/ai-company-assistant.png" alt="AI 公司助手" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/trading-chart-demo.png" alt="多周期 K 线与交易标记" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>AI 公司助手</strong><br />公司信息、估值、近期资讯与风险归纳</td>
    <td align="center"><strong>图表工作区</strong><br />多周期 K 线、技术指标和买卖点标记</td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/positions-demo.png" alt="持仓中心演示数据" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/accounts-demo.png" alt="账户管理演示数据" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>持仓中心 · 演示数据</strong><br />市值、成本、日收益、浮盈与收益率</td>
    <td align="center"><strong>账户管理 · 演示数据</strong><br />多账户、费率、持仓归属和汇总</td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/watchlist-pools.png" alt="自选股与观察日志" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/strategy-selection.png" alt="自然语言策略选股" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>自选股</strong><br />重点关注、价格提醒、标签与跟踪日志</td>
    <td align="center"><strong>策略选股</strong><br />自然语言候选池与本地历史回测</td>
  </tr>
</table>

<details>
  <summary><strong>查看本地数据与安全设置</strong></summary>
  <br />
  <img src="docs/screenshots/settings-local-first.png" alt="本地数据、访问密码、提醒声音与 AI 设置" />
</details>

## 本地优先，也为扩展而设计

交易日记不是套着网页外壳的演示项目。渲染进程不直接接触 Node.js 或数据库，所有能力通过类型化 preload API 进入 Electron 主进程，再由独立 Utility Process 处理 SQLite、图片、备份和外部连接器任务。

```text
React Renderer
      ↓ 类型化 preload API
Electron Main（窗口、协议、IPC、更新与系统通知）
      ↓ 请求 / 响应协议
Utility Process（业务服务、行情连接器、后台任务）
      ↓
SQLite + 内容哈希图片仓库
```

安全边界包括 Renderer Sandbox、Context Isolation、CSP、IPC 来源校验，以及受控的 `app://` / `app-asset://` 本地协议。更多细节见[架构说明](docs/ARCHITECTURE.md)。

### 隐私与安全设计

| 设计要点       | 说明                                                               |
| -------------- | ------------------------------------------------------------------ |
| 本地优先       | 核心记录默认写入本机 SQLite，无需云端账号即可使用                  |
| 敏感凭据隔离   | AI API Key、策略平台密钥和访问密码单独存放，不进入业务数据库与备份 |
| 可选启动访问锁 | 设置页可开启启动密码，使用 scrypt 哈希在本机保存                   |
| 可恢复备份     | 数据库与图片可打包导出，迁移后继续使用                             |
| 不代客交易     | 不连接券商自动下单，不提供收益承诺                                 |
| 开源可审计     | MIT 协议开源，可自行检查数据、网络和备份逻辑                       |

## 快速开始

### 直接使用

前往 [GitHub Releases](https://github.com/minimissile/trading-diary/releases) 下载 macOS 或 Windows 版本。建议首次使用后在「数据与设置」中确认本地存储状态，并定期导出备份。

### 本地开发

环境要求：Node.js `>= 22.22.0`（推荐 Node.js 24 LTS）、npm 11、macOS 或 Windows。

```bash
git clone https://github.com/minimissile/trading-diary.git
cd trading-diary
npm install
npm run dev
```

常用命令：

| 命令               | 用途                           |
| ------------------ | ------------------------------ |
| `npm run dev`      | 启动 Electron 开发环境         |
| `npm run check`    | 运行格式、Lint、类型与测试检查 |
| `npm run build`    | 生成生产构建                   |
| `npm run package`  | 生成当前平台的本地目录包       |
| `npm run dist:mac` | 构建 macOS DMG / ZIP           |
| `npm run dist:win` | 构建 Windows NSIS 安装包       |
| `npm run release`  | 递增版本并创建发布流程         |

### 项目结构

```text
src/
├── main/       # Electron 生命周期、窗口、IPC、协议与更新
├── preload/    # 暴露给页面的最小类型化 API
├── renderer/   # React 页面、组件、主题与路由
├── service/    # Utility Process、SQLite、备份与业务服务
└── shared/     # 跨进程类型、Schema 与 IPC 契约
tests/          # 数据库、行情、费用、备份与业务规则测试
docs/           # 产品、架构、主题和开发文档
```

## 技术栈

| 层级       | 方案                                                     |
| ---------- | -------------------------------------------------------- |
| 桌面运行时 | Electron 43、electron-vite 5、electron-builder           |
| 前端       | React 19、TypeScript 5.9、Ant Design 6、React Router 8   |
| 图表       | KLineChart，多周期行情与自定义交易标记                   |
| 数据与校验 | Electron `node:sqlite`、Zod 4、Sharp                     |
| AI         | OpenRouter，流式输出与结构化提示词                       |
| 质量保障   | ESLint、Prettier、Vitest、TypeScript project references  |
| 分发更新   | GitHub Releases；Windows 应用内更新，macOS 跳转 DMG 下载 |

## 文档

- [产品功能设计](docs/PRODUCT_FUNCTIONAL_DESIGN.md)：目标用户、核心原则与完整工作流
- [架构说明](docs/ARCHITECTURE.md)：进程边界、存储、协议与安全设计
- [持仓中心设计](docs/PORTFOLIO_HOLDINGS_DESIGN.md)：账户、流水、持仓与收益口径
- [量化研究模块](docs/QUANT_RESEARCH_MODULE.md)：扫描规则、运行记录与研究边界
- [策略选股说明](docs/STRATEGY_SELECTION.md)：候选池、策略与历史回测
- [UI 组件约定](docs/UI_COMPONENTS.md)：组件选型与开发规范
- [数值展示规范](docs/NUMBER_FORMAT.md)：金额、价格、份额与涨跌幅格式
- [主题系统](docs/UI_THEME.md)：Token、交易方向色与扩展规则
- [LLM 开发说明](docs/LLM_DEVELOPMENT.md)：OpenRouter 接入、Prompt 与调试
- [客户端更新流程](docs/CLIENT_UPDATE_FLOW.md)：Windows / macOS 更新体验

## 参与贡献

欢迎提交 Issue、功能建议和 Pull Request。你可以从以下方向参与：

- 新市场、新券商或行情连接器
- 交易复盘模板、统计指标与风控规则
- 数据导入格式和识图准确率
- 跨平台兼容、无障碍与界面体验
- 文档、测试与问题复现

开始编码前建议先阅读产品设计和架构说明；提交前请运行：

```bash
npm run check
```

如果新增跨进程能力，请同步维护 preload 类型、IPC channel、Zod schema 与测试，避免绕过现有安全边界。

## 社区与支持

交易日记由独立开发者维护。欢迎加入微信交流群反馈问题、交流用法；若项目对你有帮助，也欢迎点亮一个 [Star](https://github.com/minimissile/trading-diary) 或参与贡献。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="src/renderer/public/about/community-wechat-group.png" alt="微信交流群" width="220" />
      <br /><strong>微信交流群</strong><br /><em>交易为生，复盘为师</em>
    </td>
    <td width="50%" align="center">
      <img src="src/renderer/public/about/donate-wechat.png" alt="微信赞赏" width="220" />
      <br /><strong>微信赞赏</strong><br /><em>自愿支持，不影响任何功能</em>
    </td>
  </tr>
</table>

> 群二维码会定期更新。若无法入群，请在 [Issues](https://github.com/minimissile/trading-diary/issues) 留言，或在客户端「关于我们」页面查看最新二维码。

## 数据与风险声明

- 核心记录默认保存在用户设备中，请定期导出备份并验证可恢复性。
- 行情、资讯、策略筛选与 AI 内容可能延迟、不完整或出错，仅供记录与研究。
- 本项目不构成投资建议，使用者应独立判断并自行承担交易风险。

## License

MIT License
