import { useEffect, useState } from 'react'
import { latestOperatorRequest, submitOperatorRequest } from '../api/panelWorkflows'
import './PanelWorkflows.css'

export default function OperatorApplication() {
  const [request, setRequest] = useState(null)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    latestOperatorRequest().then((row) => {
      if (alive) { setRequest(row); setReady(true) }
    }).catch((err) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [attempt])

  async function apply(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setError('')
    setSending(true)
    try {
      setRequest(await submitOperatorRequest(form))
    } catch (err) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const pending = request?.status === 'PENDING' && request.documents_submitted
  return (
    <section className="panel-workflow">
      <h2>Stall operator application</h2>
      {error && <p className="panel-error" role="alert">{error}</p>}
      {!ready ? (error
        ? <button type="button" className="panel-action" onClick={() => { setError(''); setAttempt(attempt + 1) }}>Retry</button>
        : <p role="status">Checking application status…</p>
      ) : pending ? (
        <p role="status">Your application for Stall {request.requested_stall_number} is awaiting review. Check your notifications for the decision.</p>
      ) : request?.status === 'APPROVED' && request.applicant?.is_verified ? (
        <p role="status">Your application was approved. Sign in again to access your stall tools.</p>
      ) : (
        <form onSubmit={apply} className="panel-fields">
          {request?.status === 'REJECTED' && <p>Your last application was declined. You can apply again.</p>}
          {request?.status === 'APPROVED' && <p>Submit a new application to restore stall operator access.</p>}
          {request?.status === 'PENDING' && <p>Complete your pending application by attaching both documents.</p>}
          <p>Upload a PDF, JPG, or PNG up to 3 MB per file. Only authorized administrators can retrieve your documents.</p>
          <label>Stall number<input name="stall" maxLength={100} required defaultValue={request?.requested_stall_number || ''} /></label>
          <label>Valid government ID<input name="government_id" type="file" accept=".pdf,.jpg,.jpeg,.png" required /></label>
          <label>Bulua WBIT stall lease or occupancy permit, or Barangay or Market Business Clearance
            <input name="stall_document" type="file" accept=".pdf,.jpg,.jpeg,.png" required />
          </label>
          <label>Note for the reviewer (optional)<textarea name="note" maxLength={1000} rows={2} /></label>
          <button type="submit" className="panel-action" disabled={sending}>{sending ? 'Submitting…' : 'Submit application'}</button>
        </form>
      )}
    </section>
  )
}
