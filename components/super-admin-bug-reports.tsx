'use client'

import { useRef, useState } from 'react'
import useSWR from 'swr'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'

type Report = {
  id: string
  reporter_id: string | null
  title: string
  description: string
  status: 'new' | 'resolved'
  created_at: string
  resolved_at: string | null
}

export function SuperAdminBugReports() {
  const [offset, setOffset] = useState(0)
  const [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const lock = useRef(false)
  const { data, error, isLoading, mutate } = useSWR(['admin-bug-reports', filter, offset], async () => {
    let query = createClient().from('app_bug_reports')
      .select('id,reporter_id,title,description,status,created_at,resolved_at', { count: 'exact' })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data, error, count } = await query.order('created_at', { ascending: false })
      .order('id', { ascending: false }).range(offset, offset + 49)
    if (error) {
      console.error('Bug reports load failed:', error)
      throw new Error('Hlásenia sa nepodarilo načítať. Over, či bola spustená migrácia 093.')
    }
    return { reports: (data ?? []) as Report[], count: count ?? 0 }
  }, { refreshInterval: 30000 })

  async function changeStatus(report: Report) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setActionError('')
    try {
      const { error } = await createClient().rpc('super_admin_set_bug_report_status', {
        p_id: report.id, p_status: report.status === 'new' ? 'resolved' : 'new',
      })
      if (error) throw error
      await mutate()
    } catch (error) {
      console.error('Bug report status update failed:', error)
      setActionError(getErrorMessage(error, 'Stav hlásenia sa nepodarilo zmeniť.'))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <section className="mt-7 space-y-4 rounded-2xl border border-app-line/10 bg-app-panel p-5">
    <h2 className="text-xl font-black">Nahlásené chyby</h2>
    <p className="text-sm text-app-fg/60">Hlásenia od hráčov. Zoznam sa obnovuje každých 30 sekúnd. Údaje sú dostupné iba Super Adminovi.</p>
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-sm">Stav
        <select value={filter} onChange={event => { setFilter(event.target.value); setOffset(0) }} className="ml-2 rounded-lg border border-app-line/15 bg-app-ink p-2">
          <option value="all">Všetky</option><option value="new">Nové</option><option value="resolved">Vyriešené</option>
        </select>
      </label>
      <button type="button" onClick={() => void mutate()} className="text-sm font-bold text-app-league">Obnoviť</button>
      {data && !error ? <p className="text-sm text-app-fg/60">Počet hlásení: {data.count}</p> : null}
    </div>
    {error || actionError ? <p role="alert" className="text-sm text-red-300">{actionError || getErrorMessage(error, 'Načítanie zlyhalo.')}</p> : null}
    {isLoading ? <p role="status">Načítavam hlásenia…</p> : null}
    {!error && data ? <>
      {data.reports.length === 0 ? <p className="text-sm text-app-fg/60">Žiadne hlásenia v tomto výbere.</p> : null}
      <ul className="space-y-4">{data.reports.map(report => <li key={report.id} className="min-w-0 rounded-xl border border-app-line/15 p-4">
        <div className="flex flex-wrap justify-between gap-2"><h3 className="break-words font-bold">{report.title}</h3><span className={report.status === 'new' ? 'text-app-league' : 'text-emerald-300'}>{report.status === 'new' ? 'Nové' : 'Vyriešené'}</span></div>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm">{report.description}</p>
        <p className="mt-3 break-all text-xs text-app-fg/50">{new Date(report.created_at).toLocaleString('sk-SK')} · Účet: {report.reporter_id ?? 'Vymazaný účet'} · Hlásenie: {report.id}</p>
        {report.resolved_at ? <p className="mt-1 text-xs text-app-fg/50">Vyriešené: {new Date(report.resolved_at).toLocaleString('sk-SK')}</p> : null}
        <button type="button" disabled={busy} onClick={() => void changeStatus(report)} className="mt-3 rounded-lg border border-app-line/20 px-3 py-2 text-sm font-bold disabled:opacity-50">{report.status === 'new' ? 'Označiť ako vyriešené' : 'Znovu otvoriť'}</button>
      </li>)}</ul>
      <div className="flex items-center gap-3">
        <button type="button" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - 50))} className="rounded border border-app-line/15 px-3 py-2 disabled:opacity-40">Predchádzajúce</button>
        <span className="text-sm">Strana {offset / 50 + 1}</span>
        <button type="button" disabled={offset + 50 >= data.count} onClick={() => setOffset(value => value + 50)} className="rounded border border-app-line/15 px-3 py-2 disabled:opacity-40">Ďalšie</button>
      </div>
    </> : null}
  </section>
}
