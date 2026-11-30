import { useCallback, useEffect, useState } from 'react'
import PageTitle from '../components/PageTitle'
import { supabase } from '../lib/supabase'
import { pesoPrice } from '../api/panelWorkflows'
import '../components/PanelWorkflows.css'

export default function BuyerMarketplace({ userId }) {
  const [listings, setListings] = useState(null)
  const [saved, setSaved] = useState(new Set())
  const [notifications, setNotifications] = useState([])
  const [savedOnly, setSavedOnly] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(null)

  const load = useCallback(async () => {
    const [market, bookmarks, inbox] = await Promise.all([
      supabase.from('marketplace_listings')
        .select('id, listed_price, discount_percentage, products!inner(crop_type, quantity_kg, pickup_location, freshness_status)')
        .eq('listing_status', 'ACTIVE').gt('expires_at', new Date().toISOString())
        .neq('products.freshness_status', 'RED').gt('products.quantity_kg', 0)
        .order('created_at', { ascending: false }),
      supabase.from('saved_listings').select('listing_id').eq('user_id', userId),
      supabase.from('notifications').select('id, title, message, created_at, is_read')
        .eq('user_id', userId).in('notification_type', ['PRICE_DROP', 'ORDER_UPDATE'])
        .order('created_at', { ascending: false }).limit(20),
    ])
    const failure = market.error || bookmarks.error || inbox.error
    if (failure) throw new Error(failure.message)
    setListings(market.data)
    setSaved(new Set(bookmarks.data.map((row) => row.listing_id)))
    setNotifications(inbox.data)
  }, [userId])

  useEffect(() => {
    const refresh = () => load().catch((err) => setError(err.message))
    refresh()
    const subscription = supabase.channel('web-marketplace-' + userId)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + userId }, refresh)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'marketplace_listings' }, refresh)
      .subscribe()
    return () => { supabase.removeChannel(subscription) }
  }, [load, userId])

  async function toggle(id) {
    setBusy(id)
    setError('')
    try {
      const exists = saved.has(id)
      const { error } = exists
        ? await supabase.from('saved_listings').delete().eq('listing_id', id).eq('user_id', userId)
        : await supabase.from('saved_listings').upsert({ listing_id: id, user_id: userId })
      if (error) throw new Error(error.message)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(null)
    }
  }

  const visible = listings?.filter((listing) => !savedOnly || saved.has(listing.id))
  return (
    <div className="mx-auto max-w-5xl">
      <PageTitle>Rescue Marketplace</PageTitle>
      {error && <p className="panel-error mt-3" role="alert">{error}</p>}
      <section className="panel-workflow">
        <h2>Notifications</h2>
        {notifications.length === 0 ? <p>Save a listing to receive updates when its price drops.</p> : (
          <ul className="max-h-72 divide-y divide-slate-100 overflow-auto" aria-live="polite">
            {notifications.map((item) => <li key={item.id} className="py-3"><strong>{item.title}</strong><p>{item.message}</p>
              <time className="text-xs text-slate-500" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('en-PH')}</time></li>)}
          </ul>
        )}
      </section>
      <label className="inline-flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={savedOnly} onChange={(event) => setSavedOnly(event.target.checked)} /> Saved listings only
      </label>
      {!visible ? <p className="mt-3 text-sm">Loading listings…</p> : visible.length === 0 ? <p className="mt-3 text-sm">No listings to show.</p> : (
        <ul className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((listing) => (
            <li className="panel-workflow" key={listing.id}>
              <h2 className="capitalize">{listing.products.crop_type.toLowerCase()}</h2>
              <p>{listing.products.quantity_kg} kg · {listing.products.pickup_location}</p>
              <p><strong>{pesoPrice(listing.listed_price)}</strong> for this batch
                {Number(listing.discount_percentage) > 0 && ' · ' + listing.discount_percentage + '% off'}</p>
              <button type="button" className="panel-action mt-2" aria-pressed={saved.has(listing.id)}
                disabled={busy !== null} onClick={() => toggle(listing.id)}>{saved.has(listing.id) ? 'Remove from saved' : 'Save listing'}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
