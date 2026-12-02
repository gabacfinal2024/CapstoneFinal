import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import PageTitle from '../components/PageTitle'
import { BenchmarkReference } from '../components/ListingPricing'
import { deviceApi, absoluteMedia } from '../api/deviceApi'
import { supabase } from '../lib/supabase'

async function storeBatchPhoto(scan) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sign in to save this scan.')
  const response = await fetch(absoluteMedia(scan.raw_image_url || scan.image_url))
  if (!response.ok) throw new Error('Could not load the scan photo. Try again or select a newer scan.')
  const photo = await response.blob()
  const path = session.user.id + '/batch-scan-' + scan.id + '.jpg'
  const bucket = supabase.storage.from('product-images')
  const { error } = await bucket.upload(path, photo, { contentType: 'image/jpeg', upsert: true })
  if (error) throw new Error('Could not store the batch photo. ' + error.message)
  return bucket.getPublicUrl(path).data.publicUrl
}

export default function WebNewBatch() {
  const scan = useLocation().state?.scan
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!scan) return <Link className="text-emerald-800 underline" to="/gallery">Choose a verified scan in the Scan Gallery</Link>

  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const imageUrl = await storeBatchPhoto(scan)
      const { data: batch } = await deviceApi.createBatchFromScan(scan.id, {
        quantity_kg: form.get('quantity'), base_price_per_kg: form.get('price'),
        freshness_status: scan.freshness_status, freshness_percent: Math.round(scan.freshness_percent),
        predicted_shelf_life: Math.max(0, Number(scan.days_to_spoil)).toFixed(2),
        image_url: imageUrl, notes: form.get('notes'),
      })
      navigate('/batches/' + batch.id + (scan.freshness_status === 'AMBER' ? '#rescue-discount' : ''), { replace: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <Link to="/gallery" className="text-sm font-semibold text-emerald-800">Back to Scan Gallery</Link>
      <PageTitle>Add batch from scan</PageTitle>
      <section className="panel-workflow">
        <h2 className="capitalize">{scan.detected_crop.toLowerCase()}</h2>
        <p>Scan #{scan.id} · {({ GREEN: 'Fresh', AMBER: 'At-Risk', RED: 'Rotten' })[scan.freshness_status]}</p>
        <form className="panel-fields mt-3" onSubmit={submit}>
          <label>Quantity (kg)<input type="number" name="quantity" min="0.01" step="0.01" required /></label>
          <label>Regular price (₱/kg)<input type="number" name="price" min="0" step="0.01" required /></label>
          <BenchmarkReference crop={scan.detected_crop} />
          <div className="panel-fields panel-rescue-discount">
            <strong>Rescue discount</strong>
            <span>{scan.freshness_status === 'AMBER' ? 'Save this batch to review its discount.'
              : scan.freshness_status === 'RED' ? 'Rotten batches cannot be discounted.'
              : 'Available when the batch becomes At-Risk.'}</span>
          </div>
          <label>Batch notes (optional)<textarea rows={2} name="notes" maxLength={5000} /></label>
          {error && <p className="panel-error" role="alert">{error}</p>}
          <button type="submit" className="panel-action" disabled={busy}>{busy ? 'Saving…' : 'Save batch'}</button>
        </form>
      </section>
    </div>
  )
}
