import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../src/App'

const useSession = vi.hoisted(() => vi.fn())
vi.mock('../src/auth/auth-client', () => ({ useSession, signIn: {} }))
vi.mock('../src/library/Workspace', () => ({ Workspace: () => null }))

function renderRoute(pathname: string, language: 'id' | 'en') {
  vi.stubGlobal('window', { location: { pathname } })
  vi.stubGlobal('localStorage', { getItem: () => language })
  return renderToStaticMarkup(createElement(App))
}

afterEach(() => {
  useSession.mockReset()
  vi.unstubAllGlobals()
})

describe('public privacy route', () => {
  it.each(['/privacy', '/privacy/'])('renders %s in English without subscribing to auth', (path) => {
    useSession.mockImplementation(() => { throw new Error('Session is unavailable') })
    const page = renderRoute(path, 'en')

    expect(page).toContain('<h1 id="privacy-title">Privacy</h1>')
    expect(page).toContain('href="/" aria-label="Inku home"')
    expect(page).toContain('aria-label="English" aria-pressed="true"')
    expect(page).toContain('Cloudflare D1')
    expect(page).toContain('aren’t end-to-end encrypted')
    expect(page).toContain('only when you ask for a suggestion')
    expect(page).toContain('up to seven days')
    expect(page).not.toContain('Continue with Google')
    expect(useSession).not.toHaveBeenCalled()
  })

  it('localizes the policy, navigation and controls in Indonesian', () => {
    const page = renderRoute('/privacy', 'id')

    expect(page).toContain('<h1 id="privacy-title">Privasi</h1>')
    expect(page).toContain('href="/" aria-label="Inku, beranda"')
    expect(page).toContain('aria-label="Bahasa Indonesia" aria-pressed="true"')
    expect(page).toContain('Cloudflare Workers AI saat kamu meminta saran')
    expect(page).toContain('tidak selalu menghapus salinan ini')
    expect(page).toContain('hingga tujuh hari')
    expect(page).toContain('perangkat yang tidak terhubung')
    expect(useSession).not.toHaveBeenCalled()
  })

  it.each([
    ['en', [
      'up to 50 earlier saved versions of each chapter',
      'Earlier saved versions are kept when a chapter is replaced, and older ones are removed automatically once the limit is exceeded.',
      'character, item, and location notes you create and any relationships you add between them in Cloudflare D1',
      'doesn’t send story notes or their relationships as AI input',
      'If you write any of that material into your manuscript, it may be included in an excerpt.',
      'The manuscript export doesn’t include separate story notes or their relationships.',
      'also removes its volumes, chapters, saved chapter version history, story notes, their relationships, passage links, and saved quotes from active cloud storage',
      'Deleting an individual note also removes the relationships and passage links connected to it.',
    ]],
    ['id', [
      'hingga 50 versi tersimpan sebelumnya dari setiap bab',
      'Versi sebelumnya disimpan saat bab diganti, dan versi yang lebih lama dihapus otomatis setelah melewati batas tersebut.',
      'catatan tokoh, benda, dan lokasi yang kamu buat, beserta hubungan yang kamu tambahkan antarcatatan, di Cloudflare D1',
      'tidak mengirim catatan cerita atau hubungan antarcatatan sebagai masukan AI',
      'Jika kamu memasukkan isinya ke naskah, isi tersebut bisa ikut terkirim sebagai bagian dari cuplikan.',
      'Ekspor naskah tidak menyertakan catatan cerita atau hubungan antarcatatan secara terpisah.',
      'juga menghapus volume, bab, riwayat versi bab yang tersimpan, catatan cerita, hubungan antarcatatannya, tautan ke teks bab, dan kutipan tersimpan dari penyimpanan cloud aktif',
      'Menghapus satu catatan juga menghapus hubungan dan tautan yang terhubung ke catatan itu.',
    ]],
  ] as const)('discloses deck storage, version history, AI, export, and deletion in %s', (language, disclosures) => {
    const page = renderRoute('/privacy', language)

    for (const disclosure of disclosures) expect(page).toContain(disclosure)
  })

  it.each([
    ['en', [
      'link selected chapter text to a Story deck entry, Inku saves the original quote separately in Cloudflare D1',
      'even if you edit or remove the text from the manuscript, until you unlink it or delete the entry or story',
      'Stored passage links and quotes aren’t sent to AI either. Text still in a chapter may be included in a manuscript excerpt.',
      'The TXT, EPUB, and DOCX exports also exclude stored passage links and quotes from the Story deck',
    ]],
    ['id', [
      'menautkan teks pilihan dari bab ke entri Katalog cerita, Inku menyimpan kutipan aslinya secara terpisah di Cloudflare D1',
      'meski teksnya kamu ubah atau hapus dari naskah, sampai kamu melepas tautannya atau menghapus entri atau ceritanya',
      'Tautan ke teks bab dan kutipan yang disimpan di Katalog cerita juga tidak dikirim ke AI. Teks yang masih ada di bab bisa ikut terkirim sebagai bagian dari cuplikan naskah.',
      'Ekspor TXT, EPUB, dan DOCX juga tidak menyertakan tautan ke teks bab atau kutipan yang disimpan di Katalog cerita.',
    ]],
  ] as const)('discloses how linked passage snapshots are handled in %s', (language, disclosures) => {
    const page = renderRoute('/privacy', language)

    for (const disclosure of disclosures) expect(page).toContain(disclosure)
  })
})

describe('landing privacy and editor preview', () => {
  it.each([
    ['id', 'Privasi', 'Draf pribadimu disimpan di cloud.', '/landing-preview.webp',
      'Editor Inku dalam bahasa Indonesia', 'Jika bantuan AI diaktifkan'],
    ['en', 'Privacy', 'Your private drafts are saved to the cloud.', '/landing-preview-en.webp',
      'Inku’s English-language editor', 'If AI assistance is enabled'],
  ] as const)('renders disclosure links and the localized %s preview', (language, label, disclosure, asset, alt, aiCondition) => {
    useSession.mockReturnValue({ data: null, isPending: false })
    const page = renderRoute('/', language)

    expect(page.match(new RegExp(`href="/privacy"[^>]*>${label}</a>`, 'g'))).toHaveLength(2)
    expect(page).toContain(disclosure)
    expect(page).toContain(`src="${asset}" alt="${alt}`)
    expect(page).toContain('width="1600" height="1000"')
    expect(page).toContain(aiCondition)
    expect(page).not.toContain('<details>')
    expect(useSession).toHaveBeenCalledOnce()
  })
})
