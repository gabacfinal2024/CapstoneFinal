import { useEffect, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';

import Login from "./pages/Login";
import Sidebar from './components/Sidebar';
import Dashboard from './pages/Dashboard';
import Batches from './pages/Batches';
import Marketplace from './pages/Marketplace';
import Profile from "./pages/Profile";
import Sensors from './pages/Sensors';
import Analytics from './pages/Analytics';
import Basis from './pages/Basis';
import AIVision from './pages/AIVision';
import Devices from './pages/Devices';
import DeviceDetail from './pages/DeviceDetail';
import Benchmarks from './pages/Benchmarks';
import BuyerMarketplace from './pages/BuyerMarketplace';
import CompletedTransactions from './pages/CompletedTransactions';
import WebNewBatch from './pages/WebNewBatch';
import AdminRoles from './pages/AdminRoles';
import BatchDetail from './pages/BatchDetail';
import Gallery from './pages/Gallery';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import { api } from './api/supabaseApi';
import { supabase } from './lib/supabase';

function App() {
  // "loading" | "login" | "app"
  // Start from the persisted Supabase session so a page refresh keeps you signed in.
  // The password-recovery link (/reset-password) carries its own temporary session, so it must
  // never be mistaken for a normal login.
  const [screen, setScreen] = useState("loading");
  const [profile, setProfile] = useState(null);
  const isAdmin = profile?.role === 'ADMIN';
  const isOperator = profile?.role === 'STALL_OPERATOR' && profile.is_verified === true;
  const isBuyer = profile?.role === 'RESCUE_BUYER';

  useEffect(() => {
    let alive = true;
    const onRecoveryLink = window.location.pathname.startsWith('/reset-password');
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (alive) setScreen(session && !onRecoveryLink ? "app" : "login");
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setProfile(null);
        setScreen((s) => (s === "app" ? "login" : s));
      }
    });
    return () => {
      alive = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (screen !== "app") return;
    let alive = true;
    api.me().then(async (p) => {
      if (!alive) return;
      if (p?.role && p.is_active === true) return setProfile(p);
      try { await api.logout(); } catch { /* already signed out */ }
      localStorage.removeItem('agriresq_current_user');
      setProfile(null);
      setScreen("login");
    }).catch(() => { if (alive) setScreen("login"); });
    return () => { alive = false; };
  }, [screen]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch (err) {
      console.error('Logout failed', err);
    } finally {
      localStorage.removeItem('agriresq_current_user');
      setProfile(null);
      setScreen("login");
    }
  };

  if (screen === "loading" || (screen === "app" && !profile)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-400 animate-pulse">
        Loading AgriResQ…
      </div>
    );
  }

  if (screen === "login") {
    return (
      <Router>
        <Routes>
          <Route path="/" element={<Login onLogin={() => setScreen("app")} />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </Router>
    );
  }

  return (
    <Router>
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-[#f7f8f6] lg:flex-row">
        <Sidebar onLogout={handleLogout} isAdmin={isAdmin} isOperator={isOperator} isBuyer={isBuyer} />
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 lg:ml-64 lg:p-8">
          <Routes>
            <Route path="/" element={isAdmin ? <Dashboard /> : <Navigate replace to={isOperator ? '/batches' : '/profile'} />} />
            {(isAdmin || isOperator) && <>
              <Route path="/batches" element={<Batches operatorId={isOperator ? profile.id : null} />} />
              <Route path="/batches/:id" element={<BatchDetail profile={profile} />} />
              <Route path="/gallery" element={<Gallery canCreateBatch={isOperator} />} />
              <Route path="/devices/:id" element={<DeviceDetail />} />
            </>}
            {isOperator && <Route path="/batches/new" element={<WebNewBatch />} />}
            {isAdmin && <>
              <Route path="/sensors" element={<Sensors />} />
              <Route path="/devices" element={<Devices />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/basis" element={<Basis />} />
              <Route path="/ai-vision" element={<AIVision />} />
              <Route path="/roles" element={<AdminRoles />} />
              <Route path="/benchmarks" element={<Benchmarks />} />
            </>}
            <Route path="/marketplace" element={isAdmin ? <Marketplace /> : <BuyerMarketplace userId={profile.id} />} />
            {isBuyer && <Route path="/transactions" element={<CompletedTransactions userId={profile.id} />} />}
            <Route path="/profile" element={<Profile />} />
            <Route path="*" element={<Navigate replace to="/" />} />
          </Routes>
        </main>
      </div>
    </Router>
  );
}

export default App;
