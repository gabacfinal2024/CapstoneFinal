import { supabase } from '../lib/supabase'
import { deviceApi } from '../api/deviceApi'

export const BANTAY_PRESYO_URL = 'https://cagayandeoro.da.gov.ph/index.php/price-monitoring/'

export async function latestOperatorRequest() {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sign in to view your application.')
  const { data, error } = await supabase.from('role_requests')
    .select('id, requested_stall_number, status, documents_submitted, applicant:profiles!user_id(role, is_verified)')
    .eq('user_id', session.user.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

function encodeDocument(file) {
  if (!file || !file.size || file.size > 3 * 1024 * 1024) {
    throw new Error('Attach both documents, each no larger than 3 MB.')
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('Could not read the selected document.'))
    reader.readAsDataURL(file)
  })
}

export async function submitOperatorRequest(form) {
  const [government_id, stall_document] = await Promise.all([
    encodeDocument(form.get('government_id')),
    encodeDocument(form.get('stall_document')),
  ])
  const stall = form.get('stall').trim()
  const { data, error } = await supabase.rpc('request_operator_role', {
    stall, note: form.get('note').trim(), government_id, stall_document,
  })
  if (error) throw new Error(error.message)
  return { id: data, requested_stall_number: stall, status: 'PENDING', documents_submitted: true }
}

export async function activeBenchmark(crop) {
  const { data, error } = await supabase.rpc('active_price_benchmark', { p_crop: crop }).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export async function saveListing(productId, currentPrice, discountEnabled, listedPrice) {
  await deviceApi.verifyListingScan(productId)
  const { data, error } = await supabase.rpc('save_operator_listing', {
    p_product: productId,
    p_current_price: currentPrice,
    p_discount_enabled: discountEnabled,
    p_listed_price: discountEnabled ? listedPrice : null,
  }).single()
  if (error) throw new Error(error.message)
  return data
}

export const pesoPrice = (value) => new Intl.NumberFormat('en-PH', {
  style: 'currency', currency: 'PHP', minimumFractionDigits: 2,
}).format(value)
