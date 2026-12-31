export const V3_EVALUATION_SCOPE = {
  timeline: 'local-foundations-only',
  relationshipGraph: 'local-component-only',
  versionHistory: 'editor-and-api',
  exports: 'editor-client',
  liveInference: 'not-evaluated',
} as const

export type V3EvaluationMetrics = {
  timelineCases: number
  relationshipCases: number
  versionCases: number
  exportCases: number
  timelineSafetyPass: boolean
  relationshipSafetyPass: boolean
  versionHistorySafetyPass: boolean
  restoreSafetyPass: boolean
  exportIntegrityPass: boolean
  bilingualPass: boolean
  writerControlPass: boolean
}

export type V3EvaluationResult = V3EvaluationMetrics & {
  qualityGate: 'pass' | 'hold'
  reasons: string[]
  scope: typeof V3_EVALUATION_SCOPE
}

/**
 * Apply the M44 release gate to measured local V3 results. The gate covers
 * deterministic revision, restore, export, and bilingual safety. The scope
 * metadata keeps local-only timeline/relationship foundations and unevaluated
 * live inference visible instead of implying production coverage.
 */
export function evaluateV3(metrics: V3EvaluationMetrics): V3EvaluationResult {
  const reasons: string[] = []
  if (!metrics.timelineSafetyPass) reasons.push('timeline safety has not passed')
  if (!metrics.relationshipSafetyPass) reasons.push('relationship safety has not passed')
  if (!metrics.versionHistorySafetyPass) reasons.push('version history safety has not passed')
  if (!metrics.restoreSafetyPass) reasons.push('explicit restore safety has not passed')
  if (!metrics.exportIntegrityPass) reasons.push('export integrity has not passed')
  if (!metrics.bilingualPass) reasons.push('bilingual behavior has not passed')
  if (!metrics.writerControlPass) reasons.push('writer-control safety has not passed')
  return {
    ...metrics,
    qualityGate: reasons.length ? 'hold' : 'pass',
    reasons,
    scope: V3_EVALUATION_SCOPE,
  }
}
