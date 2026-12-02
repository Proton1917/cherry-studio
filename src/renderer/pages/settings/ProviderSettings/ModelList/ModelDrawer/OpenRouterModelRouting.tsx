import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@cherrystudio/ui'
import { useQuery } from '@data/hooks/useDataApi'
import { useProvider } from '@renderer/hooks/useProvider'
import { toast } from '@renderer/services/toast'
import { ENDPOINT_TYPE, type EndpointType } from '@shared/data/types/model'

const protocolLabels: Partial<Record<EndpointType, string>> = {
  [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: 'Chat Completions',
  [ENDPOINT_TYPE.OPENAI_RESPONSES]: 'Responses',
  [ENDPOINT_TYPE.ANTHROPIC_MESSAGES]: 'Messages'
}

export function OpenRouterModelRouting({
  modelId,
  selectedProtocol,
  onProtocolChange
}: {
  modelId: string
  selectedProtocol: EndpointType
  onProtocolChange: (type: EndpointType) => void
}) {
  const { t } = useTranslation()
  const uid = useId()
  const { provider, updateProvider } = useProvider('openrouter')
  const { data, error, refetch } = useQuery('/providers/openrouter/models/:modelId*/routes', {
    params: { modelId }
  })
  const saved = provider?.settings.openRouterUpstreams?.[modelId]
  const changeUpstream = async (value: string) => {
    try {
      await updateProvider({
        providerSettings: { openRouterUpstreams: { [modelId]: value === 'auto' ? null : value } }
      })
    } catch {
      toast.error(t('settings.models.manage.operation_failed'))
    }
  }
  if (data && !data.protocols.length) return null
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={uid + '-protocol'}>{t('settings.models.add.purpose.chat_protocol')}</Label>
        <Select
          disabled={!data || (data.protocols.length < 2 && data.protocols.includes(selectedProtocol))}
          value={selectedProtocol}
          onValueChange={(value) => onProtocolChange(value as EndpointType)}>
          <SelectTrigger id={uid + '-protocol'} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {data && !data.protocols.includes(selectedProtocol) && (
              <SelectItem value={selectedProtocol} disabled>
                {protocolLabels[selectedProtocol] ?? selectedProtocol}
              </SelectItem>
            )}
            {(data?.protocols ?? [selectedProtocol]).map((type) => (
              <SelectItem key={type} value={type}>
                {protocolLabels[type] ?? type}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={uid + '-upstream'}>{t('settings.models.openrouter.upstream')}</Label>
        <Select
          value={saved ?? 'auto'}
          disabled={!data && !saved}
          onValueChange={(value) => void changeUpstream(value)}>
          <SelectTrigger id={uid + '-upstream'} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">{t('settings.models.openrouter.automatic')}</SelectItem>
            {saved && !data?.upstreams.some((item) => item.id === saved) && (
              <SelectItem value={saved} disabled>
                {saved}
              </SelectItem>
            )}
            {data?.upstreams.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && (
          <Button type="button" variant="link" size="sm" onClick={() => void refetch()}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    </>
  )
}
