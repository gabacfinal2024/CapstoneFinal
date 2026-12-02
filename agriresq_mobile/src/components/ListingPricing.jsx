import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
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

export default function ListingPricing({ batch, listing, listingError, onRetryListing, onSaved }) {
  const { hash, key } = useLocation()
  const sectionRef = useRef(null)
  const [priceDraft, setPriceDraft] = useState(null)
  const currentPrice = priceDraft ?? listing?.current_price
    ?? (Number(batch.base_price_per_kg) * Number(batch.quantity_kg)).toFixed(2)
  const [proposal, setProposal] = useState(undefined)
  const [proposalError, setProposalError] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const atRisk = batch.freshness_status === 'AMBER'
  const active = listing?.listing_status === 'ACTIVE' && Date.parse(listing.expires_at) > Date.now()
  const discounted = active && listing.discount_enabled
  const blocked = listing?.listing_status === 'SOLD' ? 'This batch has been sold.'
    : batch.freshness_status === 'RED' ? 'Rotten batches cannot be listed.'
    : !(Number(batch.quantity_kg) > 0) ? 'This batch is out of stock.' : ''
  const quoteEligible = atRisk && !discounted && !blocked

  useEffect(() => {
    if (hash === '#rescue-discount') sectionRef.current?.scrollIntoView({ block: 'start' })
  }, [hash, key])

  useEffect(() => {
    if (!quoteEligible) return
    let current = true
    rescueDiscountProposal(batch.id)
      .then((next) => {
        if (current) {
          setProposal(next)
          setProposalError('')
        }
      })
      .catch(() => { if (current) setProposalError('Could not load the discount. Try again.') })
    return () => { current = false }
  }, [quoteEligible, batch.id, batch.predicted_shelf_life, listing?.current_price, listing?.expires_at, revision])

  function retryProposal() {
    setProposal(undefined)
    setProposalError('')
    setRevision((count) => count + 1)
  }

  async function update(action) {
    setError('')
    setMessage('')
    setBusy(true)
    try {
      const saved = action === 'confirm'
        ? await confirmRescueDiscount(batch.id, proposal)
        : await saveListing(batch.id, action === 'restore' ? listing.current_price : currentPrice, false)
      setPriceDraft(null)
      onSaved(saved)
      setMessage(action === 'confirm' ? 'Rescue discount applied.' : action === 'restore'
        ? 'Regular price restored.' : active ? 'Regular price saved.' : 'Listing published.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
      retryProposal()
    }
  }

  const unavailable = Number(listing?.current_price ?? Number(batch.base_price_per_kg) * Number(batch.quantity_kg)) < 0.02
    ? 'Enter a regular batch price to get a discount.'
    : !active && !(Date.parse(batch.scan_listing_deadline) > Date.now())
      ? 'A current scan is required to publish this batch.'
      : 'No discount proposal is available yet.'

  return (
    <section className="panel-workflow panel-batch-pricing" ref={sectionRef} id="rescue-discount">
      <div className="panel-fields panel-rescue-discount">
        <h2>Rescue discount</h2>
        {blocked ? <p>{blocked}</p> : discounted ? (
          <>
            <p><strong>{pesoPrice(listing.listed_price)}</strong> · {Number(listing.discount_percentage)}% off</p>
            <button type="button" className="panel-action" disabled={busy || !!listingError} onClick={() => update('restore')}>Restore regular price</button>
          </>
        ) : !atRisk ? <p>Available when the batch becomes At-Risk.</p> : proposalError ? (
          <>
            <p className="panel-error" role="alert">{proposalError}</p>
            <button type="button" className="panel-action" onClick={retryProposal}>Retry discount</button>
          </>
        ) : proposal === undefined ? <p role="status">Loading discount…</p> : proposal ? (
          <>
            <p><s>{pesoPrice(proposal.regular_price)}</s> <strong>{pesoPrice(proposal.discounted_price)}</strong> · {Number(proposal.percentage)}% off</p>
            <button type="button" className="panel-action" disabled={busy} onClick={() => update('confirm')}>
              {proposal.active_listing ? 'Confirm rescue discount' : 'Confirm discount and publish'}
            </button>
          </>
        ) : <p>{listingError ? 'Reload listing details to check the discount.' : unavailable}</p>}
      </div>
      {listingError && <p className="panel-error" role="status">
        Could not load listing details. <button type="button" className="panel-retry" onClick={onRetryListing}>Retry listing</button>
      </p>}
      {error && <p className="panel-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!blocked && !discounted && listing !== undefined && !listingError && (
        <form className="panel-fields" onSubmit={(event) => { event.preventDefault(); update('regular') }}>
          <label>Regular price for {batch.quantity_kg} kg (₱)
            <input type="number" step="0.01" min="0" value={currentPrice}
              onChange={(event) => setPriceDraft(event.target.value)} required />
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
