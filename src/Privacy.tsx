import type { ReactNode } from 'react'
import { privacyTitles, type Language } from './i18n'
import { Wordmark } from './Landing'

const copy = {
  id: {
    home: 'Inku, beranda',
    introduction: 'Kamu bisa membaca halaman ini tanpa masuk. Berikut cara Inku menangani akun dan naskahmu.',
    sections: [
      {
        heading: 'Akun dan sesi masuk',
        paragraphs: [
          'Kamu masuk lewat Google. Inku tidak menerima kata sandi Google-mu. Untuk mengenali akunmu, Inku menyimpan ID akun Google, nama, alamat email, dan foto profil jika tersedia. Emailmu ditampilkan di perpustakaan.',
          'Inku memakai Better Auth untuk mengelola proses masuk dan sesi. Kuki membantu menyelesaikan proses masuk dan menjaga sesi tetap aktif. Catatan sesi dapat memuat alamat IP dan informasi browser. Jika dasbor Better Auth diaktifkan, Better Auth juga dapat menerima informasi akun, sesi, dan aktivitas masuk untuk pengelolaan akun dan keamanan.',
        ],
      },
      {
        heading: 'Naskah di cloud',
        paragraphs: [
          'Inku menyimpan cerita pribadi, volume, judul dan isi bab terakhir yang tersinkron, hingga 50 versi tersimpan sebelumnya dari setiap bab, nomor versi bab, serta penghitung penggunaan bantuan AI di Cloudflare D1. Versi sebelumnya disimpan saat bab diganti, dan versi yang lebih lama dihapus otomatis setelah melewati batas tersebut. Akunmu diperlukan untuk membuka naskah. Naskah tidak dienkripsi secara end-to-end: server Inku dapat membacanya untuk menyediakan layanan.',
          'Inku juga menyimpan catatan tokoh, benda, dan lokasi yang kamu buat, beserta hubungan yang kamu tambahkan antarcatatan, di Cloudflare D1.',
          'Saat kamu menautkan teks pilihan dari bab ke entri Katalog cerita, Inku menyimpan kutipan aslinya secara terpisah di Cloudflare D1. Kutipan itu tetap tersimpan meski teksnya kamu ubah atau hapus dari naskah, sampai kamu melepas tautannya atau menghapus entri atau ceritanya.',
        ],
      },
      {
        heading: 'Data di browser ini',
        paragraphs: [
          'Browser menyimpan pilihan bahasa dan dapat menyimpan salinan pemulihan draf untuk akunmu, misalnya saat perubahan belum tersinkron. Keluar dari akun tidak selalu menghapus salinan ini. Di perangkat bersama, periksa draf yang belum tersinkron sebelum keluar. Kamu bisa menghapus data situs di browser setelah menyimpan atau mengekspor draf yang ingin kamu simpan.',
        ],
      },
      {
        heading: 'Bantuan menulis dengan AI',
        paragraphs: [
          'Bantuan AI bersifat opsional. Jika fitur ini diaktifkan, Inku hanya mengirim cuplikan terbatas dari naskah yang sudah tersimpan di cloud ke Cloudflare Workers AI saat kamu meminta saran. Cuplikan ini mungkin tidak memuat detail dari bagian sebelumnya.',
          'Inku tidak mengirim catatan cerita atau hubungan antarcatatan sebagai masukan AI. Jika kamu memasukkan isinya ke naskah, isi tersebut bisa ikut terkirim sebagai bagian dari cuplikan.',
          'Tautan ke teks bab dan kutipan yang disimpan di Katalog cerita juga tidak dikirim ke AI. Teks yang masih ada di bab bisa ikut terkirim sebagai bagian dari cuplikan naskah.',
          'Inku tidak menyimpan riwayat permintaan AI atau saran yang kamu tolak. Saran yang kamu terima menjadi bagian dari naskah dan tersimpan seperti tulisan lain.',
        ],
      },
      {
        heading: 'Ekspor dan hapus cerita',
        paragraphs: [
          'Kamu bisa mengekspor naskah sebagai teks (.txt), EPUB (.epub), atau Word (.docx). Ekspor naskah tidak menyertakan catatan cerita atau hubungan antarcatatan secara terpisah.',
          'Ekspor TXT, EPUB, dan DOCX juga tidak menyertakan tautan ke teks bab atau kutipan yang disimpan di Katalog cerita.',
          'Menghapus cerita dari perpustakaan juga menghapus volume, bab, riwayat versi bab yang tersimpan, catatan cerita, hubungan antarcatatannya, tautan ke teks bab, dan kutipan tersimpan dari penyimpanan cloud aktif. Menghapus satu catatan juga menghapus hubungan dan tautan yang terhubung ke catatan itu. Pada paket D1 Free, sistem pemulihan Cloudflare masih dapat memulihkan data yang dihapus hingga tujuh hari.',
          'Inku tidak bisa menghapus salinan di perangkat yang tidak terhubung. Periksa data situs di browser pada setiap perangkat yang pernah kamu pakai. Berkas yang sudah diekspor juga perlu kamu hapus sendiri.',
        ],
      },
    ],
  },
  en: {
    home: 'Inku home',
    introduction: 'You don’t need to sign in to read this page. Here’s how Inku handles your account and manuscript.',
    sections: [
      {
        heading: 'Accounts and sign-in',
        paragraphs: [
          'You sign in through Google. Inku doesn’t receive your Google password. Inku stores your Google account ID, name, email address, and profile picture if available to identify your account. Your email is shown in your library.',
          'Inku uses Better Auth to manage sign-in and sessions. Cookies help complete sign-in and keep you signed in. Session records can include your IP address and browser information. When the Better Auth dashboard is enabled, Better Auth may also receive account, session, and sign-in activity data for account management and security.',
        ],
      },
      {
        heading: 'Manuscripts in the cloud',
        paragraphs: [
          'Inku stores your private stories, volumes, the latest synced chapter titles and text, up to 50 earlier saved versions of each chapter, chapter version numbers, and AI usage counts in Cloudflare D1. Earlier saved versions are kept when a chapter is replaced, and older ones are removed automatically once the limit is exceeded. You need your account to open your manuscript. Manuscripts aren’t end-to-end encrypted: Inku’s server can read them to provide the service.',
          'Inku also stores the character, item, and location notes you create and any relationships you add between them in Cloudflare D1.',
          'When you link selected chapter text to a Story deck entry, Inku saves the original quote separately in Cloudflare D1. The quote stays even if you edit or remove the text from the manuscript, until you unlink it or delete the entry or story.',
        ],
      },
      {
        heading: 'Data in this browser',
        paragraphs: [
          'Your browser saves your language preference and may keep draft recovery copies for your account, such as edits that haven’t synced yet. Signing out doesn’t always remove these copies. On a shared device, check for unsynced drafts before signing out. You can clear the site’s browser data after saving or exporting any drafts you want to keep.',
        ],
      },
      {
        heading: 'AI writing assistance',
        paragraphs: [
          'AI assistance is optional. When it’s enabled, Inku sends a limited set of excerpts from your cloud-saved manuscript to Cloudflare Workers AI only when you ask for a suggestion. Those excerpts may leave out earlier details.',
          'Inku doesn’t send story notes or their relationships as AI input. If you write any of that material into your manuscript, it may be included in an excerpt.',
          'Stored passage links and quotes aren’t sent to AI either. Text still in a chapter may be included in a manuscript excerpt.',
          'Inku doesn’t keep a history of AI prompts or suggestions you reject. Suggestions you accept become part of your manuscript and are saved like any other writing.',
        ],
      },
      {
        heading: 'Exporting and deleting stories',
        paragraphs: [
          'You can export your manuscript as plain text (.txt), EPUB (.epub), or Word (.docx). The manuscript export doesn’t include separate story notes or their relationships.',
          'The TXT, EPUB, and DOCX exports also exclude stored passage links and quotes from the Story deck.',
          'Deleting a story from your library also removes its volumes, chapters, saved chapter version history, story notes, their relationships, passage links, and saved quotes from active cloud storage. Deleting an individual note also removes the relationships and passage links connected to it. On the D1 Free plan, Cloudflare’s recovery system may still be able to recover deleted data for up to seven days.',
          'Inku can’t erase copies on disconnected devices. Check the site’s browser data on each device you’ve used. Any files you’ve exported also need to be deleted separately.',
        ],
      },
    ],
  },
} satisfies Record<Language, { home: string; introduction: string; sections: { heading: string; paragraphs: string[] }[] }>

export function isPrivacyPath(pathname: string) {
  return pathname === '/privacy' || pathname === '/privacy/'
}

export function Privacy({ language, languageSwitch }: { language: Language; languageSwitch: ReactNode }) {
  const text = copy[language]

  return (
    <>
      <header className="landing-shell landing-header">
        <Wordmark homeLabel={text.home} />
        {languageSwitch}
      </header>
      <main className="landing-shell privacy-main">
        <article className="privacy-article" aria-labelledby="privacy-title">
          <header className="privacy-intro">
            <h1 id="privacy-title">{privacyTitles[language]}</h1>
            <p>{text.introduction}</p>
          </header>
          {text.sections.map(({ heading, paragraphs }) => (
            <section key={heading}>
              <h2>{heading}</h2>
              {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            </section>
          ))}
        </article>
      </main>
    </>
  )
}
