export const STORY_LIMIT = 5
export const STORY_TITLE_LIMIT = 200

export interface StoryMetadata {
  id: string
  title: string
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
