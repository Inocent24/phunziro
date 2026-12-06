import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { FeesIcon, HomeIcon, PupilsIcon, SettingsIcon, StaffIcon } from './icons';
import { Loading } from './ui';
import { ROLE_LABEL } from './format';
import Login from './pages/Login';
import Home from './pages/Home';
import Pupils from './pages/Pupils';
import PupilForm from './pages/PupilForm';
import PupilProfile from './pages/PupilProfile';
import Fees from './pages/Fees';
import Receipt from './pages/Receipt';
import Settings from './pages/Settings';
import Staff from './pages/Staff';

export default function App() {
  const { user, school, loading, offline, canFees, logout, refresh } = useAuth();
  if (loading) return <div className="content"><Loading /></div>;
  if (!user) return offline ? (
    <div className="content"><div className="banner error">Cannot reach the server. <button className="btn small" onClick={refresh}>Try again</button></div></div>
  ) : <Login />;
  const isOwner = user.role === 'owner';
  const canSettings = isOwner || user.role === 'head';
  const link = (to: string, label: string, Icon: () => JSX.Element) => (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}><Icon />{label}</NavLink>
  );
  return (
    <div className="shell">
      <div className="side-brand">Centalis School</div>
      <header className="topbar">
        <div>
          <div className="brand">{school?.name ?? 'Centalis School'}</div>
          <div className="who">{user.full_name} ({ROLE_LABEL[user.role]})</div>
        </div>
        <button onClick={logout}>Sign out</button>
      </header>
      <nav className="nav" aria-label="Main">
        {link('/', 'Home', HomeIcon)}
        {link('/pupils', 'Pupils', PupilsIcon)}
        {canFees && link('/fees', 'Fees', FeesIcon)}
        {canSettings && link('/settings', 'Settings', SettingsIcon)}
        {isOwner && link('/staff', 'Staff', StaffIcon)}
      </nav>
      <main className="content">
        {offline && <div className="banner info">The server is not answering. Showing what was loaded before.</div>}
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/pupils" element={<Pupils />} />
          <Route path="/pupils/new" element={<PupilForm />} />
          <Route path="/pupils/:id" element={<PupilProfile />} />
          <Route path="/pupils/:id/edit" element={<PupilForm />} />
          {canFees && <Route path="/fees" element={<Fees />} />}
          {canFees && <Route path="/receipts/:id" element={<Receipt />} />}
          {canSettings && <Route path="/settings" element={<Settings />} />}
          {isOwner && <Route path="/staff" element={<Staff />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
