import ApiHost from './ApiHost'
import ApiKey from './ApiKey'

export interface AuthenticationSectionContentProps {
  providerId: string
  onRequestModelPullGuide?: () => void
  onOpenApiSetup?: () => void
  onContinueApiSetup?: () => void
}

export function AuthenticationSectionContent({
  providerId,
  onRequestModelPullGuide,
  onOpenApiSetup,
  onContinueApiSetup
}: AuthenticationSectionContentProps) {
  return (
    <>
      <ApiKey
        providerId={providerId}
        onRequestModelPullGuide={onRequestModelPullGuide}
        onOpenApiSetup={onOpenApiSetup}
        onContinueApiSetup={onContinueApiSetup}
      />
      <ApiHost providerId={providerId} onRequestModelPullGuide={onRequestModelPullGuide} />
    </>
  )
}
