import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CircleAlert, Clock3, FileText, IdCard, LockKeyhole, ShieldCheck, Store, Upload, X } from 'lucide-react'
import { latestOperatorRequest, OPERATOR_TERMS_VERSION, operatorDocumentError, submitOperatorRequest } from '../api/panelWorkflows'
import './OperatorApplication.css'

const steps = ['Stall details', 'Documents', 'Review']
const documentFields = [
  {
    name: 'government_id',
    title: 'Government-issued ID',
    description: 'Upload a clear copy of a valid government-issued ID.',
    Icon: IdCard,
  },
  {
    name: 'stall_document',
    title: 'Proof of stall occupancy',
    description: 'For your Bulua WBIT stall, submit a stall lease, an occupancy permit, a barangay business clearance, or a market business clearance.',
    Icon: FileText,
  },
]
const terms = [
  'I confirm that the information is accurate and that I am authorized to submit the documents for this stall.',
  'I allow authorized AgriResQ administrators to use my ID and stall document to verify my identity and eligibility for stall operator access.',
  'I understand that an administrator reviews the application before granting stall operator access.',
]

function fileSize(bytes) {
  return bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

function DocumentUpload({ field, file, onChange }) {
  const input = useRef(null)
  const [error, setError] = useState('')
  const { title, description, Icon } = field
  return (
    <div className={'operator-upload' + (file ? ' is-attached' : '')}>
      <div className="operator-upload__label">
        <span className="operator-application__icon operator-application__icon--small"><Icon size={19} aria-hidden="true" /></span>
        <div>
          <strong>{title}</strong>
          <p>{description}</p>
        </div>
      </div>
      <input ref={input} type="file" name={field.name} hidden
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        onChange={(event) => {
          const selected = event.target.files?.[0]
          event.target.value = ''
          if (!selected) return
          const message = operatorDocumentError(selected)
          setError(message)
          if (!message) onChange(selected)
        }} />
      {file ? (
        <div className="operator-upload__file">
          <Check size={17} aria-hidden="true" />
          <span><strong>{file.name}</strong><small>{fileSize(file.size)}</small></span>
          <button type="button" className="operator-application__icon-button" aria-label={'Remove ' + title}
            onClick={() => { setError(''); onChange(null) }}><X size={16} aria-hidden="true" /></button>
        </div>
      ) : null}
      <button type="button" className="operator-application__button operator-application__button--secondary"
        aria-label={(file ? 'Replace ' : 'Choose ') + title}
        onClick={() => input.current?.click()}>
        <Upload size={16} aria-hidden="true" /> {file ? 'Replace file' : 'Choose file'}
      </button>
      {error && <p className="operator-application__error" role="alert">{error}</p>}
    </div>
  )
}

export default function OperatorApplication() {
  const [request, setRequest] = useState(null)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [stage, setStage] = useState(-1)
  const [stall, setStall] = useState('')
  const [note, setNote] = useState('')
  const [documents, setDocuments] = useState({})
  const [accepted, setAccepted] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const heading = useRef(null)
  const id = useId()

  useEffect(() => {
    let active = true
    latestOperatorRequest().then((row) => {
      if (!active) return
      setRequest(row)
      setStall(row?.requested_stall_number || '')
      setReady(true)
    }).catch((err) => { if (active) setError(err.message) })
    return () => { active = false }
  }, [attempt])

  useEffect(() => {
    if (stage >= 0) heading.current?.focus()
  }, [stage])

  function goTo(next) {
    setError('')
    setAccepted(false)
    setStage(next)
  }

  async function advance(event) {
    event.preventDefault()
    if (submitting.current) return
    if (stage === 0 && !stall.trim()) {
      setError('Enter the stall number shown on your document.')
      return
    }
    if (stage === 1 && documentFields.some(({ name }) => !documents[name])) {
      setError('Choose both documents to continue.')
      return
    }
    if (stage < steps.length - 1) {
      goTo(stage + 1)
      return
    }
    if (!accepted) {
      setError('Accept the application terms before submitting.')
      return
    }
    const form = new FormData()
    form.set('stall', stall)
    form.set('note', note)
    documentFields.forEach(({ name }) => form.set(name, documents[name]))
    submitting.current = true
    setError('')
    setSending(true)
    try {
      setRequest(await submitOperatorRequest(form, OPERATOR_TERMS_VERSION))
      setDocuments({})
      setNote('')
      goTo(-1)
    } catch (err) {
      setError(err.message || 'Could not submit your application. Please try again.')
    } finally {
      submitting.current = false
      setSending(false)
    }
  }

  const pending = request?.status === 'PENDING' && request.documents_submitted
  const approved = request?.status === 'APPROVED' && request.applicant?.is_verified
  const rejected = request?.status === 'REJECTED'
  const needsDocuments = request?.status === 'PENDING' && !request.documents_submitted

  return (
    <section className="operator-application" aria-labelledby={id}>
      <header className="operator-application__header">
        <span className="operator-application__icon"><Store size={24} aria-hidden="true" /></span>
        <div>
          <h2 id={id}>Become a stall operator</h2>
          <p>Get verified to manage your stall and sell produce on AgriResQ.</p>
        </div>
      </header>

      <div className="operator-application__body">
        {!ready ? (
          error ? (
            <>
              <p className="operator-application__error" role="alert">{error}</p>
              <button type="button" className="operator-application__button operator-application__button--secondary"
                onClick={() => { setError(''); setAttempt((count) => count + 1) }}>Try again</button>
            </>
          ) : <p role="status">Checking application status…</p>
        ) : pending || approved ? (
          <div className={'operator-application__status' + (approved ? ' is-approved' : '')} role="status">
            {approved ? <ShieldCheck size={22} aria-hidden="true" /> : <Clock3 size={22} aria-hidden="true" />}
            <div>
              <strong>{approved ? 'Application approved' : 'Application under review'}</strong>
              <p>{approved ? 'Sign in again to access your stall tools.' : 'Stall ' + request.requested_stall_number
                + ' · We’ll notify you when an administrator makes a decision.'}</p>
            </div>
          </div>
        ) : stage === -1 ? (
          <div className="operator-application__intro">
            {(rejected || needsDocuments || request?.status === 'APPROVED') && (
              <div className="operator-application__status">
                <CircleAlert size={20} aria-hidden="true" />
                <div>
                  <strong>{rejected ? 'Previous application declined' : needsDocuments ? 'Documents needed' : 'Reapply for stall access'}</strong>
                  <p>{rejected ? 'Check your notifications for the decision before applying again.'
                    : needsDocuments ? 'Add both required documents to complete your application.'
                      : 'Submit a new application to restore stall operator access.'}</p>
                </div>
              </div>
            )}
            <h3>Have these ready</h3>
            <ul className="operator-application__requirements">
              {documentFields.map(({ name, title, Icon }) => (
                <li key={name}><Icon size={18} aria-hidden="true" />{title}</li>
              ))}
            </ul>
            <button type="button" className="operator-application__button operator-application__button--primary" onClick={() => goTo(0)}>
              {needsDocuments ? 'Continue application' : rejected || request?.status === 'APPROVED' ? 'Apply again' : 'Start application'}
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <>
            <ol className="operator-application__steps" aria-label="Application progress">
              {steps.map((label, index) => (
                <li key={label} aria-current={index === stage ? 'step' : undefined}
                  className={index === stage ? 'is-current' : index < stage ? 'is-complete' : ''}>
                  <span aria-hidden="true">{index < stage ? <Check size={15} /> : index + 1}</span>
                  <strong>{label}</strong>
                </li>
              ))}
            </ol>
            <form className="operator-application__form" onSubmit={advance} aria-busy={sending}>
              <h3 ref={heading} tabIndex={-1}>{['Tell us about your stall', 'Attach your documents', 'Review and submit'][stage]}</h3>
              {stage === 0 && (
                <>
                  <div className="operator-application__field">
                    <label htmlFor={id + '-stall'}>Stall number</label>
                    <input id={id + '-stall'} value={stall} onChange={(event) => setStall(event.target.value)} required
                      maxLength={100} placeholder="e.g. B-12" aria-describedby={id + '-stall-hint'} />
                    <small id={id + '-stall-hint'}>Use the number shown on your lease, permit, or clearance.</small>
                  </div>
                  <div className="operator-application__field">
                    <label htmlFor={id + '-note'}>Note for the reviewer <span>Optional</span></label>
                    <textarea id={id + '-note'} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={3}
                      placeholder="Add details that may help the administrator review your application." />
                  </div>
                </>
              )}
              {stage === 1 && (
                <>
                  <p className="operator-application__hint"><LockKeyhole size={16} aria-hidden="true" />
                    PDF, JPG, or PNG. Up to 3 MB per file. Only authorized administrators can access your documents.
                  </p>
                  {documentFields.map((field) => (
                    <DocumentUpload key={field.name} field={field} file={documents[field.name]}
                      onChange={(file) => { setError(''); setDocuments((current) => ({ ...current, [field.name]: file })) }} />
                  ))}
                </>
              )}
              {stage === 2 && (
                <>
                  <div className="operator-application__review">
                    <div className="operator-application__review-heading">
                      <strong>Stall details</strong>
                      <button type="button" disabled={sending} onClick={() => goTo(0)}>Edit <span className="operator-application__sr-only">stall details</span></button>
                    </div>
                    <p>Stall {stall.trim()}</p>
                    {note.trim() && <p className="operator-application__review-note">{note.trim()}</p>}
                  </div>
                  <div className="operator-application__review">
                    <div className="operator-application__review-heading">
                      <strong>Attached documents</strong>
                      <button type="button" disabled={sending} onClick={() => goTo(1)}>Edit <span className="operator-application__sr-only">documents</span></button>
                    </div>
                    <dl>
                      {documentFields.map(({ name, title }) => (
                        <div key={name}><dt>{title}</dt><dd>{documents[name]?.name}</dd></div>
                      ))}
                    </dl>
                  </div>
                  <div className="operator-application__terms" aria-labelledby={id + '-terms'}>
                    <h4 id={id + '-terms'}>Application terms and conditions</h4>
                    <ul>{terms.map((term) => <li key={term}>{term}</li>)}</ul>
                    <label className="operator-application__agreement">
                      <input type="checkbox" checked={accepted} disabled={sending} required
                        onChange={(event) => setAccepted(event.target.checked)} />
                      <span>I have read and agree to the application terms and conditions.</span>
                    </label>
                  </div>
                </>
              )}
              {error && <p className="operator-application__error" role="alert">{error}</p>}
              <div className="operator-application__actions">
                <button type="button" className="operator-application__button operator-application__button--secondary"
                  disabled={sending} onClick={() => goTo(stage - 1)}>
                  <ArrowLeft size={17} aria-hidden="true" /> Back
                </button>
                <button type="submit" className="operator-application__button operator-application__button--primary"
                  disabled={sending || (stage === 2 && !accepted)}>
                  {sending ? 'Submitting…' : stage === 2 ? 'Submit application' : 'Continue'}
                  {!sending && <ArrowRight size={17} aria-hidden="true" />}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </section>
  )
}
