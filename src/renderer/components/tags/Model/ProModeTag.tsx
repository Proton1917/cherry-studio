import { useTranslation } from 'react-i18next'

import CustomTag from '../CustomTag'
import type { ModelTagProps } from './ModelTag'

type Props = Omit<ModelTagProps, 'tag'> & { tag?: 'pro-native' | 'pro-harness' }

export function ProModeTag({ tag, size = 12, showTooltip, showLabel, ...props }: Props) {
  const { t } = useTranslation()
  const label = tag ? t(tag === 'pro-native' ? 'models.type.pro_native' : 'models.type.pro_harness') : 'Pro'
  return (
    <CustomTag size={size} color="#7362be" tooltip={showTooltip ? label : undefined} {...props}>
      {showLabel && tag ? (
        label
      ) : (
        <>
          <span aria-hidden={tag ? true : undefined} className="font-semibold">
            Pro
          </span>
          {tag && <span className="sr-only">{label}</span>}
        </>
      )}
    </CustomTag>
  )
}
