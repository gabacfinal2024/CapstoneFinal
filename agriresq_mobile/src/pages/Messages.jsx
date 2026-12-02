import PageTitle from '../components/PageTitle'
import { useEffect, useState } from 'react'
import useEntryState from '../hooks/useEntryState'
import { Link } from 'react-router-dom'
import { api } from '../api/supabaseApi'
import BottomNav from '../components/BottomNav'
import StatusBadge from '../components/StatusBadge'
import { CROP_LABELS, formatDateTime } from '../utils/helpers'
import { useAuth } from '../context/AuthContext'
import './Messages.css'

export default function Messages() {
  const { user } = useAuth()
  const [tab, setTab] = useEntryState('tab', 'inbox')
  const [threads, setThreads] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    api.chatThreads(tab === 'archived')
      .then(setThreads)
      .catch(() => setThreads([]))
      .finally(() => setLoading(false))
  }, [tab])

  return (
    <div className="app-shell">
      <div className="page messages">
        <header className="page-title-header">
          <PageTitle>Messages</PageTitle>
        </header>
        <div className="msg-tabs" role="tablist" aria-label="Message folders">
          <button role="tab" aria-selected={tab === 'inbox'} className={tab === 'inbox' ? 'active' : ''} onClick={() => setTab('inbox')}>Inbox</button>
          <button role="tab" aria-selected={tab === 'archived'} className={tab === 'archived' ? 'active' : ''} onClick={() => setTab('archived')}>Archived</button>
        </div>
        {loading ? (
          <p className="muted">Loading...</p>
        ) : threads.length ? (
          threads.map((t) => {
            const product = t.marketplace_listings?.products
            const listing = t.marketplace_listings
            const other = user?.id === t.operator_id ? t.buyer : t.operator
            const quantity = Number(product?.quantity_kg) || 0
            const perKg = listing ? (quantity ? Number(listing.listed_price) / quantity : listing.listed_price) : product?.current_price_per_kg
            return (
              <Link key={t.id} to={`/chat/${t.id}`} className="thread-card card">
                <div className="thread-avatar">💬</div>
                <div className="thread-body">
                  <div className="thread-top">
                    <strong>{CROP_LABELS[product?.crop_type] || `Chat #${t.id}`}{other?.full_name ? ` · ${other.full_name}` : ''}</strong>
                    <span>{formatDateTime(t.updated_at)}</span>
                  </div>
                  {product && (
                    <p className="thread-listing-summary">
                      {quantity ? `${quantity} kg` : 'Quantity unavailable'}
                      {' · '}
                      ₱{Number(perKg || 0).toFixed(2)}/kg · ₱{Number(listing?.listed_price || 0).toFixed(2)} total
                      {product.pickup_location ? ` · ${product.pickup_location}` : ''}
                      {listing?.profiles?.stall_number ? ` · Stall ${listing.profiles.stall_number}` : ''}
                    </p>
                  )}
                  {product && (
                    <StatusBadge status={product.freshness_status} showPercent percent={product.freshness_percent} size="sm" />
                  )}
                  {t.transaction_completed && <span className="completed-tag">
                    {user?.id === t.buyer_id ? 'Completed · View or rate' : '✓ Completed'}
                  </span>}
                </div>
              </Link>
            )
          })
        ) : (
          <div className="empty-state card">
            <h2>{tab === 'inbox' ? 'No conversations yet' : 'No archived conversations'}</h2>
            {tab === 'inbox' && user?.role === 'RESCUE_BUYER' && (
              <p className="muted">Start a conversation by opening a marketplace listing and selecting “Send message”.</p>
            )}
            {tab === 'archived' && <p className="muted">Completed or archived conversations will appear here.</p>}
            <div className="messages-empty-actions">
              {user?.role === 'RESCUE_BUYER' && <Link className="btn btn-outline" to="/marketplace">Browse listings</Link>}
              <Link className="btn btn-outline" to="/profile">Open profile</Link>
            </div>
          </div>
        )}
      </div>
      <BottomNav />
    </div>
  )
}
