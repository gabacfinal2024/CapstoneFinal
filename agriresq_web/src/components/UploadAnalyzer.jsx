import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Upload } from 'lucide-react'
import { deviceApi } from '../api/deviceApi'
import ScanResultCard from './ScanResultCard'

export default function UploadAnalyzer({ saveScan = false }) {
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const url = file ? URL.createObjectURL(file) : null
    setPreview(url)
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [file])

  function pick(event) {
    const photo = event.target.files?.[0]
    if (!photo) return
    setFile(photo)
    setResult(null)
    setError('')
  }

  async function analyze(event) {
    event.preventDefault()
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      setResult(await deviceApi.analyzeUpload(file, saveScan))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const canCreate = saveScan && result?.detected && result.detected_crop
    && !result.crop_mismatch && !result.low_confidence && Date.parse(result.listing_deadline) > Date.now()

  return (
    <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4" aria-label="Automatic photo scan">
      <h2 className="flex items-center gap-2 font-bold text-slate-800"><Upload size={18} aria-hidden="true" /> Scan a photo</h2>
      <p className="text-sm text-slate-600">Upload a clear photo of one eggplant, cucumber, or carrot. AgriResQ identifies the crop automatically.</p>
      <form className="flex flex-wrap gap-3 items-center" onSubmit={analyze}>
        <input type="file" accept="image/*" onChange={pick} disabled={busy} aria-label="Photo to scan" className="max-w-full text-sm" />
        <button type="submit" disabled={!file || busy}
                className="px-4 py-2 rounded-xl font-bold text-white bg-[#2A6B48] hover:bg-[#1f5035] disabled:opacity-50 flex items-center gap-2 text-sm">
          {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
          {busy ? 'Scanning…' : 'Scan photo'}
        </button>
      </form>
      {preview && !result && <img src={preview} alt="Selected produce" className="max-h-48 rounded-xl border border-slate-100" />}
      {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
      {result && <ScanResultCard scan={result} title="Uploaded photo" />}
      {canCreate && <Link to="/batches/new" state={{ scan: result }} className="inline-block font-semibold text-emerald-800 underline">
        Create batch from scan
      </Link>}
    </section>
  )
}
