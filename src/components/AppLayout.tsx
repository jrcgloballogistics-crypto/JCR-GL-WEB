import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, matchPath } from 'react-router-dom';
import clsx from 'clsx';
import {
  BarChart3, Bell, BookOpen, Building2, ChevronDown, ClipboardList, DatabaseBackup, FilePlus2, FileSpreadsheet, FolderOpen, IdCard, IndianRupee,
  LayoutDashboard, LogOut, MapPin, Menu, Package, Plus, ReceiptText, Route, Settings, Store, Truck, Users, Wallet, X,
} from 'lucide-react';
import { useCompanySettings, useImage } from '@/lib/settings';
import { useAuth } from '@/lib/auth';
import { useAlerts } from '@/pages/Alerts';
import { GlobalSearch } from './GlobalSearch';

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean; badge?: 'alerts' }
interface NavGroup { id: string; title: string; items: NavItem[] }

const NAV: NavGroup[] = [
  { id: 'overview', title: '', items: [{ to: '/', label: 'Dashboard', icon: <LayoutDashboard />, end: true }] },
  { id: 'transport', title: 'Transport', items: [
    { to: '/lr/new', label: 'Create New LR', icon: <FilePlus2 /> },
    { to: '/lr', label: 'LR Register', icon: <ClipboardList />, end: true },
    { to: '/trips', label: 'Vehicle Trips', icon: <Route /> },
  ] },
  { id: 'accounts', title: 'Accounts', items: [
    { to: '/billing', label: 'Billing', icon: <ReceiptText /> },
    { to: '/payments', label: 'Payments Received', icon: <IndianRupee /> },
    { to: '/ledger', label: 'Party Ledger', icon: <BookOpen /> },
    { to: '/expenses', label: 'Expenses', icon: <Wallet /> },
    { to: '/vendors/payments', label: 'Vendor Payments', icon: <Building2 /> },
    { to: '/reports', label: 'Reports', icon: <BarChart3 /> },
  ] },
  { id: 'masters', title: 'Masters', items: [
    { to: '/parties', label: 'Party Master', icon: <Users /> },
    { to: '/vehicles', label: 'Vehicle Master', icon: <Truck /> },
    { to: '/drivers', label: 'Driver Master', icon: <IdCard /> },
    { to: '/materials', label: 'Material Master', icon: <Package /> },
    { to: '/stations', label: 'Station Master', icon: <MapPin /> },
    { to: '/vendors', label: 'Vendor Master', icon: <Store />, end: true },
  ] },
  { id: 'system', title: 'Settings', items: [
    { to: '/alerts', label: 'Alerts', icon: <Bell />, badge: 'alerts' },
    { to: '/documents', label: 'Documents', icon: <FolderOpen /> },
    { to: '/import', label: 'Import / Export', icon: <FileSpreadsheet /> },
    { to: '/backup', label: 'Backup', icon: <DatabaseBackup /> },
    { to: '/settings', label: 'Settings', icon: <Settings /> },
  ] },
];

const STORE = 'sscr-nav-collapsed';
/** Order in which sections fold away automatically when the screen is too short for the whole menu. */
const AUTO_COLLAPSE_ORDER = ['system', 'masters', 'accounts', 'transport'];

const isActive = (item: NavItem, path: string) => !!matchPath({ path: item.to, end: !!item.end }, path);
const activeGroup = (path: string) => NAV.find((g) => g.items.some((i) => isActive(i, path)))?.id;

/**
 * Which menu sections are folded.
 *  - Sections the user opened/closed by hand stay that way (remembered in this browser).
 *  - Otherwise every section is open, and only if the menu doesn't fit the screen are sections
 *    folded one by one (Settings, Masters, Accounts…) until it fits. The current page's section
 *    is always open, so the menu scrolls only when even that is not enough.
 */
function useMenuSections(navRef: React.RefObject<HTMLElement>, pathname: string) {
  const [userPref, setUserPref] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; }
  });
  const [auto, setAuto] = useState<string[]>([]);
  const [fitKey, setFitKey] = useState(0); // bump to re-fit from scratch (resize, navigation)
  const current = activeGroup(pathname);

  const isCollapsed = (id: string) => id !== current && (id in userPref ? userPref[id] : auto.includes(id));

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const onResize = () => { clearTimeout(t); t = setTimeout(() => { setAuto([]); setFitKey((k) => k + 1); }, 120); };
    window.addEventListener('resize', onResize);
    return () => { clearTimeout(t); window.removeEventListener('resize', onResize); };
  }, []);
  // navigating keeps the sections as they are; the layout effect below folds more only if the menu overflows

  // runs before paint: fold one more section while the menu overflows
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.clientHeight === 0 || nav.scrollHeight <= nav.clientHeight + 1) return;
    const next = AUTO_COLLAPSE_ORDER.find((id) => id !== current && !(id in userPref) && !auto.includes(id));
    if (next) setAuto((a) => [...a, next]);
  }, [auto, fitKey, current, userPref, navRef]);

  const toggle = (id: string) => setUserPref((p) => {
    const next = { ...p, [id]: !isCollapsed(id) };
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });
  return { isCollapsed, toggle, current };
}

/** Up to 4 initials of the company name for the logo placeholder ("TMS" until a name is set). */
function initials(name?: string | null) {
  const words = (name ?? '').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length ? words.slice(0, 4).map((w) => w[0]).join('').toUpperCase() : 'TMS';
}

/** Shown on every page until the company details have been entered in Settings. */
function CompanySetupNotice() {
  const { data: settings } = useCompanySettings();
  const { pathname } = useLocation();
  if (!settings || settings.company_name?.trim() || pathname.startsWith('/settings')) return null;
  return (
    <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <span><b>Set up your company first.</b> The company name, address, GSTIN and bank details printed on LRs, invoices and receipts come from Settings.</span>
      <Link to="/settings" className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700">Enter company details</Link>
    </div>
  );
}

function LogoutButton() {
  const { logout } = useAuth();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" disabled={busy} onClick={() => { setBusy(true); void logout().finally(() => setBusy(false)); }}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 sm:px-2.5"
      aria-label="Log out" title="Log out">
      <LogOut className="h-5 w-5 sm:h-4 sm:w-4" /><span className="hidden sm:inline">Log out</span>
    </button>
  );
}

function Sidebar({ onNavigate, alertCount, urgent }: { onNavigate?: () => void; alertCount: number; urgent: boolean }) {
  const inDrawer = !!onNavigate; // mobile drawer: leave room for its close button
  const { data: settings } = useCompanySettings();
  const logo = useImage(settings?.logo_file_id);
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const { isCollapsed, toggle, current } = useMenuSections(navRef, pathname);

  // keep the current page visible in the menu when it has to scroll
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [pathname]);

  return (
    <div className="flex h-full select-none flex-col bg-navy-900 text-navy-100">
      <Link to="/" onClick={onNavigate} className={clsx('flex shrink-0 items-center gap-3 border-b border-white/[0.08] py-3 pl-4 transition hover:bg-white/[0.03]', inDrawer ? 'pr-12' : 'pr-4')}>
        {logo.data
          ? <img src={logo.data} alt="" className="h-10 w-10 shrink-0 rounded-lg bg-white object-contain p-0.5" />
          : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-[11px] font-extrabold tracking-tight text-navy-900">{initials(settings?.company_name)}</span>}
        <span className="min-w-0">
          <span className="line-clamp-3 text-[12.5px] font-semibold leading-[1.2] text-white">{settings?.company_name?.trim() || 'Your Company'}</span>
          <span className="mt-0.5 block text-[10.5px] font-medium uppercase tracking-[0.08em] text-navy-300">Transport Management</span>
        </span>
      </Link>

      <nav ref={navRef} aria-label="Main menu" className="nav-scroll min-h-0 flex-1 py-2.5 pl-3 pr-1">
        {NAV.map((g) => {
          const hasActive = g.id === current;
          const open = !g.title || !isCollapsed(g.id);
          return (
            <div key={g.id} data-section={g.id} className={clsx(g.title && 'mt-2.5')}>
              {g.title && (
                <button type="button" onClick={() => toggle(g.id)} aria-expanded={open} disabled={hasActive}
                  className="group flex w-full items-center justify-between rounded-md px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-navy-400 transition-colors hover:text-navy-200 disabled:cursor-default disabled:hover:text-navy-400">
                  {g.title}
                  {!hasActive && <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', !open && '-rotate-90')} aria-hidden />}
                </button>
              )}
              {open && (
                <ul className="mt-0.5 space-y-px">
                  {g.items.map((n) => (
                    <li key={n.to}>
                      <NavLink to={n.to} end={n.end} onClick={onNavigate}
                        className={({ isActive: a }) => clsx(
                          'relative flex h-8 items-center gap-3 rounded-lg px-3 text-[13.5px] font-medium transition-colors',
                          a ? 'bg-white/[0.12] text-white before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r before:bg-sky-300'
                            : 'text-navy-200 hover:bg-white/[0.06] hover:text-white',
                        )}>
                        {({ isActive: a }) => (
                          <>
                            <span className={clsx('[&>svg]:h-[18px] [&>svg]:w-[18px]', a ? 'text-sky-200' : 'text-navy-300')}>{n.icon}</span>
                            <span className="truncate">{n.label}</span>
                            {n.badge === 'alerts' && alertCount > 0 && (
                              <span className={clsx('ml-auto min-w-[1.25rem] rounded-full px-1.5 text-center text-[10.5px] font-semibold leading-5 text-white', urgent ? 'bg-red-500' : 'bg-amber-500')}>
                                {alertCount > 99 ? '99+' : alertCount}
                              </span>
                            )}
                          </>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      <div className="flex shrink-0 items-center gap-2 border-t border-white/[0.08] px-4 py-2.5 text-xs">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-navy-400">GSTIN</span>
        <span className="select-text font-mono tracking-wide text-navy-200">{settings?.gstin ?? '—'}</span>
      </div>
    </div>
  );
}

export function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const alerts = useAlerts();
  const n = alerts.data?.length ?? 0;
  const urgent = !!alerts.data?.some((a) => a.severity === 'high');
  useEffect(() => { setMobileOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMobileOpen(false);
    document.addEventListener('keydown', esc);
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', esc); };
  }, [mobileOpen]);

  return (
    <div className="min-h-dvh lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-navy-950 lg:block">
        <Sidebar alertCount={n} urgent={urgent} />
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-navy-950/50 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl">
            <button className="absolute right-2 top-3.5 z-10 rounded-lg p-2 text-white/70 hover:bg-white/10 hover:text-white" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X className="h-5 w-5" /></button>
            <Sidebar onNavigate={() => setMobileOpen(false)} alertCount={n} urgent={urgent} />
          </aside>
        </div>
      )}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
          <button className="-ml-2 rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
          <GlobalSearch />
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <Link to="/lr/new" className="hidden h-9 items-center gap-1.5 rounded-lg bg-navy-800 px-3 text-sm font-medium text-white shadow-sm transition-colors hover:bg-navy-700 md:inline-flex">
              <Plus className="h-4 w-4" />New LR
            </Link>
            <Link to="/alerts" className="relative rounded-lg p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800" aria-label={`${n} alerts`}>
              <Bell className="h-5 w-5" />
              {n > 0 && <span className={clsx('absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full px-1 text-center text-[10px] font-bold leading-[1.1rem] text-white ring-2 ring-white', urgent ? 'bg-red-600' : 'bg-amber-500')}>{n > 99 ? '99+' : n}</span>}
            </Link>
            <LogoutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1600px] px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:py-7"><CompanySetupNotice /><Outlet /></main>
    </div>
  );
}
