import { type ReactNode, useEffect, useRef } from 'react'
import type { FieldValues, UseFormReturn } from 'react-hook-form'

import {
  Dialog,
  DialogContent,
  DialogTitle,
  Form,
  MenuItem,
  MenuList,
  ScrollArea,
  Tabs,
  TabsList,
  TabsTrigger
} from '@cherrystudio/ui'
import { cn } from '@cherrystudio/ui/lib/utils'

import {
  resourceDialogCloseButtonClassName,
  resourceDialogHeaderClassName,
  resourceDialogRailItemClassName,
  resourceDialogTitleClassName
} from './EditDialogShared'

export interface AssistantEditDialogTab {
  id: string
  label: string
}

export function AssistantEditDialogShell<TValues extends FieldValues>({
  activeTab,
  children,
  form,
  guardDismiss,
  onActiveTabChange,
  onOpenChange,
  open,
  rootError,
  setDialogContentElement,
  tabs,
  title
}: {
  activeTab: string
  children: ReactNode
  form: UseFormReturn<TValues>
  guardDismiss?: boolean
  onActiveTabChange: (tab: string) => void
  onOpenChange: (open: boolean) => void
  open: boolean
  rootError?: string
  setDialogContentElement: (element: HTMLDivElement | null) => void
  tabs: readonly AssistantEditDialogTab[]
  title: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [activeTab])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={setDialogContentElement}
        aria-describedby={undefined}
        guardDismiss={guardDismiss}
        size="xl"
        className={cn('flex h-[min(600px,76vh)] flex-col gap-0 p-0', resourceDialogCloseButtonClassName)}>
        <Form {...form}>
          <form
            id="resource-edit-dialog-form"
            onSubmit={(event) => event.preventDefault()}
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
            <div className={resourceDialogHeaderClassName}>
              <DialogTitle className={cn('min-w-0', resourceDialogTitleClassName)}>{title}</DialogTitle>
            </div>
            <Tabs
              value={activeTab}
              onValueChange={onActiveTabChange}
              orientation="vertical"
              className="min-h-0 flex-1 gap-0 overflow-hidden">
              <div className="flex w-36 shrink-0 flex-col border-border border-r-[0.5px] bg-background-subtle">
                <TabsList asChild className="h-auto w-full items-stretch justify-start rounded-none bg-transparent p-3">
                  <MenuList>
                    {tabs.map(({ id, label }) => (
                      <TabsTrigger key={id} value={id} asChild>
                        <MenuItem label={label} active={activeTab === id} className={resourceDialogRailItemClassName} />
                      </TabsTrigger>
                    ))}
                  </MenuList>
                </TabsList>
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ScrollArea
                  className="min-h-0 flex-1"
                  viewportProps={{ ref: scrollRef }}
                  contentProps={{ className: 'h-full px-6 pt-5 pb-3' }}>
                  {children}
                </ScrollArea>
                <div className="flex min-h-6 shrink-0 items-center px-6 pb-4" aria-live="polite">
                  {rootError ? <p className="text-destructive text-xs">{rootError}</p> : null}
                </div>
              </div>
            </Tabs>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
