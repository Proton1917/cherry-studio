# Routing System Developer Guide

The desktop application uses TanStack Router to display the selected page in each window.

## Quick Start

### 1. Adding a New Page

Create a file in the `src/renderer/routes/` directory:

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

After running `yarn dev`, TanStack Router will automatically update `routeTree.gen.ts`.

### 2. Routes with Parameters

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

### 3. Nested Routes

```text
routes/
├── settings.tsx        # /settings (layout)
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

## Window navigation

Each desktop window renders one page with its own TanStack Router. The main window opens Chat. Sidebar actions replace its current section. `openTab(url)` is the existing renderer API for selecting a page in that window. Within a page, use TanStack's `useNavigate()` for its detail path or search parameters.

Settings and file previews keep a return destination. An explicit Open in New Window action moves the selected page into a separate Electron window. Back to Main returns it to the main window. Conversation drafts and message subscriptions belong to their topics.

Routes are generated in `routeTree.gen.ts`. The default route error boundary shows a recovery view inside the window.
