'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'

type Reservation = {
  id: number
  arena_name: string
  court_name: string
  external_id: string
  starts_at: string
  ends_at: string
  status: 'confirmed' | 'cancelled'
  received_at: string
}

export function SuperAdminSmartReservations() {
  const [offset, setOffset] = useState(0)
  const { data, error, isLoading, mutate } = useSWR(['smart-reservations', offset], async () => {
    const { data, error } = await createClient().rpc('super_admin_list_smart_reservations', { p_offset: offset })
    if (error) {
      console.error('Smart court reservations load failed:', error)
      throw new Error('Rezervácie sa nepodarilo načítať. Over, či bola spustená migrácia 112.')
    }
    return (data ?? []) as Reservation[]
  }, { refreshInterval: 30000 })

  const formatDate = (value: string) => new Date(value).toLocaleString('sk-SK', { dateStyle: 'short', timeStyle: 'short' })
  return (
    <section className="mt-7 space-y-4 rounded-2xl border border-app-line/10 bg-app-panel p-5">
      <h2 className="text-xl font-black">Rezervácie smart kurtov</h2>
      <p className="text-sm text-app-fg/60">Prehľad sa obnovuje každých 30 sekúnd. Rezervácie sa zobrazia až po prepojení so systémom arény; táto obrazovka sama rezervácie neprijíma.</p>
      <button type="button" onClick={() => void mutate()} className="text-sm font-bold text-app-league">Obnoviť</button>
      {error ? <p role="alert" className="text-sm text-red-300">{getErrorMessage(error, 'Načítanie zlyhalo.')}</p> : null}
      {isLoading ? <p role="status">Načítavam rezervácie…</p> : null}
      {!error && data ? <>
        {data.length === 0 ? <p className="text-sm text-app-fg/60">Žiadne prijaté rezervácie v tomto výbere.</p> : null}
        <ul className="space-y-3">{data.slice(0, 50).map(reservation => (
          <li key={reservation.id} className="rounded-xl border border-app-line/15 p-4">
            <div className="flex flex-wrap justify-between gap-2">
              <h3 className="font-bold">{reservation.arena_name} · {reservation.court_name}</h3>
              <span className={reservation.status === 'cancelled' ? 'text-red-300' : 'text-app-league'}>{reservation.status === 'cancelled' ? 'Zrušená' : 'Potvrdená'}</span>
            </div>
            <p className="mt-2 text-sm">{formatDate(reservation.starts_at)} – {formatDate(reservation.ends_at)}</p>
            <p className="mt-2 break-all text-xs text-app-fg/50">Rezervácia: {reservation.external_id} · Prijaté / aktualizované: {formatDate(reservation.received_at)}</p>
          </li>
        ))}</ul>
        <div className="flex items-center gap-3">
          <button type="button" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - 50))} className="rounded border border-app-line/15 px-3 py-2 disabled:opacity-40">Predchádzajúce</button>
          <span className="text-sm">Strana {offset / 50 + 1}</span>
          <button type="button" disabled={data.length <= 50} onClick={() => setOffset(value => value + 50)} className="rounded border border-app-line/15 px-3 py-2 disabled:opacity-40">Ďalšie</button>
        </div>
      </> : null}
    </section>
  )
}
