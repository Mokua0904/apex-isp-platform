'use client';

import { useCallback, useEffect, useState, FormEvent } from 'react';

/* =========================================================
   API (inline — no extra files)
   ========================================================= */

const API_BASE = (() => {
  const raw = (
    process.env.NEXT_PUBLIC_CUSTOMER_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    'http://localhost:4000'
  ).replace(/\/+$/, '');
  return raw.endsWith('/api/v1') ? raw : `${raw}/api/v1`;
})();

const TOKEN_KEY = 'apex_customer_token';
const CUSTOMER_KEY = 'apex_customer';

function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

function getStoredCustomer(): any {
  if (typeof window === 'undefined') return null;
  try {
    return JSON.parse(localStorage.getItem(CUSTOMER_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveCustomerSession(data: any) {
  if (typeof window === 'undefined') return;
  if (data?.access_token) localStorage.setItem(TOKEN_KEY, data.access_token);
  if (data?.customer) localStorage.setItem(CUSTOMER_KEY, JSON.stringify(data.customer));
}

function clearCustomerSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(CUSTOMER_KEY);
}

async function api(path: string, options: RequestInit = {}): Promise<any> {
  const headers: Record<string, string> = { ...(options.headers as any) };
  if (!(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (res.status === 401) {
    clearCustomerSession();
    throw new Error(data?.message || 'Session expired. Please log in again.');
  }

  if (!res.ok) {
    const msg = Array.isArray(data?.message)
      ? data.message.join(', ')
      : data?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

const apiGet = (p: string) => api(p);
const apiPost = (p: string, b?: any) =>
  api(p, { method: 'POST', body: b !== undefined ? JSON.stringify(b) : undefined });
const apiPut = (p: string, b?: any) =>
  api(p, { method: 'PUT', body: b !== undefined ? JSON.stringify(b) : undefined });

/* =========================================================
   HELPERS & SMALL UI
   ========================================================= */

const KES = (v: any) =>
  `KES ${Number(v || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const fmtDate = (v: any) =>
  v
    ? new Date(v).toLocaleString('en-KE', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '—';

const fmtDateOnly = (v: any) =>
  v ? new Date(v).toLocaleDateString('en-KE') : '—';

function daysUntil(v: any): number | null {
  if (!v) return null;
  const ms = new Date(v).getTime() - Date.now();
  return Math.ceil(ms / (24 * 60 * 60 * 1000));
}

function badgeClass(status?: string) {
  const s = String(status || '').toUpperCase().replace(/\s+/g, '_');
  if (['PAID', 'ACTIVE', 'ONLINE', 'RESOLVED', 'SUCCESS'].includes(s)) return 'status-active';
  if (['PENDING', 'OPEN', 'UNPAID'].includes(s)) return 'status-pending';
  if (['PARTIAL', 'IN_PROGRESS'].includes(s)) return 'status-partial';
  if (['OVERDUE', 'FAILED', 'SUSPENDED', 'EXPIRED'].includes(s)) return 'status-expired';
  return 'status-offline';
}

function Badge({ status }: { status?: string }) {
  return <span className={badgeClass(status)}>{status || '—'}</span>;
}

function ErrorBox({ msg }: { msg?: string | null }) {
  if (!msg) return null;
  return (
    <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {msg}
    </div>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: any;
}) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4 no-print">
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <h3 className="text-lg font-bold text-slate-800">{title}</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            ✕
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

/* =========================================================
   SESSION SHAPE
   ========================================================= */

interface SessionInfo {
  customer: {
    id: number;
    customerCode: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    mpesaPhone?: string;
    pppoeUsername?: string;
    zoneId?: number;
    kraPin?: string;
    nationalId?: string;
    physicalAddress?: string;
    status: string;
    networkStatus?: string;
  };
  subscription: {
    status?: string;
    expiryDate?: string;
    planName?: string;
    planId?: number;
    dataUsedMb?: number;
  } | null;
  connection: {
    online?: boolean;
    ipAddress?: string | null;
    acctSessionId?: string | null;
    sessionStart?: string | null;
    lastSeenAt?: string | null;
    usageGb?: { download?: number; upload?: number; total?: number };
  } | null;
}

/* =========================================================
   LOGIN + FORGOT / RESET PASSWORD
   ========================================================= */

function LoginScreen({
  onLoggedIn,
}: {
  onLoggedIn: (session: SessionInfo) => void;
}) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showForgot, setShowForgot] = useState(false);
  const [forgotId, setForgotId] = useState('');
  const [forgotMsg, setForgotMsg] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState('');
  const [resetPwd, setResetPwd] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/customers/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Invalid login details');
      saveCustomerSession(data);
      const me: SessionInfo = await apiGet('/customers/auth/me');
      onLoggedIn(me);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const requestReset = async (e: FormEvent) => {
    e.preventDefault();
    setForgotMsg(null);
    try {
      const res = await apiPost('/customers/auth/forgot-password', {
        identifier: forgotId.trim(),
      });
      setForgotMsg(res?.message || 'If the account exists, a reset code has been sent.');
      if (res?.devResetToken) setResetToken(res.devResetToken);
    } catch (e: any) {
      setForgotMsg(e.message);
    }
  };

  const doReset = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPost('/customers/auth/reset-password', {
        token: resetToken.trim(),
        newPassword: resetPwd,
      });
      alert('Password reset successful. Please log in.');
      setShowForgot(false);
      setResetToken('');
      setResetPwd('');
      setPassword('');
    } catch (e: any) {
      alert(e.message);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-700 via-blue-600 to-indigo-700 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-8">
        <div className="text-center mb-6">
          <div className="w-16 h-16 rounded-full bg-blue-600 mx-auto flex items-center justify-center text-2xl text-white">
            🌐
          </div>
          <h1 className="mt-4 text-2xl font-bold text-slate-900">Apex ISP</h1>
          <p className="text-sm text-slate-500">Customer Portal</p>
        </div>

        <ErrorBox msg={error} />

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label-professional">Phone, Email or PPPoE Username</label>
            <input
              className="input-professional"
              placeholder="+2547XXXXXXXX / you@email.com"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label-professional">Password</label>
            <input
              type="password"
              className="input-professional"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="btn-primary w-full" disabled={loading}>
            {loading ? 'Signing in…' : 'Login to My Account'}
          </button>
        </form>

        <button
          type="button"
          onClick={() => setShowForgot(true)}
          className="mt-4 w-full text-sm text-blue-600 hover:text-blue-800 font-medium"
        >
          Forgot password?
        </button>

        <p className="mt-4 text-xs text-slate-500 text-center">
          Pay via M-Pesa, view invoices and track your support tickets.
        </p>
      </div>

      {showForgot && (
        <Modal title="Reset Password" onClose={() => setShowForgot(false)}>
          <form onSubmit={requestReset} className="space-y-3 mb-4">
            <div>
              <label className="label-professional">Account Phone / Email / PPPoE</label>
              <input
                className="input-professional"
                value={forgotId}
                onChange={(e) => setForgotId(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="btn-primary btn-sm">
              Send Reset Code
            </button>
          </form>
          {forgotMsg && (
            <div className="rounded-lg bg-blue-50 p-3 text-sm text-blue-800 mb-4">
              {forgotMsg}
            </div>
          )}
          <form onSubmit={doReset} className="space-y-3">
            <div>
              <label className="label-professional">Reset Code</label>
              <input
                className="input-professional"
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                required
              />
            </div>
            <div>
              <label className="label-professional">New Password (min 8 chars)</label>
              <input
                type="password"
                className="input-professional"
                value={resetPwd}
                onChange={(e) => setResetPwd(e.target.value)}
                minLength={8}
                required
              />
            </div>
            <button type="submit" className="btn-success btn-sm">
              Reset Password
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}

/* =========================================================
   PORTAL
   ========================================================= */

export default function CustomerPortal() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [page, setPage] = useState('overview');
  const [invoices, setInvoices] = useState<any[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [payInvoice, setPayInvoice] = useState<any>(null);
  const [payPhone, setPayPhone] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [paying, setPaying] = useState(false);

  const [ticketForm, setTicketForm] = useState({
    subject: '',
    description: '',
    category: 'NO_INTERNET',
    priority: 'MEDIUM',
  });

  const [profileForm, setProfileForm] = useState({
    email: '',
    phone: '',
    mpesaPhone: '',
    physicalAddress: '',
  });

  const [pwdForm, setPwdForm] = useState({
    currentPassword: '',
    newPassword: '',
  });

  const [viewInvoice, setViewInvoice] = useState<any>(null);

  const loadSession = useCallback(async () => {
    if (!getToken()) {
      setChecking(false);
      return;
    }
    try {
      const me: SessionInfo = await apiGet('/customers/auth/me');
      setSession(me);
    } catch {
      clearCustomerSession();
      setSession(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  const loadData = useCallback(async (target: string) => {
    if (!session?.customer?.id) return;
    setLoading(true);
    setError(null);
    try {
      if (target === 'billing' || target === 'overview') {
        const inv = await apiGet(
          `/billing/invoices?customerId=${session.customer.id}&limit=50`,
        ).catch(() => ({ invoices: [] }));
        setInvoices(inv?.invoices || []);
      }
      if (target === 'support' || target === 'overview') {
        const t = await apiGet(
          `/tickets?customerId=${session.customer.id}&limit=50`,
        ).catch(() => ({ tickets: [] }));
        setTickets(t?.tickets || []);
      }
      if (target === 'profile') {
        setProfileForm({
          email: session.customer.email || '',
          phone: session.customer.phone || '',
          mpesaPhone: session.customer.mpesaPhone || '',
          physicalAddress: session.customer.physicalAddress || '',
        });
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (session) loadData(page);
  }, [page, session, loadData]);

  const logout = () => {
    clearCustomerSession();
    setSession(null);
    setPage('overview');
    setInvoices([]);
    setTickets([]);
  };

  const openPay = (inv?: any) => {
    const target =
      inv ||
      invoices.find((i) => ['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(i.status))) ||
      null;
    setPayInvoice(target);
    setPayPhone(session?.customer?.mpesaPhone || session?.customer?.phone || '');
    setPayAmount(String(target?.balanceDue ?? target?.totalAmount ?? ''));
  };

  const sendStk = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setPaying(true);
    setError(null);
    try {
      await apiPost('/payments/stk-push', {
        customerId: session.customer.id,
        phoneNumber: payPhone,
        amount: Number(payAmount),
      });
      alert(
        'STK Push sent. Enter your M-Pesa PIN on your phone. Your plan will activate automatically after payment is confirmed.',
      );
      setPayInvoice(null);
      setTimeout(() => loadData('billing'), 4000);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPaying(false);
    }
  };

  const submitTicket = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      await apiPost('/tickets', {
        customerId: session.customer.id,
        subject: ticketForm.subject,
        description: ticketForm.description,
        category: ticketForm.category,
        priority: ticketForm.priority,
        zoneId: session.customer.zoneId,
      });
      alert('Ticket submitted. Our support team will contact you.');
      setTicketForm({
        subject: '',
        description: '',
        category: 'NO_INTERNET',
        priority: 'MEDIUM',
      });
      await loadData('support');
    } catch (e: any) {
      alert(e.message);
    }
  };

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPut('/customers/me', profileForm);
      alert('Profile updated.');
      await loadSession();
    } catch (e: any) {
      alert(e.message);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiPost('/customers/auth/change-password', pwdForm);
      alert('Password changed. Please log in again.');
      logout();
    } catch (e: any) {
      alert(e.message);
    }
  };

  /* ---------- Render ---------- */

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-blue-50 text-blue-800">
        Checking your session…
      </div>
    );
  }

  if (!session) {
    return <LoginScreen onLoggedIn={(s) => { setSession(s); setPage('overview'); }} />;
  }

  const customer = session.customer;
  const subscription = session.subscription;
  const connection = session.connection;
  const name = [customer.firstName, customer.lastName].filter(Boolean).join(' ') || customer.customerCode;
  const outstanding = invoices
    .filter((i) => ['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(i.status)))
    .reduce((sum, i) => sum + Number(i.balanceDue || 0), 0);
  const daysLeft = daysUntil(subscription?.expiryDate);
  const isMismatch =
    (subscription?.status === 'ACTIVE' && !connection?.online) ||
    (subscription?.status && subscription.status !== 'ACTIVE' && connection?.online);

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Top bar */}
      <header className="bg-blue-600 text-white shadow no-print">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-2xl">🌐</span>
            <div>
              <div className="font-bold leading-tight">Apex ISP</div>
              <div className="text-xs text-blue-100">Customer Portal</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right hidden sm:block">
              <div className="text-sm font-medium">{name}</div>
              <div className="text-xs text-blue-100">{customer.customerCode}</div>
            </div>
            <button onClick={logout} className="bg-blue-700 hover:bg-blue-800 px-3 py-1.5 rounded-lg text-sm font-medium">
              Logout
            </button>
          </div>
        </div>
      </header>

      {/* Tabs */}
      <nav className="bg-white border-b border-slate-200 no-print">
        <div className="max-w-5xl mx-auto px-4 flex gap-1 overflow-x-auto">
          {[
            { key: 'overview', label: 'Overview' },
            { key: 'billing', label: 'Billing & Payments' },
            { key: 'support', label: 'Support' },
            { key: 'profile', label: 'Profile' },
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setPage(t.key)}
              className={`px-4 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition ${
                page === t.key
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>

      <main className="max-w-5xl mx-auto px-4 py-6 animate-fade-in">
        <ErrorBox msg={error} />

        {/* ================= OVERVIEW ================= */}
        {page === 'overview' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="kpi-card border-blue-500">
                <p className="kpi-label">Account Status</p>
                <p className="mt-1"><Badge status={customer.status} /></p>
                <p className="text-xs text-slate-500 mt-2">
                  Subscription: <Badge status={subscription?.status || 'NONE'} />
                </p>
              </div>

              <div className="kpi-card border-green-500">
                <p className="kpi-label">Current Plan</p>
                <p className="kpi-value">{subscription?.planName || 'No active plan'}</p>
                <p className="text-xs text-slate-500 mt-1">
                  Expires: <strong>{fmtDateOnly(subscription?.expiryDate)}</strong>
                  {daysLeft !== null && (
                    <>
                      {' '}·{' '}
                      <span className={daysLeft <= 2 ? 'text-red-600 font-semibold' : ''}>
                        {daysLeft >= 0 ? `${daysLeft} day(s) left` : `${Math.abs(daysLeft)} day(s) overdue`}
                      </span>
                    </>
                  )}
                </p>
              </div>

              <div className="kpi-card border-purple-500">
                <p className="kpi-label">Outstanding Balance</p>
                <p className="kpi-value">{KES(outstanding)}</p>
                {outstanding > 0 && (
                  <button onClick={() => openPay()} className="btn-success btn-sm mt-2">
                    Pay with M-Pesa
                  </button>
                )}
              </div>
            </div>

            <div className="professional-card p-5">
              <h3 className="font-bold mb-3">📡 Connection Status</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                <div>
                  <p className="text-xs text-slate-500">Network</p>
                  <p className="font-medium">
                    <Badge status={connection?.online ? 'ONLINE' : 'OFFLINE'} />
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">IP Address</p>
                  <p className="font-mono">{connection?.ipAddress || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">PPPoE Username</p>
                  <p className="font-mono">{customer.pppoeUsername || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Usage (24h)</p>
                  <p className="font-medium">{connection?.usageGb?.total ?? 0} GB</p>
                </div>
              </div>
              {isMismatch && (
                <p className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                  Your subscription says <strong>{subscription?.status}</strong>, but your router is{' '}
                  <strong>{connection?.online ? 'online' : 'offline'}</strong>. If this persists, raise a ticket.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="professional-card p-5">
                <h3 className="font-bold mb-3">🧾 Recent Invoices</h3>
                {invoices.length === 0 ? (
                  <p className="text-sm text-slate-500">No invoices yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {invoices.slice(0, 3).map((i) => (
                      <li key={i.id} className="flex justify-between items-center rounded-lg bg-slate-50 px-3 py-2 text-sm">
                        <div>
                          <div className="font-mono text-xs">{i.invoiceNumber}</div>
                          <div className="text-xs text-slate-500">Due {fmtDateOnly(i.dueDate)}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold">{KES(i.balanceDue)}</div>
                          <Badge status={i.status} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <button onClick={() => setPage('billing')} className="btn-secondary btn-sm mt-3">
                  View all bills
                </button>
              </div>

              <div className="professional-card p-5">
                <h3 className="font-bold mb-3">🎫 Support</h3>
                <p className="text-sm text-slate-500 mb-3">
                  Experiencing slow internet or no connection? Raise a ticket and we will follow up.
                </p>
                <button onClick={() => setPage('support')} className="btn-primary btn-sm">
                  Open / View Tickets
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================= BILLING ================= */}
        {page === 'billing' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="kpi-card border-purple-500">
                <p className="kpi-label">Outstanding Balance</p>
                <p className="kpi-value">{KES(outstanding)}</p>
              </div>
              <div className="kpi-card border-blue-500">
                <p className="kpi-label">Invoices</p>
                <p className="kpi-value">{invoices.length}</p>
              </div>
              <div className="kpi-card border-green-500 flex flex-col justify-center">
                <button onClick={() => openPay()} className="btn-success w-full">
                  📲 Pay with M-Pesa
                </button>
              </div>
            </div>

            <div className="professional-card overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex justify-between items-center">
                <h3 className="font-bold">Invoices & Receipts</h3>
                {loading && <span className="text-xs text-slate-500">Loading…</span>}
              </div>
              {invoices.length === 0 ? (
                <div className="empty-state">
                  <h3>No invoices</h3>
                  <p>Your bills will appear here once generated.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Invoice #</th>
                        <th>Total (incl. 16% VAT)</th>
                        <th>Paid</th>
                        <th>Balance</th>
                        <th>Due Date</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((i) => (
                        <tr key={i.id}>
                          <td className="font-mono text-xs">{i.invoiceNumber}</td>
                          <td>{KES(i.totalAmount)}</td>
                          <td>{KES(i.paidAmount)}</td>
                          <td className="font-semibold">{KES(i.balanceDue)}</td>
                          <td>{fmtDateOnly(i.dueDate)}</td>
                          <td><Badge status={i.status} /></td>
                          <td>
                            <div className="flex flex-wrap gap-2">
                              {['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(i.status)) && (
                                <button className="btn-success btn-sm" onClick={() => openPay(i)}>
                                  Pay
                                </button>
                              )}
                              <button className="btn-ghost btn-sm" onClick={() => setViewInvoice(i)}>
                                View
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================= SUPPORT ================= */}
        {page === 'support' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="professional-card p-5">
              <h3 className="font-bold mb-3">Raise a Ticket</h3>
              <form onSubmit={submitTicket} className="space-y-3">
                <div>
                  <label className="label-professional">Subject *</label>
                  <input
                    className="input-professional"
                    value={ticketForm.subject}
                    onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
                    placeholder="e.g. Internet not working"
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label-professional">Category</label>
                    <select
                      className="select-professional"
                      value={ticketForm.category}
                      onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })}
                    >
                      <option value="NO_INTERNET">No Internet</option>
                      <option value="SLOW_SPEED">Slow Speed</option>
                      <option value="BILLING">Billing</option>
                      <option value="RELOCATION">Relocation</option>
                      <option value="GENERAL">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="label-professional">Priority</label>
                    <select
                      className="select-professional"
                      value={ticketForm.priority}
                      onChange={(e) => setTicketForm({ ...ticketForm, priority: e.target.value })}
                    >
                      <option value="LOW">Low</option>
                      <option value="MEDIUM">Medium</option>
                      <option value="HIGH">High</option>
                      <option value="CRITICAL">Critical</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="label-professional">Describe the issue *</label>
                  <textarea
                    className="textarea-professional"
                    rows={3}
                    value={ticketForm.description}
                    onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })}
                    required
                  />
                </div>
                <button type="submit" className="btn-primary w-full">
                  Submit Ticket
                </button>
              </form>
            </div>

            <div className="professional-card p-5">
              <h3 className="font-bold mb-3">My Tickets</h3>
              {tickets.length === 0 ? (
                <div className="empty-state">
                  <h3>No tickets</h3>
                  <p>Tickets you raise will appear here.</p>
                </div>
              ) : (
                <ul className="space-y-3">
                  {tickets.map((t) => (
                    <li key={t.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex justify-between gap-3">
                        <div>
                          <div className="font-medium text-sm">{t.subject}</div>
                          <div className="text-xs text-slate-500">
                            <span className="font-mono">{t.ticketNumber}</span> ·{' '}
                            {t.category} · opened {fmtDateOnly(t.createdAt)}
                          </div>
                        </div>
                        <Badge status={t.status} />
                      </div>
                      {t.resolutionSummary && (
                        <p className="text-xs text-green-700 mt-2">
                          Resolution: {t.resolutionSummary}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* ================= PROFILE ================= */}
        {page === 'profile' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="professional-card p-5">
              <h3 className="font-bold mb-3">My Profile</h3>
              <div className="space-y-2 text-sm mb-5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Customer Code</span>
                  <span className="font-mono">{customer.customerCode}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">PPPoE Username</span>
                  <span className="font-mono">{customer.pppoeUsername || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">KRA PIN</span>
                  <span className="font-mono">{customer.kraPin || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">National ID</span>
                  <span className="font-mono">{customer.nationalId || '—'}</span>
                </div>
              </div>

              <h4 className="font-semibold mb-2">Contact Details</h4>
              <form onSubmit={saveProfile} className="space-y-3">
                <div>
                  <label className="label-professional">Email</label>
                  <input
                    type="email"
                    className="input-professional"
                    value={profileForm.email}
                    onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label-professional">Phone</label>
                  <input
                    className="input-professional"
                    value={profileForm.phone}
                    onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label-professional">M-Pesa Phone</label>
                  <input
                    className="input-professional"
                    value={profileForm.mpesaPhone}
                    onChange={(e) => setProfileForm({ ...profileForm, mpesaPhone: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label-professional">Physical Address</label>
                  <textarea
                    className="textarea-professional"
                    rows={2}
                    value={profileForm.physicalAddress}
                    onChange={(e) => setProfileForm({ ...profileForm, physicalAddress: e.target.value })}
                  />
                </div>
                <button type="submit" className="btn-primary btn-sm">
                  Save Changes
                </button>
              </form>
            </div>

            <div className="professional-card p-5">
              <h3 className="font-bold mb-3">Change Password</h3>
              <form onSubmit={changePassword} className="space-y-3">
                <div>
                  <label className="label-professional">Current Password</label>
                  <input
                    type="password"
                    className="input-professional"
                    value={pwdForm.currentPassword}
                    onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label-professional">New Password (min 8 chars)</label>
                  <input
                    type="password"
                    className="input-professional"
                    value={pwdForm.newPassword}
                    onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                    minLength={8}
                    required
                  />
                </div>
                <button type="submit" className="btn-secondary btn-sm">
                  Change Password
                </button>
              </form>
            </div>
          </div>
        )}
      </main>

      {/* ================= M-PESA PAY MODAL ================= */}
      {payInvoice !== null && (
        <Modal
          title={payInvoice ? `Pay ${payInvoice.invoiceNumber}` : 'Pay with M-Pesa'}
          onClose={() => setPayInvoice(null)}
        >
          <form onSubmit={sendStk} className="space-y-4">
            <div className="rounded-lg bg-green-50 border border-green-200 p-3 text-xs text-green-800">
              An M-Pesa STK Push will be sent to your phone. Enter your M-Pesa PIN to complete payment.
              Your plan renews automatically once Safaricom confirms.
            </div>
            <div>
              <label className="label-professional">M-Pesa Phone *</label>
              <input
                className="input-professional"
                value={payPhone}
                onChange={(e) => setPayPhone(e.target.value)}
                placeholder="+2547XXXXXXXX"
                required
              />
            </div>
            <div>
              <label className="label-professional">Amount (KES) *</label>
              <input
                type="number"
                step="0.01"
                className="input-professional"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                required
              />
            </div>
            <div className="flex gap-3">
              <button type="submit" className="btn-success" disabled={paying}>
                {paying ? 'Sending…' : 'Send STK Push'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPayInvoice(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================= INVOICE DETAIL / PRINT ================= */}
      {viewInvoice && (
        <Modal
          title={`Invoice ${viewInvoice.invoiceNumber}`}
          onClose={() => setViewInvoice(null)}
        >
          <div className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">Customer</span>
              <span className="font-medium">{name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">KRA PIN</span>
              <span className="font-mono">{viewInvoice.kraPin || customer.kraPin || '—'}</span>
            </div>
            <hr />
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>{KES(viewInvoice.subtotal)}</span>
            </div>
            <div className="flex justify-between">
              <span>VAT (16%)</span>
              <span>{KES(viewInvoice.vatAmount)}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>Total</span>
              <span>{KES(viewInvoice.totalAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span>Paid</span>
              <span>{KES(viewInvoice.paidAmount)}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>Balance</span>
              <span>{KES(viewInvoice.balanceDue)}</span>
            </div>
            {viewInvoice.transactionRef && (
              <div className="flex justify-between">
                <span>Payment Ref</span>
                <span className="font-mono">{viewInvoice.transactionRef}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Status</span>
              <Badge status={viewInvoice.status} />
            </div>
            <div className="pt-3 no-print flex gap-2">
              <button onClick={() => window.print()} className="btn-secondary btn-sm">
                🖨️ Print / Save PDF
              </button>
              {['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(viewInvoice.status)) && (
                <button onClick={() => { setViewInvoice(null); openPay(viewInvoice); }} className="btn-success btn-sm">
                  Pay with M-Pesa
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}