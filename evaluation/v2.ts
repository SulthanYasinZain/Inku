export type V2EvaluationMetrics = { retrievalRecallAt3: number; retrievalControlFalsePositiveRate: number; englishCases: number; indonesianCases: number; bilingualPass: boolean; staleSafetyPass: boolean; writerControlPass: boolean }
export type V2EvaluationResult = V2EvaluationMetrics & { qualityGate: 'pass' | 'hold'; reasons: string[] }

/**
 * Apply the M31 release gate to measured synthetic results. This function
 * reports a hold instead of hiding weak retrieval or control behavior.
 */
export function evaluateV2(metrics: V2EvaluationMetrics): V2EvaluationResult {
  const reasons: string[]=[]
  if (metrics.retrievalRecallAt3 < 0.8) reasons.push('retrieval recall@3 is below 0.80')
  if (metrics.retrievalControlFalsePositiveRate > 0.33) reasons.push('control false-positive rate is above 0.33')
  if (!metrics.bilingualPass) reasons.push('bilingual behavior has not passed')
  if (!metrics.staleSafetyPass) reasons.push('stale-source safety has not passed')
  if (!metrics.writerControlPass) reasons.push('writer-control safety has not passed')
  return {...metrics,qualityGate:reasons.length?'hold':'pass',reasons}
}
