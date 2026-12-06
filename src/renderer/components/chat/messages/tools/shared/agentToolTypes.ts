import * as z from 'zod'

import { TO_MARKDOWN_TOOL_NAME } from '@shared/ai/builtinTools'
import { ElicitationFormSchema } from '@shared/ai/elicitation'
import { InterviewActionSchema, NativeInteractionInputSchema } from '@shared/ai/nativeInteraction'

import type { ToolDisclosureItem } from './ToolDisclosure'

export const AgentToolsType = {
  Skill: 'Skill',
  Agent: 'Agent',
  Read: 'Read',
  Task: 'Task',
  TaskOutput: 'TaskOutput',
  TaskStop: 'TaskStop',
  Bash: 'Bash',
  Search: 'Search',
  Glob: 'Glob',
  TodoWrite: 'TodoWrite',
  WebSearch: 'WebSearch',
  Grep: 'Grep',
  Write: 'Write',
  WebFetch: 'WebFetch',
  Edit: 'Edit',
  MultiEdit: 'MultiEdit',
  BashOutput: 'BashOutput',
  NotebookEdit: 'NotebookEdit',
  ExitPlanMode: 'ExitPlanMode',
  AskUserQuestion: 'AskUserQuestion',
  ToolSearch: 'ToolSearch',
  ListMcpResources: 'ListMcpResources',
  ReadMcpResource: 'ReadMcpResource',
  TaskCreate: 'TaskCreate',
  TaskGet: 'TaskGet',
  TaskUpdate: 'TaskUpdate',
  TaskList: 'TaskList',
  SendMessage: 'SendMessage',
  TeamCreate: 'TeamCreate',
  TeamDelete: 'TeamDelete',
  EnterWorktree: 'EnterWorktree',
  ExitWorktree: 'ExitWorktree',
  Workflow: 'Workflow'
} as const

export type AgentToolsType = (typeof AgentToolsType)[keyof typeof AgentToolsType]

export type TextOutput = {
  type: 'text'
  text: string
}

export interface SkillToolInput {
  /** Claude uses `skill`; dsh's native skill tool uses `name`. */
  skill?: string
  name?: string
  args?: string
}
export type SkillToolOutput = string | TextOutput[]

export type ReadToolInput = { file_path: string; offset?: number; limit?: number; pages?: string }
export type ReadToolOutput =
  | string
  | TextOutput[]
  | { content: (TextOutput | { type: 'image' })[] }
  | { type: string; file: Record<string, unknown> }

export type AgentToolInput = { description: string; prompt: string; subagent_type?: string }
export type AgentToolOutput =
  | TextOutput[]
  | { status: 'completed'; totalTokens: number; totalToolUseCount: number; totalDurationMs: number }
  | { status: 'async_launched' | 'remote_launched'; description: string; outputFile: string }

export type TaskToolInput = AgentToolInput
export type TaskToolOutput = AgentToolOutput

// Historical TaskOutput messages still need rendering after the SDK removed its input type.
export type TaskOutputToolInput = {
  task_id: string
  block: boolean
  timeout: number
}
export type TaskOutputToolOutput = Record<string, unknown> | unknown[] | string

export type TaskStopToolInput = { task_id?: string; shell_id?: string }
export type TaskStopToolOutput = { message: string; task_id: string; task_type: string; command?: string } | string

export type BashToolInput = { command: string; description?: string; timeout?: number; run_in_background?: boolean }
export type BashToolOutput = { stdout: string; stderr: string; interrupted: boolean } | string

export type SearchToolInput = string
export type SearchToolOutput = string

export type GlobToolInput = { pattern: string; path?: string }
export type GlobToolOutput = { filenames: string[]; numFiles: number; truncated: boolean; durationMs: number } | string

export type TodoItem = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }
export type TodoWriteToolInput = { todos: TodoItem[] }
export type TodoWriteToolOutput = { oldTodos: TodoItem[]; newTodos: TodoItem[] } | string | TextOutput[]

export type WebSearchToolInput = { query: string; allowed_domains?: string[]; blocked_domains?: string[] }
export type WebSearchToolOutput =
  | {
      query: string
      results: (string | { tool_use_id: string; content: { title: string; url: string; snippet?: string }[] })[]
      durationSeconds: number
    }
  | string

export type WebFetchToolInput = { url: string; prompt: string; offset?: number }
export type WebFetchToolOutput =
  | { url: string; result: string; code: number; codeText: string; bytes: number; durationMs: number }
  | string

export type GrepToolInput = {
  pattern: string
  path?: string
  glob?: string
  output_mode?: 'content' | 'files_with_matches' | 'count'
}
export type GrepToolOutput = { filenames: string[]; numFiles: number; content?: string } | string

export type WriteToolInput = { file_path: string; content: string }
export type WriteToolOutput = { filePath: string; type: 'create' | 'update'; content: string } | string

export type EditToolInput = { file_path: string; old_string: string; new_string: string; replace_all?: boolean }
export type EditToolOutput = { filePath: string; oldString: string; newString: string } | string

export type MultiEditToolInput = {
  file_path: string
  edits: Array<{
    old_string: string
    new_string: string
    replace_all?: boolean
  }>
}
export type MultiEditToolOutput = string

export type BashOutputToolInput = Partial<TaskOutputToolInput> & {
  bash_id?: string
  filter?: string
}
export type BashOutputToolOutput = string

export type NotebookEditToolInput = {
  notebook_path: string
  new_source: string
  cell_id?: string
  cell_type?: 'code' | 'markdown'
  edit_mode?: 'replace' | 'insert' | 'delete'
}
export type NotebookEditToolOutput = { notebook_path: string; new_source: string; edit_mode: string } | string

export type ExitPlanModeToolInput = { plan?: string; allowedPrompts?: { tool: 'Bash'; prompt: string }[] }
export type ExitPlanModeToolOutput = { plan: string | null; isAgent: boolean; filePath?: string } | string

export interface ToolSearchToolInput {
  query: string
  max_results?: number
}

export const ToolSearchToolOutputSchema = z.union([
  z.array(z.object({ type: z.literal('tool_reference'), tool_name: z.string() })),
  z.string()
])
export type ToolSearchToolOutput = z.infer<typeof ToolSearchToolOutputSchema>

export const AskUserQuestionOptionSchema = z.object({
  id: z.string().optional(),
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional()
})

export const AskUserQuestionItemSchema = z.object({
  id: z.string().optional(),
  question: z.string(),
  header: z.string(),
  options: z.array(AskUserQuestionOptionSchema),
  multiSelect: z.boolean().default(false)
})

export const AskUserQuestionAnswerSchema = z.record(z.string(), z.string())

export const AskUserQuestionToolInputSchema = z.object({
  responseMode: NativeInteractionInputSchema.shape.responseMode.optional(),
  interviewActions: z.array(InterviewActionSchema).optional(),
  interviewAction: InterviewActionSchema.optional(),
  elicitation: z.object({ schema: ElicitationFormSchema, message: z.string(), agentName: z.string() }).optional(),
  questions: z.array(AskUserQuestionItemSchema).min(1),
  answers: AskUserQuestionAnswerSchema.optional(),
  annotations: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  metadata: z.record(z.string(), z.unknown()).optional()
})

export type AskUserQuestionOption = z.infer<typeof AskUserQuestionOptionSchema>
export type AskUserQuestionItem = z.infer<typeof AskUserQuestionItemSchema>
export type AskUserQuestionToolInput = z.infer<typeof AskUserQuestionToolInputSchema>
export type AskUserQuestionAnswer = z.infer<typeof AskUserQuestionAnswerSchema>
export type AskUserQuestionToolOutput = {
  questions: AskUserQuestionItem[]
  answers: AskUserQuestionAnswer
  response?: string
}

export function isAskUserQuestionToolName(toolName: unknown): boolean {
  return toolName === AgentToolsType.AskUserQuestion || toolName === 'builtin_AskUserQuestion'
}

/** cherry-tools document converter — an MCP tool, so it is keyed by its runtime wire name. */
export const TO_MARKDOWN_RUNTIME_TOOL_NAME = `mcp__cherry-tools__${TO_MARKDOWN_TOOL_NAME}`

/**
 * Whether an `Agent`/`Task` result is a launch receipt for a subagent that is still running. A
 * detached subagent returns immediately, so its tool call reaches a terminal state while the work has
 * barely started — the tool call finished, the task did not.
 */
export function isBackgroundAgentOutput(output: AgentToolOutput | undefined): boolean {
  if (!output || Array.isArray(output)) return false
  return output.status === 'async_launched' || output.status === 'remote_launched'
}

/**
 * Safely parse AskUserQuestionToolInput from unknown data.
 * Returns undefined if the data doesn't match the expected structure.
 */
export function parseAskUserQuestionToolInput(value: unknown): AskUserQuestionToolInput | undefined {
  const result = AskUserQuestionToolInputSchema.safeParse(value)
  return result.success ? result.data : undefined
}

export type ListMcpResourcesToolInput = { server?: string }
export type ListMcpResourcesToolOutput =
  | { uri: string; name: string; server: string; mimeType?: string; description?: string }[]
  | string

export type ReadMcpResourceToolInput = { server: string; uri: string }
export type ReadMcpResourceToolOutput =
  | { contents: { uri: string; mimeType?: string; text?: string; blobSavedTo?: string }[]; error?: string }
  | string

export type KillBashToolInput = TaskStopToolInput
export type KillBashToolOutput = TaskStopToolOutput

type TaskSummary = { id: string; subject: string; status: TodoItem['status']; owner?: string; blockedBy: string[] }
export type TaskCreateToolInput = {
  subject: string
  description: string
  activeForm?: string
  metadata?: Record<string, unknown>
}
export type TaskCreateToolOutput = { task: Pick<TaskSummary, 'id' | 'subject'> } | string

export type TaskGetToolInput = { taskId: string }
export type TaskGetToolOutput = { task: (TaskSummary & { description: string; blocks: string[] }) | null } | string

export type TaskUpdateToolInput = TaskGetToolInput &
  Partial<TaskCreateToolInput> & {
    status?: TodoItem['status'] | 'deleted'
    owner?: string
    addBlocks?: string[]
    addBlockedBy?: string[]
  }
export type TaskUpdateToolOutput =
  | { success: boolean; taskId: string; updatedFields: string[]; error?: string }
  | string

export type TaskListToolInput = Record<string, unknown>
export type TaskListToolOutput = { tasks: TaskSummary[] } | string

export type EnterWorktreeToolInput = { name?: string; path?: string }
export type EnterWorktreeToolOutput = { worktreePath: string; worktreeBranch?: string; message: string } | string

export type ExitWorktreeToolInput = { action: 'keep' | 'remove'; discard_changes?: boolean }
export type ExitWorktreeToolOutput =
  | { action: 'keep' | 'remove'; originalCwd: string; worktreePath: string; message: string }
  | string

export type WorkflowToolInput = {
  script?: string
  name?: string
  description?: string
  title?: string
  args?: Record<string, unknown>
  scriptPath?: string
  resumeFromRunId?: string
}
export type WorkflowToolOutput =
  | {
      status: 'async_launched' | 'remote_launched'
      taskId: string
      taskType?: 'local_workflow' | 'remote_agent'
      workflowName?: string
      runId?: string
      summary?: string
      transcriptDir?: string
      scriptPath?: string
      sessionUrl?: string
      warning?: string
      error?: string
    }
  | string

// Agent-teams tools are runtime/experimental (not in the SDK typed union) — loosely typed.
export type SendMessageToolInput = { to?: string; message?: string } & Record<string, unknown>
export type SendMessageToolOutput = string
export type TeamCreateToolInput = Record<string, unknown>
export type TeamCreateToolOutput = string
export type TeamDeleteToolInput = Record<string, unknown>
export type TeamDeleteToolOutput = string

export type ToolInput =
  | SkillToolInput
  | AgentToolInput
  | ReadToolInput
  | TaskOutputToolInput
  | TaskStopToolInput
  | BashToolInput
  | BashOutputToolInput
  | SearchToolInput
  | GlobToolInput
  | TodoWriteToolInput
  | WebSearchToolInput
  | GrepToolInput
  | WriteToolInput
  | WebFetchToolInput
  | EditToolInput
  | MultiEditToolInput
  | NotebookEditToolInput
  | ExitPlanModeToolInput
  | ListMcpResourcesToolInput
  | ReadMcpResourceToolInput
  | AskUserQuestionToolInput
  | ToolSearchToolInput
  | TaskCreateToolInput
  | TaskGetToolInput
  | TaskUpdateToolInput
  | TaskListToolInput
  | SendMessageToolInput
  | TeamCreateToolInput
  | TeamDeleteToolInput
  | EnterWorktreeToolInput
  | ExitWorktreeToolInput
  | WorkflowToolInput

export type ToolOutput =
  | SkillToolOutput
  | AgentToolOutput
  | ReadToolOutput
  | TaskToolOutput
  | TaskOutputToolOutput
  | TaskStopToolOutput
  | BashToolOutput
  | GlobToolOutput
  | TodoWriteToolOutput
  | WebSearchToolOutput
  | GrepToolOutput
  | WriteToolOutput
  | WebFetchToolOutput
  | EditToolOutput
  | NotebookEditToolOutput
  | ExitPlanModeToolOutput
  | ListMcpResourcesToolOutput
  | ReadMcpResourceToolOutput
  | KillBashToolOutput
  | AskUserQuestionToolOutput
  | ToolSearchToolOutput
  | TaskCreateToolOutput
  | TaskGetToolOutput
  | TaskUpdateToolOutput
  | TaskListToolOutput
  | EnterWorktreeToolOutput
  | ExitWorktreeToolOutput
  | WorkflowToolOutput

export interface ToolRenderer {
  render: (props: { input: ToolInput; output?: ToolOutput }) => React.ReactElement
}

export interface ToolInputMap {
  [AgentToolsType.Skill]: SkillToolInput
  [AgentToolsType.Agent]: AgentToolInput
  [AgentToolsType.Read]: ReadToolInput
  [AgentToolsType.Task]: TaskToolInput
  [AgentToolsType.TaskOutput]: TaskOutputToolInput
  [AgentToolsType.TaskStop]: TaskStopToolInput
  [AgentToolsType.Bash]: BashToolInput
  [AgentToolsType.Search]: SearchToolInput
  [AgentToolsType.Glob]: GlobToolInput
  [AgentToolsType.TodoWrite]: TodoWriteToolInput
  [AgentToolsType.WebSearch]: WebSearchToolInput
  [AgentToolsType.Grep]: GrepToolInput
  [AgentToolsType.Write]: WriteToolInput
  [AgentToolsType.WebFetch]: WebFetchToolInput
  [AgentToolsType.Edit]: EditToolInput
  [AgentToolsType.MultiEdit]: MultiEditToolInput
  [AgentToolsType.BashOutput]: BashOutputToolInput
  [AgentToolsType.NotebookEdit]: NotebookEditToolInput
  [AgentToolsType.ExitPlanMode]: ExitPlanModeToolInput
  [AgentToolsType.AskUserQuestion]: AskUserQuestionToolInput
  [AgentToolsType.ToolSearch]: ToolSearchToolInput
  [AgentToolsType.ListMcpResources]: ListMcpResourcesToolInput
  [AgentToolsType.ReadMcpResource]: ReadMcpResourceToolInput
  [AgentToolsType.TaskCreate]: TaskCreateToolInput
  [AgentToolsType.TaskGet]: TaskGetToolInput
  [AgentToolsType.TaskUpdate]: TaskUpdateToolInput
  [AgentToolsType.TaskList]: TaskListToolInput
  [AgentToolsType.SendMessage]: SendMessageToolInput
  [AgentToolsType.TeamCreate]: TeamCreateToolInput
  [AgentToolsType.TeamDelete]: TeamDeleteToolInput
  [AgentToolsType.EnterWorktree]: EnterWorktreeToolInput
  [AgentToolsType.ExitWorktree]: ExitWorktreeToolInput
  [AgentToolsType.Workflow]: WorkflowToolInput
}

export interface ToolOutputMap {
  [AgentToolsType.Skill]: SkillToolOutput
  [AgentToolsType.Agent]: AgentToolOutput
  [AgentToolsType.Read]: ReadToolOutput
  [AgentToolsType.Task]: TaskToolOutput
  [AgentToolsType.TaskOutput]: TaskOutputToolOutput
  [AgentToolsType.TaskStop]: TaskStopToolOutput
  [AgentToolsType.Bash]: BashToolOutput
  [AgentToolsType.Search]: SearchToolOutput
  [AgentToolsType.Glob]: GlobToolOutput
  [AgentToolsType.TodoWrite]: TodoWriteToolOutput
  [AgentToolsType.WebSearch]: WebSearchToolOutput
  [AgentToolsType.Grep]: GrepToolOutput
  [AgentToolsType.Write]: WriteToolOutput
  [AgentToolsType.WebFetch]: WebFetchToolOutput
  [AgentToolsType.Edit]: EditToolOutput
  [AgentToolsType.MultiEdit]: MultiEditToolOutput
  [AgentToolsType.BashOutput]: BashOutputToolOutput
  [AgentToolsType.NotebookEdit]: NotebookEditToolOutput
  [AgentToolsType.ExitPlanMode]: ExitPlanModeToolOutput
  [AgentToolsType.AskUserQuestion]: AskUserQuestionToolOutput
  [AgentToolsType.ToolSearch]: ToolSearchToolOutput
  [AgentToolsType.ListMcpResources]: ListMcpResourcesToolOutput
  [AgentToolsType.ReadMcpResource]: ReadMcpResourceToolOutput
  [AgentToolsType.TaskCreate]: TaskCreateToolOutput
  [AgentToolsType.TaskGet]: TaskGetToolOutput
  [AgentToolsType.TaskUpdate]: TaskUpdateToolOutput
  [AgentToolsType.TaskList]: TaskListToolOutput
  [AgentToolsType.SendMessage]: SendMessageToolOutput
  [AgentToolsType.TeamCreate]: TeamCreateToolOutput
  [AgentToolsType.TeamDelete]: TeamDeleteToolOutput
  [AgentToolsType.EnterWorktree]: EnterWorktreeToolOutput
  [AgentToolsType.ExitWorktree]: ExitWorktreeToolOutput
  [AgentToolsType.Workflow]: WorkflowToolOutput
}

export type ToolRendererProps<T extends AgentToolsType = AgentToolsType> = {
  input?: ToolInputMap[T]
  output?: ToolOutputMap[T]
  /** True when the tool call finished with an error response. */
  hasError?: boolean
}

export type ToolRendererFn<T extends AgentToolsType = AgentToolsType> = (
  props: ToolRendererProps<T>
) => ToolDisclosureItem

export type ToolRenderersMap = Partial<{
  [T in AgentToolsType]: ToolRendererFn<T>
}>
