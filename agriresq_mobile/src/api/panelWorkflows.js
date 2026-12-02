import { supabase } from '../lib/supabase'
import { deviceApi } from '../api/deviceApi'

export const BANTAY_PRESYO_URL = 'https://cagayandeoro.da.gov.ph/index.php/price-monitoring/'
export const DA_NATIONAL_PRICE_URL = 'https://www.da.gov.ph/price-monitoring/'
export const OPERATOR_TERMS_VERSION = '2026-11-30'

export async function latestOperatorRequest() {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sign in to view your application.')
  const { data, error } = await supabase.from('role_requests')
    .select('id, requested_stall_number, status, documents_submitted, applicant:profiles!user_id(role, is_verified)')
    .eq('user_id', session.user.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export function operatorDocumentError(file) {
  if (!file || file.size < 8) return 'Choose a readable document.'
  if (file.size > 3 * 1024 * 1024) return 'This file exceeds the 3 MB limit. Choose a smaller copy.'
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type) && !/\.(pdf|jpe?g|png)$/i.test(file.name)) {
    return 'Choose a PDF, JPG, or PNG file.'
  }
  return ''
}

function encodeDocument(file) {
  const validation = operatorDocumentError(file)
  if (validation) throw new Error(validation)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('Could not read the selected document.'))
    reader.readAsDataURL(file)
  })
}

export async function submitOperatorRequest(form, acceptedTermsVersion) {
  if (acceptedTermsVersion !== OPERATOR_TERMS_VERSION) {
    throw new Error('Accept the current application terms before submitting.')
  }
  const [government_id, stall_document] = await Promise.all([
    encodeDocument(form.get('government_id')),
    encodeDocument(form.get('stall_document')),
  ])
  const stall = form.get('stall').trim()
  const { data, error } = await supabase.rpc('request_operator_role', {
    stall, note: form.get('note').trim(), government_id, stall_document,
    p_terms_version: acceptedTermsVersion,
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

async function currentOperatorProposal(productId) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sign in to review rescue discounts.')
  const { data: batch, error } = await supabase.from('products')
    .select('freshness_status,quantity_kg,base_price_per_kg,predicted_shelf_life,source_scan_id,scan_listing_deadline')
    .eq('id', productId).eq('operator_id', session.user.id).maybeSingle()
  if (error) throw new Error(error.message)
  if (batch?.freshness_status !== 'AMBER' || Number(batch.quantity_kg) <= 0) return null
  const { data: listing, error: listingError } = await supabase.from('marketplace_listings')
    .select('current_price,listing_status,discount_enabled,expires_at').eq('product_id', productId).maybeSingle()
  if (listingError) throw new Error(listingError.message)
  const active = listing?.listing_status === 'ACTIVE' && Date.parse(listing.expires_at) > Date.now()
  if (listing?.listing_status === 'SOLD' || (active && listing.discount_enabled)
    || (!active && (!batch.source_scan_id || !(Date.parse(batch.scan_listing_deadline) > Date.now())))) return null
  const cents = Math.round(100 * (listing?.current_price ?? (Number(batch.base_price_per_kg) * Number(batch.quantity_kg))))
  if (!(cents >= 2) || !Number.isSafeInteger(cents)) return null
  const days = batch.predicted_shelf_life == null ? Infinity : Number(batch.predicted_shelf_life)
  const multiplier = days <= 1 ? 70 : days <= 2 ? 80 : 90
  const discounted = Math.min(cents - 1, Math.round(cents * multiplier / 100))
  return {
    regular_price: cents / 100, discounted_price: discounted / 100,
    percentage: Number((100 * (cents - discounted) / cents).toFixed(2)), active_listing: Boolean(active),
  }
}

export async function rescueDiscountProposal(productId) {
  const { data, error } = await supabase.rpc('rescue_discount_proposal', { p_product: productId })
  if (error?.code === 'PGRST202') return currentOperatorProposal(productId)
  if (error) throw new Error(error.message)
  return data
}

export async function confirmRescueDiscount(productId, proposal) {
  await deviceApi.verifyListingScan(productId)
  const { data, error } = await supabase.rpc('confirm_rescue_discount', {
    p_product: productId, p_regular: proposal.regular_price, p_discounted: proposal.discounted_price,
    p_active_listing: proposal.active_listing,
  }).single()
  if (error?.code === 'PGRST202') {
    const latest = await currentOperatorProposal(productId)
    if (!latest || latest.regular_price !== Number(proposal.regular_price)
      || latest.discounted_price !== Number(proposal.discounted_price) || latest.active_listing !== proposal.active_listing) {
      throw new Error('This discount proposal changed. Review the latest price before confirming.')
    }
    return saveListing(productId, latest.regular_price, true, latest.discounted_price)
  }
  if (error) throw new Error(error.message)
  return data
}

export async function rateCompletedDeal(threadId, stars, comment) {
  const { data, error } = await supabase.rpc('rate_completed_deal', {
    p_thread: threadId, p_stars: stars, p_comment: comment,
  })
  if (error?.code === 'PGRST202') {
    const { data: { session } } = await supabase.auth.getSession()
    const buyerId = session?.user.id
    if (!buyerId) throw new Error('Sign in to rate this transaction.')
    const { data: thread, error: threadError } = await supabase.from('chat_threads')
      .select('operator_id').eq('id', threadId).eq('buyer_id', buyerId).eq('transaction_completed', true).maybeSingle()
    if (threadError) throw new Error(threadError.message)
    if (!thread) throw new Error('Only the buyer can rate a completed transaction.')
    const { error: ratingError } = await supabase.from('ratings').insert({
      thread_id: threadId, operator_id: thread.operator_id, buyer_id: buyerId, stars, comment: comment.trim() || null,
    })
    if (ratingError?.code === '23505') throw new Error('You already rated this transaction.')
    if (ratingError) throw new Error(ratingError.message)
    return stars
  }
  if (error) throw new Error(error.message)
  return data
}

export const pesoPrice = (value) => new Intl.NumberFormat('en-PH', {
  style: 'currency', currency: 'PHP', minimumFractionDigits: 2,
}).format(value)
