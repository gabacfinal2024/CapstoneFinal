import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { activeBenchmark, BANTAY_PRESYO_URL, DA_NATIONAL_PRICE_URL, confirmRescueDiscount, pesoPrice, rescueDiscountProposal, saveListing } from '../api/panelWorkflows'
import './PanelWorkflows.css'

export function BenchmarkReference({ crop }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let alive = true
    activeBenchmark(crop).then((row) => {
      if (alive) setResult({ crop, row })
    }).catch(() => { if (alive) setResult({ crop, failed: true }) })
    return () => { alive = false }
  }, [crop])

  const sameCrop = result?.crop === crop
  const row = sameCrop && result.row
  const linkTarget = Capacitor.isNativePlatform() ? undefined : '_blank'
  return (
    <aside className="panel-benchmark" aria-label="Reference price">
      <strong>DA-RFO 10 Bantay Presyo</strong>
      {!sameCrop ? <span>Loading reference price…</span> : result.failed ? (
        <span>Could not load the benchmark.</span>
      ) : row ? (
        <>
          <span>{pesoPrice(row.low_price_per_kg)}{Number(row.high_price_per_kg) !== Number(row.low_price_per_kg)
            ? '–' + pesoPrice(row.high_price_per_kg) : ''} per kg · {row.market}, Cagayan de Oro</span>
          <small>{row.frequency === 'DAILY' ? row.period_start : row.period_start + ' to ' + row.period_end} · Advisory reference</small>
        </>
      ) : <span>No active Cagayan de Oro report on file for this crop.</span>}
      <div className="panel-benchmark-links">
        {row?.source_url && row.source_url !== BANTAY_PRESYO_URL && (
          <a href={row.source_url} target={linkTarget} rel="noreferrer">View source report</a>
        )}
        <a href={BANTAY_PRESYO_URL} target={linkTarget} rel="noreferrer">DA Region 10 prices</a>
        <a href={DA_NATIONAL_PRICE_URL} target={linkTarget} rel="noreferrer">DA national prices</a>
      </div>
    </aside>
  )
}

export default function ListingPricing({ batch, listing, onSaved }) {
  const [currentPrice, setCurrentPrice] = useState(() => listing?.current_price
    ?? (Number(batch.base_price_per_kg) * Number(batch.quantity_kg)).toFixed(2))
  const [proposal, setProposal] = useState(undefined)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const atRisk = batch.freshness_status === 'AMBER'
  const active = listing?.listing_status === 'ACTIVE' && Date.parse(listing.expires_at) > Date.now()
  const discounted = active && listing.discount_enabled

  useEffect(() => {
    if (!atRisk || discounted) return
    let current = true
    rescueDiscountProposal(batch.id)
      .then((next) => { if (current) setProposal(next) })
      .catch((err) => { if (current) { setProposal(null); setError(err.message) } })
    return () => { current = false }
  }, [atRisk, discounted, batch.id, batch.predicted_shelf_life, listing?.current_price, listing?.expires_at, revision])

  async function update(action) {
    setError('')
    setMessage('')
    setBusy(true)
    try {
      const saved = action === 'confirm'
        ? await confirmRescueDiscount(batch.id, proposal)
        : await saveListing(batch.id, action === 'restore' ? listing.current_price : currentPrice, false)
      setCurrentPrice(saved.current_price)
      setProposal(undefined)
      onSaved(saved)
      setMessage(action === 'confirm' ? 'Rescue discount applied.' : action === 'restore'
        ? 'Regular price restored.' : active ? 'Regular price saved.' : 'Listing published.')
    } catch (err) {
      setError(err.message)
      setProposal(undefined)
    } finally {
      setBusy(false)
      setRevision((count) => count + 1)
    }
  }

  return (
    <section className="panel-workflow" id="rescue-discount">
      <h2>{active ? 'Listing pricing' : 'Publish to marketplace'}</h2>
      {atRisk && (discounted ? (
        <div className="panel-fields panel-rescue-discount">
          <strong>Rescue discount applied</strong>
          <span>{pesoPrice(listing.listed_price)} · {Number(listing.discount_percentage)}% off</span>
          <button type="button" className="panel-action" disabled={busy} onClick={() => update('restore')}>Restore regular price</button>
        </div>
      ) : (
        <div className="panel-fields panel-rescue-discount">
          <strong>Automatic rescue discount</strong>
          {proposal === undefined ? <small>Checking discount availability…</small> : proposal ? (
            <>
              <span>{pesoPrice(proposal.regular_price)} → <strong>{pesoPrice(proposal.discounted_price)}</strong> · {Number(proposal.percentage)}% off</span>
              <small>Based on estimated shelf life. The price changes when you confirm.</small>
              <button type="button" className="panel-action" disabled={busy} onClick={() => update('confirm')}>
                {proposal.active_listing ? 'Confirm rescue discount' : 'Confirm discount and publish'}
              </button>
            </>
          ) : <small>No discount is available for this batch.</small>}
        </div>
      ))}
      {error && <p className="panel-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!discounted && (
        <form className="panel-fields" onSubmit={(event) => { event.preventDefault(); update('regular') }}>
          <label>Regular price for {batch.quantity_kg} kg (₱)
            <input type="number" step="0.01" min="0" value={currentPrice}
              onChange={(event) => setCurrentPrice(event.target.value)} required />
          </label>
          <BenchmarkReference crop={batch.crop_type} />
          <button type="submit" className="panel-action" disabled={busy}>
            {active ? 'Save regular price' : 'Publish at regular price'}
          </button>
        </form>
      )}
    </section>
  )
}
