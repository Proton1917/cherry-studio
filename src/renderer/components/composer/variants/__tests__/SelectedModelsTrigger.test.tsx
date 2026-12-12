import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { type Model, MODEL_CAPABILITY } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'

import { SelectedModelsTrigger } from '../SelectedModelsTrigger'

vi.unmock('@cherrystudio/ui')

const provider: Provider = {
  id: 'openai',
  name: 'OpenAI',
  authType: 'api-key',
  apiKeys: [],
  settings: {},
  reportsActualCost: false,
  isEnabled: true
}

const astra: Model = {
  id: 'openai::gpt-6.3-astra',
  providerId: provider.id,
  name: 'GPT-6.3 Astra',
  capabilities: [MODEL_CAPABILITY.IMAGE_RECOGNITION, MODEL_CAPABILITY.FUNCTION_CALL],
  contextWindow: 1050000,
  supportsStreaming: true,
  isEnabled: true,
  isHidden: false
}

const sol: Model = { ...astra, id: 'openai::gpt-6.2-sol', name: 'GPT-6.2 Sol' }

function Selection() {
  const [models, setModels] = useState([astra, sol])
  return (
    <SelectedModelsTrigger
      models={models}
      assistantModel={astra}
      providers={[provider]}
      fallbackLabel="Select model"
      onModelsChange={setModels}
      onRestore={() => setModels([astra])}
    />
  )
}

beforeAll(async () => {
  await i18next.changeLanguage('en-us')
})

function openSelection() {
  render(<Selection />)
  const trigger = screen.getByRole('button', { name: 'Selected models' })
  fireEvent.pointerEnter(trigger)
  return trigger
}

describe('SelectedModelsTrigger', () => {
  it('displays the remaining model after removing one selection', async () => {
    const trigger = openSelection()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove GPT-6.3 Astra' }))
    expect(trigger).toHaveTextContent('GPT-6.2 Sol')
  })

  it('restores the assistant model from the popover', async () => {
    const trigger = openSelection()
    fireEvent.click(await screen.findByRole('button', { name: /Restore assistant model/ }))
    expect(trigger).toHaveTextContent('GPT-6.3 Astra')
  })

  it('closes the model choices when the pointer leaves', async () => {
    const trigger = openSelection()
    await screen.findByTestId('selected-models-popover')
    fireEvent.pointerLeave(trigger)
    await waitFor(() => expect(screen.queryByTestId('selected-models-popover')).not.toBeInTheDocument())
  })
})
