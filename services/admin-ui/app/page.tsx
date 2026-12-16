'use client';

import { useCallback, useEffect, useState, FormEvent } from 'react';

/* =========================================================
   API HELPERS (inline — no extra files)
   ========================================================= */

const API_BASE = (() => {
  const raw = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
  return raw.endsWith('/api/v1') ? raw : `${raw}/api/v1`;
})();

const ACCESS_KEY = 'apex_access_token';
const REFRESH_KEY = 'apex_refresh_token';
const USER_KEY = 'apex_user';

function getToken() {
  return typeof window !== 'undefined' ? localStorage.getItem(ACCESS_KEY) : null;
}
function getRefresh() {
  return typeof window !== 'undefined' ? localStorage.getItem(REFRESH_KEY) : null;
}
function getStoredUser() {
  if (typeof window === 'undefined') return null;
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
}
function saveSession(data: any) {
  if (typeof window === 'undefined') return;
  if (data?.access_token) localStorage.setItem(ACCESS_KEY, data.access_token);
  if (data?.refresh_token) localStorage.setItem(REFRESH_KEY, data.refresh_token);
  if (data?.user) localStorage.setItem(USER_KEY, JSON.stringify(data.user));
}
function clearSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(USER_KEY);
}

async function api(path: string, options: RequestInit = {}, retry = true): Promise<any> {
  const headers: Record<string, string> = { ...(options.headers as any) };
  if (!(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });

  if (res.status === 401 && retry && getRefresh()) {
    const r = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: getRefresh() }),
    });
    if (r.ok) {
      saveSession(await r.json());
      return api(path, options, false);
    }
    clearSession();
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

const apiGet = (p: string) => api(p);
const apiPost = (p: string, b?: any) => api(p, { method: 'POST', body: b !== undefined ? JSON.stringify(b) : undefined });
const apiPut = (p: string, b?: any) => api(p, { method: 'PUT', body: b !== undefined ? JSON.stringify(b) : undefined });
const apiDel = (p: string) => api(p, { method: 'DELETE' });

/* =========================================================
   FORMATTERS & SMALL UI
   ========================================================= */

const KES = (v: any) =>
  `KES ${Number(v || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (v: any) =>
  v ? new Date(v).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

function badgeClass(status?: string) {
  const s = String(status || '').toUpperCase();
  if (['PAID', 'ACTIVE', 'ONLINE', 'SENT', 'MATCHED', 'RESOLVED', 'SUCCESS'].includes(s)) return 'status-paid';
  if (['PARTIAL', 'IN_PROGRESS'].includes(s)) return 'status-partial';
  if (['OVERDUE', 'FAILED', 'UNREACHABLE'].includes(s)) return 'status-overdue';
  if (['EXPIRED'].includes(s)) return 'status-expired';
  if (['SUSPENDED'].includes(s)) return 'status-suspended';
  if (['OFFLINE', 'UNMATCHED'].includes(s)) return 'status-offline';
  if (['AMBIGUOUS'].includes(s)) return 'status-ambiguous';
  if (['PENDING', 'OPEN'].includes(s)) return 'status-pending';
  if (['DISABLED', 'INACTIVE', 'VOID'].includes(s)) return 'status-inactive';
  return 'status-unpaid';
}

function Badge({ status }: { status?: string }) {
  return <span className={badgeClass(status)}>{status || '—'}</span>;
}

function ErrorBox({ msg }: { msg?: string | null }) {
  if (!msg) return null;
  return <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{msg}</div>;
}

/* =========================================================
   MAIN ADMIN PAGE
   ========================================================= */

export default function AdminDashboard() {
  const [user, setUser] = useState<any>(getStoredUser());
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [page, setPage] = useState('dashboard');
  const [error, setError] = useState<string | null>(null);

  // Login form
  const [email, setEmail] = useState('admin@apexisp.co.ke');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // Shared data
  const [overview, setOverview] = useState<any>(null);
  const [zones, setZones] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [billingSummary, setBillingSummary] = useState<any>(null);
  const [tickets, setTickets] = useState<any[]>([]);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [natLogs, setNatLogs] = useState<any[]>([]);
  const [nasDevices, setNasDevices] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // Forms
  const [customerForm, setCustomerForm] = useState({
    firstName: '', lastName: '', phone: '', mpesaPhone: '', email: '', kraPin: '', pppoeUsername: '', zoneId: '',
  });
  const [zoneName, setZoneName] = useState('');
  const [stkForm, setStkForm] = useState({ customerId: '', phoneNumber: '', amount: '' });
  const [payForm, setPayForm] = useState({ invoiceId: '', amount: '', method: 'CASH', reference: '' });

  useEffect(() => {
    (async () => {
      if (!getToken()) {
        setCheckingAuth(false);
        return;
      }
      try {
        const me = await apiGet('/auth/me');
        setUser(me);
      } catch {
        clearSession();
        setUser(null);
      } finally {
        setCheckingAuth(false);
      }
    })();
  }, []);

  const loadPageData = useCallback(async (target: string) => {
    setLoading(true);
    setError(null);
    try {
      if (target === 'dashboard') {
        const o = await apiGet('/noc/overview').catch(() => null);
        setOverview(o);
      }
      if (target === 'customers' || target === 'add-customer') {
        const [c, z] = await Promise.all([
          apiGet('/customers?limit=100').catch(() => ({ customers: [] })),
          apiGet('/system/zones?includeInactive=true').catch(() => ({ zones: [] })),
        ]);
        setCustomers(c?.customers || []);
        setZones(z?.zones || []);
      }
      if (target === 'zones') {
        const z = await apiGet('/system/zones?includeInactive=true').catch(() => ({ zones: [] }));
        setZones(z?.zones || []);
      }
      if (target === 'billing') {
        const [s, inv] = await Promise.all([
          apiGet('/billing/summary').catch(() => null),
          apiGet('/billing/invoices?limit=100').catch(() => ({ invoices: [] })),
        ]);
        setBillingSummary(s);
        setInvoices(inv?.invoices || []);
      }
      if (target === 'tickets') {
        const t = await apiGet('/tickets?limit=100').catch(() => ({ tickets: [] }));
        setTickets(t?.tickets || []);
      }
      if (target === 'nas') {
        const n = await apiGet('/nas').catch(() => ({ devices: [] }));
        setNasDevices(n?.devices || []);
      }
      if (target === 'notifications') {
        const n = await apiGet('/notifications?limit=100').catch(() => ({ notifications: [] }));
        setNotifications(n?.notifications || []);
      }
      if (target === 'noc') {
        const l = await apiGet('/noc/nat-logs?limit=100').catch(() => ({ logs: [] }));
        setNatLogs(l?.logs || []);
      }
      if (target === 'staff') {
        const u = await apiGet('/users').catch(() => []);
        setStaff(Array.isArray(u) ? u : []);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user && !checkingAuth) loadPageData(page);
  }, [page, user, checkingAuth, loadPageData]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Invalid email or password');
      saveSession(data);
      const me = await apiGet('/auth/me');
      setUser(me);
      setPassword('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    const refresh = getRefresh();
    try {
      await apiPost('/auth/logout', { refresh_token: refresh });
    } catch {}
    clearSession();
    setUser(null);
  };

  /* ---------- Actions ---------- */

  const addZone = async (e: FormEvent) => {
    e.preventDefault();
    if (!zoneName.trim()) return;
    try {
      await apiPost('/system/zones', { name: zoneName.trim() });
      setZoneName('');
      await loadPageData('zones');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const addCustomer = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPost('/customers', {
        ...customerForm,
        zoneId: customerForm.zoneId ? Number(customerForm.zoneId) : undefined,
      });
      setCustomerForm({
        firstName: '', lastName: '', phone: '', mpesaPhone: '', email: '', kraPin: '', pppoeUsername: '', zoneId: '',
      });
      alert('Customer created successfully.');
      setPage('customers');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const sendStk = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPost('/payments/stk-push', {
        customerId: Number(stkForm.customerId),
        phoneNumber: stkForm.phoneNumber,
        amount: Number(stkForm.amount),
      });
      alert('STK Push sent. Customer should enter M-Pesa PIN.');
      setStkForm({ customerId: '', phoneNumber: '', amount: '' });
    } catch (e: any) {
      alert(e.message);
    }
  };

  const recordOfflinePayment = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPost(`/billing/invoices/${payForm.invoiceId}/offline-payment`, {
        amount: Number(payForm.amount),
        method: payForm.method,
        reference: payForm.reference,
        collectorId: user?.id,
      });
      alert('Payment recorded.');
      setPayForm({ invoiceId: '', amount: '', method: 'CASH', reference: '' });
      await loadPageData('billing');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const updateTicketStatus = async (ticketId: number, status: string) => {
    try {
      await apiPut(`/tickets/${ticketId}/status`, { status, actorId: user?.id });
      await loadPageData('tickets');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const suspendCustomer = async (id: number) => {
    const reason = window.prompt('Suspension reason', 'Non-payment');
    if (reason === null) return;
    try {
      await apiPut(`/customers/${id}/suspend`, { reason });
      await loadPageData('customers');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const activateCustomer = async (id: number) => {
    try {
      await apiPut(`/customers/${id}/activate`);
      await loadPageData('customers');
    } catch (e: any) {
      alert(e.message);
    }
  };

  /* =========================================================
     RENDER: AUTH CHECK / LOGIN
     ========================================================= */

  if (checkingAuth) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-900 text-white">Checking session…</div>;
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-900 via-purple-900 to-slate-900 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-8">
          <div className="text-center mb-6">
            <div className="w-16 h-16 rounded-full bg-gradient-to-r from-blue-600 to-purple-600 mx-auto flex items-center justify-center text-2xl text-white">🌐</div>
            <h1 className="mt-4 text-2xl font-bold text-slate-900">Apex ISP Admin</h1>
            <p className="text-sm text-slate-500">Professional ISP Management</p>
          </div>
          <ErrorBox msg={error} />
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="label-professional">Email Address</label>
              <input type="email" className="input-professional" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label className="label-professional">Password</label>
              <input type="password" className="input-professional" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" className="btn-primary w-full" disabled={loggingIn}>
              {loggingIn ? 'Signing in…' : '🚀 Login to Admin Panel'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  /* =========================================================
     SIDEBAR & HEADER
     ========================================================= */

  const nav = [
    { group: 'Main', items: [{ key: 'dashboard', label: '📊 Dashboard' }] },
    {
      group: 'Customers',
      items: [
        { key: 'customers', label: '👥 Manage Customers' },
        { key: 'add-customer', label: '➕ Add Customer' },
        { key: 'zones', label: '📍 Zones' },
      ],
    },
    {
      group: 'Network',
      items: [
        { key: 'nas', label: '🌐 NAS Devices' },
        { key: 'noc', label: '🛰️ NOC / NAT Logs' },
      ],
    },
    {
      group: 'Business',
      items: [
        { key: 'billing', label: '💰 Billing & M-Pesa' },
        { key: 'tickets', label: '🎫 Support Tickets' },
        { key: 'notifications', label: '📨 Notifications' },
      ],
    },
    { group: 'Administration', items: [{ key: 'staff', label: '👨‍💼 Staff & Roles' }] },
  ];

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50">
      {/* Sidebar */}
      <aside className="w-64 bg-gradient-to-b from-slate-900 to-slate-800 text-white h-screen fixed left-0 top-0 overflow-y-auto shadow-2xl border-r border-slate-700 z-50">
        <div className="p-6 border-b border-slate-700">
          <h1 className="text-xl font-bold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-purple-400">Apex ISP</h1>
          <p className="text-xs text-slate-400">Management Platform</p>
        </div>
        <nav className="mt-6 px-4 pb-20 space-y-5">
          {nav.map((sec) => (
            <div key={sec.group}>
              <h3 className="text-xs uppercase text-slate-400 font-bold mb-2 px-3">{sec.group}</h3>
              {sec.items.map((it) => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setPage(it.key)}
                  className={`w-full text-left px-4 py-2 rounded-lg mt-1 transition ${
                    page === it.key ? 'bg-blue-600 text-white shadow' : 'hover:bg-slate-700 text-slate-300'
                  }`}
                >
                  {it.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      {/* Main */}
      <div className="ml-64 flex-1 flex flex-col h-full overflow-y-auto">
        <header className="bg-white shadow-sm border-b border-slate-200 px-6 py-4 flex justify-between items-center shrink-0">
          <div>
            <h1 className="text-xl font-bold text-slate-800">Apex ISP Admin</h1>
            <p className="text-xs text-slate-500">
              {user.email} · {(user.roles || []).join(', ') || 'USER'}
            </p>
          </div>
          <button type="button" onClick={handleLogout} className="btn-danger btn-sm">
            Logout
          </button>
        </header>

        <main className="p-8 animate-fade-in">
          <ErrorBox msg={error} />
          {loading && <div className="mb-4 text-sm text-slate-500 animate-pulse">Loading…</div>}

          {/* DASHBOARD */}
          {page === 'dashboard' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-6">📊 Dashboard Overview</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="kpi-card border-blue-500">
                  <p className="kpi-label">Total Subscriptions</p>
                  <p className="kpi-value">{overview?.subscriptions?.total ?? 0}</p>
                  <p className="kpi-trend-up">
                    {overview?.subscriptions?.active ?? 0} active · {overview?.subscriptions?.expired ?? 0} expired
                  </p>
                </div>
                <div className="kpi-card border-green-500">
                  <p className="kpi-label">Active Sessions</p>
                  <p className="kpi-value">{overview?.network?.activeSessions ?? 0}</p>
                  <p className="text-xs text-slate-500">
                    NAS online: {overview?.network?.nasDevices?.online ?? 0} / {overview?.network?.nasDevices?.total ?? 0}
                  </p>
                </div>
                <div className="kpi-card border-amber-500">
                  <p className="kpi-label">NAT Logs (24h)</p>
                  <p className="kpi-value">{overview?.natLogs?.last24h ?? 0}</p>
                  <p className="text-xs text-slate-500">
                    Unmatched: {overview?.natLogs?.unmatched ?? 0} · Ambiguous: {overview?.natLogs?.ambiguous ?? 0}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* CUSTOMERS */}
          {page === 'customers' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">👥 Customers</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Code</th><th>Name</th><th>Phone</th><th>Zone</th><th>PPPoE</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customers.map((c) => (
                      <tr key={c.id}>
                        <td className="font-mono text-xs">{c.customerCode}</td>
                        <td>{[c.firstName, c.lastName].filter(Boolean).join(' ') || '—'}</td>
                        <td>{c.phone || '—'}</td>
                        <td><span className="badge-zone">{zones.find((z) => z.id === c.zoneId)?.name || (c.zoneId ? `#${c.zoneId}` : '—')}</span></td>
                        <td className="font-mono text-xs">{c.pppoeUsername || '—'}</td>
                        <td><Badge status={c.status} /></td>
                        <td>
                          <div className="flex gap-2">
                            {c.status === 'SUSPENDED' ? (
                              <button className="btn-success btn-sm" onClick={() => activateCustomer(c.id)}>Activate</button>
                            ) : (
                              <button className="btn-danger btn-sm" onClick={() => suspendCustomer(c.id)}>Suspend</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {customers.length === 0 && (
                      <tr><td colSpan={7} className="text-center text-slate-500 py-6">No customers found.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ADD CUSTOMER */}
          {page === 'add-customer' && (
            <div className="professional-card p-6 max-w-3xl">
              <h2 className="text-2xl font-bold text-slate-800 mb-4">➕ Add Customer</h2>
              <form onSubmit={addCustomer} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div><label className="label-professional">First Name *</label><input className="input-professional" value={customerForm.firstName} onChange={(e) => setCustomerForm({ ...customerForm, firstName: e.target.value })} required /></div>
                <div><label className="label-professional">Last Name *</label><input className="input-professional" value={customerForm.lastName} onChange={(e) => setCustomerForm({ ...customerForm, lastName: e.target.value })} required /></div>
                <div><label className="label-professional">Phone *</label><input className="input-professional" placeholder="+2547XXXXXXXX" value={customerForm.phone} onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })} required /></div>
                <div><label className="label-professional">M-Pesa Phone</label><input className="input-professional" placeholder="+2547XXXXXXXX" value={customerForm.mpesaPhone} onChange={(e) => setCustomerForm({ ...customerForm, mpesaPhone: e.target.value })} /></div>
                <div><label className="label-professional">Email</label><input type="email" className="input-professional" value={customerForm.email} onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })} /></div>
                <div><label className="label-professional">KRA PIN</label><input className="input-professional" placeholder="P051234567X" value={customerForm.kraPin} onChange={(e) => setCustomerForm({ ...customerForm, kraPin: e.target.value })} /></div>
                <div><label className="label-professional">PPPoE Username</label><input className="input-professional" value={customerForm.pppoeUsername} onChange={(e) => setCustomerForm({ ...customerForm, pppoeUsername: e.target.value })} /></div>
                <div>
                  <label className="label-professional">Zone *</label>
                  <select className="select-professional" value={customerForm.zoneId} onChange={(e) => setCustomerForm({ ...customerForm, zoneId: e.target.value })} required>
                    <option value="">Select Zone</option>
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <button type="submit" className="btn-primary">➕ Create Customer</button>
                </div>
              </form>
            </div>
          )}

          {/* ZONES */}
          {page === 'zones' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">📍 Zones</h2>
              <div className="professional-card p-6 mb-6 max-w-xl">
                <form onSubmit={addZone} className="flex gap-3">
                  <input className="input-professional" placeholder="New Zone Name (e.g. Roshangate)" value={zoneName} onChange={(e) => setZoneName(e.target.value)} required />
                  <button type="submit" className="btn-primary btn-sm">Add Zone</button>
                </form>
              </div>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Code</th><th>Name</th><th>County</th><th>Status</th></tr></thead>
                  <tbody>
                    {zones.map((z) => (
                      <tr key={z.id}>
                        <td className="font-mono text-xs">{z.code}</td>
                        <td>{z.name}</td>
                        <td>{z.county || '—'}</td>
                        <td><Badge status={z.isActive ? 'ACTIVE' : 'DISABLED'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* BILLING & M-PESA */}
          {page === 'billing' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">💰 Billing & M-Pesa</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <div className="kpi-card border-green-500"><p className="kpi-label">Collected</p><p className="kpi-value text-2xl">{KES(billingSummary?.totalCollected)}</p></div>
                <div className="kpi-card border-amber-500"><p className="kpi-label">Pending</p><p className="kpi-value text-2xl">{KES(billingSummary?.totalPending)}</p></div>
                <div className="kpi-card border-red-500"><p className="kpi-label">Overdue</p><p className="kpi-value text-2xl">{KES(billingSummary?.totalOverdue)}</p></div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
                <div className="professional-card p-6">
                  <h3 className="font-bold mb-3">📲 Send STK Push</h3>
                  <form onSubmit={sendStk} className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <input className="input-professional" placeholder="Customer ID" value={stkForm.customerId} onChange={(e) => setStkForm({ ...stkForm, customerId: e.target.value })} required />
                    <input className="input-professional" placeholder="+2547XXXXXXXX" value={stkForm.phoneNumber} onChange={(e) => setStkForm({ ...stkForm, phoneNumber: e.target.value })} required />
                    <input type="number" step="0.01" className="input-professional" placeholder="Amount KES" value={stkForm.amount} onChange={(e) => setStkForm({ ...stkForm, amount: e.target.value })} required />
                    <div className="md:col-span-3"><button type="submit" className="btn-primary btn-sm">Send STK Push</button></div>
                  </form>
                </div>

                <div className="professional-card p-6">
                  <h3 className="font-bold mb-3">💵 Record Offline Payment</h3>
                  <form onSubmit={recordOfflinePayment} className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <input className="input-professional" placeholder="Invoice ID" value={payForm.invoiceId} onChange={(e) => setPayForm({ ...payForm, invoiceId: e.target.value })} required />
                    <input type="number" step="0.01" className="input-professional" placeholder="Amount KES" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} required />
                    <select className="select-professional" value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}>
                      <option value="CASH">CASH</option>
                      <option value="MPESA_MANUAL">M-PESA MANUAL</option>
                      <option value="BANK">BANK</option>
                    </select>
                    <input className="input-professional" placeholder="Transaction Ref" value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} required />
                    <div className="md:col-span-2"><button type="submit" className="btn-success btn-sm">Record Payment</button></div>
                  </form>
                </div>
              </div>

              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Invoice #</th><th>Customer ID</th><th>Total</th><th>Balance</th><th>Status</th></tr></thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="font-mono text-xs">{inv.invoiceNumber}</td>
                        <td>#{inv.customerId}</td>
                        <td>{KES(inv.totalAmount)}</td>
                        <td>{KES(inv.balanceDue)}</td>
                        <td><Badge status={inv.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TICKETS */}
          {page === 'tickets' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">🎫 Support Tickets</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Ticket #</th><th>Customer</th><th>Subject</th><th>Priority</th><th>Status</th></tr></thead>
                  <tbody>
                    {tickets.map((t) => (
                      <tr key={t.id}>
                        <td className="font-mono text-xs">{t.ticketNumber}</td>
                        <td>#{t.customerId}</td>
                        <td>{t.subject}</td>
                        <td><span className={`priority-${String(t.priority || 'medium').toLowerCase()}`}>{t.priority}</span></td>
                        <td>
                          <select className="select-professional" value={t.status} onChange={(e) => updateTicketStatus(t.id, e.target.value)}>
                            <option value="OPEN">OPEN</option>
                            <option value="IN_PROGRESS">IN_PROGRESS</option>
                            <option value="RESOLVED">RESOLVED</option>
                            <option value="CLOSED">CLOSED</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* NOC / NAT */}
          {page === 'noc' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">🛰️ NOC / NAT Logs</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Time</th><th>Protocol</th><th>Source</th><th>Destination</th><th>Match</th><th>Username</th></tr></thead>
                  <tbody>
                    {natLogs.map((l) => (
                      <tr key={l.id}>
                        <td className="text-xs">{fmtDate(l.timestamp)}</td>
                        <td>{l.protocol || '—'}</td>
                        <td className="font-mono text-xs">{l.srcIp || '—'}{l.srcPort ? `:${l.srcPort}` : ''}</td>
                        <td className="font-mono text-xs">{l.dstIp || '—'}{l.dstPort ? `:${l.dstPort}` : ''}</td>
                        <td><Badge status={l.matchStatus} /></td>
                        <td className="font-mono text-xs">{l.matchedUsername || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* NAS */}
          {page === 'nas' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">🌐 NAS Devices</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Name</th><th>IP</th><th>Type</th><th>Status</th><th>Users</th><th>Last Seen</th></tr></thead>
                  <tbody>
                    {nasDevices.map((d) => (
                      <tr key={d.id}>
                        <td>{d.name}</td>
                        <td className="font-mono text-xs">{d.ipAddress}</td>
                        <td>{d.type || '—'}</td>
                        <td><Badge status={d.status} /></td>
                        <td>{d.connectedUsers ?? 0}</td>
                        <td>{fmtDate(d.lastSeen)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* NOTIFICATIONS */}
          {page === 'notifications' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">📨 Notifications</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Type</th><th>Recipient</th><th>Status</th><th>Attempts</th><th>Created</th></tr></thead>
                  <tbody>
                    {notifications.map((n) => (
                      <tr key={n.id}>
                        <td>{n.type}</td>
                        <td className="font-mono text-xs">{n.recipient}</td>
                        <td><Badge status={n.status} /></td>
                        <td>{n.attempts}</td>
                        <td>{fmtDate(n.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* STAFF */}
          {page === 'staff' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-800 mb-4">👨‍💼 Staff & Roles</h2>
              <div className="professional-card overflow-hidden">
                <table className="data-table">
                  <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Status</th></tr></thead>
                  <tbody>
                    {staff.map((u) => (
                      <tr key={u.id}>
                        <td>{[u.firstName, u.lastName].filter(Boolean).join(' ')}</td>
                        <td>{u.email}</td>
                        <td>{(u.roles || []).map((r: any) => <span key={r.id || r.name} className="badge-zone mr-1">{r.name}</span>)}</td>
                        <td><Badge status={u.isActive ? 'ACTIVE' : 'DISABLED'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}