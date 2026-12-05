import { Check } from 'lucide-react'
import { type ReactNode } from 'react'
import { type UseFormReturn, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Button, EmojiAvatar } from '@cherrystudio/ui'
import { assistantAvatarContent } from '@renderer/components/Avatar/AssistantAvatarGlyph'
import { AssistantAvatarImage } from '@renderer/components/Avatar/AssistantAvatarImage'
import type { AutoConfigProgressView } from '@renderer/hooks/resourceCatalog'
import { useKnowledgeBases } from '@renderer/hooks/useKnowledgeBase'
import { useMcpServers } from '@renderer/hooks/useMcpServer'
import { useModelById } from '@renderer/hooks/useModel'

import type { ResourceCreateWizardFormValues, ResourceCreateWizardValues } from './types'

export type CreatedResource = {
  id: string
  values: ResourceCreateWizardValues
  /** The configuration came from auto create rather than the manual steps. */
  generated: boolean
  /** The uploaded avatar, once it was saved onto the resource. */
  avatarSrc?: string
}

function ResultAvatar({
  avatar,
  imageSrc,
  name,
  description,
  working = false
}: {
  avatar: string
  imageSrc?: string
  name: string
  description?: string
  working?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className={working ? 'animation-breathe' : undefined}>
        <AssistantAvatarImage
          src={imageSrc}
          alt={t('common.avatar')}
          size={84}
          className="shrink-0 rounded-[28%] border border-border object-cover"
          fallback={
            <EmojiAvatar
              size={84}
              fontSize={42}
              className="shrink-0 cursor-default rounded-[28%] border border-border hover:opacity-100">
              {assistantAvatarContent(avatar, 60)}
            </EmojiAvatar>
          }
        />
      </div>
      <div className="mt-1 max-w-full truncate font-semibold text-foreground text-lg leading-tight">{name}</div>
      {description ? <div className="max-w-full text-[13px] text-muted-foreground">{description}</div> : null}
    </div>
  )
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-4 py-1">
      <span className="shrink-0 text-[13px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-[13px] text-foreground">{children}</span>
    </div>
  )
}

function WorkingStep({
  state,
  label,
  aside,
  children
}: {
  state: 'active' | 'done'
  label: string
  aside?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="fade-in-0 slide-in-from-top-1 flex animate-in flex-col gap-1.5 py-0.5 duration-300 motion-reduce:animate-none">
      <div className="flex min-h-7 items-center gap-2.5 text-[13px]">
        <span className="flex size-4 shrink-0 items-center justify-center">
          {state === 'done' ? (
            <Check
              aria-hidden="true"
              className="zoom-in-50 fade-in-0 size-3.5 animate-in text-success duration-200 motion-reduce:animate-none"
              strokeWidth={2.5}
            />
          ) : (
            <span
              aria-hidden="true"
              className="size-3.5 animate-spin rounded-full border-[1.5px] border-border border-t-foreground [animation-duration:0.9s] motion-reduce:animate-none"
            />
          )}
        </span>
        <span className={state === 'done' ? 'text-muted-foreground' : 'text-foreground'}>{label}</span>
        {aside ? <span className="ml-auto text-foreground-tertiary text-xs tabular-nums">{aside}</span> : null}
      </div>
      {children}
    </div>
  )
}

function WorkingPicks({ picks }: { picks: string[] }) {
  if (picks.length === 0) return null
  return (
    <div className="ml-[26px] flex flex-wrap gap-1">
      {picks.map((pick) => (
        <span
          key={pick}
          className="zoom-in-90 fade-in-0 animate-in rounded-md border border-border-subtle bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground leading-4 duration-200 motion-reduce:animate-none">
          {pick}
        </span>
      ))}
    </div>
  )
}

/**
 * Shown while auto create generates and saves. Each step appears once the one before it is written,
 * with what the model has produced so far: the prompt as it streams, then the picks as they arrive.
 */
export function ResourceCreateWorkingView({
  form,
  progress
}: {
  form: UseFormReturn<ResourceCreateWizardFormValues>
  /** `null` until the first streamed text arrives; a model that cannot stream stays there until done. */
  progress: AutoConfigProgressView | null
}) {
  const { t } = useTranslation()
  const [avatar, avatarImage, name, purpose] = useWatch({
    control: form.control,
    name: ['avatar', 'avatarImage', 'name', 'description']
  })
  const fallbackName = t('library.config.dialogs.create.result.assistant_fallback_name')
  const prompt = progress?.prompt ?? ''
  const promptLines = prompt.split('\n').filter((line) => line.trim())
  const promptDone = progress?.promptDone ?? false
  const toolsDone = progress?.tools.done ?? false
  const toolsLabel = toolsDone
    ? t('library.config.dialogs.create.result.working.assistant_tools_done')
    : t('library.config.dialogs.create.result.working.assistant_tools_active')

  return (
    <div className="flex flex-col gap-5 px-6 pt-6 pb-5">
      <ResultAvatar
        avatar={avatar}
        imageSrc={avatarImage?.previewUrl}
        name={name.trim() || fallbackName}
        description={purpose.trim()}
        working
      />
      <div
        role="status"
        aria-label={t('library.config.dialogs.create.result.working_title')}
        className="flex flex-col gap-1 rounded-xl border border-border-subtle px-3.5 py-2.5">
        <WorkingStep
          state={promptDone ? 'done' : 'active'}
          label={
            promptDone
              ? t('library.config.dialogs.create.result.working.prompt_done')
              : t('library.config.dialogs.create.result.working.prompt_active')
          }
          aside={
            prompt
              ? t('library.config.dialogs.create.result.working.prompt_chars', { count: prompt.length })
              : undefined
          }>
          {!promptDone && promptLines.length > 0 ? (
            // The newest lines of the prompt as it is written; older ones scroll away above.
            <div className="mb-1 ml-[26px] flex h-15 flex-col justify-end overflow-hidden rounded-md bg-muted/50 px-2.5 py-1.5 text-muted-foreground text-xs leading-5">
              {promptLines.slice(-3).map((line, index) => (
                <div key={`${promptLines.length}-${index}`} className="truncate">
                  {line}
                </div>
              ))}
            </div>
          ) : null}
        </WorkingStep>
        {promptDone ? (
          <WorkingStep state={toolsDone ? 'done' : 'active'} label={toolsLabel}>
            <WorkingPicks picks={progress?.tools.picks ?? []} />
          </WorkingStep>
        ) : null}
      </div>
    </div>
  )
}

/**
 * Summary of what was just created. Owns the catalog lookups so resolving names never
 * re-renders the dialog shell.
 */
export function ResourceCreateResultView({
  created,
  onAdjust,
  onStart,
  onClose
}: {
  created: CreatedResource
  onAdjust: () => void
  /** Absent when the caller has no conversation to open; the page then offers Close. */
  onStart?: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { values, generated } = created
  const { model } = useModelById(values.modelId)
  const { bases } = useKnowledgeBases()
  const { mcpServers } = useMcpServers()

  const namesOf = (items: readonly { id: string; name: string }[], ids: readonly string[], empty: string) => {
    const selected = new Set(ids)
    const names = items.filter((item) => selected.has(item.id)).map((item) => item.name)
    // Intl.ListFormat adds "and"/"和" before the last item, which reads wrong for a name list.
    return names.length > 0 ? names.join(t('library.config.dialogs.create.result.list_separator')) : empty
  }
  const notAdded = t('library.config.dialogs.create.result.empty.not_added')

  const promptState = !values.prompt
    ? t('library.config.dialogs.create.result.prompt_empty')
    : generated
      ? t('library.config.dialogs.create.result.prompt_generated')
      : t('library.config.dialogs.create.result.prompt_filled')

  return (
    <>
      <div className="flex flex-col gap-5 px-6 pt-6 pb-5">
        <ResultAvatar
          avatar={values.avatar}
          imageSrc={created.avatarSrc}
          name={values.name}
          description={values.description}
        />
        <div className="rounded-xl border border-border-subtle px-3.5 py-1.5">
          <SummaryRow label={t('library.config.prompt.label')}>{promptState}</SummaryRow>
          <SummaryRow label={t('common.model')}>{model?.name ?? values.modelId}</SummaryRow>

          <SummaryRow label={t('library.config.agent.section.tools.tab.tools')}>
            {values.enableWebSearch
              ? t('library.config.dialogs.create.result.web_search')
              : t('library.config.dialogs.create.result.empty.not_enabled')}
          </SummaryRow>

          <SummaryRow label={t('library.config.agent.section.tools.tab.mcp')}>
            {namesOf(mcpServers, values.mcpServerIds ?? [], notAdded)}
          </SummaryRow>
          <SummaryRow label={t('library.config.dialogs.create.step.knowledge')}>
            {namesOf(bases, values.knowledgeBaseIds, t('library.config.dialogs.create.result.empty.not_linked'))}
          </SummaryRow>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 px-6 pb-5">
        <Button type="button" variant="outline" onClick={onAdjust}>
          {t('library.config.dialogs.create.result.adjust')}
        </Button>
        <Button type="button" variant="emphasis" onClick={onStart ?? onClose}>
          {onStart ? t('library.config.dialogs.create.result.start') : t('common.close')}
        </Button>
      </div>
    </>
  )
}
