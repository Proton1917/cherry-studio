import { providerService } from '@data/services/ProviderService'
import { withCreatedImageEntry } from '@main/services/entityImageBinding'
import type { LogoImageIntent } from '@shared/ipc/schemas/entityImage'

export async function setProviderLogo(providerId: string, image: LogoImageIntent): Promise<void> {
  if (image.kind === 'image') {
    await withCreatedImageEntry(image.data, 'delete_when_unreferenced', (fileId) => {
      providerService.update(providerId, { logo: { kind: 'file', fileId } })
    })
  } else {
    providerService.update(providerId, { logo: image })
  }
}
