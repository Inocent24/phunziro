import { lazy, Suspense, useEffect } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { AttendanceIcon, FeesIcon, MessagesIcon, HomeIcon, MarksIcon, MoreIcon, PupilsIcon, ResultsIcon, SettingsIcon, StaffIcon } from './icons';
import { Loading } from './ui';
import { ROLE_LABEL, todayLocal } from './format';
import Login from './pages/Login';
import Home from './pages/Home';
import Pupils from './pages/Pupils';
import PupilProfile from './pages/PupilProfile';
import Fees from './pages/Fees';
import Receipt from './pages/Receipt';
import Attendance from './pages/Attendance';
import { MarkGrid, MyClasses } from './pages/Marks';
import Results from './pages/Results';
import More, { MoreItem } from './pages/More';
import { clearRejected, prefetchOffline, syncOutbox, useAutoSync, useConnection, useOutbox } from './offline';

// Pages most people never open are split out; Attendance, Marks and Pupils stay in the main file so they work offline straight away.
const Settings = lazy(() => import('./pages/Settings'));
const Staff = lazy(() => import('./pages/Staff'));
const Messages = lazy(() => import('./pages/Messages'));
const ReportCards = lazy(() => import('./pages/ReportCards'));
const PupilForm = lazy(() => import('./pages/PupilForm'));
const TransferLetter = lazy(() => import('./pages/Leaving').then((m) => ({ default: m.TransferLetter })));
const FullHistory = lazy(() => import('./pages/Leaving').then((m) => ({ default: m.FullHistory })));

/** The same first paint as index.html, so nothing jumps while the app starts. */
export const Boot = () => <div className="boot"><div className="boot-bar">Centalis School</div><div className="content"><Loading /></div></div>;

export default function App() {
  const { user, school, loading, offline, canFees, modules, logout, refresh } = useAuth();
  const outbox = useOutbox();
  const online = useConnection();
  const loc = useLocation();
  useAutoSync(user?.id ?? null);
  useEffect(() => { if (user && !offline) void prefetchOffline(user.id, modules, todayLocal()); }, [user, offline, modules]);
  if (loading) return <Boot />;
  if (!user) return offline ? (
    <div className="content"><div className="banner error">Cannot reach the server. <button className="btn small" onClick={refresh}>Try again</button></div></div>
  ) : <Login />;
  const isOwner = user.role === 'owner';
  const canSettings = isOwner || user.role === 'head';
  const teaching = user.role !== 'bursar';
  const marksOn = modules.marks && teaching;
  const teacher = user.role === 'teacher';
  type Item = { to: string; label: string; note: string; Icon: () => JSX.Element; bar: boolean };
  // On a phone the bar holds at most 5 tabs: the first four that have `bar`, then More with the rest. On a wide screen every item is in the sidebar.
  const all: Item[] = [
    ...(!(teacher && marksOn) ? [{ to: '/', label: 'Home', note: '', Icon: HomeIcon, bar: true }] : []),
    { to: '/pupils', label: 'Pupils', note: '', Icon: PupilsIcon, bar: true },
    ...(modules.attendance && teaching ? [{ to: '/attendance', label: 'Attendance', note: 'Registers, who is absent, low attendance', Icon: AttendanceIcon, bar: true }] : []),
    ...(marksOn ? [{ to: '/marks', label: teacher ? 'My classes' : 'Marks', note: 'Enter and look at marks', Icon: MarksIcon, bar: teacher }] : []),
    ...(marksOn ? [{ to: '/results', label: 'Results', note: 'Class results, positions and report cards', Icon: ResultsIcon, bar: teacher }] : []),
    ...(canFees ? [{ to: '/fees', label: 'Fees', note: 'Payments, who owes, collections', Icon: FeesIcon, bar: true }] : []),
    ...(modules.messages && user.role !== 'teacher' ? [{ to: '/messages', label: 'Messages', note: 'Fee reminders, results and notices to parents', Icon: MessagesIcon, bar: false }] : []),
    ...(canSettings ? [{ to: '/settings', label: 'Settings', note: 'School, classes, terms, grading', Icon: SettingsIcon, bar: false }] : []),
    ...(isOwner ? [{ to: '/staff', label: 'Staff', note: 'Accounts and passwords', Icon: StaffIcon, bar: false }] : []),
  ];
  const moreItems: MoreItem[] = all.filter((i) => !i.bar).map(({ to, label, note, Icon }) => ({ to, label, note, Icon }));
  const moreActive = loc.pathname === '/more' || moreItems.some((m) => loc.pathname === m.to || loc.pathname.startsWith(`${m.to}/`));
  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); const m = document.getElementById('main'); m?.focus(); m?.scrollIntoView(); }}>Skip to content</a>
      <div className="side-brand">Centalis School</div>
      <header className="topbar">
        <div className="top-id">
          <div className="brand">{school?.name ?? 'Centalis School'}</div>
          <div className="who">{user.full_name} ({ROLE_LABEL[user.role]})</div>
        </div>
        <div className="top-actions">
          {outbox.pending > 0 && <button className="pending-badge" onClick={() => syncOutbox()} title="Tap to try sending now" aria-label={`${outbox.pending} saved on this phone, waiting to sync. Tap to sync now.`}>
            {outbox.syncing ? 'Syncing…' : `${outbox.pending} to sync`}</button>}
          <button className="top-signout" onClick={logout}>Sign out</button>
        </div>
        {!online && <button className="offline-pill" role="status" onClick={refresh} title="Tap to check the connection">Offline · registers and marks save on this phone</button>}
      </header>
      <nav className="nav" aria-label="Main">
        {all.map(({ to, label, Icon, bar }) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `${isActive ? 'active' : ''} ${bar ? '' : 'desk-only'}`}><Icon />{label}</NavLink>
        ))}
        <NavLink to="/more" className={`nav-more ${moreActive ? 'active' : ''}`} aria-current={moreActive ? 'page' : undefined}><MoreIcon />More</NavLink>
      </nav>
      <main className="content" id="main" tabIndex={-1}>
        {offline && <div className="banner info">The server is not answering. Showing what was loaded before.</div>}
        {outbox.others > 0 && <div className="banner info" role="status">{outbox.others} {outbox.others === 1 ? 'item' : 'items'} saved by another user on this phone {outbox.others === 1 ? 'is' : 'are'} waiting; they sync when that user signs in.</div>}
        {outbox.rejected.length > 0 && <div className="banner error" role="alert">Some saved changes were not accepted by the server: {outbox.rejected.slice(0, 3).join('; ')} <button className="btn small secondary" onClick={clearRejected}>OK</button></div>}
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={teacher && marksOn ? <Navigate to="/marks" replace /> : <Home />} />
            <Route path="/more" element={<More items={moreItems} />} />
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
            {modules.messages && user.role !== 'teacher' && <Route path="/messages" element={<Messages />} />}
            {canSettings && <Route path="/settings" element={<Settings />} />}
            {isOwner && <Route path="/staff" element={<Staff />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}
