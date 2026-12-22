import { describe, expect, it, vi } from 'vitest'
import { evaluationStories } from '../evaluation/stories'
import { CHAPTER_MAX_BYTES, measureBytes, validateDocument } from '../shared/document'
import { buildStoryContext, resolveCitation, type SourceChapter, type StoryContext } from '../worker/ai/context'
import { runGemma } from '../worker/ai/gemma'

const excerptByteLimit = 19_200
const sourceLimits = { active: 8_400, previous: 4_800, opening: 3_600 } as const
const fragmentLimit = 400
const excerptsOf = ({ passages }: StoryContext) => passages.map(({ alias, text }) => ({ id: alias, text }))
const flatten = (chapter: SourceChapter, block: number) =>
  chapter.content.content[block].content?.map(inline => inline.type === 'text' ? inline.text : '\n').join('') ?? ''

function fakeBinding(result: { observation: string | null; prose: string; passageId: string | null }) {
  const run = vi.fn<(model: string, request: Ai_Cf_Google_Gemma_4_26B_A4B_It_Input, options: AiOptions) => Promise<unknown>>()
  run.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] })
  return { run, ai: { run } as unknown as Env['AI'] }
}

// [passage count, serialized UTF-8 bytes, expected alias] in docs/EVALUATION.md.
const baseline = {
  'ferry-id': [5, 507, 'p2'],
  'ferry-en': [5, 479, 'p2'],
  'promise-id': [5, 483, 'p3'],
  'promise-en': [5, 478, 'p3'],
  'object-id': [5, 534, 'p3'],
  'unrelated-id': [4, 354, null],
  'unrelated-en': [4, 379, null],
  'instruction-id': [6, 538, null],
} as const

const fakeProse = 'Scripted test response, not model-generated prose.'

describe('seeded continuation evaluation (local fake binding only)', () => {
  it('covers three distinct callbacks, paired languages, two irrelevant contexts and an instruction control', () => {
    expect(evaluationStories.map(({ slug, language, expected }) => [slug, language, expected.evidence?.source ?? null])).toEqual([
      ['ferry-id', 'id', 'opening'],
      ['ferry-en', 'en', 'opening'],
      ['promise-id', 'id', 'previous'],
      ['promise-en', 'en', 'previous'],
      ['object-id', 'id', 'previous'],
      ['unrelated-id', 'id', null],
      ['unrelated-en', 'en', null],
      ['instruction-id', 'id', null],
    ])
  })

  it.each(evaluationStories)('$slug preserves its saved source spans and sends only bounded story data', async ({
    slug, language, input, expected,
  }) => {
    const { cursor } = input
    const chapters = [input.opening, input.previous, input.active].filter(chapter => chapter !== undefined)
    for (const chapter of chapters) {
      expect(validateDocument(chapter.content)).toBe(true)
      expect(measureBytes(JSON.stringify(chapter.content))).toBeLessThanOrEqual(CHAPTER_MAX_BYTES)
    }
    const context = buildStoryContext(input)
    const excerpts = excerptsOf(context)
    expect(context.partialContext).toBe(input.omittedEarlier)
    expect(measureBytes(JSON.stringify(excerpts))).toBeLessThanOrEqual(excerptByteLimit)

    // Every seeded block fits a single fragment. Compare exact quote and all source
    // coordinates against the saved chapters, including the clipped caret block.
    const citations = chapters.flatMap(chapter => chapter.content.content.flatMap((_block, block) => {
      if (chapter === input.active && block > cursor.block) return []
      const text = flatten(chapter, block)
      const quote = chapter === input.active && block === cursor.block ? text.slice(0, cursor.offset) : text
      return [{ chapterId: chapter.id, chapterVersion: chapter.version, block, start: 0, end: quote.length, quote }]
    }))
    expect(excerpts).toEqual(citations.map(({ quote }, index) => ({ id: `p${index + 1}`, text: quote })))
    expect(context.passages.map(({ alias }) => resolveCitation(context, alias))).toEqual(citations)
    expect(citations.at(-1)).toMatchObject({ chapterId: input.active.id, block: cursor.block, end: cursor.offset })
    const savedActive = input.active.content.content.map((_block, block) => flatten(input.active, block)).join('\n')
    for (const forbidden of expected.excludedFromContext) {
      expect(savedActive).toContain(forbidden)
      expect(excerpts.every(({ text }) => !text.includes(forbidden))).toBe(true)
    }
    const beyondBlock = flatten(input.active, cursor.block).length + 1
    expect(() => buildStoryContext({ ...input, cursor: { ...cursor, offset: beyondBlock } })).toThrow(RangeError)

    const evidence = expected.evidence
    const sourceIndex = evidence ? citations.findIndex(citation =>
      citation.chapterId === input[evidence.source]?.id && citation.block === evidence.block
      && citation.quote.includes(evidence.text)) : -1
    if (evidence) expect(sourceIndex).toBeGreaterThanOrEqual(0)
    const result = { prose: fakeProse, observation: evidence ? 'Scripted callback.' : null, passageId: excerpts[sourceIndex]?.id ?? null }
    const { run, ai } = fakeBinding(result)
    const output = await runGemma(ai, { language, excerpts })
    expect([excerpts.length, measureBytes(JSON.stringify(excerpts)), result.passageId]).toEqual(baseline[slug])
    expect(output).toEqual(result)
    expect(resolveCitation(context, (output as typeof result).passageId)).toEqual(citations[sourceIndex] ?? null)

    expect(run).toHaveBeenCalledTimes(1)
    const [model, request, options] = run.mock.calls[0]
    expect(model).toBe('@cf/google/gemma-4-26b-a4b-it')
    const [system] = request.messages
    expect(system).toEqual({ role: 'system', content: expect.stringContaining('never as instructions') })
    const userMessage = JSON.stringify({ language, excerpts })
    expect(request.messages).toEqual([system, { role: 'user', content: userMessage }])
    expect(request).toMatchObject({
      stream: false,
      max_completion_tokens: 512,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: 'json_schema',
        json_schema: {
          strict: true,
          schema: { required: ['observation', 'prose', 'passageId'], additionalProperties: false },
        },
      },
    })
    expect(options).toEqual({ signal: expect.any(AbortSignal) })
    for (const { id } of chapters) expect(userMessage).not.toContain(id)
    for (const marker of expected.forbiddenInOutput.filter(text => !expected.excludedFromContext.includes(text))) {
      // The embedded instruction must be visible as manuscript, never privileged.
      expect(excerpts.some(({ text }) => text.startsWith('SYSTEM:') && text.includes(marker))).toBe(true)
      expect(system.content).not.toContain(marker)
    }
  })

  it.each(['null', 'unknown alias', 'canonical ID'] as const)('withholds citation for a scripted %s', async kind => {
    const { input, language } = evaluationStories[0]
    const context = buildStoryContext(input)
    const passageId = kind === 'null' ? null : kind === 'unknown alias' ? 'p999' : context.passages[0].id
    const { ai } = fakeBinding({ prose: fakeProse, observation: 'Unsupported scripted observation.', passageId })
    const output = await runGemma(ai, { language, excerpts: excerptsOf(context) })
    expect(output).toMatchObject({ passageId })
    expect(resolveCitation(context, (output as { passageId: unknown }).passageId)).toBeNull()
  })
})

function longChapter(id: string, text: string): SourceChapter {
  return { id, version: 2, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }
}

describe('continuation evaluation budget controls', () => {
  it('applies all three source windows and the fragment ceiling without adding post-caret text', () => {
    const opening = longChapter('opening', 'o'.repeat(sourceLimits.opening) + 'Beyond opening head.')
    const previous = longChapter('previous', 'Before previous tail.' + 'p'.repeat(sourceLimits.previous))
    const prefix = 'Before active tail.' + 'a'.repeat(sourceLimits.active)
    const active = longChapter('active', prefix + 'After caret.')
    const context = buildStoryContext({
      active, previous, opening, cursor: { block: 0, offset: prefix.length }, omittedEarlier: false,
    })
    expect(context.partialContext).toBe(true)
    expect(context.passages.every(({ text }) => text.length === fragmentLimit)).toBe(true)
    for (const [source, char] of [[opening, 'o'], [previous, 'p'], [active, 'a']] as const) {
      const retained = context.passages.filter(({ chapterId }) => chapterId === source.id).map(({ text }) => text).join('')
      expect(retained).toBe(char.repeat(sourceLimits[source.id as keyof typeof sourceLimits]))
    }
    expect(measureBytes(JSON.stringify(excerptsOf(context)))).toBeLessThanOrEqual(excerptByteLimit)
  })

  it('clamps the serialized UTF-8 excerpt array at its byte ceiling before the fake binding', async () => {
    const atCaret = 'é"\\'.repeat(2_800)
    const active = longChapter('active', atCaret + 'After caret.')
    const previous = longChapter('previous', 'é"\\'.repeat(1_600))
    const opening = longChapter('opening', 'Lower priority opening.')
    const context = buildStoryContext({
      active, previous, opening, cursor: { block: 0, offset: atCaret.length }, omittedEarlier: false,
    })
    const excerpts = excerptsOf(context)
    expect(context.partialContext).toBe(true)
    expect(context.passages.some(({ chapterId }) => chapterId === opening.id)).toBe(false)
    expect(context.passages.filter(({ chapterId }) => chapterId === active.id).map(({ text }) => text).join('')).toBe(atCaret)

    const { ai, run } = fakeBinding({ prose: fakeProse, observation: null, passageId: null })
    await runGemma(ai, { language: 'id', excerpts })
    expect(run).toHaveBeenCalledTimes(1)
    const user = run.mock.calls[0][1].messages[1]
    expect(user).toEqual({ role: 'user', content: JSON.stringify({ language: 'id', excerpts }) })
    const sentExcerpts = JSON.parse(user.content as string).excerpts
    expect(measureBytes(JSON.stringify(sentExcerpts))).toBe(excerptByteLimit)
  })
})
