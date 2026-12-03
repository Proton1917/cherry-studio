import { describe, expect, it } from 'vitest'

import {
  getWebviewPartition,
  getWebviewSecurityProfile,
  PROVIDER_WEB_SESSION_PARTITION,
  WEBVIEW_SECURITY_PARTITIONS,
  WebviewSecurityProfile
} from '../webviewSecurity'

describe('webview security profiles', () => {
  it('gives each profile a distinct centrally owned partition', () => {
    expect(new Set(Object.values(WEBVIEW_SECURITY_PARTITIONS))).toHaveProperty(
      'size',
      Object.values(WebviewSecurityProfile).length
    )
  })

  it('keeps preview sessions in memory and provider windows outside the guest profiles', () => {
    expect(getWebviewSecurityProfile(PROVIDER_WEB_SESSION_PARTITION)).toBeUndefined()
    expect(getWebviewPartition(WebviewSecurityProfile.AgentDevPreview)).not.toMatch(/^persist:/)
    expect(getWebviewPartition(WebviewSecurityProfile.AgentHtmlArtifact)).not.toMatch(/^persist:/)
    expect(getWebviewPartition(WebviewSecurityProfile.HtmlArtifactPreview)).not.toMatch(/^persist:/)
  })
})
