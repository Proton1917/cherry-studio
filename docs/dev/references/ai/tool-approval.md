---
description: Chat tool approval, persistent MCP tool preferences, and Computer Use application consent
sources:
  - src/main/ai/AiService.ts
  - src/main/ai/toolApproval/ToolApprovalRegistry.ts
  - src/main/ai/tools/adapters/aiSdk/builtin/KnowledgeManageTool.ts
  - src/main/ai/tools/adapters/aiSdk/builtin/McpResourceReadTool.ts
  - src/main/ai/tools/adapters/aiSdk/mcp/mcpTools.ts
  - src/main/ai/mcp/McpRuntimeService.ts
  - src/main/data/services/MessageService.ts
  - src/main/ipc/handlers/ai.ts
  - src/main/ipc/handlers/computerUse.ts
  - src/main/services/ComputerUseApproval.ts
  - src/main/services/ComputerUseService.ts
  - src/renderer/pages/home/hooks/useToolApprovalBridge.ts
  - src/renderer/components/chat/messages/tools/hooks/useToolApproval.ts
  - src/renderer/components/composer/variants/ComputerUseApprovalComposer.tsx
  - src/shared/ai/tools/mcpSourcePolicy.ts
  - src/shared/ipc/schemas/ai.ts
  - src/shared/ipc/schemas/computerUse.ts
---

# Tool Approval

## Chat tool decisions

The main process owns approval state. The renderer displays the tool input and sends the user's decision through `ai.tool.respond_approval`. The message row identified by `anchorId` stores the decision for that tool's `approvalId`.

1. The tool declares its approval requirement through the AI SDK's `needsApproval` option. A tool that asks for a decision stays in the active tool set. For a configured MCP tool, the source's `disabledAutoApproveTools` list controls whether it asks.
2. The SDK produces an `approval-requested` tool part. The stream manager publishes `awaiting-approval` through `topic.stream.statuses.<topicId>` so every window can display the request.
3. `useToolApprovalBridge` supplies the topic ID, anchor ID and decision. `AiService.respondToolApproval` applies it transactionally to the persisted message parts. A duplicate decision for an already settled approval succeeds idempotently.
4. The final decision on the turn causes the main process to dispatch `continue-conversation`. Earlier decisions leave other requests on the same turn available. Continuation resolves the decision against the current parts and streams the resulting operation.

An already live stream or a missing anchor yields a rejected result. The renderer restores the card's controls when submission fails. [Stream Manager](./stream-manager.md)

## Persistent MCP decisions

**Always allow** approves the current request and removes its tool from that server's `disabledAutoApproveTools` list. Later calls use the updated server preference. Each server also has a `disabledTools` list that controls tool availability.

Tool approval precedes MCP invocation. Connection establishment and protocol continuations use the MCP client's request policy.

## Computer Use application consent

Computer Use requests access for a resolved native application before launch, control, content reads or input. The composer offers three choices. **Always** saves the application identity to the Computer Use settings. **Approve for session** grants access for the lifetime of the current conversation controller, across turns and REPL resets. **Reject** declines the request. Settings list saved identities and support revocation.

The requesting window reads `computer_use.get_approvals`, refreshes on `computer_use.approvals_changed` and replies with `computer_use.respond_approval`. These requests are transient and scoped to the requesting window. Cancelling the operation retires the pending approval. Approval wait time is outside the REPL deadline.

Full Access allows application access for the current execution. Operating-system permissions, explicit Computer Use disablement, user stops and exclusive controller ownership continue to apply.
