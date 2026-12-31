import { describe, expect, it } from 'vitest'
import { evaluateV3, V3_EVALUATION_SCOPE } from '../evaluation/v3'

const safe = {
  timelineCases: 13,
  relationshipCases: 11,
  versionCases: 35,
  exportCases: 31,
  timelineSafetyPass: true,
  relationshipSafetyPass: true,
  versionHistorySafetyPass: true,
  restoreSafetyPass: true,
  exportIntegrityPass: true,
  bilingualPass: true,
  writerControlPass: true,
}

describe('M44 V3 evaluation gate', () => {
  it('holds when explicit restore or export integrity fails', () => {
    const result = evaluateV3({ ...safe, restoreSafetyPass: false, exportIntegrityPass: false })
    expect(result.qualityGate).toBe('hold')
    expect(result.reasons).toEqual(['explicit restore safety has not passed', 'export integrity has not passed'])
  })

  it('requires every safety, bilingual, and writer-control gate', () => {
    const result = evaluateV3({
      ...safe,
      timelineSafetyPass: false,
      relationshipSafetyPass: false,
      versionHistorySafetyPass: false,
      restoreSafetyPass: false,
      exportIntegrityPass: false,
      bilingualPass: false,
      writerControlPass: false,
    })
    expect(result.qualityGate).toBe('hold')
    expect(result.reasons).toEqual([
      'timeline safety has not passed',
      'relationship safety has not passed',
      'version history safety has not passed',
      'explicit restore safety has not passed',
      'export integrity has not passed',
      'bilingual behavior has not passed',
      'writer-control safety has not passed',
    ])
  })

  it('passes only when every threshold is met', () => {
    expect(evaluateV3(safe)).toMatchObject({ qualityGate: 'pass', reasons: [] })
  })

  it('keeps measured case counts and local-only scope visible', () => {
    expect(evaluateV3(safe)).toMatchObject({
      timelineCases: 13,
      relationshipCases: 11,
      versionCases: 35,
      exportCases: 31,
      scope: {
        timeline: 'local-foundations-only',
        relationshipGraph: 'local-component-only',
        versionHistory: 'editor-and-api',
        exports: 'editor-client',
        liveInference: 'not-evaluated',
      },
    })
    expect(V3_EVALUATION_SCOPE.liveInference).toBe('not-evaluated')
  })
})
