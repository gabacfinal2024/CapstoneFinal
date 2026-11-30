import { supabase } from '../lib/supabase'

// Admin marketplace operations. They rely on supabase/008 (admin read access) and
// supabase/009 (deal_history and admin_cancel_listing).

const MISSING_RPC = /could not find the function|PGRST202|42883|schema cache/i
const SQL_HINT = 'Run supabase/009_deals_avatars_admin_listings.sql in the Supabase SQL editor first.'

export function friendlyRpcError(err, what) {
  const message = err?.message || String(err || 'Unknown error')
  if (MISSING_RPC.test(`${err?.code || ''} ${message}`)) return `${what} is not available yet. ${SQL_HINT}`
  return message
}

/** Completed deals with both actors (stall operator + rescue buyer). */
export async function dealHistory() {
  const { data, error } = await supabase.rpc('deal_history')
  if (error) throw new Error(friendlyRpcError(error, 'Deal history'))
  return (data || []).map((d) => ({ ...d, quantity_kg: Number(d.quantity_kg) || 0, total: Number(d.total) || 0, price_per_kg: Number(d.price_per_kg) || 0 }))
}

export async function adminCancelListing(listingId) {
  const { error } = await supabase.rpc('admin_cancel_listing', { p_listing: listingId })
  if (error) throw new Error(friendlyRpcError(error, 'Cancelling a listing'))
}

/** Number of registered rescue buyers (null when it cannot be read). */
export async function buyerCount() {
  const { count, error } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'RESCUE_BUYER')
  return error ? null : count
}
