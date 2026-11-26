# HanCode

HanCode 是一个 Coding Agent，使用 Bun + TypeScript + Anthropic Claude API tool use 实现。支持**终端 CLI**和 **Electron 桌面端**两种使用方式。

## 功能

当前内置 14 个工具：

| 工具 | 作用 |
|---|---|
| `read_file` | 读取文本文件，**读取范围是整机**（相对路径基于 workspace，绝对路径可指向任意位置，全局规则除外）；图片（PNG/JPEG/WebP/GIF）以 image 内容块返回，模型可直接「看见」 |
| `list_files` | 使用 glob 风格模式查找文件，读取范围整机（全局规则除外） |
| `search_text` | 使用正则搜索代码文本，读取范围整机（全局规则除外） |
| `edit_file` | 对已读取的 workspace 文件执行一次精确替换 |
| `write_file` | 创建或覆盖 workspace 内文件 |
| `delete_file` | 将 workspace 内文件/目录**移入回收站**（可恢复删除） |
| `run_command` | 使用 argv 风格运行受策略限制的测试、git、构建命令 |
| `bash` | 运行 Bash 命令字符串；安全命令自动执行，危险/未知命令需确认 |
| `web_search` | 联网检索公开网页，返回标题、URL 和摘要；需要启用 web 并配置搜索 API Key |
| `web_fetch` | 抓取公开 HTTP/HTTPS URL 并提取可读文本；图片 URL 以 image 内容块返回；不支持认证、Cookie 或 JavaScript 渲染 |
| `screenshot` | 截取整个屏幕（含多显示器虚拟屏幕）作为 image 内容块；safe/normal 模式需用户确认，super 自动放行；仅 Windows |
| `agent` | 并发派发独立子任务给子 Agent |
| `skill` | 加载内置技能的完整指令 |
| `memory` | 查看/新增/删除跨任务的持久记忆 |

## 使用场景

### 1. 接手新项目，快速摸清结构

你说：
> "我刚 clone 了这个项目，帮我看看 src 目录下有哪些核心模块，找到入口文件并写份报告。"

HanCode 会：
1. `list_files` 列出 `src/**/*.ts`
2. `read_file` 读取主入口和配置文件
3. 给你一份项目结构摘要

---

### 2. 加一个新功能并跑测试

你说：
> "在 src/utils/ 下加一个 formatDate 函数，支持 ISO 和本地格式两种输出，然后给它们写测试并跑一下。"

HanCode 会：
1. `read_file` 先看看现有代码风格
2. `write_file` 创建 `src/utils/date.ts`
3. `write_file` 创建对应的测试文件
4. `run_command` 执行 `bun test`
5. 如果测试挂了，`read_file` 看报错，用 `edit_file` 修复，再跑一次

---

### 3. 排查 Bug

你说：
> "测试报错了，说是 formatDate 传入 null 时会崩溃，帮我找到问题并修复。"

HanCode 会：
1. `search_text` 找到 `formatDate` 的定义位置
2. `read_file` 读取函数实现
3. `edit_file` 加上空值保护
4. `run_command` 跑测试确认修复成功

---

### 4. 查外部技术文档（需开启 web）

你说：
> "Bun 的测试断言有哪些 API？帮我搜一下官方文档的用法。"

HanCode 会：
1. `web_search` 搜索 "Bun test expect API"
2. `web_fetch` 抓取官方文档页面
3. 把关键用法整理给你

---

### 5. 批量重构

你说：
> "把项目里所有的 `console.log` 改成 `logger.debug`，改完后跑 typecheck 确认没报错。"

HanCode 会：
1. `search_text` 找到所有 `console.log` 出现的位置
2. 逐个 `read_file` → `edit_file` 替换
3. `run_command` 跑 `bun run typecheck`
4. 如有报错继续定位修复

## 安装

```bash
cd E:\ZZZProjects\HanCode
bun install
```

配置自己的 API Key、模型和 Base URL，以及search相关配置：

复制`hancode.config.example.json`为`hancode.config.json`，然后编辑项目根目录的 `hancode.config.json`：

```json
{
  "apiKey": "sk-ant-...",
  "model": "claude-opus-4-8",
  "baseURL": "https://api.anthropic.com",
  "maxTurns": 100,
  "effort": "auto",
  "thinkingMode": "auto",
  "compactionThresholdTokens": 100000,
  "vision": {
    "model": "",
    "baseURL": "",
    "apiKey": ""
  },
  "web": {
    "enabled": false,
    "allowedDomains": [],
    "blockedDomains": [],
    "search": {
      "enabled": true,
      "adapter": "searxng",
      "maxResults": 8,
      "tavilyApiKey": "",
      "braveApiKey": "",
      "searxngEndpointUrl": "https://your-searxng.example.com/search"
    },
    "fetch": {
      "enabled": true,
      "adapter": "http",
      "timeoutMs": 30000,
      "maxBytes": 1000000,
      "maxChars": 60000,
      "cacheTtlMs": 900000
    }
  }
}
```

以后修改模型、API Key、代理 / 中转地址或思考深度时，只改这个配置文件，不需要在终端设置环境变量。

`effort` 控制 Claude 的推理/输出努力程度，可选值为 `auto`、`low`、`medium`、`high`、`xhigh`、`max`。默认 `auto` 表示不显式传 `output_config.effort`，由模型/API 使用自动或默认深度；其他值会作为 `output_config.effort` 传入请求。

`thinkingMode` 控制请求中 `thinking` 参数使用的语法，可选值为 `auto`、`adaptive`、`budget`，默认 `auto`：

- `adaptive` 语法（`thinking: {type: "adaptive"}`）是 Anthropic 官方 4.6+ 模型的新写法，只有官方 API 认识；部分第三方 Anthropic 兼容网关（如火山方舟 `/api/coding` 端点）收到会直接返回 `400 InvalidParameter`。
- `auto` 模式按 `baseURL` 自动判定：host 为 `api.anthropic.com`（或未配置 baseURL）时发送 `adaptive`，指向其他网关时发送老语法 `{type: "enabled", budget_tokens}`。
- `budget` 模式强制使用老语法，`budget_tokens` 由 `effort` 映射而来，并在请求中带 `display: "summarized"` 以流式输出思考摘要：

| effort | budget_tokens |
|---|---|
| auto（默认） | 16384 |
| low | 4096 |
| medium | 8192 |
| high | 16384 |
| xhigh | 32768 |
| max | 48000 |

使用第三方兼容网关（火山方舟、各类中转）遇到 `400 InvalidParameter` 时，保持默认 `auto` 即可；也可显式设为 `budget`。

`vision` 配置段用于**多模态（视觉）模型路由**：当主模型不支持图片输入（如火山方舟 coding 套餐的 `glm-latest` 只回 `Model only support text input`）时，可在此配置一套独立的视觉模型 API——**请求的会话里含 image 内容块时走视觉模型，纯文本请求仍走主模型**：

```json
"vision": {
  "model": "glm-4.6v",
  "baseURL": "https://ark.cn-beijing.volces.com/api/anthropic",
  "apiKey": "另一个key"
}
```

- `vision.model` 留空或省略 = 禁用路由（默认），所有请求走主模型。
- `vision.baseURL` / `vision.apiKey` 可省略，缺省回落到顶层 `baseURL` / `apiKey`（视觉模型与主模型同网关同 key 时只需填 model）。
- 路由按请求动态判定：图片进入历史（贴图、`read_file` 读图、`screenshot`、`web_fetch` 图片）后该请求走视觉模型；上下文压缩把图片摘要掉之后自动回落主模型。`thinking` 语法也按视觉模型所在端点自动判定。

`web.enabled` 默认关闭。开启后会向模型暴露 `web_search` 和 `web_fetch`：

- `web_search` 支持 `searxng`、`tavily` 和 `brave` 适配器。`searxng` 不需要商业 API Key，但需要配置可访问的 `searxngEndpointUrl`，也可通过环境变量 `SEARXNG_ENDPOINT_URL` 提供；Tavily/Brave 的 API Key 可写在配置中，也可通过环境变量 `TAVILY_API_KEY` 或 `BRAVE_SEARCH_API_KEY` 提供。
- `web_fetch` 默认使用直接 HTTP 抓取；也可配置为 `tavily` 提取模式并提供 Tavily Key。
- Web 工具只访问公开网页：拒绝 URL 中的用户名/密码、localhost、私有网段、link-local/multicast 地址和被 blocklist 命中的域名。
- `http://` 会自动升级为 `https://`；跨主机重定向不会被静默跟随。
- 不支持认证、Cookie、自定义请求头、POST、表单提交或 JavaScript 渲染。
- `allowedDomains` 和 `blockedDomains` 是全局域名 allow/block 策略。

## 运行

### CLI 模式

推荐入口：启动后会在终端中持续对话，直到输入 `exit` 或 `quit`：

```bash
bun run chat
# 或开发热重载
bun run dev
```

等价于：

```bash
bun run src/hancode.ts
```

如果通过包的 bin 方式安装或链接，也可以直接执行：

```bash
hancode
```

一次性任务入口：

```bash
bun run once "Create src/hello.ts that exports a hello function"
```

进入程序后会先提示输入工作区路径：

```text
Workspace path (press Enter for current directory): E:\ZZZProjects\YourProject
```

HanCode 后续的文件读写、搜索、编辑和命令执行都会固定在这个工作区内。直接按 Enter 则使用当前目录。

退出：输入 `exit` 或 `quit`。

**历史对话**：CLI 与 Desktop 模式都会把每个工作区的对话记录持久化到 `<工作区>/.hancode/conversation.jsonl`，下次启动时自动恢复最近 200 条消息作为上下文，界面/终端中也会重新显示之前的记录。CLI 中输入 `new`（Desktop 中点 **新对话 / New Chat** 按钮）可清空记录、重新开始。

**上下文压缩**：当会话上下文超过阈值（按最近一次 API 响应的 token 用量估算）时，HanCode 会自动把较早的对话让模型摘要成一条「已压缩上下文」消息，替换原历史。压缩只发生在完整的对话边界上，tool_use/tool_result 配对和上下文合法性不受影响；压缩后界面/终端会显示一条分隔提示。阈值通过 `hancode.config.json` 的 `compactionThresholdTokens` 配置（默认 `100000`，设为 `0` 关闭自动压缩）。

**持久记忆（自我进化·第一期）**：HanCode 拥有跨任务、跨会话的持久记忆——配置目录下的 `memory/MEMORY.md`（CLI 为项目根，Desktop 安装版为 `%APPDATA%\hancode\`，两者互不干扰）。一般对话模式与工作区模式共用同一份记忆。三个机制构成学习闭环：

1. **注入**：每个任务开始时，当前记忆以冻结快照注入 system prompt（`<memory-context>` 围栏）；任务中途的记忆写入只落盘，下一次任务才生效——保证运行中上下文稳定。
2. **显式记忆**：运行中的 agent 可通过 `memory` 工具（list / add / remove）响应用户的「记住这个 / 忘掉那个」指令；写操作走确认流程。
3. **自动提炼**：Desktop 模式下每个任务完成后，一次低成本的单轮复盘（effort=low）审视对话，把**有据可查的持久事实**（项目约定、用户明示的长期偏好、会复发的工具怪癖）沉淀进记忆；提炼 prompt 带防污染规则——不臆测用户特质、不存一次性任务细节、不存瞬态/环境性错误（避免「拒绝自己」的坏记忆）。界面会出现「💾 已更新持久记忆」提示。

配置段（默认全开）：

```json
"memory": {
  "enabled": true,
  "charLimit": 4000,
  "reviewEnabled": true
}
```

记忆以明文存在本地。CLI 模式只做注入与显式记忆（交互式场景不做自动提炼以免拖慢每轮响应）。

### Desktop 模式

启动 Electron 桌面应用（开发模式）：

```bash
bun run desktop:dev
```

构建桌面应用：

```bash
bun run desktop:build
```

Desktop 模式下通过 GUI 选择工作区、输入任务，Agent 在后台 Sidecar 进程中运行，结果实时展示在界面中。输入框支持**粘贴或拖入图片**（PNG/JPEG/WebP/GIF，最多 6 张、单张 ≤ 4MB），随消息一起发送给模型——配合视觉模型即可「发图提问」。任务运行中随时可点 **Stop** 停止：模型输出立即中断，正在执行的 `bash` / `run_command` 子进程连同其进程树一并终止，未执行的工具会被跳过（会话历史保持有效，可直接开启下一个任务）。

**对话内直接显示图片**：当任务在工作区中生成或修改图片文件（PNG/JPG/JPEG/WebP/GIF/SVG/BMP）时，回复会以 markdown 内嵌引用把图片直接显示在对话气泡里，无需去文件管理器里找。图片通过主进程注册的 `hancode-img://` 协议按需读取：只服务当前打开工作区内的白名单格式文件（单张 ≤ 20MB），路径穿越、symlink 逃逸与越界访问一律拒绝；文件不存在或格式不支持时显示占位文字。历史对话恢复后旧消息里的图片引用同样生效。CLI 模式不内嵌（终端保持纯文本输出）。

打开工作区时会自动加载该工作区保存的历史对话（见上文「历史对话」），输入框旁的 **新对话 / New Chat** 按钮可清空历史重新开始（任务运行中不可用）。

**设置 / Settings** 齿轮按钮打开结构化设置（含 `vision` 视觉模型字段，Base URL / API Key 留空则沿用主配置，见上文多模态路由说明）；设置页底部有**编辑配置文件**按钮，用系统默认编辑器打开当前生效的 `hancode.config.json`（开发态为项目根目录的，打包后为 userData 目录的），适合快速修改表单未覆盖的字段。

**技能管理（Skills）**：顶栏拼图按钮打开技能管理弹窗，列出全部已安装的技能（名称、描述、触发词、Python 依赖标记），可逐个**开关**。开关持久化在配置目录的 `skills-state.json`（不写进主配置），**下一个任务生效**：开启的技能出现在 system prompt 的技能索引中、可被 `skill` 工具加载，请求匹配触发词时被检索使用——不会强制执行；停用的技能从索引与检索中完全消失。CLI 与桌面版共享同一份开关状态。

**配置方案（Profiles）**：设置弹窗顶部的「配置方案」下拉框可保存多份配置并在之间切换。方案以 `profiles/<名称>.json` 存储在配置目录下（CLI 无感知——主 `hancode.config.json` 始终是生效配置，切换方案即把方案内容写入主文件）。「另存为方案」把当前编辑中的表单存成新方案并切换过去；方案激活时点「保存」会同时更新主配置与方案文件；「删除」可删除非默认方案（删除当前方案后回落到默认）。

**配置热切换**：设置弹窗保存（或切换方案、切换权限模式）后**立即生效，无需等当前任务结束**——Agent 循环每一轮都会重新读取生效配置，下一次 API 请求就用新模型/新 Key，正在运行的任务中途也能切换模型。

右侧信息栏（Token 用量、子 Agent、工具调用）可通过面板右上角的按钮**收起/展开**，收起后只留一条窄边栏，把空间让给对话区；状态会记住。

长对话时，当前任务之前的消息会自动折叠为一条「历史对话」横幅，点击可展开——既保持界面清爽，也避免大量历史消息拖慢渲染；流式输出做了增量缓冲与按需渲染优化，长会话不再卡顿。

### 打包 Windows 安装程序（exe）

```bash
bun run desktop:dist
```

该命令依次执行：

1. `electron-vite build` — 编译主进程 / preload / renderer；
2. `bun build --compile` — 把 Agent sidecar 编译成独立可执行文件（内嵌 Bun 运行时，目标机器无需安装 Bun）；
3. `electron-builder --win` — 产出 NSIS 安装包。

产物在 `dist/HanCode-<version>-x64-setup.exe`（免安装版在 `dist/win-unpacked/HanCode.exe`），双击即可运行。

> **国内网络提示**：electron-builder 首次构建需从 GitHub 下载 Electron 发行版和 NSIS/签名工具链，直连易超时。可改用国内镜像：
>
> ```bash
> bun run desktop:dist:cn
> ```
>
> 下载的工具链会缓存在 `%LOCALAPPDATA%\electron-builder\Cache\`，之后即使不用镜像变量也能直接 `bun run desktop:dist`。
> 另外若构建进程被中途终止，可能在 `%TEMP%` 留下 `eb-dl-*.lock` 陈旧锁文件，导致下次构建在下载阶段空等约 10 分钟——删除该锁文件即可立即恢复。

安装包内含：

- `resources/sidecar/hancode-sidecar.exe` — 独立 Agent 进程；
- `resources/skills/` — 全部内置技能；
- `resources/hancode.config.example.json` — 首次启动时自动复制到 `%APPDATA%\hancode\hancode.config.json`，用户在该文件中填入 API Key、模型和 Base URL 即可（也可通过 `HANCODE_CONFIG_DIR` / `HANCODE_SKILLS_DIR` 环境变量覆盖配置与技能目录）。


## 架构

项目采用双模式 + Sidecar 架构：

- **CLI 模式**：直接在终端运行，通过 `bun run chat` 或 `bun run once` 启动。
- **Desktop 模式**：基于 Electron + React 的 GUI 应用。Agent 核心逻辑运行在 Bun Sidecar 子进程中，通过 JSONL 协议与 Electron 主进程通信。

```
src/
├── hancode.ts          # CLI 交互入口
├── cli.ts              # CLI 一次性任务入口
├── desktop/sidecar.ts  # Desktop Sidecar 入口（Bun 子进程）
├── agent/              # Agent 核心（Loop、Prompt、类型）
├── tools/              # 工具实现（文件、搜索、命令、Web、Bash）
├── security/           # 安全层（路径策略、命令策略、权限模式、审计）
├── utils/              # 通用工具
└── apps/desktop/       # Electron 桌面应用（React 前端 + Electron 主进程）
```


## 技能系统（Skills）

HanCode 支持技能（Skill）扩展。技能是一组打包好的工作流指令（`SKILL.md`）+ 关联的 Python 脚本/模板，放在仓库 `skills/` 目录下，每个技能一个 `skill.json` 清单。当用户请求匹配某技能的触发词时，HanCode 会调用 `skill` 工具加载该技能的完整指令，然后用已有的 `bash`、`read_file`、`write_file`、`edit_file` 等工具按指令执行；指令中的 `${SKILL_DIR}` 会被解析成技能目录的绝对路径，可直接用 `bash` 调用其中的 Python 脚本。

### 内置技能：ppt-master

把 PDF / DOCX / URL / Markdown 等源文档转换成**可原生编辑的 PPTX**。多角色协作，逐页手写 SVG 后导出。触发词：`做PPT`、`做个PPT`、`生成PPT`、`制作演示文稿`、`make presentation`、`create ppt` 等。

**首次使用前需安装 Python 依赖**（ppt-master 的脚本依赖 Python 运行时）：

```bash
# Windows 上若 python3 不可用，改用 python
python -m pip install -r skills/ppt-master/requirements.txt
```

注意事项：

- ppt-master 是长流程（逐页 SVG 由主 agent 手写）。建议在 `hancode.config.json` 把 `maxTurns` 调到 `100` 以上；单次跑不完时，可按技能内置的 split 模式用 `继续生成 projects/<项目名>` 断点续作。
- 首次调用 `skill` 工具加载 ppt-master 时会自动检测 Python 与依赖是否就绪，缺失时会在回复里给出安装指引。
- 设计确认（Strategist 阶段）当前默认走 ppt-master 自带的**聊天确认**流程（在对话里确认设计参数）；其浏览器确认页 / 实时预览（本地 5050 端口 Flask 服务）将在后续版本通过后台进程支持启用。
- Windows 上 `python3` 命令常不存在，SKILL.md 里的 `python3 ...` 命令请改用 `python ...`。

### 内置技能：huashu-design / slide-maker / office-academic-skill

除 ppt-master 外，还内置了三个 vendored 的第三方 PPT/设计技能（均 MIT 协议，来源与版本见各自 `skill.json` 的 `notes`）：

| 技能 | 定位 | 依赖 |
|---|---|---|
| `huashu-design` | 高保真设计：设计感幻灯片、网页、App 原型、动画、信息图、小红书图文；先出三个方向真稿供选，HTML deck 可导出**真文本框可编辑 PPTX** | Node（playwright/pptxgenjs/pdf-lib，首次使用在其目录 `npm install`）；Python 可选 |
| `slide-maker` | 学术/数据向 deck：论文、代码、文档 → 原生图表、公式、演讲者备注、点击动画，交付前独立 critic 评审与数据回源核查 | Python（python-pptx/PyMuPDF/Pillow/matplotlib/numpy） |
| `office-academic-skill` | 中文学术 Office 工作流：论文阅读报告（Word）、组会/开题/答辩 PPT、Office 文件检查 | 仅 Python 标准库 |
| `paperbanana` | 论文配图生成：方法章节文字 + 图注 → 出版级学术示意图/统计图（多智能体流水线） | 引擎来自 PyPI（`pip install -r skills/paperbanana/requirements.txt`）；OpenAI 兼容端点 |

- 通用 PPT 请求（「做PPT」等）仍路由到 ppt-master；这三个技能的触发词各自聚焦差异化场景（设计感/原型/信息图、论文转 deck/答辩/组会、阅读报告/学术 Office），模型按索引自选，也可在对话里点名 `用 slide-maker`。
- `skill.json` 新增可选 `pythonProbe` 字段：声明该技能依赖检查要探针的模块列表（空数组 = 仅检查 Python 本体）；缺省保持旧探针行为（pptx/fitz/mammoth/PIL）。首次 `skill` 调用时的依赖检测按各技能自己的清单执行。
- 升级方式：用上游仓库新版本替换 `skills/<名称>/` 目录并更新 `skill.json` 的 `version` 与 `notes` 中的 commit hash。

### 内置技能：paperbanana（论文配图）

基于 [PaperBanana](https://github.com/dwzhu-pku/PaperBanana)（ICML 2026 Spotlight 的学术配图生成研究，引擎用 [llmsresearch/paperbanana](https://github.com/llmsresearch/paperbanana) 的 PyPI 实现）——输入论文方法章节文字与图注，多智能体流水线（规划→风格化→可视化→评审迭代）产出出版级学术示意图；有数据时也可生成统计图。技能目录只含调用指令，**引擎从 PyPI 安装**：

```bash
python -m pip install -r skills/paperbanana/requirements.txt
```

需要 **OpenAI 兼容多模态端点**（VLM + 图像生成两类能力；可以是同一端点，也可以是分开的两个端点）。接入通过技能自带的**本地网关** `ark_gateway.py`（纯标准库）：聊天与图像按路径分流到用户配置的 `gateway.json` 里的两个上游、各注各的 key，并把 URL 形式的图像响应自动归一成 base64——所以「聊天和图像分属不同端点/不同 key」的平台（如火山方舟 coding 与 v3 双端点）也能一套配置跑通，且 key 不进命令行审计日志。生成的配图会在对话中内嵌展示（配合前述内嵌图片功能）。注意：`image` 模型必须支持文生图，仅有视觉理解的模型会在出图阶段失败；该技能面向「单张论文配图」，做整套演示文稿仍走 ppt-master / slide-maker。

### 新增技能

在 `skills/` 下建一个目录，放入 `skill.json`（字段：`name`、`description`、`triggers`、`entry`、`requiresPython`、`requirements`、`recommendedMaxTurns`、`notes`）和入口指令文档（如 `SKILL.md`）。HanCode 启动时自动扫描注册，无需改代码。

## 运行模式

HanCode 有两种运行模式：

- **一般对话模式（chat）**：不指定运行目录即可直接使用（CLI 启动时直接回车 / 桌面端打开即用）。此时是只读助手：可**读整机文件**（全局规则除外）、联网检索、使用子 Agent、查询系统信息（只读命令）与持久记忆；**不能创建/修改/删除文件**，写类命令一律拒绝。
- **工作区模式（workspace）**：指定运行目录后进入。**读取范围仍是整机**（全局规则除外），**写入（write_file / edit_file / delete_file / 写类命令）限制在工作区内**。
- **中途绑定目录**：一般对话进行中可以随时选定运行目录，**同一会话**继续并切换为工作区模式（CLI 输入 `/workspace <路径>`，桌面端点顶栏「绑定运行目录」按钮 📌）。

## 会话归档与历史

**每次打开都是空会话**——不自动载入任何共享历史，避免多开实例互相污染、也避免绑定目录时带入冗余旧记录。

- **一次会话 = 一个独立文件**：从「打开窗口 / 新对话 / 恢复某会话」开始，到「关闭窗口 / 切换或打开另一个工作区 / 新对话」结束。一般会话与工作区会话统一存于全局会话库 `%APPDATA%\hancode\sessions\`（`HANCODE_DATA_DIR` 可覆盖），每会话两个文件：`<id>.jsonl`（消息）+ `<id>.meta.json`（标题/mode/工作区/时间/条数）。
- **绑定目录不结束会话**（属「一般→工作区」同一会话）；切换/打开另一个工作区、新对话才结束当前并开新的。
- **历史浏览器**：桌面端顶栏「历史会话」按钮（🕘）打开列表（按最近更新倒序），每行显示标题、模式、工作区、时间、条数，点「继续」恢复该会话；恢复后新消息**写回原会话文件**。CLI 用 `/sessions` 列表、`/resume <id>` 恢复。
- 会话在每任务结束时实时落盘，崩溃也保留已发生内容；关闭窗口时归档收尾。
- 旧版共享的一般聊天文件（`dataDir/.hancode/conversation.jsonl`）首次运行会被导入为一条 legacy 会话，不丢失。

## 全局规则文件

用户级数据目录下的 `rules.md`（Windows 为 `%APPDATA%\hancode\rules.md`，可用环境变量 `HANCODE_DATA_DIR` 覆盖）是用户手写维护的全局规则，**HanCode 永远只读、绝不写入或修改**（代码层面硬性保护）。首次运行会播种一份带注释的示例。规则在下一个任务生效。三个小节：

```markdown
[deny_read]      # 禁止读取的路径（前缀或 glob；同时隐含禁止修改）
- C:/Users/Me/.ssh
- **/*.pem

[deny_write]     # 禁止修改/删除的路径
- C:/Windows

[deny_command]   # 禁止执行的命令（按程序名）
- reg
```

`rules.md` 与 `hancode.config.json` 本身受硬性保护，任何工具都无法修改。

## 删除语义（回收站）

HanCode 自身**从不硬删除文件**：删除统一走 `delete_file` 工具，把文件移入系统回收站（Windows 回收站 / macOS 废纸篓 / Linux `gio trash`）；系统机制不可用时移入自管隔离区 `<数据目录>/trash/`（附带 `.meta.json` 记录原路径，可手动恢复）。原生删除命令（`rm` / `del` / `erase` / `rd` / `rmdir`）一律拒绝并被引导使用 `delete_file`。

已知边界：`git clean` / `git rm` / `git reset --hard` 这类 **git 内部删除**无法转为回收站，归类为 `system`（见下），任何权限模式下都强制确认。

## 安全边界

HanCode 做了这些限制：

- 文件路径会 canonicalize，拒绝 UNC/network path；**读路径**只受全局规则 `deny_read` 约束（整机可读），**写路径**限制在工作区内且不得命中 `deny_write`。
- 命令按「爆炸半径」四档分类（read / test / write / system / unknown）：
  - `read`/`test`（读文件、读进程/系统信息、跑测试）→ 自动执行；
  - `write`（工作区写/构建/装依赖，含全局包**安装**）→ 需确认，super 模式自动批准；
  - `system`（影响整机的操作：注册表、磁盘、服务、关机、全局配置、包**卸载**、`git reset --hard` 等不可逆操作）→ **任何模式下都强制确认**；
  - `unknown`（无法归类的命令）→ **任何模式下都强制确认**（不再在 super 下自动放行）。
- 只读命令白名单（`cat`/`ls`/`rg`/`tasklist`/`ps` 等）的路径参数放宽到整机（受 `deny_read` 约束）；白名单带「防钻空子」标记：`find -delete/-exec`、`sed -i`、`tar -x` 等写形态立即降级；`awk`/`python`/`node` 等脚本解释器永不在白名单内。
- Web 工具默认关闭；开启后仍只允许公开 HTTP/HTTPS 网页，拒绝 localhost、私有网段、URL 凭据和跨主机静默重定向。
- `run_command` 不接受 shell 字符串，只接受 `command + args`，使用 `Bun.spawn([...], { cwd, shell: false })` 的 argv 风格执行。
- `bash` 接受 Bash 命令字符串，并通过固定 Bash 可执行程序以 `--noprofile --norc -lc` 执行；Windows 下需要 Git Bash，或设置 `HANCODE_BASH`。
- `bash` 会先解析/分类命令：明确安全的 read/test 命令可自动执行，修改 workspace、安装依赖、未知或过于复杂的命令会交互确认；download-and-execute、嵌套 shell wrapper、内联代码执行（`node -e` / `python -c` 等）、命令替换、UNC 路径会被直接拒绝。
- 命令默认 30s 超时，最大 5min。
- stdout/stderr 输出有长度限制，过大输出会保存到 `.hancode/command-output/`（chat 模式下保存在数据目录）。
- 命令写入 `.hancode/commands.jsonl` 审计日志（chat 模式下写入数据目录）。
- 非 TTY 下确认默认拒绝。
- `screenshot` 截取的是整个屏幕（包含其他应用窗口），隐私敏感：safe/normal 模式下每次都需用户确认，仅 super 模式自动放行；截图临时文件读取后立即删除。
- 权限模式（Permission Mode）：支持 `safe` / `normal` / `super` 三档。
  - `safe`：所有命令都需确认；
  - `normal`：安全命令自动执行，危险/未知命令需确认（默认）；
  - `super`：自动批准 read 与工作区级 write（构建、装依赖）；**system 与 unknown 永远需要确认**。

示例：

```json
{ "command": "git status" }
{ "command": "rg \"TODO\" src | head -20" }
{ "command": "npm install", "description": "install project dependencies" }
```

目前没有真正的 OS/container sandbox。允许的命令仍可能修改 workspace 内文件（如测试/构建脚本本身是任意代码）。读命令白名单的整机放宽依赖静态分类，已用封闭白名单+禁用标记收紧，但不是 OS 级隔离。后续可以接 Docker、WSL 或其他 sandbox runner。

## 开发检查

```bash
bun run typecheck
bun test
```

## 版本号约定

版本号采用 `1.0.N`，其中 **N = 自 `v1.0.0` 发布标签以来的提交数**（含当前提交）。
仓库内置一个 pre-commit 钩子 [scripts/git-hooks/pre-commit](scripts/git-hooks/pre-commit)，
每次 `git commit` 时自动把 `package.json` 的末位版本更新为该计数并一并提交，
因此版本号随提交单调递增、且始终与 `git rev-list --count v1.0.0..HEAD` 一致。

启用钩子（克隆后执行一次）：

```bash
git config core.hooksPath scripts/git-hooks
```

钩子永不阻塞提交：标签/文件缺失或计算失败时仅跳过本次更新。打包产物
（`bun run desktop:dist`）的文件名随版本号变化，如 `HanCode-1.0.48-x64-setup.exe`。
