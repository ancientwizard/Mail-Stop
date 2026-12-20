export type Disposition =
  | 'PENDING'
  | 'KEEP'
  | 'ARCHIVE'
  | 'TRASH'
  | 'UNSUBSCRIBE'
  | 'BLOCK'
  | 'QUEUED'

export type DispositionStatus = 'NONE' | 'QUEUED' | 'PARTIAL' | 'APPLIED'

export {
  type SenderBehaviorLabel,
  type SenderIdentityLabel,
  type SenderRelationshipLabel,
  type SenderSectorLabel
} from './SenderClassification'
