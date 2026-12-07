# Neutron Studio

Neutron Studio 是面向研究与深度对话的个人 macOS AI 桌面终端，集成多协议推理（OpenAI、Anthropic、xAI、OpenRouter）、Pro Mode V2 测试时计算运行时（`ClaimGraph` + `BudgetLedger` + `ReasoningPolicy`）、本地知识库、MCP 工具及光学毛玻璃桌面界面。

## 目录架构

```text
.
├── build/          # macOS Liquid Glass 图标包、签名权限与打包资源
├── config/         # 构建、测试、类型、代码规范、打包与 Git Hook 配置
├── dist/           # 应用打包产物（Neutron Studio.app）
├── docs/           # 视觉规范（DESIGN.md）与工程架构文档（docs/dev/）
├── migrations/     # SQLite / Drizzle 数据库结构迁移
├── native/         # Rust N-API 原生模块（pro-mode V2、external-app）
├── out/            # Electron 主进程、预加载、渲染进程与子进程编译产物
├── packages/       # 工作区子包（@cherrystudio/ui、aiCore、provider-registry 等）
├── patches/        # pnpm 依赖补丁
├── resources/      # 随包运行的原生二进制与静态元数据
├── scripts/        # 构建、打包、国际化与文档治理脚本
├── src/            # 应用源码（main / preload / renderer / shared）
└── tests/          # 统一测试桩、数据库辅助工具与端到端测试
```

## 常用命令

```bash
# 安装依赖
pnpm install

# 开发调试
pnpm dev

# 类型与代码质量门禁
pnpm typecheck
pnpm lint
pnpm docs:check

# 构建源码与打包个人版 macOS 应用
pnpm build
pnpm pack:mac:personal
```

详细工程规范参见 [AGENTS.md](./AGENTS.md)、[docs/DESIGN.md](./docs/DESIGN.md) 与 [docs/dev/README.md](./docs/dev/README.md)。
