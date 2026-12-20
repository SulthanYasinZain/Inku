export const STORY_LIMIT = 5
export const STORY_TITLE_LIMIT = 200
export const STORY_COVER_COLORS = ['stone', 'oxblood', 'forest', 'navy', 'ochre', 'plum', 'teal', 'charcoal'] as const

export type StoryCoverColor = (typeof STORY_COVER_COLORS)[number]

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
  chapters: ChapterMetadata[]
}

export interface StoryDetail extends StoryMetadata {
  volumes: VolumeMetadata[]
}

export interface StoryList {
  stories: StorySummary[]
  limit: number
}
