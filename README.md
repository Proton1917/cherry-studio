<div align="center">
  <a href="https://github.com/Proton1917/neutron-studio">
    <img src="./build/icon.png" width="136" height="136" alt="Neutron Studio" />
  </a>

  <h1>Neutron Studio</h1>

  <p>
    <strong>面向研究与深度对话的个人 macOS AI 桌面终端</strong><br />
    Warm Liquid Glass 光学材质 · 多协议推理 · Rust 原生加速引擎 · 本地优先
  </p>

  <p>
    <a href="https://github.com/Proton1917/neutron-studio"><img src="./docs/assets/badges/macos.svg" alt="macOS Apple Silicon" /></a>
    <a href="https://github.com/Proton1917/neutron-studio"><img src="./docs/assets/badges/rust.svg" alt="Rust N-API" /></a>
    <a href="https://github.com/Proton1917/neutron-studio"><img src="./docs/assets/badges/electron.svg" alt="Electron" /></a>
    <a href="https://github.com/Proton1917/neutron-studio"><img src="./docs/assets/badges/typescript.svg" alt="TypeScript" /></a>
    <a href="https://github.com/Proton1917/neutron-studio"><img src="./docs/assets/badges/sqlite.svg" alt="SQLite" /></a>
  </p>

  <p>
    <a href="#核心能力">核心能力</a> ·
    <a href="#rust-原生加速引擎">Rust 原生加速</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#视觉设计">视觉设计</a> ·
    <a href="#开发与个人版打包">开发与打包</a> ·
    <a href="./docs/DESIGN.md">设计规范</a>
  </p>
</div>

---

## 核心能力

Neutron Studio 聚焦**深度阅读、推理对话与本地知识研究**，彻底移除了云端账号体系、内置小程序、广告/商业化入口与冗余标签栏，只保留纯粹高效的核心能力：

| 领域 | 能力说明 |
| --- | --- |
| **多协议原生接入** | 维护 OpenAI（Chat Completions & Responses API）、Anthropic Messages、xAI、OpenRouter 等原生协议接入，完整支持思考过程（CoT）、工具审批与统一本地 API 网关。 |
| **Pro Mode V2 运行时** | 基于 Rust 原生协调器（`ClaimGraph` + `BudgetLedger` + `ReasoningPolicy`）的测试时计算与多路径协同推理引擎。 |
| **本地知识库与检索** | SQLite + `sqlite-vec` 向量检索、Rust 原生结构化文档切分、本地文档/OCR 管线与多模态文件入库。 |
| **MCP 工具与扩展** | 原生支持 Model Context Protocol 工具与资源发现、流式工具参数展示与交互式工具执行审批。 |
| **翻译、绘图与外部导出** | 独立翻译工作区、多模型绘图面板、本地文件管理以及面向 Obsidian / 外部笔记软件的内容导出。 |
| **隐私与本地优先** | 全量对话、偏好与历史记录存储在本地 SQLite，无遥测上报、无云端诊断上传、无强制自动更新。 |

---

## Rust 原生加速引擎

围绕真实耗时与内存瓶颈，Neutron Studio 正在将后端计算密集型热路径逐步迁移至 Rust N-API 原生模块（`native/`），每一项迁移均通过与原 TypeScript 实现的**全场景自动化对拍测试**确保行为 100% 一致：

| 原生模块 | 负责能力 | 实测性能与内存收益 |
| --- | --- | --- |
| `native/pro-mode` | Pro Mode V2 多路径推理状态机（`ClaimGraph` / `BudgetLedger` / `ReasoningPolicy`） | 原生零 GC 协调状态机，确定性动作调度 |
| `native/tokens` | `o200k_base` BPE 计数（`bpe-openai` + 启动后台预热）、`tokenx` 启发式批量估算、知识库结构化文档切分 | 84 KB 真实文本：BPE 速度 **1.73x** 且进程常驻内存 **-60%（省 72.8 MB RSS）**；`tokenx` **3.25x**；文档切分 **2.72x**（0 偏移分歧） |
| `native/knowledge-core` | 知识库 `refineChunksByTokenLimit` 二分细切、混合检索 RRF 分数融合（`fuseWithRrfIds`）与 Rerank 排序合并 | 84 KB 文档细切 **4.32x** 提速（`187.7 ms → 43.5 ms`），22/22 自动化对拍 100% 一致，仅 608 KB |
| `native/sse-stream` | WHATWG 增量 SSE 字节流解码 + OpenAI Chat / Responses / Anthropic / xAI / OpenRouter 事件归一与帧内合并 | 1,000 帧长流解析 **4.92x** 加速，跨边界事件对象数 **-90%**，四家 AI SDK 26/26 自动化对拍 100% 一致 |
| `native/storage-ops` | 只读 SQLite FTS5 / LIKE 消息检索、Markdown 剥离、UTF-16 摘要截断与 libuv 后台 `AsyncTask` 非阻塞查询 | 真实迁移库全边界 + 并发异步对拍 100% 一致，大库检索脱离主线程阻塞 |
| `native/external-app` | macOS 外部应用探测与系统集成 | 原生系统调用，轻量无常驻开销 |

---

## 系统架构

```mermaid
flowchart LR
  subgraph Renderer["Renderer (React 19 · Tailwind CSS · Warm Liquid Glass)"]
    UI["Chat / Translate / Painting / Knowledge / Settings"]
    Store["TanStack Query · Message Projection · Virtualizer"]
  end

  subgraph Bridge["Preload Bridge"]
    IPC["IpcApi (RPC) · DataApi (SQLite) · Preference · Cache"]
  end

  subgraph Main["Electron Main Process"]
    AI["AiService · StreamManager · MCP · API Gateway"]
    KB["Knowledge Pipeline · File Processing"]
    DB["SQLite (better-sqlite3 + Drizzle ORM)"]
  end

  subgraph Native["Rust N-API Native Addons (resources/binaries)"]
    Pro["pro-mode.node"]
    Tok["tokens.node"]
    Kb["knowledge-core.node"]
    Sse["sse-stream.node"]
    Sto["storage-ops.node"]
  end

  UI --> Store --> IPC --> AI & KB
  AI --> DB
  KB --> DB
  AI --> Pro & Tok & Sse
  KB --> Tok & Kb
  DB -. readonly .-> Sto
```

---

## 视觉设计

Neutron Studio 采用统一的 **Warm Liquid Glass** 视觉体系（详见 [docs/DESIGN.md](./docs/DESIGN.md)）：

- **温暖克制的色彩系统**：以暖灰中性色为底，搭配陶土暖橙（`#D97757`）强调色，深色与浅色模式保持一致的信息层级。
- **液态玻璃层次与无干扰阅读**：统一的用户 / 助手液态玻璃身份胶囊 + 无边框裸流正文，AI 回复采用衬线阅读排版；思考过程（CoT）推理中展示 3 行实时预览，正文开始输出后即刻收起为单行。

---

## 目录架构

```text
.
├── build/          # macOS Liquid Glass 图标包、签名权限与打包资源
├── config/         # 构建、测试、类型、代码规范、打包与 Git Hook 配置
├── dist/           # 个人版 macOS 应用打包产物（Neutron Studio.app）
├── docs/           # 视觉规范（DESIGN.md）与工程架构文档（docs/dev/）
├── migrations/     # SQLite / Drizzle 数据库结构迁移
├── native/         # Rust N-API 原生模块（pro-mode、tokens、knowledge-core、sse-stream、storage-ops、external-app）
├── out/            # Electron 主进程、预加载、渲染进程与子进程编译产物
├── packages/       # 工作区子包（@cherrystudio/ui、aiCore、provider-registry 等）
├── patches/        # pnpm 依赖补丁
├── resources/      # 随包运行的原生二进制与静态元数据
├── scripts/        # 构建、打包、国际化与文档治理脚本
├── src/            # 应用源码（main / preload / renderer / shared）
└── tests/          # 统一测试桩、数据库辅助工具与端到端测试
```

---

## 开发与个人版打包

### 环境要求

- **macOS (Apple Silicon)**
- **Node.js & pnpm**（版本由 `package.json` 锁定）
- **Rust 工具链**（`rustc` / `cargo`，用于编译 `native/` 原生模块）

### 常用命令

```bash
# 安装依赖
pnpm install

# 启动开发环境
pnpm dev

# 类型检查、代码规范与文档校验
pnpm typecheck
pnpm lint
pnpm docs:check

# 运行定向单元测试
pnpm test:main <test-file>
pnpm test:renderer <test-file>

# 构建源码并打包签名版 macOS 个人应用（dist/mac-arm64/Neutron Studio.app）
pnpm build
pnpm pack:mac:personal
```

> 个人版打包可在 Git 忽略的 `.env.personal-mac` 中通过 `CHERRY_MAC_SIGNING_IDENTITY` 指定本机 Apple Development 证书。应用使用独立应用标识与钥匙串名称，聊天资料沿用本地已有目录。

---

## 文档与致谢

- 工程与迁移约定：[AGENTS.md](./AGENTS.md)
- 视觉与组件规范：[docs/DESIGN.md](./docs/DESIGN.md)
- 开发架构参考：[docs/dev/README.md](./docs/dev/README.md)
- 本项目基于 [Cherry Studio](https://github.com/CherryHQ/cherry-studio) 裁剪、重构并持续演进为个人桌面终端。
