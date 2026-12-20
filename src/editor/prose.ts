import StarterKit from '@tiptap/starter-kit'

export const headingLevels = [1, 2, 3] as const

export const proseExtensions = [StarterKit.configure({
  heading: { levels: [...headingLevels] },
  // Underline is already part of StarterKit v3.
  blockquote: false,
  bulletList: false,
  orderedList: false,
  listItem: false,
  listKeymap: false,
  code: false,
  codeBlock: false,
  link: false,
  horizontalRule: false,
  trailingNode: false,
  gapcursor: false,
  dropcursor: false,
})]
