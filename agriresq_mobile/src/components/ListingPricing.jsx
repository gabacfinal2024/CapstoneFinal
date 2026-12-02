import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { activeBenchmark, BANTAY_PRESYO_URL, DA_NATIONAL_PRICE_URL, pesoPrice, saveListing } from '../api/panelWorkflows'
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

const discountOptions = [10, 20, 30]

export function RescueDiscountFields({ atRisk, currentPrice, daysToSpoil, enabled, setEnabled, price, setPrice,
  inactiveHint = 'Available when the batch is marked At-Risk.',
}) {
  const regular = Number(currentPrice)
  const rescue = Number(price)
  const cents = Math.round(regular * 100)
  const canDiscount = atRisk && cents > 0
  const valid = price !== '' && rescue >= 0 && rescue < regular
  const days = daysToSpoil == null ? Infinity : Number(daysToSpoil)
  const suggested = days <= 1 ? 30 : days <= 2 ? 20 : 10
  const priceFor = (percent) => (Math.min(cents - 1, Math.round(cents * (100 - percent) / 100)) / 100).toFixed(2)

  function toggle(event) {
    const checked = event.target.checked
    setEnabled(checked)
    if (checked && price === '' && cents >= 10) setPrice(priceFor(suggested))
  }

  return (
    <div className="panel-fields panel-rescue-discount">
      <label className="panel-checkbox">
        <input type="checkbox" checked={canDiscount && enabled} disabled={!canDiscount} onChange={toggle} />
        Apply rescue discount
      </label>
      {!canDiscount && <small>{atRisk ? 'Enter a regular price above zero to set a discount.' : inactiveHint}</small>}
      {canDiscount && enabled && (
        <>
          <small>Regular batch price {pesoPrice(regular)}</small>
          {cents >= 10 && (
            <div className="panel-discount-options" role="group" aria-label="Quick discounts">
              {discountOptions.map((percent) => (
                <button type="button" key={percent} aria-pressed={valid && rescue === Number(priceFor(percent))}
                  onClick={() => setPrice(priceFor(percent))}>
                  {percent}% off{percent === suggested && <small>Suggested</small>}
                </button>
              ))}
            </div>
          )}
          <label>Discounted price for this batch (₱)
            <input type="number" step="0.01" min="0" max={(cents - 1) / 100}
              value={price} onChange={(event) => setPrice(event.target.value)} required />
          </label>
          <small aria-live="polite">
            {valid ? `${(100 * (regular - rescue) / regular).toFixed(2)}% off · Save ${pesoPrice(regular - rescue)}`
              : 'Enter a price below the regular batch price.'}
          </small>
        </>
      )}
    </div>
  )
}

export default function ListingPricing({ batch, listing, onSaved }) {
  const [currentPrice, setCurrentPrice] = useState(() => listing?.current_price
    ?? (Number(batch.base_price_per_kg) * Number(batch.quantity_kg)).toFixed(2))
  const [enabled, setEnabled] = useState(Boolean(listing?.discount_enabled))
  const [price, setPrice] = useState(listing?.discount_enabled ? listing.listed_price : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const atRisk = batch.freshness_status === 'AMBER'
  const active = listing?.listing_status === 'ACTIVE' && Date.parse(listing.expires_at) > Date.now()

  async function submit(event) {
    event.preventDefault()
    setError('')
    setMessage('')
    setBusy(true)
    try {
      const saved = await saveListing(batch.id, currentPrice, atRisk && Number(currentPrice) > 0 && enabled, price)
      onSaved(saved)
      setMessage(active ? 'Listing price updated.' : 'Listing published.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel-workflow">
      <h2>{active ? 'Listing pricing' : 'Publish to marketplace'}</h2>
      <form className="panel-fields" onSubmit={submit}>
        <label>Regular price for {batch.quantity_kg} kg (₱)
          <input type="number" step="0.01" min="0" value={currentPrice}
            onChange={(event) => setCurrentPrice(event.target.value)} required />
        </label>
        <BenchmarkReference crop={batch.crop_type} />
        <RescueDiscountFields atRisk={atRisk} currentPrice={currentPrice} daysToSpoil={batch.predicted_shelf_life} enabled={enabled}
          setEnabled={setEnabled} price={price} setPrice={setPrice} />
        {error && <p className="panel-error" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <button type="submit" className="panel-action" disabled={busy}>
          {busy ? 'Saving…' : active ? 'Save listing price' : 'Publish listing'}
        </button>
      </form>
    </section>
  )
}
