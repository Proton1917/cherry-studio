import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import zh from '@renderer/i18n/locales/zh-cn.json'
import { createUniqueModelId, ENDPOINT_TYPE, type Model } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'

import ModelTagsWithLabel from '../../../components/ModelTagsWithLabel'
import { getInitialModelClassification } from '../helpers'
import { ModelClassificationControls } from '../ModelClassificationControls'

const i18n = createInstance()
const provider: Provider = {
  id: 'openai',
  name: 'OpenAI',
  apiKeys: [],
  authType: 'api-key',
  reportsActualCost: false,
  settings: {},
  isEnabled: true,
  defaultChatEndpoint: ENDPOINT_TYPE.OPENAI_RESPONSES,
  endpointConfigs: { [ENDPOINT_TYPE.OPENAI_RESPONSES]: { adapterFamily: 'openai' } }
}

const nativeLabel = zh['models.type.pro_native']
const harnessLabel = zh['models.type.pro_harness']

function makeModel(apiModelId: string, proModeHarness?: boolean): Model {
  return {
    id: createUniqueModelId(provider.id, apiModelId),
    apiModelId,
    providerId: provider.id,
    name: apiModelId,
    capabilities: [],
    supportsStreaming: true,
    isEnabled: true,
    isHidden: false,
    proModeHarness
  }
}

beforeAll(async () => {
  await i18n.init({
    lng: 'zh-CN',
    load: 'currentOnly',
    keySeparator: false,
    resources: { 'zh-CN': { translation: zh } }
  })
})

describe('Pro model capabilities', () => {
  it('marks native and collaborative Pro model rows and removes the collaborative marker when disabled', () => {
    const native = makeModel('gpt-6.2-sol')
    const collaborative = makeModel('deepseek-v4.1-flash-1017')
    const rows = (model: Model) => (
      <I18nextProvider i18n={i18n}>
        <section aria-label={native.name}>
          <ModelTagsWithLabel model={native} provider={provider} showTooltip={false} />
        </section>
        <section aria-label={collaborative.name}>
          <ModelTagsWithLabel model={model} provider={provider} showTooltip={false} />
        </section>
      </I18nextProvider>
    )
    const view = render(rows(collaborative))
    const nativeRow = within(screen.getByRole('region', { name: native.name }))
    const collaborativeRow = within(screen.getByRole('region', { name: collaborative.name }))
    expect(nativeRow.getByText('Pro')).toBeVisible()
    expect(nativeRow.getByText(nativeLabel)).toBeInTheDocument()
    expect(collaborativeRow.getByText('Pro')).toBeVisible()
    expect(collaborativeRow.getByText(harnessLabel)).toBeInTheDocument()

    view.rerender(rows({ ...collaborative, proModeHarness: false }))
    expect(collaborativeRow.queryByText('Pro')).toBeNull()
    expect(nativeRow.getByText('Pro')).toBeVisible()
  })

  it('uses an on/off switch for collaborative Pro and a read-only native capability', async () => {
    const value = getInitialModelClassification()
    const retainClassification = () => undefined

    function Controls({ native }: { native?: boolean }) {
      const [enabled, onChange] = useState(false)
      return (
        <I18nextProvider i18n={i18n}>
          <ModelClassificationControls
            value={value}
            onPrimaryTypeChange={retainClassification}
            onCapabilityToggle={retainClassification}
            onInputModalityToggle={retainClassification}
            nativePro={native}
            proHarness={native ? undefined : { enabled, onChange }}
          />
        </I18nextProvider>
      )
    }

    const user = userEvent.setup()
    const view = render(<Controls />)
    const toggle = screen.getByRole('switch', { name: harnessLabel })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    expect(toggle).toBeChecked()
    await user.click(toggle)
    expect(toggle).not.toBeChecked()

    view.rerender(<Controls native />)
    expect(screen.getByText(nativeLabel)).toBeVisible()
    expect(screen.queryByRole('switch', { name: harnessLabel })).toBeNull()
  })
})
