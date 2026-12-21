import type { ContinueIssue } from './continuation'
import type { Language } from '../i18n'

const issues = {
  en: {
    caret: 'Place the cursor where you want to continue. Do not select text.',
    offline: 'Reconnect to get a suggestion. You can keep writing.',
    sync: 'This chapter could not be synced. Save it to your account, then try again.',
    stale: 'The draft or its source has changed. Regenerate from the current draft.',
    session: 'Your session has ended. Sign in again to get a suggestion.',
    size: 'This chapter is too large to save. Shorten it or continue in a new chapter.',
    burst: 'Too many requests in a short time. Wait a minute, then try again.',
    personal: 'You’ve reached your daily suggestion limit. It resets at midnight UTC.',
    global: 'Inku has reached its shared daily suggestion limit. It resets at midnight UTC.',
    provider: 'Cloudflare AI has reached its usage limit. Try again later.',
    unavailable: 'Suggestions are currently unavailable. You can still write, save, and export.',
    failed: 'Couldn’t complete the suggestion. Try again; your draft hasn’t changed.',
  },
  id: {
    caret: 'Letakkan kursor di tempat kamu ingin melanjutkan. Jangan pilih teks.',
    offline: 'Sambungkan kembali untuk mendapat saran. Kamu tetap bisa menulis.',
    sync: 'Bab ini belum bisa disinkronkan. Simpan ke akun, lalu coba lagi.',
    stale: 'Draf atau kutipan sumbernya sudah berubah. Buat ulang saran dari draf saat ini.',
    session: 'Sesimu berakhir. Masuk lagi untuk mendapat saran.',
    size: 'Bab ini terlalu besar untuk disimpan. Persingkat atau lanjutkan di bab baru.',
    burst: 'Terlalu banyak permintaan dalam waktu singkat. Tunggu satu menit, lalu coba lagi.',
    personal: 'Batas saran harianmu tercapai. Batas diatur ulang pada tengah malam UTC.',
    global: 'Batas saran harian bersama Inku tercapai. Batas diatur ulang pada tengah malam UTC.',
    provider: 'Batas penggunaan Cloudflare AI tercapai. Coba lagi nanti.',
    unavailable: 'Saran sedang tidak tersedia. Kamu tetap bisa menulis, menyimpan, dan mengekspor.',
    failed: 'Saran tidak berhasil diproses. Coba lagi; drafmu tidak berubah.',
  },
} satisfies Record<Language, Record<ContinueIssue, string>>

export const continuationCopy = {
  en: {
    help: 'Help me continue',
    disclosure: 'Selected passages from your saved story are sent to Cloudflare AI to make a suggestion.',
    send: 'Get suggestion', close: 'Close', working: 'Syncing your draft and looking for a continuation…',
    title: 'Suggested continuation', partial: 'Only part of your story was considered.',
    noMatch: 'No earlier passage was matched to this suggestion.',
    noContext: 'There’s no saved text to draw on before this point. Write a little more, then try again.',
    view: 'View passage', hide: 'Hide passage', loading: 'Checking the saved passage…',
    edit: 'Edit suggestion', preview: 'Preview suggestion', prose: 'Proposed prose',
    accept: 'Accept', checking: 'Checking the saved draft…', reject: 'Reject', regenerate: 'Regenerate', retry: 'Try again',
    empty: 'Enter some prose before accepting.', tooLarge: 'This suggestion would put the chapter over its size limit. Edit it to make it shorter.',
    invalid: 'This text can’t be inserted as prose. Edit the suggestion and try again.',
    issues: issues.en,
  },
  id: {
    help: 'Bantu lanjutkan',
    disclosure: 'Kutipan terpilih dari cerita yang sudah tersimpan dikirim ke Cloudflare AI untuk membuat saran.',
    send: 'Minta saran', close: 'Tutup', working: 'Menyinkronkan draf dan mencari kelanjutan…',
    title: 'Saran kelanjutan', partial: 'Hanya sebagian ceritamu yang dipertimbangkan.',
    noMatch: 'Tidak ada kutipan sebelumnya yang cocok dengan saran ini.',
    noContext: 'Belum ada teks tersimpan yang bisa dijadikan konteks sebelum titik ini. Tulis sedikit lagi, lalu coba lagi.',
    view: 'Lihat kutipan', hide: 'Sembunyikan kutipan', loading: 'Memeriksa kutipan tersimpan…',
    edit: 'Sunting saran', preview: 'Pratinjau saran', prose: 'Usulan teks',
    accept: 'Terima', checking: 'Memeriksa draf tersimpan…', reject: 'Tolak', regenerate: 'Buat ulang', retry: 'Coba lagi',
    empty: 'Isi usulan teks sebelum menerimanya.', tooLarge: 'Saran ini melebihi batas ukuran bab. Persingkat usulan teks.',
    invalid: 'Teks ini tidak bisa disisipkan. Sunting saran, lalu coba lagi.',
    issues: issues.id,
  },
}