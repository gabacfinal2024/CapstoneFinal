import { useEffect, useState } from 'react'
import PageTitle from '../components/PageTitle'
import { supabase } from '../lib/supabase'
import { BANTAY_PRESYO_URL, pesoPrice } from '../api/panelWorkflows'
import '../components/PanelWorkflows.css'

const crops = { EGGPLANT: 'Eggplant', CUCUMBER: 'Cucumber', CARROT: 'Carrot' }

export default function Benchmarks() {
  const [reports, setReports] = useState([])
  const [frequency, setFrequency] = useState('DAILY')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function load() {
    const { data, error } = await supabase.from('price_benchmarks').select('*')
      .order('period_start', { ascending: false }).limit(60)
    if (error) throw new Error(error.message)
    setReports(data)
  }

  useEffect(() => { load().catch((err) => setError(err.message)) }, [])

  async function save(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sign in again.')
      const { error } = await supabase.from('price_benchmarks').upsert({
        crop_type: form.get('crop'), market: form.get('market').trim(), frequency,
        period_start: form.get('start'), period_end: form.get('end') || form.get('start'),
        low_price_per_kg: form.get('low'), high_price_per_kg: form.get('high') || form.get('low'),
        source_url: form.get('source').trim(), updated_by: session.user.id,
      }, { onConflict: 'crop_type,market,frequency,period_start' })
      if (error) throw new Error(error.message)
      await load()
      setMessage('Benchmark saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageTitle>Bantay Presyo benchmarks</PageTitle>
      <p className="mt-2 text-sm text-slate-600">Record published DA-RFO 10 retail prices for Cagayan de Oro. Use the same value for a single reported price or enter the published range.</p>
      <section className="panel-workflow">
        <h2>Record a report</h2>
        <form className="panel-fields" onSubmit={save}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Crop<select name="crop">{Object.entries(crops).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label>Market or report area<input name="market" maxLength={100} placeholder="Market named in the report" required /></label>
            <label>Frequency<select value={frequency} onChange={(event) => setFrequency(event.target.value)}>
              <option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option>
            </select></label>
            <label>{frequency === 'DAILY' ? 'Report date' : 'Start date'}<input type="date" name="start" required /></label>
            {frequency === 'WEEKLY' && <label>End date<input type="date" name="end" required /></label>}
            <label>Price or low end (₱/kg)<input type="number" inputMode="decimal" name="low" min="0.01" step="0.01" required /></label>
            <label>High end (₱/kg, optional)<input type="number" inputMode="decimal" name="high" min="0.01" step="0.01" /></label>
          </div>
          <label>DA-RFO 10 publication page URL<input type="url" name="source" required /></label>
          <a href={BANTAY_PRESYO_URL} target="_blank" rel="noreferrer" className="text-emerald-800 underline">Open DA-RFO 10 price monitoring</a>
          {error && <p role="alert" className="panel-error">{error}</p>}
          {message && <p role="status">{message}</p>}
          <button type="submit" className="panel-action" disabled={busy}>{busy ? 'Saving…' : 'Save benchmark'}</button>
        </form>
      </section>
      <section className="panel-workflow">
        <h2>Recent reports</h2>
        {reports.length === 0 ? <p>No DA-RFO 10 reports recorded yet.</p> : (
          <ul className="divide-y divide-slate-100">
            {reports.map((report) => (
              <li key={report.id} className="flex flex-wrap justify-between gap-2 py-3">
                <div><strong>{crops[report.crop_type]} · {report.market}</strong>
                  <p>{report.period_start}{report.frequency === 'WEEKLY' && ' to ' + report.period_end}</p></div>
                <a href={report.source_url} target="_blank" rel="noreferrer" className="text-emerald-800 underline">
                  {pesoPrice(report.low_price_per_kg)}{report.low_price_per_kg !== report.high_price_per_kg
                    && '–' + pesoPrice(report.high_price_per_kg)}/kg
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
