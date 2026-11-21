import type { ComponentProps } from 'react'
import { AiSection } from './AiSection'
import { OnDeviceRetiredNotice } from './OnDeviceRetiredNotice'

/** Settings → AI: the retired on-device notice (only for a profile that chose it) above the section. */
export function AiSectionWithNotice(props: ComponentProps<typeof AiSection>): JSX.Element {
  return (
    <>
      <OnDeviceRetiredNotice settings={props.settings} patch={props.patch} />
      <AiSection {...props} />
    </>
  )
}
