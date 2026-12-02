import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bell, Star } from 'lucide-react'
import PageTitle from '../components/PageTitle'
import { supabase } from '../lib/supabase'
import { rateCompletedDeal } from '../api/panelWorkflows'
import '../components/PanelWorkflows.css'

export function OperatorDiscountAlerts({ userId }) {
  const [alerts, setAlerts] = useState([])

  useEffect(() => {
    let active = true
    const refresh = async () => {
      const { data } = await supabase.from('notifications').select('id,product_id,title,message')
        .eq('user_id', userId).eq('notification_type', 'AT_RISK_BATCH').eq('is_read', false)
        .order('created_at', { ascending: false }).limit(8)
      if (active && data) setAlerts(data)
    }
    refresh()
    const channel = supabase.channel('operator-discounts-' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + userId }, refresh)
      .subscribe()
    const refreshTimer = setInterval(refresh, 30000)
    return () => {
      active = false
      clearInterval(refreshTimer)
      supabase.removeChannel(channel)
    }
  }, [userId])

  async function open(alert) {
    const { error } = await supabase.from('notifications').update({ is_read: true })
      .eq('user_id', userId).eq('id', alert.id)
    if (!error) setAlerts((items) => items.filter((item) => item.id !== alert.id))
  }

  if (!alerts.length) return null
  return (
    <section className="panel-workflow" aria-live="polite">
      <h2 className="flex items-center gap-2"><Bell size={17} aria-hidden="true" /> Batch alerts</h2>
      <ul className="divide-y divide-slate-100">
        {alerts.map((item) => <li key={item.id} className="py-2">
          <strong>{item.title}</strong>
          <p>{item.message}</p>
          {item.product_id && <Link to={'/batches/' + item.product_id + '#rescue-discount'}
            onClick={() => open(item)} className="font-semibold text-emerald-800 underline">Review batch #{item.product_id}</Link>}
        </li>)}
      </ul>
    </section>
  )
}

function RatingEditor({ deal, onSaved, close }) {
  const [stars, setStars] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (busy || !stars) return
    setBusy(true)
    setError('')
    try {
      onSaved(await rateCompletedDeal(deal.id, stars, comment))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="panel-fields mt-3">
      <fieldset>
        <legend className="font-semibold">Rating</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5].map((star) => (
            <label key={star} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 has-checked:border-emerald-700 has-checked:bg-emerald-50">
              <input name="rating" className="sr-only" type="radio" aria-label={star + (star === 1 ? ' star' : ' stars')}
                checked={stars === star} onChange={() => setStars(star)} />
              <span className="flex items-center gap-1" aria-hidden="true"><Star size={15} />{star}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label>Comment (optional)<textarea rows={2} maxLength={300} value={comment} onChange={(event) => setComment(event.target.value)} /></label>
      {error && <p className="panel-error" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="panel-action" disabled={busy || !stars}>{busy ? 'Submitting…' : 'Submit rating'}</button>
        <button type="button" onClick={close} disabled={busy} className="font-semibold text-slate-700">Cancel</button>
      </div>
    </form>
  )
}

export default function CompletedTransactions({ userId }) {
  const [deals, setDeals] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    supabase.from('chat_threads').select('id,updated_at,operator:operator_id(full_name,stall_number),ratings(stars)')
      .eq('buyer_id', userId).eq('transaction_completed', true).order('updated_at', { ascending: false })
      .then(({ data, error }) => {
        if (!active) return
        if (error) setError(error.message)
        else setDeals(data)
      })
    return () => { active = false }
  }, [userId])

  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle>Completed transactions</PageTitle>
      {error ? <p className="panel-error" role="alert">{error}</p> : deals === null ? (
        <p role="status" className="mt-3 text-sm text-slate-600">Loading transactions…</p>
      ) : !deals.length ? <p className="panel-workflow">No completed transactions yet.</p> : (
        <ul>
          {deals.map((deal) => {
            const rating = deal.ratings?.stars ?? deal.ratings?.[0]?.stars
            return (
              <li className="panel-workflow" key={deal.id}>
                <h2>{deal.operator?.full_name || 'Stall operator'}{deal.operator?.stall_number && ' · Stall ' + deal.operator.stall_number}</h2>
                <p>Transaction #{deal.id} · {new Date(deal.updated_at).toLocaleDateString('en-PH')}</p>
                {rating ? <p role="status"><strong>Rated {rating}/5</strong></p> : openId === deal.id ? (
                  <RatingEditor key={deal.id} deal={deal} close={() => setOpenId(null)} onSaved={(stars) => {
                    setDeals((items) => items.map((item) => item.id === deal.id ? { ...item, ratings: { stars } } : item))
                    setOpenId(null)
                  }} />
                ) : <button type="button" className="panel-action mt-2" onClick={() => setOpenId(deal.id)}>Rate stall operator</button>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
