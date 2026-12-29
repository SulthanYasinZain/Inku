import type { StoryList, StorySummary } from '../../shared/contracts'
import type { Language } from '../i18n'
import { storyHref } from './api'
import type { LibraryCopy } from './copy'

const bookLinkId = (id: string) => `shelf-book-${id}`
export const bookActionId = (id: string) => `shelf-actions-${id}`

export function Bookshelf({ list, language, text, creating, onCreate, onAction }: {
  list: StoryList
  language: Language
  text: LibraryCopy
  creating: boolean
  onCreate: () => void
  onAction: (story: StorySummary) => void
}) {
  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium' })

  return (
    <ul role="list" aria-labelledby="library-heading" className="bookshelf">
      {list.stories.map((story) => (
        <li key={story.id} className="shelf-slot">
          <div className="shelf-stage">
            <div className="book-scene">
              <a id={bookLinkId(story.id)} className="book-link" href={storyHref(story.id)}
                aria-label={`${text.open}: ${story.title}`} aria-describedby={`story-info-${story.id}`}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
                  event.preventDefault()
                  window.history.pushState(null, '', storyHref(story.id))
                  window.dispatchEvent(new PopStateEvent('popstate'))
                }}>
                <span className="book-binding" data-cover-color={story.coverColor} aria-hidden="true">
                  <span className="book-cover">
                    <span className="book-title"><bdi>{story.title}</bdi></span>
                    <span className="book-imprint">Inku</span>
                  </span>
                  <span className="book-spine">
                    <span className="book-spine-title" dir="auto">{story.title}</span>
                    <span className="book-spine-imprint">Inku</span>
                  </span>
                  <span className="book-pages" />
                </span>
              </a>
              <button id={bookActionId(story.id)} type="button" className="book-actions" aria-haspopup="dialog"
                aria-label={`${text.storyActions}: ${story.title}`}
                onClick={() => onAction(story)}>
                <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <circle cx="4" cy="10" r="1.4" /><circle cx="10" cy="10" r="1.4" /><circle cx="16" cy="10" r="1.4" />
                </svg>
              </button>
            </div>
          </div>
          <p id={`story-info-${story.id}`} className="book-info">
            <span>{text.chapterCount(story.chapterCount)}</span>
            <span className="sr-only"> — {text.lastEdited} </span>
            <time dateTime={new Date(story.updatedAt).toISOString()}>{dateFormat.format(story.updatedAt)}</time>
          </p>
        </li>
      ))}
      {Array.from({ length: list.limit - list.stories.length }, (_, index) => (
        <li key={`empty-${index}`} className="shelf-slot">
          <div className="shelf-stage">
            <button type="button" className="book-empty" onClick={onCreate} disabled={creating}
              aria-label={`${text.emptySlot}: ${text.newStory}`}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M10 4v12M4 10h12" />
              </svg>
              {text.emptySlot}
            </button>
          </div>
        </li>
      ))}
    </ul>
  )
}
