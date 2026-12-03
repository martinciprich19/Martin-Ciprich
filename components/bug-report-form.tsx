'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useLanguage } from '@/components/language-provider'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'

export function BugReportForm() {
  const { t } = useLanguage()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState('')
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  const request = useRef<{ key: string; id: string } | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setErrorText('')
    setNotice('')
    try {
      const key = JSON.stringify([title.trim(), description.trim()])
      if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
      const { error } = await createClient().rpc('submit_app_bug_report', {
        p_id: request.current.id, p_title: title.trim(), p_description: description.trim(),
      })
      if (error) throw error
      request.current = null
      setTitle('')
      setDescription('')
      setNotice(t('Ďakujeme! Hlásenie bolo odoslané správcovi aplikácie.', 'Thank you! Your report was sent to the app administrator.'))
    } catch (error) {
      console.error('Bug report submission failed:', error)
      setErrorText(getErrorMessage(error, t('Hlásenie sa nepodarilo odoslať. Skús to znova.', 'Could not send your report. Please try again.')))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const input = 'mt-2 block w-full rounded-lg border border-app-line/15 bg-app-canvas px-3 py-3 text-sm text-app-fg focus:border-app-league'
  return <section className="mt-8 rounded-2xl border border-app-line/10 bg-app-panel p-5 sm:p-8">
    <h2 className="text-xl font-black">{t('Nahlásiť chybu aplikácie', 'Report an app bug')}</h2>
    <p className="mt-2 text-sm text-app-fg/60">{t('Napíš, čo nefungovalo, ako chybu zopakovať a čo si očakával. Môžeš uviesť aj zariadenie a čas chyby. Neposielaj heslá ani iné citlivé údaje.', 'Describe what went wrong, how to reproduce it and what you expected. You can include your device and when it happened. Do not send passwords or other sensitive information.')}</p>
    <form onSubmit={submit} className="mt-5 space-y-4">
      <label className="block text-sm font-bold">{t('Názov chyby', 'Bug title')}
        <input required minLength={3} maxLength={150} value={title} disabled={busy} onChange={event => { setTitle(event.target.value); setNotice('') }} className={input} />
      </label>
      <label className="block text-sm font-bold">{t('Popis chyby', 'Bug description')}
        <textarea required minLength={10} maxLength={5000} rows={6} value={description} disabled={busy} onChange={event => { setDescription(event.target.value); setNotice('') }} className={input} />
      </label>
      {errorText ? <p role="alert" className="text-sm text-red-300">{errorText}</p> : null}
      {notice ? <p role="status" className="text-sm text-emerald-300">{notice}</p> : null}
      <button disabled={busy} className="rounded-lg bg-app-league px-4 py-3 text-sm font-black text-app-ink disabled:opacity-50">
        {busy ? t('Odosielam…', 'Sending…') : t('Odoslať hlásenie', 'Send report')}
      </button>
    </form>
  </section>
}
