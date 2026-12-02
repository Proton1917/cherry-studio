import { SettingsContentColumn } from '@renderer/components/SettingsPrimitives'
import { UserProfileEditor } from '@renderer/components/UserProfileEditor'

export function ProfileSettings() {
  return (
    <SettingsContentColumn>
      <div id="setting-profile-profile">
        <UserProfileEditor />
      </div>
    </SettingsContentColumn>
  )
}
