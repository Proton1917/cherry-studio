import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { DEFAULT_ASSISTANT_EMOJI } from '@shared/data/presets/defaultAssistant'

import { AssistantAvatarGlyph } from '../AssistantAvatarGlyph'
import { AssistantAvatarImage } from '../AssistantAvatarImage'

it('renders a theme-colored point for the default marker and for a missing avatar', () => {
  const { rerender, container } = render(<AssistantAvatarGlyph emoji={DEFAULT_ASSISTANT_EMOJI} />)
  expect(container.querySelector('[data-ui~="assistant.avatar.dot"]')).toBeVisible()
  expect(screen.queryByText(DEFAULT_ASSISTANT_EMOJI)).toBeNull()

  rerender(<AssistantAvatarGlyph />)
  expect(container.querySelector('[data-ui~="assistant.avatar.dot"]')).toBeVisible()
})

it('shows uploaded and custom avatars before the default dot', () => {
  const { rerender, container } = render(
    <AssistantAvatarImage src="file:///avatar.webp" alt="Assistant" fallback={<AssistantAvatarGlyph />} />
  )
  const photo = screen.getByRole('img', { name: 'Assistant' })
  expect(photo).toHaveAttribute('src', 'file:///avatar.webp')
  expect(container.querySelector('[data-ui~="assistant.avatar.dot"]')).toBeNull()

  fireEvent.error(photo)
  expect(container.querySelector('[data-ui~="assistant.avatar.dot"]')).toBeVisible()

  rerender(<AssistantAvatarGlyph emoji="🐼" />)
  expect(screen.getAllByText('🐼').length).toBeGreaterThan(0)
  expect(container.querySelector('[data-ui~="assistant.avatar.dot"]')).toBeNull()
})
