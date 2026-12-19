import type { LegacyAlias } from '../data/types'

export type { LegacyAlias, LicenseEntry } from '../data/types'

export type InputType =
  | 'spdx-expression'
  | 'license-notice'
  | 'license-header'
  | 'full-license-text'
  | 'mixed-license-text'
  | 'unknown'

export type Confidence = 'Exact' | 'Likely' | 'Possible' | 'Unknown'

export interface ScoreBreakdown {
  precision: number
  recall: number
  f1: number
}

export interface DiffSegment {
  type: 'equal' | 'insert' | 'delete'
  text: string
}

export type GnuConflictFamily = 'AGPL' | 'GPL'

export type GnuIdentityAnchor = 'section-0' | 'section-14' | 'title'

export type GnuFamilyConflictReason =
  | 'conflicting-identity-anchors'
  | 'declared-identity-mismatch'
  | 'foreign-terms'
  | 'uncorroborated-identity-anchor'
  | 'unresolved-identity-anchors'

export interface GnuDocumentIdentity {
  declaredFamily: GnuConflictFamily
  identityAnchors: GnuIdentityAnchor[]
  conflictingAnchors?: GnuIdentityAnchor[]
  closestFamily: GnuConflictFamily
  declaredTermsAreCanonical: boolean
}

export interface GnuIdentityConflictEvidence {
  agplAnchors: GnuIdentityAnchor[]
  gplAnchors: GnuIdentityAnchor[]
  ambiguousAnchors: GnuIdentityAnchor[]
}

export interface LicenseConflict {
  code: 'gnu-family-conflict'
  primaryFamily: GnuConflictFamily
  relatedFamily: GnuConflictFamily
  version: '3.0'
  reasons: [GnuFamilyConflictReason, ...GnuFamilyConflictReason[]]
  aggregateReasons?: [GnuFamilyConflictReason, ...GnuFamilyConflictReason[]]
  affectedLicenseIds: string[]
  documentIdentity?: GnuDocumentIdentity
  identityConflict?: GnuIdentityConflictEvidence
  hasMultipleGnuDocuments?: boolean
  hasMultipleGnuConflicts?: boolean
  message: string
}

export interface MatchResult {
  licenseId: string
  name: string
  confidence: Confidence
  inputType: InputType
  score: ScoreBreakdown
  scoreIsSynthetic: boolean
  flags: {
    isDeprecated: boolean
    isOsiApproved: boolean
    isFsfLibre?: boolean
    needsManualReview: boolean
    copyBlockReason?: 'conflicting-project-declarations'
    isLegacyId?: boolean
  }
  explanation: string
  diff?: string
  diffSegments?: DiffSegment[]
  seeAlso: string[]
}

export interface MatchResponse {
  inputType: InputType
  gnuIdentity?: GnuDocumentIdentity
  spdxExpression?: string
  legacyAlias?: LegacyAlias
  conflicts?: LicenseConflict[]
  results: MatchResult[]
  message: string
}
