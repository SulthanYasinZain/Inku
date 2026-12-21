import type { ProseDocument } from './document'

export const STORY_LIMIT = 5
export const STORY_TITLE_LIMIT = 200
export const STORY_COVER_COLORS = ['stone', 'oxblood', 'forest', 'navy', 'ochre', 'plum', 'teal', 'charcoal'] as const

export type StoryCoverColor = (typeof STORY_COVER_COLORS)[number]

export function normalizeTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const title = value.trim()
  if (title && Array.from(title).length <= STORY_TITLE_LIMIT) return title
}

export interface StoryChanges {
  title?: string
  coverColor?: StoryCoverColor
}

export interface StoryMetadata {
  id: string
  title: string
  coverColor: StoryCoverColor
  slot: number
  createdAt: number
  updatedAt: number
}

export interface StorySummary extends StoryMetadata {
  volumeCount: number
  chapterCount: number
}

export interface ChapterMetadata {
  id: string
  position: number
  title: string
  schemaVersion: number
  version: number
  createdAt: number
  updatedAt: number
}

export interface VolumeMetadata {
  id: string
  position: number
  title: string
  createdAt: number
  updatedAt: number
}

export interface VolumeOutline extends VolumeMetadata {
  chapterCount: number
  chapters: ChapterMetadata[]
}

export interface StoryDetail extends StorySummary {
  volumes: VolumeOutline[]
}

export interface ChapterDetail extends Omit<ChapterMetadata, 'createdAt'> {
  storyId: string
  volumeId: string
  content: ProseDocument
}

export type StoryExportPage = {
  chapters: (ChapterDetail & { volumePosition: number })[]
  nextCursor: string | null
}

export interface ChapterWrite {
  version: number
  schemaVersion?: number
  title?: string
  content: ProseDocument
}

export type ChapterSaved = Pick<ChapterMetadata, 'id' | 'version' | 'updatedAt'>

export interface StoryList {
  stories: StorySummary[]
  limit: number
}
