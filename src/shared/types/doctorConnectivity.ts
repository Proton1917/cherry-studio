import type { DoctorCheckId, DoctorSubjectRef } from './doctor'

export type DoctorConnectivitySubject = Exclude<DoctorSubjectRef, { kind: 'global' }>

export const DOCTOR_CONNECTIVITY_CHECK_IDS = [
  'network-model-endpoint',
  'provider-model-list',
  'provider-model-conversation'
] as const satisfies readonly DoctorCheckId[]
