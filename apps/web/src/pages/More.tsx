import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ROLE_LABEL } from '../format';

export type MoreItem = { to: string; label: string; note: string; Icon: () => JSX.Element };

/** Phone-only page behind the last tab of the bottom bar: the places that do not fit in five tabs, and Sign out. */
export default function More({ items }: { items: MoreItem[] }) {
  const { user, school, logout } = useAuth();
  return (
    <div className="stack">
      <h1>More</h1>
      {items.length > 0 && <div className="card"><ul className="list">
        {items.map(({ to, label, note, Icon }) => (
          <li key={to}><Link className="item more-item" to={to}><span className="more-icon"><Icon /></span><span className="main"><span className="name">{label}</span><br /><span className="muted small">{note}</span></span></Link></li>
        ))}
      </ul></div>}
      <div className="card">
        <p className="small" style={{ marginBottom: 8 }}>Signed in as <strong>{user!.full_name}</strong> ({ROLE_LABEL[user!.role]}){school ? `, ${school.name}` : ''}.</p>
        <button className="btn secondary" onClick={logout}>Sign out</button>
      </div>
      <p className="muted small" style={{ textAlign: 'center' }}>Phunziro by Centalis</p>
    </div>
  );
}
