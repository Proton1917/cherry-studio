# 路由系统开发指南

桌面应用使用 TanStack Router 在每个窗口中显示当前页面。

## 快速开始

### 1. 添加新页面

在 `src/renderer/routes/` 目录下创建文件：

```typescript
// routes/knowledge.tsx
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/knowledge')({
  component: KnowledgePage
})

function KnowledgePage() {
  return <div>Knowledge Page</div>
}
```

运行 `yarn dev` 后，TanStack Router 会自动更新 `routeTree.gen.ts`。

### 2. 带参数的路由

```typescript
// routes/chat/$topicId.tsx
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/chat/$topicId')({
  component: ChatPage
})

function ChatPage() {
  const { topicId } = Route.useParams()
  return <div>Chat: {topicId}</div>
}
```

### 3. 嵌套路由

```text
routes/
├── settings.tsx        # /settings (布局)
├── settings/
│   ├── general.tsx     # /settings/general
│   └── provider.tsx    # /settings/provider
```

```typescript
// routes/settings.tsx
import { createFileRoute, Outlet } from '@tanstack/react-router'

export const Route = createFileRoute('/settings')({
  component: SettingsLayout
})

function SettingsLayout() {
  return (
    <div className="flex">
      <aside>Settings Menu</aside>
      <main><Outlet /></main>
    </div>
  )
}
```

## 窗口导航

每个桌面窗口使用一个 TanStack Router 显示当前页面。主窗口从对话开始，点击侧栏即可切换栏目。渲染进程通过现有的 `openTab(url)` 接口选择页面，页面内部通过 TanStack 的 `useNavigate()` 选择详情或更新查询参数。

设置和文件预览保存返回地址。“在新窗口打开”将当前页面移到独立的 Electron 窗口，“返回主窗口”将其移回。聊天草稿和消息订阅按话题管理。

路由树由项目生成器写入 `routeTree.gen.ts`。页面渲染遇到错误时，窗口内显示恢复操作。
