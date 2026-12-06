import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { AttendanceIcon, FeesIcon, HomeIcon, MarksIcon, PupilsIcon, ResultsIcon, SettingsIcon, StaffIcon } from './icons';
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
import Attendance from './pages/Attendance';
import { MarkGrid, MyClasses } from './pages/Marks';
import Results from './pages/Results';
import ReportCards from './pages/ReportCards';
import { FullHistory, TransferLetter } from './pages/Leaving';
import { clearRejected, prefetchOffline, syncOutbox, useAutoSync, useOutbox } from './offline';
import { todayLocal } from './format';
import { useEffect } from 'react';

export default function App() {
  const { user, school, loading, offline, canFees, modules, logout, refresh } = useAuth();
  const outbox = useOutbox();
  useAutoSync(user?.id ?? null);
  useEffect(() => { if (user && !offline) void prefetchOffline(user.id, modules, todayLocal()); }, [user, offline, modules]);
  if (loading) return <div className="content"><Loading /></div>;
  if (!user) return offline ? (
    <div className="content"><div className="banner error">Cannot reach the server. <button className="btn small" onClick={refresh}>Try again</button></div></div>
  ) : <Login />;
  const isOwner = user.role === 'owner';
  const canSettings = isOwner || user.role === 'head';
  const teaching = user.role !== 'bursar';
  const marksOn = modules.marks && teaching;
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
        <div className="top-actions">
          {outbox.pending > 0 && <button className="pending-badge" onClick={() => syncOutbox()} title="Tap to try sending now" aria-label={`${outbox.pending} saved on this phone, waiting to sync. Tap to sync now.`}>
            {outbox.syncing ? 'Syncing...' : `Waiting to sync (${outbox.pending})`}</button>}
          <button onClick={logout}>Sign out</button>
        </div>
      </header>
      <nav className="nav" aria-label="Main">
        {!(user.role === 'teacher' && marksOn) && link('/', 'Home', HomeIcon)}
        {link('/pupils', 'Pupils', PupilsIcon)}
        {modules.attendance && teaching && link('/attendance', 'Attendance', AttendanceIcon)}
        {marksOn && link('/marks', user.role === 'teacher' ? 'My classes' : 'Marks', MarksIcon)}
        {marksOn && link('/results', 'Results', ResultsIcon)}
        {canFees && link('/fees', 'Fees', FeesIcon)}
        {canSettings && link('/settings', 'Settings', SettingsIcon)}
        {isOwner && link('/staff', 'Staff', StaffIcon)}
      </nav>
      <main className="content">
        {offline && <div className="banner info">The server is not answering. Showing what was loaded before.</div>}
        {outbox.others > 0 && <div className="banner info" role="status">{outbox.others} {outbox.others === 1 ? 'item' : 'items'} saved by another user on this phone {outbox.others === 1 ? 'is' : 'are'} waiting; they sync when that user signs in.</div>}
        {outbox.rejected.length > 0 && <div className="banner error" role="alert">Some saved changes were not accepted by the server: {outbox.rejected.slice(0, 3).join('; ')} <button className="btn small secondary" onClick={clearRejected}>OK</button></div>}
        <Routes>
          <Route path="/" element={user.role === 'teacher' && marksOn ? <Navigate to="/marks" replace /> : <Home />} />
          <Route path="/pupils" element={<Pupils />} />
          <Route path="/pupils/new" element={<PupilForm />} />
          <Route path="/pupils/:id" element={<PupilProfile />} />
          <Route path="/pupils/:id/edit" element={<PupilForm />} />
          {modules.attendance && teaching && <Route path="/attendance" element={<Attendance />} />}
          {marksOn && <Route path="/marks" element={<MyClasses />} />}
          {marksOn && <Route path="/marks/:id" element={<MarkGrid />} />}
          {marksOn && <Route path="/results" element={<Results />} />}
          {marksOn && <Route path="/report-cards" element={<ReportCards />} />}
          {canSettings && <Route path="/pupils/:id/letter" element={<TransferLetter />} />}
          {canSettings && <Route path="/pupils/:id/history" element={<FullHistory />} />}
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
