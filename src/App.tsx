import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  AlertStatus,
  AppView,
  AuditLogEntry,
  BarangayConfig,
  BarangayName,
  EvacuationCenter,
  EvacuationVerificationStatus,
  Household,
  HouseholdAccount,
  LogActionType,
  NotificationItem,
  OfficialAccount,
  RESIDENT_STATUS_UPDATE_LIMIT,
  ReliefBatch,
  ReliefDistribution,
} from './types';
import {
  BARANGAY_CONFIG,
} from './data/initialData';
import { playNotificationSound } from './utils/audio';
import { buildAuditLog, normalizeLogId, normalizeLogTimestamp } from './utils/auditLogger';
import { BackendHealthResponse, laravelApi } from './utils/laravelApi';
import { ResidentLoginForm } from './components/ResidentLoginForm';
import { OfficialLoginForm } from './components/OfficialLoginForm';
import { BarangayDashboard } from './components/BarangayDashboard';
import { HouseholdDashboard } from './components/HouseholdDashboard';
import { HouseholdForm } from './components/HouseholdForm';
import { PrintMasterlistModal } from './components/PrintMasterlistModal';
import { CenterCapacityModal } from './components/CenterCapacityModal';
import { ReliefDistributionModal } from './components/ReliefDistributionModal';
import { HouseholdDetailsModal } from './components/HouseholdDetailsModal';
import { AccountsModal } from './components/AccountsModal';
import { ActivityLogsModal } from './components/ActivityLogsModal';
import { ResetPasswordView } from './components/ResetPasswordView';
import { CreateAccountModal } from './components/CreateAccountModal';
import { ManageAccountsModal } from './components/ManageAccountsModal';
import { ProgramFlowModal } from './components/ProgramFlowModal';
import { Home } from 'lucide-react';

// STORAGE_KEYS removed – data now persisted via Laravel API (Supabase)

// Map URL hash or pathname to view
function getViewFromHash(hash: string): AppView {
  const hashClean = hash.replace(/^#\/?/, '').toLowerCase();
  const pathClean = (typeof window !== 'undefined' ? window.location.pathname.replace(/^\//, '') : '').toLowerCase();
  const clean = hashClean || pathClean;

  if (clean.startsWith('reset-password') || clean.startsWith('forgot-password')) {
    return 'reset-password';
  }
  if (clean.startsWith('official-login') || clean.startsWith('official/login') || clean.startsWith('admin-login')) {
    return 'official-login';
  }
  if (clean.startsWith('dashboard') || clean.startsWith('barangay') || clean.startsWith('admin')) {
    return 'barangay-dashboard';
  }
  if (clean.startsWith('resident-login') || clean.startsWith('citizen-login') || clean.startsWith('resident/login')) {
    return 'resident-login';
  }
  // Resident emergency status portal
  if (
    clean.startsWith('household/status') ||
    clean.startsWith('status') ||
    clean.startsWith('citizen/status') ||
    clean.startsWith('resident/status')
  ) {
    return 'household-dashboard';
  }
  if (clean.startsWith('login') || clean.startsWith('auth')) {
    return 'official-login';
  }
  // Household registration form (official access only)
  if (
    clean.startsWith('household/register') ||
    clean.startsWith('households/register') ||
    clean.startsWith('household/form') ||
    clean.startsWith('register') ||
    clean.startsWith('registration') ||
    clean === 'household' ||
    clean === 'households'
  ) {
    return 'household-form';
  }
  // Default to secure official login portal
  return 'official-login';
}

function getStoredOfficialIdentity(): { username: string; barangay: BarangayName } | null {
  try {
    if (
      sessionStorage.getItem('brgy_official_session_active') !== 'true' ||
      !sessionStorage.getItem('barangay_auth_token')
    ) {
      return null;
    }

    const saved = sessionStorage.getItem('brgy_official_session_account');
    if (!saved) return null;

    const account = JSON.parse(saved);
    if (
      account &&
      typeof account.username === 'string' &&
      account.username &&
      (account.barangay === 'Buang' || account.barangay === 'Nagsipit')
    ) {
      return { username: account.username, barangay: account.barangay };
    }
  } catch {
    // Ignore unavailable or malformed session data.
  }
  return null;
}

function getInitialHouseholds(): Household[] {
  try {
    const isResidentSession =
      sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
      Boolean(sessionStorage.getItem('barangay_resident_auth_token'));
    if (isResidentSession) {
      const cached = sessionStorage.getItem('brgy_resident_session_household');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.id) return [parsed];
      }
    }
  } catch {
    // Ignore unavailable or malformed session data.
  }
  return [];
}

const RECENT_HOUSEHOLD_UPDATE_WINDOW_MS = 20_000;

function preserveRecentHouseholdUpdate(
  remoteHousehold: Household,
  localHousehold: Household | undefined,
  updatedAt: number | undefined,
  now: number
): Household {
  if (
    !localHousehold ||
    updatedAt === undefined ||
    now - updatedAt > RECENT_HOUSEHOLD_UPDATE_WINDOW_MS
  ) {
    return remoteHousehold;
  }

  return {
    ...remoteHousehold,
    status: localHousehold.status,
    statusNote: localHousehold.statusNote,
    residentStatusAttempts:
      localHousehold.residentStatusAttempts ?? remoteHousehold.residentStatusAttempts,
    residentEvacuationChoiceUsed:
      localHousehold.residentEvacuationChoiceUsed ?? remoteHousehold.residentEvacuationChoiceUsed,
    evacuationCenterId: localHousehold.evacuationCenterId,
    evacuationVerificationStatus:
      localHousehold.evacuationVerificationStatus ?? remoteHousehold.evacuationVerificationStatus,
    verificationStatus: localHousehold.verificationStatus ?? remoteHousehold.verificationStatus,
    lastStatusUpdate: localHousehold.lastStatusUpdate,
  };
}

export default function App() {
  // Resident sessions may restore their own cached profile; the official roster loads from the backend.
  const [households, setHouseholds] = useState<Household[]>(getInitialHouseholds);

  const [centers, setCenters] = useState<EvacuationCenter[]>([]);

  const [reliefRecords, setReliefRecords] = useState<ReliefDistribution[]>([]);
  const [reliefBatches, setReliefBatches] = useState<ReliefBatch[]>([]);

  // Dynamic live notifications state (starts clean with zero static mock alerts; persisted per authenticated session)
  const [notifications, setNotifications] = useState<NotificationItem[]>(() => {
    try {
      const hasSession =
        (sessionStorage.getItem('brgy_official_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_auth_token'))) ||
        (sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_resident_auth_token')));
      if (!hasSession) return [];
      const saved = sessionStorage.getItem('brgy_drrm_dynamic_notifications');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (n: NotificationItem) => n.type === 'emergency'
          );
        }
      }
    } catch {
      // ignore
    }
    return [];
  });
  const notificationsRef = useRef(notifications);
  notificationsRef.current = notifications;

  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [barangayConfigs, setBarangayConfigs] = useState<Record<BarangayName, BarangayConfig>>(() => {
    try {
      const hasSession =
        (sessionStorage.getItem('brgy_official_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_auth_token'))) ||
        (sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_resident_auth_token')));
      if (hasSession) {
        const cached = sessionStorage.getItem('brgy_configs_cache');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && typeof parsed === 'object') {
            return { ...BARANGAY_CONFIG, ...parsed };
          }
        }
      }
    } catch {
      // ignore
    }
    return BARANGAY_CONFIG;
  });

  const [currentBarangay, setCurrentBarangay] = useState<BarangayName>(
    () => getStoredOfficialIdentity()?.barangay || 'Buang'
  );

  // Live PostgreSQL + Laravel 11 Backend connectivity state
  const [backendStatus, setBackendStatus] = useState<'connected' | 'offline' | 'checking'>('checking');
  const [backendInfo, setBackendInfo] = useState<BackendHealthResponse | null>(null);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const isSyncingRef = useRef<boolean>(false);

  // Official authentication state (session-persisted and strictly verified against active Sanctum token)
  const [isOfficialLoggedIn, setIsOfficialLoggedIn] = useState<boolean>(() => {
    try {
      return (
        sessionStorage.getItem('brgy_official_session_active') === 'true' &&
        Boolean(sessionStorage.getItem('barangay_auth_token'))
      );
    } catch {
      return false;
    }
  });
  // Resident authentication state (session-persisted and strictly verified against active Sanctum token)
  const [isResidentLoggedIn, setIsResidentLoggedIn] = useState<boolean>(() => {
    try {
      return (
        sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
        Boolean(sessionStorage.getItem('barangay_resident_auth_token'))
      );
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!isOfficialLoggedIn && !isResidentLoggedIn) return;
    try {
      sessionStorage.setItem('brgy_drrm_dynamic_notifications', JSON.stringify(notifications));
    } catch {
      // ignore
    }
  }, [notifications, isOfficialLoggedIn, isResidentLoggedIn]);

  // Mutable refs to prevent stale closure race conditions on synchronous hashchange events
  const isOfficialLoggedInRef = useRef<boolean>(isOfficialLoggedIn);
  isOfficialLoggedInRef.current = isOfficialLoggedIn;

  const isResidentLoggedInRef = useRef<boolean>(isResidentLoggedIn);
  isResidentLoggedInRef.current = isResidentLoggedIn;

  // Unique browser tab identifier for cross-tab live synchronization
  const tabIdRef = useRef<string>(Math.random().toString(36).substring(2) + Date.now().toString(36));
  // Deduplication cache for cross-tab sync messages
  const processedSyncIdsRef = useRef<Set<string>>(new Set());
  // Synchronous in-memory deduplication cache for notifications to eliminate double-firing in StrictMode & multi-transport
  const recentNotifsRef = useRef<Map<string, number>>(new Map());
  // Tracks householdIds that were recently updated locally so polling won't overwrite them for 20 seconds.
  const recentlyUpdatedHouseholdsRef = useRef<Map<string, number>>(new Map());

  const [authSecurityNotice, setAuthSecurityNotice] = useState<string | null>(null);
  const [redirectAfterLogin, setRedirectAfterLogin] = useState<AppView | null>(null);

  // URL Hash routing with initial authentication gate
  const [currentView, setCurrentView] = useState<AppView>(() => {
    const rawView = getViewFromHash(typeof window !== 'undefined' ? window.location.hash : '');
    const isInitiallyOfficialLoggedIn =
      typeof window !== 'undefined' &&
      sessionStorage.getItem('brgy_official_session_active') === 'true' &&
      Boolean(sessionStorage.getItem('barangay_auth_token'));
    const isInitiallyResidentLoggedIn =
      typeof window !== 'undefined' &&
      sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
      Boolean(sessionStorage.getItem('barangay_resident_auth_token'));

    // Route guard: Household registration and command dashboard require official authentication first
    if ((rawView === 'household-form' || rawView === 'barangay-dashboard') && !isInitiallyOfficialLoggedIn) {
      if (typeof window !== 'undefined' && window.location.hash !== '#/official-login') {
        window.location.hash = '#/official-login';
      }
      return 'official-login';
    }

    // Resident dashboard requires resident login
    if (rawView === 'household-dashboard' && !isInitiallyResidentLoggedIn) {
      if (typeof window !== 'undefined' && window.location.hash !== '#/resident-login') {
        window.location.hash = '#/resident-login';
      }
      return 'resident-login';
    }

    return rawView;
  });

  const [officialAccounts, setOfficialAccounts] = useState<Record<string, OfficialAccount>>({});

  const [currentOfficial, setCurrentOfficial] = useState<OfficialAccount>(() => {
    try {
      const saved = sessionStorage.getItem('brgy_official_session_account');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.username) return parsed;
      }
    } catch {
      // ignore
    }
    return {
      username: '',
      passwordHash: '',
      barangay: 'Buang',
      officialName: '',
      position: '',
      phone: '',
    };
  });
  const [recoveryUsername, setRecoveryUsername] = useState<string>('');
  const [activeHouseholdId, setActiveHouseholdId] = useState<string>(() => {
    try {
      const saved = sessionStorage.getItem('brgy_resident_session_id');
      if (saved) return saved;
    } catch {
      // ignore
    }
    return '';
  });

  // Active household for resident dashboard
  const activeHousehold =
    households.find((h) => h.id === activeHouseholdId) || households[0] || null;

  useEffect(() => {
    if (!isResidentLoggedIn || !activeHousehold) return;
    try {
      sessionStorage.setItem('brgy_resident_session_household', JSON.stringify(activeHousehold));
    } catch {
      // ignore session cache failures
    }
  }, [activeHousehold, isResidentLoggedIn]);

  const assignedCenter = activeHousehold?.evacuationCenterId
    ? centers.find(
        (center) =>
          center.id === activeHousehold.evacuationCenterId &&
          center.barangay === activeHousehold.barangay
      )
    : undefined;

  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // Global dark mode state (persisted across sessions)
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('brgy_dark_mode') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      if (isDarkMode) {
        document.documentElement.classList.add('dark');
        document.body.classList.add('dark');
        localStorage.setItem('brgy_dark_mode', 'true');
      } else {
        document.documentElement.classList.remove('dark');
        document.body.classList.remove('dark');
        localStorage.setItem('brgy_dark_mode', 'false');
      }
    } catch {
      // ignore
    }
  }, [isDarkMode]);

  // Household resident accounts loaded from backend database
  const [householdAccounts, setHouseholdAccounts] = useState<HouseholdAccount[]>([]);

  // Persistence of household accounts moved to backend; no localStorage sync here.

  // Modals state
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [showCentersModal, setShowCentersModal] = useState(false);
  const [showReliefModal, setShowReliefModal] = useState(false);
  const [reliefPreSelectedHousehold, setReliefPreSelectedHousehold] = useState<Household | undefined>();
  const [showAccountsModal, setShowAccountsModal] = useState(false);
  const [showCreateAccountModal, setShowCreateAccountModal] = useState(false);
  const [showManageAccountModal, setShowManageAccountModal] = useState(false);
  const [showProgramFlowModal, setShowProgramFlowModal] = useState(false);
  const [showLogsModal, setShowLogsModal] = useState(false);
  const [selectedDetailsHousehold, setSelectedDetailsHousehold] = useState<Household | null>(null);
  const [editingHousehold, setEditingHousehold] = useState<Household | null>(null);

  // Handle URL hash changes with strict route protection against bypassing login
  useEffect(() => {
    const handleHashChange = () => {
      const targetView = getViewFromHash(window.location.hash);
      const isOfficialAuth =
        isOfficialLoggedInRef.current ||
        (typeof sessionStorage !== 'undefined' &&
          sessionStorage.getItem('brgy_official_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_auth_token')));
      const isResidentAuth =
        isResidentLoggedInRef.current ||
        (typeof sessionStorage !== 'undefined' &&
          sessionStorage.getItem('brgy_resident_session_active') === 'true' &&
          Boolean(sessionStorage.getItem('barangay_resident_auth_token')));

      // Security Guard: Prevent URL bypass of official login
      if (targetView === 'household-form' && !isOfficialAuth) {
        setAuthSecurityNotice(
          '🔒 Authentication Required: You must log in as an authorized Barangay Official before accessing household registration.'
        );
        setRedirectAfterLogin('household-form');
        setCurrentView('official-login');
        if (window.location.hash !== '#/official-login') {
          window.location.hash = '#/official-login';
        }
        return;
      }

      if (targetView === 'barangay-dashboard' && !isOfficialAuth) {
        setAuthSecurityNotice('🔒 Authentication Required: Please log in to access the Barangay Command Center.');
        setRedirectAfterLogin('barangay-dashboard');
        setCurrentView('official-login');
        if (window.location.hash !== '#/official-login') {
          window.location.hash = '#/official-login';
        }
        return;
      }

      if (targetView === 'household-dashboard' && !isResidentAuth) {
        setCurrentView('resident-login');
        if (window.location.hash !== '#/resident-login') {
          window.location.hash = '#/resident-login';
        }
        return;
      }

      if (targetView === 'reset-password') {
        try {
          const savedRecovery = sessionStorage.getItem('brgy_recovery_username') || '';
          if (savedRecovery) {
            setRecoveryUsername(savedRecovery);
          }
        } catch {
          // ignore
        }
      }

      setCurrentView(targetView);
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Update hash when view changes
  const navigateTo = (view: AppView) => {
    setCurrentView(view);
    const hashMap: Record<AppView, string> = {
      'household-form': '#/household/register',
      'barangay-dashboard': '#/barangay/dashboard',
      'household-dashboard': '#/household/status',
      login: '#/resident-login',
      'resident-login': '#/resident-login',
      'official-login': '#/official-login',
      'reset-password': '#/reset-password',
    };
    if (window.location.hash !== hashMap[view]) {
      window.location.hash = hashMap[view];
    }
  };

  // Clean legacy v1 localStorage items once on mount
  useEffect(() => {
    try {
      localStorage.removeItem('brgy_drrm_households_v1');
      localStorage.removeItem('brgy_drrm_centers_v1');
      localStorage.removeItem('brgy_drrm_relief_v1');
      localStorage.removeItem('brgy_drrm_notifications_v1');
      localStorage.removeItem('brgy_drrm_active_brgy_v1');
      localStorage.removeItem('brgy_drrm_audit_logs_v1');
      localStorage.removeItem('barangay_auth_token');
    } catch (e) {
      console.warn('Storage cleanup error:', e);
    }
  }, []);


  // Official accounts now persisted via Laravel backend; localStorage sync removed

  // Households now persisted via Laravel backend; localStorage sync removed

  // Evacuation centers now persisted via Laravel backend; localStorage sync removed

  // Relief records now persisted via Laravel backend; localStorage sync removed

  // Notifications are transient UI state; persistence handled elsewhere if needed

  // Audit logs are stored in backend; localStorage sync removed

  // Active barangay state is managed in memory; no localStorage persistence required

  // Audit Log helper
  const addAuditLog = useCallback(
    ({
      actionType,
      actorName,
      actorRole,
      barangay,
      target,
      details,
    }: {
      actionType: LogActionType;
      actorName: string;
      actorRole: string;
      barangay: BarangayName;
      target: string;
      details: string;
    }) => {
      const entry = buildAuditLog({
        actionType,
        actorName,
        actorRole,
        barangay,
        target,
        details,
      });

      setAuditLogs((prev) => [entry, ...prev]);

      // Asynchronously sync with Laravel backend PostgreSQL database (official session only)
      if (isOfficialLoggedInRef.current && sessionStorage.getItem('barangay_auth_token')) {
        laravelApi
          .createActivityLog({
            actionType,
            actorName,
            actorRole,
            barangay,
            target,
            details,
          })
          .catch((err) => {
            console.warn('Backend activity log sync note:', err);
          });
      }
    },
    []
  );

  // Recalculate Evacuation Center assigned counts whenever households change (official view has full barangay roster)
  useEffect(() => {
    if (!isOfficialLoggedIn) return;
    setCenters((prevCenters) =>
      prevCenters.map((center) => {
        const assigned = households.filter(
          (h) =>
            h.barangay === center.barangay &&
            h.status === 'MODERATE' &&
            h.evacuationVerificationStatus === 'Verified' &&
            h.evacuationCenterId === center.id
        ).length;
        return { ...center, assignedCount: assigned };
      })
    );
  }, [households, isOfficialLoggedIn]);

  // Notification helper with synchronous and stateful duplicate prevention
  const addNotification = useCallback(
    (
      title: string,
      message: string,
      barangay: BarangayName,
      type: 'emergency' | 'moderate' | 'safe' | 'info',
      householdId?: string,
      householdName?: string
    ) => {
      // Only EMERGENCY (red / needs to evacuate) alerts belong in Live Incident Stream
      if (type !== 'emergency') {
        return;
      }

      const now = Date.now();
      const trimmedMsg = message.trim();

      // 1. Synchronous Ref Deduplication (Instantly blocks React 18 StrictMode double runs and dual transports)
      // Key includes type so different status changes for same household are NOT blocked
      const primaryKey = householdId
        ? `hh_${householdId}_${type}`
        : `notif_${barangay}_${type}_${trimmedMsg}`;

      const lastFired = recentNotifsRef.current.get(primaryKey);
      if (lastFired && now - lastFired < 2500) {
        return;
      }

      // Track by message signature as well (2.5s window)
      const msgKey = householdId ? `hh_msg_${householdId}_${trimmedMsg}` : `msg_${barangay}_${trimmedMsg}`;
      const lastMsgFired = recentNotifsRef.current.get(msgKey);
      if (lastMsgFired && now - lastMsgFired < 2500) {
        return;
      }

      const alreadyInFeed = notificationsRef.current.slice(0, 10).some((n) => {
        if (householdId) {
          return n.householdId === householdId && n.type === type && n.message.trim() === trimmedMsg;
        }
        return n.message.trim() === trimmedMsg && n.type === type;
      });

      recentNotifsRef.current.set(primaryKey, now);
      recentNotifsRef.current.set(msgKey, now);

      // Keep cache small
      if (recentNotifsRef.current.size > 150) {
        const threshold = now - 30000;
        for (const [k, v] of recentNotifsRef.current.entries()) {
          if (v < threshold) recentNotifsRef.current.delete(k);
        }
      }

      let added = false;
      setNotifications((prev) => {
        // Prevent duplicate notification if identical notification already exists within the last 10 entries
        const recentSlice = prev.slice(0, 10);
        const alreadyExists = recentSlice.some((n) => {
          // Same household + same type + same message = true duplicate
          if (householdId && n.householdId === householdId && n.type === type && n.message.trim() === trimmedMsg) {
            return true;
          }
          // Same message + same type (broadcast-level dedup)
          if (!householdId && n.message.trim() === trimmedMsg && n.type === type) {
            return true;
          }
          return false;
        });

        if (alreadyExists) {
          return prev;
        }

        added = true;
        const newNotif: NotificationItem = {
          id: 'notif-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
          title,
          message: trimmedMsg,
          barangay,
          type,
          timestamp: new Date().toISOString(),
          read: false,
          householdId,
          householdName,
        };

        // When a household updates status, replace any older notifications for this household
        // so that a single person never has duplicate or conflicting alerts (e.g. Critical Alert AND Safe at the same time)
        const cleanPrev = prev.filter((n) => {
          if (householdId && n.householdId === householdId) return false;
          if (householdName && n.householdName && n.householdName.toLowerCase().trim() === householdName.toLowerCase().trim()) return false;
          return true;
        });
        return [newNotif, ...cleanPrev];
      });

      if (soundEnabled && !alreadyInFeed) {
        playNotificationSound(type);
      }
    },
    [soundEnabled]
  );

  // Refs for logout handlers so syncWithBackend can terminate stale/unauthorized sessions safely
  const handleOfficialLogoutRef = useRef<(isAutoLogout?: boolean) => void>(() => { });
  const handleResidentLogoutRef = useRef<(isAutoLogout?: boolean) => void>(() => { });

  // Bidirectional Synchronization with Laravel 11 Backend & PostgreSQL (strictly authenticated)
  const syncWithBackend = useCallback(
    async (silent = false, targetBarangay?: BarangayName) => {
      const isOfficial = isOfficialLoggedInRef.current && Boolean(sessionStorage.getItem('barangay_auth_token'));
      const isResident = isResidentLoggedInRef.current && Boolean(sessionStorage.getItem('barangay_resident_auth_token'));
      if (!isOfficial && !isResident) return;

      if (isSyncingRef.current) return;
      isSyncingRef.current = true;
      setIsSyncing(true);
      try {
        const activeBarangay = targetBarangay || currentBarangay;

        if (isOfficial) {
          const fetchOfficialResource = async <T,>(
            label: string,
            fetch: () => Promise<T>,
            apply: (data: T) => void
          ) => {
            try {
              const data = await fetch();
              if (isOfficialLoggedInRef.current) {
                apply(data);
              }
            } catch (err) {
              if (err instanceof Error && err.message === 'UNAUTHORIZED') {
                if (isOfficialLoggedInRef.current) {
                  handleOfficialLogoutRef.current(false);
                }
                return;
              }
              console.warn(`Failed to fetch ${label}:`, err);
            }
          };

          const healthRequest = () =>
            laravelApi.checkHealth().then((health) => {
              if (!isOfficialLoggedInRef.current) return;
              setBackendStatus(health.connected ? 'connected' : 'offline');
              setBackendInfo(health);
              if (health.connected && !silent) {
                addNotification(
                  '🔗 Backend Database Synced',
                  `Connected to PostgreSQL (Supabase). Master records for Barangay ${activeBarangay} synchronized.`,
                  activeBarangay,
                  'info'
                );
              }
            });

          await fetchOfficialResource(
            'remote households',
            () => laravelApi.getHouseholds({ barangay: activeBarangay }),
            (remoteHouseholds) => {
              if (!Array.isArray(remoteHouseholds)) return;
              setHouseholds((prev) => {
                if (!prev || prev.length === 0) return remoteHouseholds;
                const now = Date.now();
                return remoteHouseholds.map((remoteH) => {
                  const recentTs = recentlyUpdatedHouseholdsRef.current.get(remoteH.id);
                  if (recentTs && now - recentTs < 20000) {
                    const localH = prev.find((h) => h.id === remoteH.id);
                    if (localH) {
                      return {
                        ...remoteH,
                        status: localH.status,
                        statusNote: localH.statusNote,
                        lastStatusUpdate: localH.lastStatusUpdate,
                        verificationStatus: localH.verificationStatus || remoteH.verificationStatus,
                      };
                    }
                  }
                  return remoteH;
                });
              });

              const activeIncidents = remoteHouseholds.filter(
                (h) => h.barangay === activeBarangay && h.status === 'EMERGENCY'
              );
              setNotifications((prev) => {
                const updated = prev.filter((n) => n.type === 'emergency');
                activeIncidents.forEach((h) => {
                  const hasAlert = updated.some(
                    (n) => n.householdId === h.id || (n.householdName && n.householdName === h.headOfFamily)
                  );
                  if (!hasAlert) {
                    updated.unshift({
                      id: `notif-dyn-${h.id}`,
                      title: `🚨 NEED EVACUATE Alert: ${h.headOfFamily}`,
                      message: `${h.headOfFamily} (${h.purok}, Brgy. ${h.barangay}): "${h.statusNote || 'Urgent evacuation assistance requested'}"`,
                      barangay: h.barangay,
                      type: 'emergency',
                      timestamp: h.lastStatusUpdate || new Date().toISOString(),
                      read: false,
                      householdId: h.id,
                      householdName: h.headOfFamily,
                    });
                  }
                });
                return updated;
              });
            }
          );
          if (!isOfficialLoggedInRef.current) return;

          await Promise.all([
            fetchOfficialResource('remote centers', () => laravelApi.getEvacuationCenters(activeBarangay), setCenters),
            fetchOfficialResource(
              'remote relief',
              () => laravelApi.getReliefDistributions(activeBarangay),
              setReliefRecords
            ),
            fetchOfficialResource(
              'remote relief batches',
              () => laravelApi.getReliefBatches(activeBarangay),
              (batches) => {
                setReliefBatches((prev) => [
                  ...batches,
                  ...prev.filter((batch) => !batches.some((remoteBatch) => remoteBatch.id === batch.id)),
                ]);
              }
            ),
            fetchOfficialResource('remote logs', () => laravelApi.getActivityLogs(activeBarangay), setAuditLogs),
            fetchOfficialResource('remote officials', () => laravelApi.getOfficials(activeBarangay), (remoteOfficials) => {
              if (Array.isArray(remoteOfficials) && remoteOfficials.length > 0) {
                setOfficialAccounts((prev) => {
                  const updated = { ...prev };
                  remoteOfficials.forEach((acc) => {
                    const key = `acc_${acc.username.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
                    updated[key] = acc;
                    if (acc.barangay === 'Buang' && !updated.Buang) updated.Buang = acc;
                    if (acc.barangay === 'Nagsipit' && !updated.Nagsipit) updated.Nagsipit = acc;
                  });
                  return updated;
                });
              }
            }),
            fetchOfficialResource(
              'remote household accounts',
              () => laravelApi.getHouseholdAccounts(activeBarangay),
              (remoteHouseholdAccounts) => {
                if (Array.isArray(remoteHouseholdAccounts)) {
                  setHouseholdAccounts(remoteHouseholdAccounts);
                }
              }
            ),
            fetchOfficialResource('remote barangay configs', () => laravelApi.getBarangayConfigs(), (remoteConfigs) => {
              if (remoteConfigs && typeof remoteConfigs === 'object' && Object.keys(remoteConfigs).length > 0) {
                setBarangayConfigs((prev) => {
                  const merged = { ...prev, ...remoteConfigs };
                  try {
                    sessionStorage.setItem('brgy_configs_cache', JSON.stringify(merged));
                  } catch {
                    // ignore
                  }
                  return merged;
                });
              }
            }),
          ]);
          void healthRequest();
        } else if (isResident) {
          // Resident session: fetch ONLY the resident's own household, barangay evacuation centers, and configs
          try {
            const remoteHouseholds = await laravelApi.getHouseholds();
            if (Array.isArray(remoteHouseholds)) {
              setHouseholds((prev) =>
                remoteHouseholds.map((remoteHousehold) =>
                  preserveRecentHouseholdUpdate(
                    remoteHousehold,
                    prev.find((household) => household.id === remoteHousehold.id),
                    recentlyUpdatedHouseholdsRef.current.get(remoteHousehold.id),
                    Date.now()
                  )
                )
              );
              if (remoteHouseholds[0]?.barangay) {
                setCurrentBarangay(remoteHouseholds[0].barangay);
              }
            }
          } catch (err) {
            if (err instanceof Error && err.message === 'UNAUTHORIZED') {
              handleResidentLogoutRef.current(false);
              return;
            }
            console.warn('Failed to fetch resident household:', err);
          }

          try {
            const remoteCenters = await laravelApi.getEvacuationCenters(activeBarangay);
            if (Array.isArray(remoteCenters)) {
              setCenters(remoteCenters);
            }
          } catch (err) {
            console.warn('Failed to fetch remote centers:', err);
          }

          try {
            const remoteConfigs = await laravelApi.getBarangayConfigs();
            if (remoteConfigs && typeof remoteConfigs === 'object' && Object.keys(remoteConfigs).length > 0) {
              setBarangayConfigs((prev) => ({
                ...prev,
                ...remoteConfigs,
              }));
            }
          } catch (err) {
            console.warn('Failed to fetch remote barangay configs:', err);
          }
        }
      } catch (err) {
        console.warn('Backend sync failed, running in offline cache mode:', err);
        setBackendStatus('offline');
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
      }
    },
    [addNotification, currentBarangay]
  );

  // Synchronize ONLY after official or resident authentication, and whenever active barangay changes
  useEffect(() => {
    if (!isOfficialLoggedIn && !isResidentLoggedIn) return;
    syncWithBackend(true, currentBarangay);
  }, [isOfficialLoggedIn, isResidentLoggedIn, currentBarangay, syncWithBackend]);

  useEffect(() => {
    if (currentView !== 'household-dashboard' || !isResidentLoggedIn || !activeHousehold) return;

    let isActive = true;
    let isRefreshing = false;
    const refreshResidentHousehold = async () => {
      if (!isActive || isRefreshing) return;
      isRefreshing = true;
      try {
        const remoteHouseholds = await laravelApi.getHouseholds();
        if (!isActive || !remoteHouseholds[0]) return;

        setHouseholds((prev) =>
          remoteHouseholds.map((remoteHousehold) =>
            preserveRecentHouseholdUpdate(
              remoteHousehold,
              prev.find((household) => household.id === remoteHousehold.id),
              recentlyUpdatedHouseholdsRef.current.get(remoteHousehold.id),
              Date.now()
            )
          )
        );
        setCurrentBarangay(remoteHouseholds[0].barangay);
      } catch (error) {
        if (error instanceof Error && error.message === 'UNAUTHORIZED') {
          handleResidentLogoutRef.current(false);
          return;
        }
        console.warn('Failed to refresh resident status:', error);
      } finally {
        isRefreshing = false;
      }
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshResidentHousehold();
      }
    };

    void refreshResidentHousehold();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      isActive = false;
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [
    activeHousehold?.id,
    activeHousehold?.barangay,
    barangayConfigs[activeHousehold?.barangay || currentBarangay]?.residentCenterChangeUnlocked,
    currentView,
    isResidentLoggedIn,
  ]);

  // Handler for applying real-time status synchronization from resident actions across tabs / devices
  const applyHouseholdStatusSync = useCallback(
    (
      householdId: string,
      status: AlertStatus,
      note?: string,
      evacuationCenterId?: string,
      evacuationVerificationStatus?: EvacuationVerificationStatus
    ) => {
      const nowIso = new Date().toISOString().replace('T', ' ').substring(0, 19);
      let changedTarget: Household | null = null;

      // Protect this household from background polling overwrites across tabs
      recentlyUpdatedHouseholdsRef.current.set(householdId, Date.now());

      setHouseholds((prev) => {
        const target = prev.find((h) => h.id === householdId);
        if (!target) return prev;

        const nextCenterId =
          evacuationCenterId !== undefined ? (evacuationCenterId || undefined) : target.evacuationCenterId;

        // Skip redundant update if already identical
        if (
          target.status === status &&
          (note === undefined || target.statusNote === note) &&
          target.evacuationCenterId === nextCenterId &&
          (evacuationVerificationStatus === undefined ||
            target.evacuationVerificationStatus === evacuationVerificationStatus)
        ) {
          return prev;
        }

        changedTarget = target;
        const effectiveNote =
          note !== undefined
            ? note
            : status === 'SAFE'
              ? 'Safe at home • All clear'
              : status === 'EMERGENCY'
                ? 'Urgent evacuation assistance requested'
                : 'Evacuated to shelter / safe zone';

        const updated: Household = {
          ...target,
          status,
          statusNote: effectiveNote,
          residentEvacuationChoiceUsed:
            status === 'MODERATE' ? true : target.residentEvacuationChoiceUsed,
          evacuationCenterId: nextCenterId,
          evacuationVerificationStatus:
            evacuationVerificationStatus ??
            (status === 'MODERATE' ? target.evacuationVerificationStatus || 'Pending' : 'Not Reported'),
          lastStatusUpdate: nowIso,
        };

        return prev.map((h) => (h.id === householdId ? updated : h));
      });

      // Side effects (notifications & logs) executed ONCE outside setState
      if (changedTarget) {
        const target: Household = changedTarget;
        const effectiveNote =
          note !== undefined
            ? note
            : status === 'SAFE'
              ? 'Safe at home • All clear'
              : status === 'EMERGENCY'
                ? 'Urgent evacuation assistance requested'
                : 'Evacuated to shelter / safe zone';

        if (status === 'EMERGENCY') {
          const msg = `${target.headOfFamily} (${target.purok}, Brgy. ${target.barangay}): "${effectiveNote}"`;
          addNotification(
            `🚨 NEED EVACUATE Alert: ${target.headOfFamily}`,
            msg,
            target.barangay,
            'emergency',
            target.id,
            target.headOfFamily
          );
        } else {
          // Clear any previous EMERGENCY notification once household is Evacuated or Safe
          setNotifications((prev) =>
            prev.filter(
              (n) =>
                n.householdId !== target.id &&
                (!n.householdName || n.householdName.toLowerCase().trim() !== target.headOfFamily.toLowerCase().trim())
            )
          );
        }

        addAuditLog({
          actionType: 'STATUS_CHANGE',
          actorName: target.headOfFamily,
          actorRole: 'Resident (Self-Reported)',
          barangay: target.barangay,
          target: `Household #${target.id} (${target.headOfFamily})`,
          details: `Live resident self-report: alert status updated to "${status}". Note: ${note || 'Status updated via citizen portal.'}`,
        });
      }
    },
    [addNotification, addAuditLog]
  );

  // Handler for applying mass broadcast updates across tabs
  const applyBroadcastStatusSync = useCallback(
    (barangay: BarangayName, status: AlertStatus, note: string) => {
      const nowIso = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const nowMs = Date.now();

      setHouseholds((prev) =>
        prev.map((h) => {
          if (h.barangay.toLowerCase() === barangay.toLowerCase()) {
            recentlyUpdatedHouseholdsRef.current.set(h.id, nowMs);
            return {
              ...h,
              status,
              statusNote: note,
              residentEvacuationChoiceUsed:
                status === 'MODERATE' ? true : h.residentEvacuationChoiceUsed,
              lastStatusUpdate: nowIso,
            };
          }
          return h;
        })
      );

      if (status === 'EMERGENCY') {
        addNotification(
          '🚨 MANDATORY EVACUATION ORDER ISSUED',
          `Command Center issued an official "Need evacuate" alert to all residents in Barangay ${barangay}. Emergency teams deployed.`,
          barangay,
          'emergency'
        );
      } else {
        addNotification(
          '✅ ALL HOUSEHOLDS MARKED SAFE',
          `All-clear status recorded for all households in Barangay ${barangay}.`,
          barangay,
          'safe'
        );
      }
    },
    [addNotification]
  );

  // Cross-tab real-time sync listeners (BroadcastChannel + Storage event with deduplication)
  useEffect(() => {
    const handleSyncMessage = (data: any) => {
      if (!data || data.sourceTabId === tabIdRef.current) return;

      // Deduplicate sync messages that arrive via both BroadcastChannel and Storage
      if (data.syncId) {
        if (processedSyncIdsRef.current.has(data.syncId)) return;
        processedSyncIdsRef.current.add(data.syncId);
        if (processedSyncIdsRef.current.size > 200) {
          const first = processedSyncIdsRef.current.values().next().value;
          if (first) processedSyncIdsRef.current.delete(first);
        }
      }

      if (data.type === 'HOUSEHOLD_STATUS_UPDATED') {
        applyHouseholdStatusSync(
          data.householdId,
          data.status,
          data.note,
          data.evacuationCenterId,
          data.evacuationVerificationStatus
        );
      } else if (data.type === 'BROADCAST_STATUS_UPDATED') {
        applyBroadcastStatusSync(data.barangay, data.status, data.note);
      } else if (data.type === 'BARANGAY_CONFIG_UPDATED' && data.barangay && data.updates) {
        setBarangayConfigs((prev) => ({
          ...prev,
          [data.barangay]: {
            ...prev[data.barangay as BarangayName],
            ...data.updates,
          },
        }));
        if (isResidentLoggedInRef.current && data.updates.residentCenterChangeUnlocked === true) {
          setHouseholds((prev) =>
            prev.map((household) =>
              household.barangay === data.barangay
                ? {
                    ...household,
                    residentStatusAttempts: 0,
                    residentEvacuationChoiceUsed: false,
                  }
                : household
            )
          );
          void syncWithBackend(true, data.barangay as BarangayName);
        }
      }
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('brgy_status_live_sync');
        bc.onmessage = (event) => {
          handleSyncMessage(event.data);
        };
      }
    } catch {
      // ignore
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'brgy_status_live_sync' && event.newValue) {
        try {
          const data = JSON.parse(event.newValue);
          handleSyncMessage(data);
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('storage', handleStorage);

    return () => {
      if (bc) bc.close();
      window.removeEventListener('storage', handleStorage);
    };
  }, [applyHouseholdStatusSync, applyBroadcastStatusSync, syncWithBackend]);

  // Periodic background polling to sync live resident statuses from the PostgreSQL database
  useEffect(() => {
    if (currentView !== 'barangay-dashboard' && currentView !== 'household-dashboard') return;
    if (!isOfficialLoggedIn && !isResidentLoggedIn) return;

    let isPolling = false;
    const interval = setInterval(async () => {
      if (isSyncingRef.current || isPolling) return;
      isPolling = true;
      try {
        const remoteHouseholds = await laravelApi.getHouseholds({ barangay: currentBarangay });
        if (Array.isArray(remoteHouseholds)) {
          const changedList: Household[] = [];
          const now = Date.now();

          // Clean up stale "recently updated" entries (older than 20s)
          for (const [id, ts] of recentlyUpdatedHouseholdsRef.current.entries()) {
            if (now - ts > RECENT_HOUSEHOLD_UPDATE_WINDOW_MS) recentlyUpdatedHouseholdsRef.current.delete(id);
          }

          if (remoteHouseholds.length === 0 && isOfficialLoggedInRef.current) {
            setHouseholds([]);
          } else if (remoteHouseholds.length > 0 && isResidentLoggedInRef.current) {
            setHouseholds((prev) =>
              remoteHouseholds.map((remoteHousehold) =>
                preserveRecentHouseholdUpdate(
                  remoteHousehold,
                  prev.find((household) => household.id === remoteHousehold.id),
                  recentlyUpdatedHouseholdsRef.current.get(remoteHousehold.id),
                  now
                )
              )
            );
          } else if (remoteHouseholds.length > 0) {
            setHouseholds((prev) => {
              if (prev.length === 0) {
                return remoteHouseholds;
              }

              let hasChanged = false;
              const updated = prev.map((localH) => {
                const remoteH = remoteHouseholds.find((rh) => rh.id === localH.id);

                // GUARD: If this household was updated locally/sync within the last 20s,
                // do NOT let stale backend data overwrite the local change.
                if (recentlyUpdatedHouseholdsRef.current.has(localH.id)) {
                  if (
                    remoteH &&
                    (remoteH.residentStatusAttempts !== localH.residentStatusAttempts ||
                      remoteH.residentEvacuationChoiceUsed !== localH.residentEvacuationChoiceUsed)
                  ) {
                    hasChanged = true;
                  }
                  return {
                    ...localH,
                    residentStatusAttempts:
                      remoteH?.residentStatusAttempts ?? localH.residentStatusAttempts,
                    residentEvacuationChoiceUsed:
                      remoteH?.residentEvacuationChoiceUsed ?? localH.residentEvacuationChoiceUsed,
                  };
                }

                if (
                  remoteH &&
                  (remoteH.status !== localH.status ||
                    remoteH.evacuationCenterId !== localH.evacuationCenterId ||
                    remoteH.statusNote !== localH.statusNote ||
                    remoteH.residentStatusAttempts !== localH.residentStatusAttempts ||
                    remoteH.residentEvacuationChoiceUsed !== localH.residentEvacuationChoiceUsed)
                ) {
                  hasChanged = true;
                  if (remoteH.status !== localH.status || remoteH.evacuationCenterId !== localH.evacuationCenterId) {
                    changedList.push(remoteH);
                  }
                  return { ...localH, ...remoteH };
                }
                // Only merge non-status fields from remote — preserve local status
                return remoteH ? { ...localH, ...remoteH, status: localH.status } : localH;
              });

              const existingIds = new Set(prev.map((household) => household.id));
              const newHouseholds = remoteHouseholds.filter((household) => !existingIds.has(household.id));
              return hasChanged || newHouseholds.length > 0 ? [...updated, ...newHouseholds] : prev;
            });
          }

          // Trigger notifications ONLY for EMERGENCY (red) status changes
          if (currentView === 'barangay-dashboard') {
            for (const remoteH of changedList) {
              if (recentlyUpdatedHouseholdsRef.current.has(remoteH.id)) {
                continue;
              }
              if (remoteH.status === 'EMERGENCY') {
                const noteText = remoteH.statusNote
                  ? `${remoteH.headOfFamily} (${remoteH.purok}, Brgy. ${remoteH.barangay}): "${remoteH.statusNote}"`
                  : `${remoteH.headOfFamily} updated status to EMERGENCY (${remoteH.purok}, Brgy. ${remoteH.barangay})`;

                addNotification(
                  `🚨 NEED EVACUATE Alert: ${remoteH.headOfFamily}`,
                  noteText,
                  remoteH.barangay,
                  'emergency',
                  remoteH.id,
                  remoteH.headOfFamily
                );
              } else {
                setNotifications((prev) =>
                  prev.filter(
                    (n) =>
                      n.householdId !== remoteH.id &&
                      (!n.householdName || n.householdName.toLowerCase().trim() !== remoteH.headOfFamily.toLowerCase().trim())
                  )
                );
              }
            }
          }
          // Keep evacuation center occupancy counts live across both dashboards
          try {
            const remoteCenters = await laravelApi.getEvacuationCenters(currentBarangay);
            if (Array.isArray(remoteCenters)) {
              if (isOfficialLoggedInRef.current) {
                setCenters(
                  remoteCenters.map((center) => {
                    const localAssigned = remoteHouseholds.filter(
                      (h) =>
                        h.barangay === center.barangay &&
                        h.evacuationCenterId === center.id &&
                        h.status === 'MODERATE' &&
                        h.evacuationVerificationStatus === 'Verified'
                    ).length;
                    return { ...center, assignedCount: localAssigned };
                  })
                );
              } else {
                setCenters(remoteCenters);
              }
            }
          } catch {
            // ignore minor center polling hiccup
          }

          // Keep barangay hotline / config live across official & resident dashboards
          try {
            const remoteConfigs = await laravelApi.getBarangayConfigs();
            if (remoteConfigs && typeof remoteConfigs === 'object' && Object.keys(remoteConfigs).length > 0) {
              setBarangayConfigs((prev) => {
                const merged = { ...prev, ...remoteConfigs };
                try {
                  sessionStorage.setItem('brgy_configs_cache', JSON.stringify(merged));
                } catch {
                  // ignore
                }
                return merged;
              });
            }
          } catch {
            // ignore minor config polling hiccup
          }
        }
      } catch {
        // Silent fail on minor network hiccup during polling
      } finally {
        isPolling = false;
      }
    }, 4000);

    return () => clearInterval(interval);
  }, [currentView, currentBarangay, addNotification]);

  // Handlers for Official Login
  const handleOfficialLogin = (account: OfficialAccount) => {
    isOfficialLoggedInRef.current = true;
    setIsOfficialLoggedIn(true);
    try {
      sessionStorage.setItem('brgy_official_session_active', 'true');
      sessionStorage.setItem('brgy_official_session_account', JSON.stringify(account));
      sessionStorage.setItem('brgy_last_active_time', Date.now().toString());
    } catch (e) {
      console.warn('Session save error:', e);
    }
    setCurrentOfficial(account);
    setCurrentBarangay(account.barangay);
    setAuthSecurityNotice(null);

    void syncWithBackend(true, account.barangay);

    addAuditLog({
      actionType: 'LOGIN',
      actorName: account.officialName,
      actorRole: account.position,
      barangay: account.barangay,
      target: 'Official Command Session',
      details: `Official authenticated into Barangay ${account.barangay} command console.`,
    });

    if (redirectAfterLogin === 'household-form') {
      setRedirectAfterLogin(null);
      navigateTo('household-form');
    } else {
      setRedirectAfterLogin(null);
      navigateTo('barangay-dashboard');
    }
    if (soundEnabled) playNotificationSound('info');
  };

  // Official Logout Handler
  const handleOfficialLogout = useCallback(
    (isAutoLogout = false) => {
      if (isAutoLogout) {
        addAuditLog({
          actionType: 'LOGOUT',
          actorName: currentOfficial.officialName || 'Barangay Official',
          actorRole: currentOfficial.position || 'Official',
          barangay: currentBarangay,
          target: 'Official Command Session',
          details: `Official session automatically logged out after 15 minutes of system inactivity.`,
        });
      }

      isOfficialLoggedInRef.current = false;
      setIsOfficialLoggedIn(false);
      laravelApi.logout().catch(() => { });

      try {
        sessionStorage.removeItem('brgy_official_session_active');
        sessionStorage.removeItem('brgy_official_session_account');
        sessionStorage.removeItem('brgy_last_active_time');
        sessionStorage.removeItem('brgy_drrm_dynamic_notifications');
        sessionStorage.removeItem('brgy_resident_session_household');
        sessionStorage.removeItem('brgy_configs_cache');
      } catch {
        // ignore
      }
      // Purge all sensitive operational state from memory
      setHouseholds([]);
      setCenters([]);
      setReliefRecords([]);
      setReliefBatches([]);
      setAuditLogs([]);
      setOfficialAccounts({});
      setHouseholdAccounts([]);
      setNotifications([]);
      setCurrentOfficial({
        username: '',
        passwordHash: '',
        barangay: 'Buang',
        officialName: '',
        position: '',
        phone: '',
      });
      setRedirectAfterLogin(null);
      setShowAccountsModal(false);
      setShowCreateAccountModal(false);
      setShowManageAccountModal(false);
      setShowProgramFlowModal(false);
      setShowLogsModal(false);
      setShowPrintModal(false);
      setShowCentersModal(false);
      setShowReliefModal(false);
      setSelectedDetailsHousehold(null);
      setEditingHousehold(null);

      if (isAutoLogout) {
        setAuthSecurityNotice(
          '⏱️ Session Expired: You were automatically logged out due to 15 minutes of inactivity to protect official data.'
        );
        if (soundEnabled) playNotificationSound('moderate');
      } else {
        setAuthSecurityNotice(null);
      }
      navigateTo('official-login');
    },
    [currentOfficial, currentBarangay, soundEnabled, addAuditLog]
  );

  // Resident Logout Handler
  const handleResidentLogout = useCallback((_isAutoLogout = false) => {
    isResidentLoggedInRef.current = false;
    setIsResidentLoggedIn(false);
    laravelApi.logout().catch(() => { });
    try {
      sessionStorage.removeItem('brgy_resident_session_active');
      sessionStorage.removeItem('brgy_resident_session_id');
      sessionStorage.removeItem('brgy_resident_session_household');
      sessionStorage.removeItem('brgy_last_active_time');
      sessionStorage.removeItem('brgy_drrm_dynamic_notifications');
      sessionStorage.removeItem('brgy_configs_cache');
    } catch {
      // ignore
    }
    setHouseholds([]);
    setCenters([]);
    setReliefRecords([]);
    setReliefBatches([]);
    setAuditLogs([]);
    setOfficialAccounts({});
    setHouseholdAccounts([]);
    setNotifications([]);
    setActiveHouseholdId('');
    navigateTo('resident-login');
  }, []);

  handleOfficialLogoutRef.current = handleOfficialLogout;
  handleResidentLogoutRef.current = handleResidentLogout;

  // 15-minute system inactivity auto-logout (15 minutes = 900,000 ms)
  const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
  const lastActivityRef = useRef<number>(Date.now());

  useEffect(() => {
    if (!isOfficialLoggedIn && !isResidentLoggedIn) {
      return;
    }

    lastActivityRef.current = Date.now();
    try {
      sessionStorage.setItem('brgy_last_active_time', Date.now().toString());
    } catch {
      // ignore
    }

    let lastThrottle = 0;
    const recordUserActivity = () => {
      const now = Date.now();
      // Throttle recording to once every 2 seconds to avoid CPU overhead
      if (now - lastThrottle > 2000) {
        lastThrottle = now;
        lastActivityRef.current = now;
        try {
          sessionStorage.setItem('brgy_last_active_time', now.toString());
        } catch {
          // ignore
        }
      }
    };

    const checkInactivityTimeout = () => {
      const now = Date.now();
      let lastActive = lastActivityRef.current;
      try {
        const stored = sessionStorage.getItem('brgy_last_active_time');
        if (stored) {
          const parsed = parseInt(stored, 10);
          if (!isNaN(parsed) && parsed > lastActive) {
            lastActive = parsed;
            lastActivityRef.current = parsed;
          }
        }
      } catch {
        // ignore
      }

      if (now - lastActive >= INACTIVITY_TIMEOUT_MS) {
        if (isOfficialLoggedInRef.current) {
          handleOfficialLogout(true);
        } else if (isResidentLoggedInRef.current) {
          handleResidentLogout(true);
        }
      }
    };

    const events: (keyof WindowEventMap)[] = [
      'mousedown',
      'mousemove',
      'keydown',
      'scroll',
      'touchstart',
      'click',
      'wheel',
    ];

    events.forEach((evt) => {
      window.addEventListener(evt, recordUserActivity, { passive: true });
    });

    // Check periodically every 10 seconds
    const timerId = window.setInterval(checkInactivityTimeout, 10000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkInactivityTimeout();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      events.forEach((evt) => {
        window.removeEventListener(evt, recordUserActivity);
      });
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [isOfficialLoggedIn, isResidentLoggedIn, handleOfficialLogout, handleResidentLogout]);

  // Handlers for Password Reset via Gmail OTP
  const handleResetOfficialPassword = (username: string, _newPassword: string, resolvedOfficial?: OfficialAccount) => {
    const account: OfficialAccount = resolvedOfficial
      ? { ...resolvedOfficial, passwordHash: '' }
      : {
        username: username.trim(),
        passwordHash: '',
        barangay: currentBarangay,
        officialName: 'Barangay Official',
        position: 'DRRM Officer',
        phone: '',
      };

    // Immediately grant console access with Sanctum token issued by backend
    isOfficialLoggedInRef.current = true;
    setIsOfficialLoggedIn(true);
    try {
      sessionStorage.setItem('brgy_official_session_active', 'true');
      sessionStorage.setItem('brgy_official_session_account', JSON.stringify(account));
      sessionStorage.setItem('brgy_last_active_time', Date.now().toString());
    } catch (e) {
      console.warn('Session save error:', e);
    }
    setCurrentOfficial(account);
    setCurrentBarangay(account.barangay);
    setAuthSecurityNotice(null);

    addAuditLog({
      actionType: 'PASSWORD_RESET',
      actorName: account.officialName,
      actorRole: account.position,
      barangay: account.barangay,
      target: `Official Credentials (${account.username})`,
      details: `Password securely updated via 2-step verification. Immediate console access granted.`,
    });

    addNotification(
      '🔐 Password Reset Successful',
      `Official credentials for ${account.username} were updated in backend database. Access unlocked.`,
      account.barangay,
      'info'
    );

    if (redirectAfterLogin === 'household-form') {
      setRedirectAfterLogin(null);
      navigateTo('household-form');
    } else {
      setRedirectAfterLogin(null);
      navigateTo('barangay-dashboard');
    }
    if (soundEnabled) playNotificationSound('info');
  };

  // Create new official account for current barangay
  const handleCreateOfficialAccount = (newAccount: OfficialAccount) => {
    const primaryHeadUsername = (officialAccounts[currentBarangay]?.username || '').toLowerCase();
    const isCurrentOfficialPrimary =
      (primaryHeadUsername && currentOfficial.username.toLowerCase() === primaryHeadUsername) ||
      currentOfficial.position.toLowerCase().includes('punong barangay') ||
      currentOfficial.position.toLowerCase().includes('chief');

    if (!isCurrentOfficialPrimary) {
      addNotification(
        '⚠️ Access Denied',
        'Only the Primary DRRM Head has administrative authorization to create official accounts.',
        currentBarangay,
        'emergency'
      );
      return;
    }

    const accountKey = `acc_${newAccount.username.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
    const updatedAccounts: Record<string, OfficialAccount> = {
      ...officialAccounts,
      [accountKey]: newAccount,
    };

    // Persist to backend first
    (async () => {
      try {
        await laravelApi.createOfficialAccount({
          username: newAccount.username,
          password: newAccount.passwordHash,
          barangay: newAccount.barangay,
          officialName: newAccount.officialName,
          position: newAccount.position,
          phone: newAccount.phone,
          email: newAccount.email,
        });
        // Backend succeeded – update UI state
        setOfficialAccounts(updatedAccounts);
        addAuditLog({
          actionType: 'CREATE',
          actorName: currentOfficial.officialName,
          actorRole: currentOfficial.position,
          barangay: newAccount.barangay,
          target: `Official Account (${newAccount.username})`,
          details: `Created new official command staff account for ${newAccount.officialName} (${newAccount.position}) in Barangay ${newAccount.barangay}.`,
        });
        addNotification(
          '👤 New Official Account Created',
          `Account "${newAccount.username}" created for ${newAccount.officialName} in Barangay ${newAccount.barangay}.`,
          newAccount.barangay,
          'info'
        );
        if (soundEnabled) playNotificationSound('info');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        addNotification(
          '⚠️ Official Account Creation Failed',
          message,
          currentBarangay,
          'emergency'
        );
        console.warn('Backend official account creation error:', err);
      }
    })();
  };

  // Update registered official account (profile, password, security questions)
  const handleUpdateOfficialAccount = (accountKey: string, updatedAccount: OfficialAccount) => {
    const primaryHeadUsername = (officialAccounts[currentBarangay]?.username || '').toLowerCase();
    const isCurrentOfficialPrimary =
      (primaryHeadUsername && currentOfficial.username.toLowerCase() === primaryHeadUsername) ||
      currentOfficial.position.toLowerCase().includes('punong barangay') ||
      currentOfficial.position.toLowerCase().includes('chief');

    // Non-primary personnel can ONLY update their own personal account
    if (!isCurrentOfficialPrimary && currentOfficial.username.toLowerCase() !== updatedAccount.username.toLowerCase()) {
      addNotification(
        '⚠️ Access Denied',
        'Only the Primary DRRM Head has administrative authority to modify other official accounts.',
        currentBarangay,
        'emergency'
      );
      return;
    }

    const updatedAccounts: Record<string, OfficialAccount> = {
      ...officialAccounts,
      [accountKey]: updatedAccount,
    };
    if (officialAccounts[updatedAccount.barangay]?.username.toLowerCase() === updatedAccount.username.toLowerCase()) {
      updatedAccounts[updatedAccount.barangay] = updatedAccount;
    }

    setOfficialAccounts(updatedAccounts);
    try {
      // Updated official accounts persisted via backend; no localStorage sync.
    } catch (e) {
      console.warn('Storage save error:', e);
    }

    // If currently logged in as this account, keep session in sync
    if (currentOfficial.username.toLowerCase() === updatedAccount.username.toLowerCase()) {
      setCurrentOfficial(updatedAccount);
    }

    const previousAccount = officialAccounts[accountKey];
    const isExplicitPasswordChange = Boolean(
      updatedAccount.passwordHash &&
      updatedAccount.passwordHash.trim().length >= 6 &&
      updatedAccount.passwordHash !== '••••••••'
    );
    const isPasswordChange =
      isExplicitPasswordChange ||
      (previousAccount && previousAccount.passwordHash && previousAccount.passwordHash !== updatedAccount.passwordHash);

    addAuditLog({
      actionType: isPasswordChange ? 'PASSWORD_RESET' : 'EDIT',
      actorName: currentOfficial.officialName,
      actorRole: currentOfficial.position,
      barangay: updatedAccount.barangay,
      target: `Official Account (@${updatedAccount.username})`,
      details: isPasswordChange
        ? `Security credential / password updated for @${updatedAccount.username} (${updatedAccount.officialName}).`
        : `Profile details updated for ${updatedAccount.officialName} (${updatedAccount.position}).`,
    });

    if (soundEnabled) playNotificationSound('info');

    // Automatically persist official account updates to PostgreSQL database
    laravelApi
      .updateOfficialAccount(
        updatedAccount.username,
        {
          officialName: updatedAccount.officialName,
          position: updatedAccount.position,
          phone: updatedAccount.phone,
          email: updatedAccount.email,
          password: isExplicitPasswordChange ? updatedAccount.passwordHash : undefined,
        },
        {
          name: currentOfficial?.officialName,
          role: currentOfficial?.position,
        }
      )
      .catch((err) => {
        console.warn('Backend official account update note:', err);
      });
  };

  // Delete registered official account
  const handleDeleteOfficialAccount = (accountKey: string, username: string) => {
    const primaryHeadUsername = (officialAccounts[currentBarangay]?.username || '').toLowerCase();
    const isCurrentOfficialPrimary =
      (primaryHeadUsername && currentOfficial.username.toLowerCase() === primaryHeadUsername) ||
      currentOfficial.position.toLowerCase().includes('punong barangay') ||
      currentOfficial.position.toLowerCase().includes('chief');

    if (!isCurrentOfficialPrimary) {
      addNotification(
        '⚠️ Access Denied',
        'Only the Primary DRRM Head has administrative authority to delete registered official accounts.',
        currentBarangay,
        'emergency'
      );
      return;
    }

    if (accountKey === 'Buang' || accountKey === 'Nagsipit') {
      return; // Protect primary accounts
    }

    const targetAccount = officialAccounts[accountKey];
    const { [accountKey]: removed, ...rest } = officialAccounts;

    setOfficialAccounts(rest);
    try {
      // Official accounts update persisted via backend; no localStorage sync.
    } catch (e) {
      console.warn('Storage save error:', e);
    }

    addAuditLog({
      actionType: 'DELETE',
      actorName: currentOfficial.officialName,
      actorRole: currentOfficial.position,
      barangay: currentBarangay,
      target: `Official Account (@${username})`,
      details: `Permanently removed registered account @${username} (${targetAccount?.officialName || 'Staff'}) from Barangay ${currentBarangay}.`,
    });

    addNotification(
      '🗑️ Official Account Removed',
      `Registered account @${username} was removed from Barangay ${currentBarangay}.`,
      currentBarangay,
      'info'
    );

    if (soundEnabled) playNotificationSound('info');

    // Automatically persist deletion to PostgreSQL database
    laravelApi
      .deleteOfficialAccount(username, {
        name: currentOfficial?.officialName,
        role: currentOfficial?.position,
      })
      .catch((err) => {
        console.warn('Backend official account deletion note:', err);
      });
  };

  // Handlers for Household Portal
  const handleHouseholdLogin = (householdId: string, householdObj?: Household | null) => {
    setActiveHouseholdId(householdId);
    try {
      sessionStorage.setItem('brgy_resident_session_active', 'true');
      sessionStorage.setItem('brgy_resident_session_id', householdId);
      sessionStorage.setItem('brgy_last_active_time', Date.now().toString());
    } catch (e) {
      console.warn('Resident session save error:', e);
    }
    const hh = householdObj || households.find((h) => h.id === householdId);
    if (householdObj) {
      setHouseholds([householdObj]);
      try {
        sessionStorage.setItem('brgy_resident_session_household', JSON.stringify(householdObj));
      } catch {
        // ignore
      }
    }
    if (hh) {
      setCurrentBarangay(hh.barangay);
    }
    isResidentLoggedInRef.current = true;
    setIsResidentLoggedIn(true);
    navigateTo('household-dashboard');
    if (soundEnabled) playNotificationSound('info');
  };

  // Handle Household Status Update
  const handleUpdateHouseholdStatus = (
    householdId: string,
    status: AlertStatus,
    note?: string,
    evacuationCenterId?: string,
    evacuationVerificationStatus?: EvacuationVerificationStatus
  ) => {
    const nowIso = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const targetHousehold = households.find((household) => household.id === householdId);
    const resolvedCenterForSync =
      evacuationCenterId !== undefined
        ? evacuationCenterId || ''
        : status !== 'MODERATE' || !isOfficialLoggedIn
          ? ''
          : targetHousehold?.evacuationCenterId || '';

    // Immediately protect this household from polling overwrites for the next 10 seconds
    recentlyUpdatedHouseholdsRef.current.set(householdId, Date.now());

    const effectiveNote =
      note !== undefined
        ? note
        : status === 'SAFE'
          ? 'Safe at home • All clear'
          : status === 'EMERGENCY'
            ? 'Urgent evacuation assistance requested'
            : 'Evacuated to shelter / safe zone';

    setHouseholds((prev) => {
      const target = prev.find((h) => h.id === householdId);
      if (!target) return prev;
      const resolvedCenterId = resolvedCenterForSync || undefined;
      const nextEvacuationVerificationStatus =
        evacuationVerificationStatus ??
        (status === 'MODERATE'
          ? isOfficialLoggedIn && target.status === 'MODERATE'
            ? target.evacuationVerificationStatus || 'Pending'
            : 'Pending'
          : 'Not Reported');

      const updated: Household = {
        ...target,
        status,
        statusNote: effectiveNote,
        residentStatusAttempts: isOfficialLoggedIn
          ? target.residentStatusAttempts
          : Math.min(
              RESIDENT_STATUS_UPDATE_LIMIT,
              (target.residentStatusAttempts ?? 0) + 1
            ),
        residentEvacuationChoiceUsed:
          status === 'MODERATE' ? true : target.residentEvacuationChoiceUsed,
        evacuationCenterId: resolvedCenterId,
        evacuationVerificationStatus: nextEvacuationVerificationStatus,
        lastStatusUpdate: nowIso,
        ...(status === 'SAFE' ? { verificationStatus: 'Verified' as const } : {}),
      };

      return prev.map((h) => (h.id === householdId ? updated : h));
    });

    const hh = targetHousehold;

    if (hh) {
      const msg = `${hh.headOfFamily} (${hh.purok}, Brgy. ${hh.barangay}): "${effectiveNote}"`;

      // Only show Live Incident Stream notifications for EMERGENCY (red) alerts
      if (status === 'EMERGENCY') {
        addNotification(
          `🚨 NEED EVACUATE Alert: ${hh.headOfFamily}`,
          msg,
          hh.barangay,
          'emergency',
          hh.id,
          hh.headOfFamily
        );
      } else {
        setNotifications((prev) =>
          prev.filter(
            (n) =>
              n.householdId !== hh.id &&
              (!n.householdName || n.householdName.toLowerCase().trim() !== hh.headOfFamily.toLowerCase().trim())
          )
        );
      }

      addAuditLog({
        actionType: 'STATUS_CHANGE',
        actorName: isOfficialLoggedIn && currentOfficial.officialName ? currentOfficial.officialName : hh.headOfFamily,
        actorRole: isOfficialLoggedIn && currentOfficial.position ? currentOfficial.position : 'Resident (Self-Reported)',
        barangay: hh.barangay,
        target: `Household #${hh.id} (${hh.headOfFamily})`,
        details: `Alert status updated to "${status}" in ${hh.purok}. Note: ${effectiveNote}`,
      });
    }

    // 1. Instant cross-tab BroadcastChannel sync to Barangay Dashboard with unique syncId
    const syncId = `sync_${householdId}_${status}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    processedSyncIdsRef.current.add(syncId);

    const syncData = {
      syncId,
      type: 'HOUSEHOLD_STATUS_UPDATED',
      householdId,
      status,
      note: effectiveNote,
      evacuationCenterId: resolvedCenterForSync,
      evacuationVerificationStatus:
        evacuationVerificationStatus ??
        (status === 'MODERATE'
          ? isOfficialLoggedIn && hh?.status === 'MODERATE'
            ? hh.evacuationVerificationStatus || 'Pending'
            : 'Pending'
          : 'Not Reported'),
      sourceTabId: tabIdRef.current,
      timestamp: Date.now(),
    };

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('brgy_status_live_sync');
        bc.postMessage(syncData);
        bc.close();
      }
    } catch {
      // ignore
    }

    // 2. Cross-tab storage event fallback (fires in all other open tabs/windows)
    try {
      localStorage.setItem('brgy_status_live_sync', JSON.stringify(syncData));
    } catch {
      // ignore
    }

    // 3. Asynchronously synchronize status update with Laravel backend database
    const targetHH = hh || households.find((h) => h.id === householdId);
    laravelApi
      .updateHouseholdStatus(
        householdId,
        status,
        effectiveNote,
        resolvedCenterForSync,
        {
          name: isOfficialLoggedIn && currentOfficial.officialName ? currentOfficial.officialName : (targetHH?.headOfFamily || 'Resident'),
          role: isOfficialLoggedIn && currentOfficial.position ? currentOfficial.position : 'Resident (Self-Reported)',
        },
        status === 'SAFE' ? 'Verified' : undefined,
        isOfficialLoggedIn
          ? evacuationVerificationStatus ??
            (status === 'MODERATE'
              ? hh?.status === 'MODERATE'
                ? hh.evacuationVerificationStatus || 'Pending'
                : 'Pending'
              : 'Not Reported')
          : undefined
      )
      .then((savedHH) => {
        if (savedHH) {
          recentlyUpdatedHouseholdsRef.current.set(savedHH.id, Date.now());
          setHouseholds((prev) =>
            prev.map((h) => {
              if (h.id === savedHH.id) {
                // Keep the locally updated status, note, and center assignment to guarantee no revert race condition
                return {
                  ...h,
                  ...savedHH,
                  status: h.status,
                  statusNote: h.statusNote,
                  evacuationCenterId: h.evacuationCenterId,
                  evacuationVerificationStatus: h.evacuationVerificationStatus,
                  verificationStatus: h.verificationStatus || savedHH.verificationStatus,
                };
              }
              return h;
            })
          );
          laravelApi
            .getEvacuationCenters(savedHH.barangay)
            .then((remoteCenters) => {
              if (Array.isArray(remoteCenters)) {
                setCenters(remoteCenters);
              }
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        console.warn('Backend household status sync note:', err);
      });
  };

  // Directive: Broadcast Need Evacuate to all households in current barangay
  const handleBroadcastMustEvacuate = () => {
    const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const nowMs = Date.now();

    // Protect all households in active barangay from polling overwrites
    setHouseholds((prev) => {
      const updated = prev.map((h) => {
        if (h.barangay.toLowerCase() === currentBarangay.toLowerCase()) {
          recentlyUpdatedHouseholdsRef.current.set(h.id, nowMs);
          return {
            ...h,
            status: 'EMERGENCY' as AlertStatus,
            statusNote: '🚨 Need evacuate: Immediate evacuation directive issued by Barangay DRRM Command',
            lastStatusUpdate: now,
          };
        }
        return h;
      });

      return updated;
    });

    // Broadcast across open tabs with deduplication ID
    const syncId = `broadcast_${currentBarangay}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    processedSyncIdsRef.current.add(syncId);

    const broadcastData = {
      syncId,
      type: 'BROADCAST_STATUS_UPDATED',
      barangay: currentBarangay,
      status: 'EMERGENCY' as AlertStatus,
      note: '🚨 Need evacuate: Immediate evacuation directive issued by Barangay DRRM Command',
      sourceTabId: tabIdRef.current,
      timestamp: Date.now(),
    };

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('brgy_status_live_sync');
        bc.postMessage(broadcastData);
        bc.close();
      }
      localStorage.setItem('brgy_status_live_sync', JSON.stringify(broadcastData));
    } catch {
      // ignore
    }

    addAuditLog({
      actionType: 'STATUS_CHANGE',
      actorName: currentOfficial ? currentOfficial.officialName : 'DRRM Operations Head',
      actorRole: currentOfficial ? currentOfficial.position : 'Command Center',
      barangay: currentBarangay,
      target: `All Residents of Barangay ${currentBarangay}`,
      details: `Command Center clicked "Need evacuate" button. All household records set to NEED EVACUATE directive.`,
    });

    addNotification(
      '🚨 MANDATORY EVACUATION ORDER ISSUED',
      `Command Center issued an official "Need evacuate" alert to all residents in Barangay ${currentBarangay}. Emergency teams deployed.`,
      currentBarangay,
      'emergency'
    );

    // Asynchronously broadcast to Laravel backend
    laravelApi
      .broadcastStatus(
        currentBarangay,
        'EMERGENCY',
        '🚨 Need evacuate: Immediate evacuation directive issued by Barangay DRRM Command',
        {
          name: currentOfficial ? currentOfficial.officialName : 'DRRM Operations Head',
          role: currentOfficial ? currentOfficial.position : 'Command Center',
        }
      )
      .catch((err) => {
        console.warn('Backend broadcast status sync note:', err);
      });

    if (soundEnabled) playNotificationSound('emergency');
  };

  // Directive: Mark all household directory records as Safe
  const handleSafeAllHouseholds = () => {
    const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const nowMs = Date.now();

    setHouseholds((prev) => {
      const updated = prev.map((h) => {
        if (h.barangay.toLowerCase() === currentBarangay.toLowerCase()) {
          recentlyUpdatedHouseholdsRef.current.set(h.id, nowMs);
          return {
            ...h,
            status: 'SAFE' as AlertStatus,
            statusNote: 'All Clear: Marked Safe by Barangay DRRM Official',
            verificationStatus: 'Verified' as const,
            lastStatusUpdate: now,
          };
        }
        return h;
      });

      return updated;
    });

    // Broadcast across open tabs with deduplication ID
    const syncId = `broadcast_safe_${currentBarangay}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    processedSyncIdsRef.current.add(syncId);

    const safeBroadcastData = {
      syncId,
      type: 'BROADCAST_STATUS_UPDATED',
      barangay: currentBarangay,
      status: 'SAFE' as AlertStatus,
      note: 'All Clear: Marked Safe by Barangay DRRM Official',
      sourceTabId: tabIdRef.current,
      timestamp: Date.now(),
    };

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('brgy_status_live_sync');
        bc.postMessage(safeBroadcastData);
        bc.close();
      }
      localStorage.setItem('brgy_status_live_sync', JSON.stringify(safeBroadcastData));
    } catch {
      // ignore
    }

    addAuditLog({
      actionType: 'STATUS_CHANGE',
      actorName: currentOfficial ? currentOfficial.officialName : 'DRRM Operations Head',
      actorRole: currentOfficial ? currentOfficial.position : 'Command Center',
      barangay: currentBarangay,
      target: `All Household Directory Records (Barangay ${currentBarangay})`,
      details: `Command Center issued an "All Safe" directive. All household directory records in Barangay ${currentBarangay} set to Safe.`,
    });

    addNotification(
      '✅ ALL HOUSEHOLDS MARKED SAFE',
      `All-clear status recorded for all households in Barangay ${currentBarangay}.`,
      currentBarangay,
      'safe'
    );

    // Asynchronously broadcast all clear to Laravel backend
    laravelApi
      .broadcastStatus(
        currentBarangay,
        'SAFE',
        'All Clear: Marked Safe by Barangay DRRM Official',
        {
          name: currentOfficial ? currentOfficial.officialName : 'DRRM Operations Head',
          role: currentOfficial ? currentOfficial.position : 'Command Center',
        }
      )
      .catch((err) => {
        console.warn('Backend safe broadcast sync note:', err);
      });

    if (soundEnabled) playNotificationSound('info');
  };

  // Handle Assigning Center
  const handleAssignCenter = (householdId: string, centerId: string | undefined) => {
    setHouseholds((prev) =>
      prev.map((h) => {
        if (h.id === householdId) {
          const center = centers.find((c) => c.id === centerId);
          if (centerId && center) {
            addNotification(
              `🏢 Evacuation Center Assigned`,
              `${h.headOfFamily} assigned to ${center.name} (${center.purok})`,
              h.barangay,
              'info',
              h.id,
              h.headOfFamily
            );

            addAuditLog({
              actionType: 'CENTER_ASSIGNED',
              actorName: currentOfficial.officialName,
              actorRole: currentOfficial.position,
              barangay: h.barangay,
              target: `Household #${h.id} (${h.headOfFamily})`,
              details: `Assigned designated shelter: "${center.name}" (${center.purok}, Brgy. ${center.barangay}).`,
            });
          }
          return { ...h, evacuationCenterId: centerId };
        }
        return h;
      })
    );

    if (selectedDetailsHousehold && selectedDetailsHousehold.id === householdId) {
      setSelectedDetailsHousehold((prev) => (prev ? { ...prev, evacuationCenterId: centerId } : null));
    }

    // Asynchronously sync center assignment with Laravel backend
    if (centerId) {
      laravelApi
        .assignHouseholdToCenter(centerId, householdId, {
          name: currentOfficial?.officialName,
          role: currentOfficial?.position,
        })
        .catch((err) => {
          console.warn('Backend center assignment sync note:', err);
        });
    } else {
      laravelApi
        .updateHouseholdStatus(householdId, 'SAFE', undefined, '', {
          name: currentOfficial?.officialName,
          role: currentOfficial?.position,
        })
        .catch((err) => {
          console.warn('Backend center unassign sync note:', err);
        });
    }
  };

  // Toggle Verification
  const handleToggleVerification = (householdId: string) => {
    setHouseholds((prev) =>
      prev.map((h) => {
        if (h.id === householdId) {
          const nextStatus = h.verificationStatus === 'Verified' ? 'Pending' : 'Verified';

          addAuditLog({
            actionType: 'VERIFICATION_TOGGLE',
            actorName: currentOfficial.officialName,
            actorRole: currentOfficial.position,
            barangay: h.barangay,
            target: `Household #${h.id} (${h.headOfFamily})`,
            details: `Changed verification status to "${nextStatus}".`,
          });

          // Sync verification status to Laravel API
          laravelApi
            .updateHousehold(h.id, { verificationStatus: nextStatus }, {
              name: currentOfficial?.officialName,
              role: currentOfficial?.position,
            })
            .catch((err) => {
              console.warn('Backend verification sync note:', err);
            });

          return { ...h, verificationStatus: nextStatus };
        }
        return h;
      })
    );

    if (selectedDetailsHousehold && selectedDetailsHousehold.id === householdId) {
      setSelectedDetailsHousehold((prev) =>
        prev
          ? {
            ...prev,
            verificationStatus: prev.verificationStatus === 'Verified' ? 'Pending' : 'Verified',
          }
          : null
      );
    }
  };

  // Delete Household Record
  const handleDeleteHousehold = (householdId: string) => {
    const targetHH = households.find((h) => h.id === householdId);
    if (targetHH) {
      addAuditLog({
        actionType: 'DELETE',
        actorName: currentOfficial.officialName,
        actorRole: currentOfficial.position,
        barangay: targetHH.barangay,
        target: `Household #${targetHH.id} (${targetHH.headOfFamily})`,
        details: `Deleted household registration from database (${targetHH.purok}, ${targetHH.numberOfMembers} family members).`,
      });

      // Asynchronously delete household in Laravel backend
      laravelApi
        .deleteHousehold(householdId, {
          name: currentOfficial?.officialName,
          role: currentOfficial?.position,
        })
        .catch((err) => {
          console.warn('Backend household deletion note:', err);
        });
    }

    setHouseholds((prev) => prev.filter((h) => h.id !== householdId));
    if (selectedDetailsHousehold?.id === householdId) {
      setSelectedDetailsHousehold(null);
    }
  };

  // Save or Create Household from Form (Submitted directly to Barangay Command Center database)
  const handleSaveHousehold = async (householdData: Household, waitForBackend = false): Promise<void> => {
    // Protect newly registered/updated household from polling race conditions
    recentlyUpdatedHouseholdsRef.current.set(householdData.id, Date.now());

    const existingIndex = households.findIndex((h) => h.id === householdData.id);
    let updatedList: Household[];
    const isEdit = existingIndex >= 0;

    if (isEdit) {
      updatedList = [...households];
      updatedList[existingIndex] = householdData;
    } else {
      // Check if duplicate household already exists
      const isDuplicate = households.some(
        (h) =>
          h.id !== householdData.id &&
          h.barangay === householdData.barangay &&
          h.headOfFamily.trim().toLowerCase() === householdData.headOfFamily.trim().toLowerCase() &&
          (h.contactNumber.trim() === householdData.contactNumber.trim() ||
            h.completeAddress.trim().toLowerCase() === householdData.completeAddress.trim().toLowerCase())
      );
      if (isDuplicate) {
        updatedList = households.map((h) =>
          h.barangay === householdData.barangay &&
            h.headOfFamily.trim().toLowerCase() === householdData.headOfFamily.trim().toLowerCase()
            ? { ...householdData, id: h.id }
            : h
        );
      } else {
        updatedList = [householdData, ...households];
      }
    }

    if (householdData.status === 'EMERGENCY') {
      addNotification(
        `🚨 EMERGENCY EVACUATION: ${householdData.headOfFamily}`,
        `New submission from ${householdData.purok}, Brgy. ${householdData.barangay} (${householdData.numberOfMembers} members). Status: ${householdData.status}`,
        householdData.barangay,
        'emergency',
        householdData.id,
        householdData.headOfFamily
      );
    }

    addAuditLog({
      actionType: isEdit ? 'EDIT' : 'CREATE',
      actorName: currentOfficial ? currentOfficial.officialName : householdData.headOfFamily,
      actorRole: currentOfficial ? currentOfficial.position : 'Resident Registrant',
      barangay: householdData.barangay,
      target: `Household #${householdData.id} (${householdData.headOfFamily})`,
      details: isEdit
        ? `Updated household masterlist entry (${householdData.numberOfMembers} members, ${householdData.purok}, Status: ${householdData.status}).`
        : `Created new masterlist profile for ${householdData.headOfFamily} with ${householdData.numberOfMembers} members in ${householdData.purok}.`,
    });

    const persistence = isEdit
      ? laravelApi.updateHousehold(householdData.id, householdData, {
          name: currentOfficial ? currentOfficial.officialName : householdData.headOfFamily,
          role: currentOfficial ? currentOfficial.position : 'Resident Registrant',
        })
      : laravelApi.createHousehold(householdData, {
          name: currentOfficial ? currentOfficial.officialName : householdData.headOfFamily,
          role: currentOfficial ? currentOfficial.position : 'Resident Registrant',
        })
    if (waitForBackend) {
      try {
        await persistence;
      } catch (err) {
        console.warn(isEdit ? 'Backend household update note:' : 'Backend household creation note:', err);
        throw err;
      }
    } else {
      persistence.catch((err) => {
        console.warn(isEdit ? 'Backend household update note:' : 'Backend household creation note:', err);
      });
    }

    setHouseholds(updatedList);
    setActiveHouseholdId(householdData.id);
    setCurrentBarangay(householdData.barangay);
  };

  // Handle Resident Account Creation (WITHOUT Auto-Login: saves data and redirects to household/register)
  const handleCreateHouseholdAccount = async (savedHH: Household, account: HouseholdAccount) => {
    // Persist the household first so the resident token always resolves to a profile.
    await handleSaveHousehold(savedHH, true);

    const resolvedAccount = await laravelApi.createHouseholdAccount({
        email: account.email,
        password: account.passwordHash,
        householdId: savedHH.id,
        headOfFamily: savedHH.headOfFamily,
        barangay: savedHH.barangay,
        contactNumber: savedHH.contactNumber,
      });

    // 3. Add account to registered household accounts state
    setHouseholdAccounts((prev) => {
      const filtered = prev.filter((a) => a.email !== resolvedAccount.email && a.householdId !== resolvedAccount.householdId);
      const updated = [resolvedAccount, ...filtered];
      try {
        // Household accounts update persisted via backend; no localStorage sync.
      } catch (e) {
        console.warn('Storage save error:', e);
      }
      return updated;
    });

    // 3. Record audit logs for account creation
    addAuditLog({
      actionType: 'CREATE',
      actorName: isOfficialLoggedIn ? currentOfficial.officialName : savedHH.headOfFamily,
      actorRole: isOfficialLoggedIn ? 'Barangay Official' : 'Resident Registrant',
      barangay: savedHH.barangay,
      target: `Household #${savedHH.id} (${account.email})`,
      details: `Created new resident account with password protection for ${savedHH.headOfFamily} in ${savedHH.purok}, Brgy. ${savedHH.barangay}.`,
    });

    // 4. Notify & play sound
    addNotification(
      `🎉 Household Account Created!`,
      `Resident account for ${savedHH.headOfFamily} (${account.email}) has been created successfully.`,
      savedHH.barangay,
      'safe',
      savedHH.id,
      savedHH.headOfFamily
    );

    if (soundEnabled) playNotificationSound('safe');

    // 5. DO NOT AUTO-LOGIN! Keep isResidentLoggedIn as false.
    // The form shows the success state and resets itself for the next registration.
  };

  // Add Evacuation Center
  const handleSaveCenter = (newCenter: EvacuationCenter) => {
    setCenters((prev) => [...prev, newCenter]);
    addNotification(
      `🏢 New Evacuation Center Added`,
      `${newCenter.name} (${newCenter.capacityFamilies} capacity) opened in Brgy. ${newCenter.barangay}`,
      newCenter.barangay,
      'info'
    );

    addAuditLog({
      actionType: 'CREATE',
      actorName: currentOfficial.officialName,
      actorRole: currentOfficial.position,
      barangay: newCenter.barangay,
      target: `Evacuation Center: ${newCenter.name}`,
      details: `Added new designated evacuation facility in ${newCenter.purok} with capacity of ${newCenter.capacityFamilies} families.`,
    });

    // Automatically save new evacuation center to PostgreSQL database
    laravelApi
      .createEvacuationCenter(newCenter, {
        name: currentOfficial?.officialName,
        role: currentOfficial?.position,
      })
      .catch((err) => {
        console.warn('Backend evacuation center creation note:', err);
      });
  };

  // Delete Evacuation Center
  const handleDeleteCenter = (centerId: string) => {
    const centerToDelete = centers.find((c) => c.id === centerId);
    if (!centerToDelete) return;

    // Safety check: protect default Barangay Hall
    if (centerToDelete.name.trim().toLowerCase() === 'barangay hall') {
      return;
    }

    // Unassign any households assigned to this center
    setHouseholds((prev) =>
      prev.map((h) =>
        h.evacuationCenterId === centerId
          ? { ...h, evacuationCenterId: undefined }
          : h
      )
    );

    setCenters((prev) => prev.filter((c) => c.id !== centerId));

    addNotification(
      `🏢 Evacuation Center Removed`,
      `${centerToDelete.name} was removed from Brgy. ${centerToDelete.barangay}`,
      centerToDelete.barangay,
      'info'
    );

    addAuditLog({
      actionType: 'DELETE',
      actorName: currentOfficial.officialName,
      actorRole: currentOfficial.position,
      barangay: centerToDelete.barangay,
      target: `Evacuation Center: ${centerToDelete.name}`,
      details: `Deleted evacuation center in ${centerToDelete.purok}. Any assigned households were released to unassigned status.`,
    });

    // Automatically delete evacuation center from PostgreSQL database
    laravelApi
      .deleteEvacuationCenter(centerId, {
        name: currentOfficial?.officialName,
        role: currentOfficial?.position,
      })
      .catch((err) => {
        console.warn('Backend evacuation center deletion note:', err);
      });
  };

  // Add Relief Record
  const handleAddRelief = async (relief: ReliefDistribution): Promise<ReliefDistribution> => {
    if (!relief.batchId) {
      throw new Error('Select a relief batch before recording this distribution.');
    }

    const savedRelief = await laravelApi.createReliefDistribution({
      householdId: relief.householdId,
      batchId: relief.batchId,
      item: relief.item,
      qty: relief.qty,
      location: relief.location,
      officerName: relief.officerName || (currentOfficial ? currentOfficial.officialName : 'Relief Operations Officer'),
      notes: relief.notes,
    });
    setReliefRecords((prev) => [savedRelief, ...prev.filter((record) => record.id !== savedRelief.id)]);
    addNotification(
      `📦 Relief Pack Distributed`,
      `Issued "${savedRelief.item}" to ${savedRelief.recipientName} at ${savedRelief.location}`,
      savedRelief.barangay,
      'info'
    );

    addAuditLog({
      actionType: 'RELIEF_DISTRIBUTED',
      actorName: savedRelief.officerName || currentOfficial.officialName,
      actorRole: currentOfficial.position,
      barangay: savedRelief.barangay,
      target: `Recipient: ${savedRelief.recipientName}`,
      details: `Distributed ${savedRelief.qty} of "${savedRelief.item}" at ${savedRelief.location} (${savedRelief.purok}) in batch "${savedRelief.batchName}".`,
    });

    return savedRelief;
  };

  const handleCreateReliefBatch = async (name: string, barangay: BarangayName): Promise<ReliefBatch> => {
    const batch = await laravelApi.createReliefBatch({ name, barangay });
    setReliefBatches((prev) => [batch, ...prev.filter((existing) => existing.id !== batch.id)]);
    return batch;
  };

  // Update Barangay Config (Hotline, Lead Officer, etc.)
  const handleUpdateBarangayConfig = async (brgy: BarangayName, updates: Partial<BarangayConfig>) => {
    const optimisticResidentLock = updates.residentCenterChangeUnlocked;
    const previousResidentLock = barangayConfigs[brgy]?.residentCenterChangeUnlocked ?? false;
    if (optimisticResidentLock !== undefined) {
      setBarangayConfigs((prev) => ({
        ...prev,
        [brgy]: {
          ...prev[brgy],
          residentCenterChangeUnlocked: optimisticResidentLock,
        },
      }));
    }

    let savedConfig: BarangayConfig;
    try {
      savedConfig = await laravelApi.updateBarangayConfig(brgy, updates, {
        name: currentOfficial ? currentOfficial.officialName : undefined,
        role: currentOfficial ? currentOfficial.position : undefined,
      });
    } catch (error) {
      if (optimisticResidentLock !== undefined) {
        setBarangayConfigs((prev) => ({
          ...prev,
          [brgy]: {
            ...prev[brgy],
            residentCenterChangeUnlocked: previousResidentLock,
          },
        }));
      }
      throw error;
    }

    setBarangayConfigs((prev) => {
      const updated = {
        ...prev,
        [brgy]: {
          ...prev[brgy],
          ...savedConfig,
        },
      };
      try {
        sessionStorage.setItem('brgy_configs_cache', JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });

    if (updates.residentCenterChangeUnlocked === true) {
      setHouseholds((prev) =>
        prev.map((household) =>
          household.barangay === brgy
            ? {
                ...household,
                residentStatusAttempts: 0,
                residentEvacuationChoiceUsed: false,
              }
            : household
        )
      );
    }

    // Update local audit log UI immediately (backend BarangayConfigController::update records the DB audit log)
    const entry = buildAuditLog({
      actionType: 'CONFIG_UPDATE',
      actorName: currentOfficial ? currentOfficial.officialName : 'DRRM Admin',
      actorRole: currentOfficial ? currentOfficial.position : 'DRRM Official',
      barangay: brgy,
      target: `Brgy. ${brgy} DRRM Configuration`,
      details: `Updated Barangay ${brgy} configuration: ${JSON.stringify(updates)}`,
    });
    setAuditLogs((prev) => [entry, ...prev]);

    // Cross-tab BroadcastChannel & storage sync for barangay config updates
    const configSyncData = {
      syncId: `cfg_${brgy}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      type: 'BARANGAY_CONFIG_UPDATED',
      barangay: brgy,
      updates,
      sourceTabId: tabIdRef.current,
      timestamp: Date.now(),
    };
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('brgy_status_live_sync');
        bc.postMessage(configSyncData);
        bc.close();
      }
      localStorage.setItem('brgy_status_live_sync', JSON.stringify(configSyncData));
    } catch {
      // ignore
    }

  };

  return (
    <div className={`min-h-screen font-sans flex flex-col transition-colors duration-200 ${isDarkMode ? 'dark bg-[#080c14] text-slate-100' : 'bg-slate-100 text-slate-900'}`}>
      {/* Main View Area */}
      <main className="flex-1 flex flex-col">
        {currentView === 'reset-password' && (
          <ResetPasswordView
            initialUsername={recoveryUsername}
            onResetSuccess={handleResetOfficialPassword}
            onBackToLogin={() => navigateTo('official-login')}
          />
        )}

        {currentView === 'barangay-dashboard' && (
          isOfficialLoggedIn ? (
            <BarangayDashboard
              currentBarangay={currentBarangay}
              officialAccount={currentOfficial}
              backendStatus={backendStatus}
              backendInfo={backendInfo}
              onSyncBackend={() => syncWithBackend(false)}
              isSyncing={isSyncing}
              households={households}
              centers={centers}
              reliefRecords={reliefRecords}
              notifications={notifications}
              barangayConfigs={barangayConfigs}
              onUpdateBarangayConfig={handleUpdateBarangayConfig}
              logsCount={auditLogs.filter((l) => l.barangay === currentBarangay && !l.read).length}
              soundEnabled={soundEnabled}
              onToggleSound={() => setSoundEnabled(!soundEnabled)}
              isDarkMode={isDarkMode}
              onToggleDarkMode={() => setIsDarkMode((prev) => !prev)}
              onSwitchBarangay={(brgy) => {
                setCurrentBarangay(brgy);
                if (officialAccounts[brgy]) {
                  setCurrentOfficial(officialAccounts[brgy]);
                }
              }}
              onUpdateHouseholdStatus={handleUpdateHouseholdStatus}
              onAssignCenter={handleAssignCenter}
              onToggleVerification={handleToggleVerification}
              onDeleteHousehold={handleDeleteHousehold}
              onAddNewHousehold={() => {
                setEditingHousehold(null);
                navigateTo('household-form');
              }}
              onBroadcastMustEvacuate={handleBroadcastMustEvacuate}
              onSafeAllHouseholds={handleSafeAllHouseholds}
              onEditHousehold={(hh) => {
                setEditingHousehold(hh);
                navigateTo('household-form');
              }}
              onSelectHouseholdDetails={(hh) => setSelectedDetailsHousehold(hh)}
              onOpenPrintModal={() => setShowPrintModal(true)}
              onOpenCentersModal={() => setShowCentersModal(true)}
              onOpenReliefModal={(hh) => {
                setReliefPreSelectedHousehold(hh);
                setShowReliefModal(true);
              }}
              onOpenAccountsModal={() => setShowAccountsModal(true)}
              onOpenLogsModal={() => setShowLogsModal(true)}
              onOpenCreateAccountModal={() => setShowCreateAccountModal(true)}
              onOpenProgramFlowModal={() => setShowProgramFlowModal(true)}
              onOpenManageAccountModal={() => setShowManageAccountModal(true)}
              onMarkNotificationRead={(id) => {
                setNotifications((prev) =>
                  prev.map((n) => (n.id === id ? { ...n, read: true } : n))
                );
              }}
              onMarkAllNotificationsRead={() => {
                setNotifications((prev) =>
                  prev.map((n) =>
                    n.barangay === currentBarangay ? { ...n, read: true } : n
                  )
                );
              }}
              onClearAllNotifications={() => {
                setNotifications((prev) =>
                  prev.filter((n) => n.barangay !== currentBarangay)
                );
              }}
              onLogout={() => handleOfficialLogout(false)}
            />
          ) : (
            <OfficialLoginForm
              initialBarangay={currentBarangay}
              onLoginOfficial={handleOfficialLogin}
              securityNotice={authSecurityNotice}
              isDarkMode={isDarkMode}
              onToggleDarkMode={() => setIsDarkMode((prev) => !prev)}
              onLockoutTriggered={(attemptedUser) => {
                addAuditLog({
                  actionType: 'SECURITY_ALERT',
                  actorName: attemptedUser || 'Unknown User',
                  actorRole: 'Unauthorized Attacker',
                  barangay: currentBarangay,
                  target: 'Official Login Command Portal',
                  details: `Brute force protection triggered: 5 consecutive failed login attempts resulted in a 10-minute security lockout.`,
                });
              }}
            />
          )
        )}

        {currentView === 'official-login' && (
          <OfficialLoginForm
            initialBarangay={currentBarangay}
            onLoginOfficial={handleOfficialLogin}
            securityNotice={authSecurityNotice}
            isDarkMode={isDarkMode}
            onToggleDarkMode={() => setIsDarkMode((prev) => !prev)}
            onLockoutTriggered={(attemptedUser) => {
              addAuditLog({
                actionType: 'SECURITY_ALERT',
                actorName: attemptedUser || 'Unknown User',
                actorRole: 'Unauthorized Attacker',
                barangay: currentBarangay,
                target: 'Official Login Command Portal',
                details: `Brute force protection triggered: 5 consecutive failed login attempts resulted in a 10-minute security lockout.`,
              });
            }}
          />
        )}

        {(currentView === 'resident-login' || currentView === 'login') && (
          <ResidentLoginForm
            onLoginHousehold={handleHouseholdLogin}
            isDarkMode={isDarkMode}
            onToggleDarkMode={() => setIsDarkMode((prev) => !prev)}
            onNavigateToRegister={() => {
              setEditingHousehold(null);
              navigateTo('household-form');
            }}
            onLockoutTriggered={(attemptedEmail) => {
              addAuditLog({
                actionType: 'SECURITY_ALERT',
                actorName: attemptedEmail || 'Resident User',
                actorRole: 'Unauthorized Access Attempt',
                barangay: currentBarangay,
                target: 'Resident Portal Login',
                details: `Brute force protection triggered: 5 consecutive failed login attempts resulted in a 10-minute security lockout.`,
              });
            }}
          />
        )}

        {currentView === 'household-dashboard' &&
          (activeHousehold ? (
            <HouseholdDashboard
              household={activeHousehold}
              barangayConfig={barangayConfigs[activeHousehold.barangay]}
              assignedCenter={assignedCenter}
              allCenters={centers}
              onUpdateStatus={handleUpdateHouseholdStatus}
              onLogout={() => handleResidentLogout(false)}
            />
          ) : isSyncing ? (
            <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4">
              <div className="max-w-md w-full bg-slate-900 rounded-xl shadow-2xl p-6 text-center border border-slate-800">
                <div className="w-10 h-10 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mx-auto mb-3" />
                <h2 className="text-sm font-bold text-white">Loading Resident Portal...</h2>
                <p className="text-xs text-slate-400 mt-1">Synchronizing your household emergency profile.</p>
              </div>
            </div>
          ) : (
            <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4">
              <div className="max-w-md w-full bg-white rounded-xl shadow-2xl p-6 text-center border border-slate-800">
                <div className="w-12 h-12 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center mx-auto mb-3">
                  <Home className="w-6 h-6" />
                </div>
                <h2 className="text-base font-bold text-slate-900 mb-1">No Household Record Found</h2>
                <p className="text-xs text-slate-500 mb-4">
                  There are currently no registered household profiles in the database. Please register your household to access the citizen status portal.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingHousehold(null);
                      navigateTo('household-form');
                    }}
                    className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition cursor-pointer"
                  >
                    + Register Household
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('resident-login')}
                    className="flex-1 py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition cursor-pointer"
                  >
                    Back to Portal
                  </button>
                </div>
              </div>
            </div>
          ))}

        {currentView === 'household-form' && (
          !isOfficialLoggedIn ? (
            <OfficialLoginForm
              initialBarangay={currentBarangay}
              onLoginOfficial={handleOfficialLogin}
              securityNotice={
                authSecurityNotice ||
                '🔒 Authentication Required: You must log in as an authorized Barangay Official before accessing household registration.'
              }
              isDarkMode={isDarkMode}
              onToggleDarkMode={() => setIsDarkMode((prev) => !prev)}
              onLockoutTriggered={(attemptedUser) => {
                addAuditLog({
                  actionType: 'SECURITY_ALERT',
                  actorName: attemptedUser || 'Unknown User',
                  actorRole: 'Unauthorized Attacker',
                  barangay: currentBarangay,
                  target: 'Official Login Command Portal',
                  details: `Brute force protection triggered: 5 consecutive failed login attempts resulted in a 10-minute security lockout.`,
                });
              }}
            />
          ) : (
            <HouseholdForm
              initialHousehold={editingHousehold}
              defaultBarangay={currentBarangay}
              barangayConfigs={barangayConfigs}
              centers={centers}
              existingHouseholds={households}
              isOfficialLoggedIn={isOfficialLoggedIn}
              isResidentLoggedIn={isResidentLoggedIn}
              onSave={(savedHH) => {
                handleSaveHousehold(savedHH);
              }}
              onAccountCreated={handleCreateHouseholdAccount}
              onCancel={() => {
                setEditingHousehold(null);
                navigateTo('barangay-dashboard');
              }}
              onLogout={() => handleOfficialLogout(false)}
              onSwitchToOfficial={() => navigateTo('official-login')}
            />
          )
        )}
      </main>

      {/* Modals */}
      {showPrintModal && (
        <PrintMasterlistModal
          barangay={currentBarangay}
          households={households.filter((h) => h.barangay === currentBarangay)}
          centers={centers.filter((c) => c.barangay === currentBarangay)}
          onClose={() => setShowPrintModal(false)}
        />
      )}

      {showCentersModal && (
        <CenterCapacityModal
          barangay={currentBarangay}
          centers={centers.filter((c) => c.barangay === currentBarangay)}
          households={households.filter((h) => h.barangay === currentBarangay)}
          onSaveCenter={handleSaveCenter}
          onDeleteCenter={handleDeleteCenter}
          onAssignHouseholdCenter={handleAssignCenter}
          residentCenterChangeUnlocked={barangayConfigs[currentBarangay]?.residentCenterChangeUnlocked ?? false}
          onToggleResidentCenterChange={(unlocked) =>
            handleUpdateBarangayConfig(currentBarangay, { residentCenterChangeUnlocked: unlocked })
          }
          onClose={() => setShowCentersModal(false)}
        />
      )}

      {showReliefModal && (
        <ReliefDistributionModal
          barangay={currentBarangay}
          households={households.filter((h) => h.barangay === currentBarangay)}
          centers={centers.filter((c) => c.barangay === currentBarangay)}
          reliefRecords={reliefRecords.filter((r) => r.barangay === currentBarangay)}
          reliefBatches={reliefBatches.filter((batch) => batch.barangay === currentBarangay)}
          onAddRelief={handleAddRelief}
          onCreateBatch={handleCreateReliefBatch}
          onClose={() => {
            setShowReliefModal(false);
            setReliefPreSelectedHousehold(undefined);
          }}
          preSelectedHousehold={reliefPreSelectedHousehold}
        />
      )}

      {showAccountsModal && (
        <AccountsModal
          currentBarangay={currentBarangay}
          officialAccounts={officialAccounts}
          onSwitchBarangay={(brgy) => {
            setCurrentBarangay(brgy);
            if (officialAccounts[brgy]) {
              setCurrentOfficial(officialAccounts[brgy]);
            }
          }}
          onOpenCreateAccount={
            currentOfficial.position.toLowerCase().includes('punong barangay') ||
              currentOfficial.position.toLowerCase().includes('chief')
              ? () => setShowCreateAccountModal(true)
              : undefined
          }
          onOpenManageAccount={() => setShowManageAccountModal(true)}
          onClose={() => setShowAccountsModal(false)}
        />
      )}

      {showCreateAccountModal && (
        <CreateAccountModal
          isOpen={showCreateAccountModal}
          onClose={() => setShowCreateAccountModal(false)}
          currentBarangay={currentBarangay}
          currentOfficial={currentOfficial}
          existingAccounts={Array.from(new Map(Object.values(officialAccounts).map((a) => [(a.username || '').toLowerCase(), a])).values())}
          onCreateAccount={handleCreateOfficialAccount}
        />
      )}

      {showManageAccountModal && (
        <ManageAccountsModal
          isOpen={showManageAccountModal}
          onClose={() => setShowManageAccountModal(false)}
          currentBarangay={currentBarangay}
          currentOfficial={currentOfficial}
          allOfficialAccounts={officialAccounts}
          onUpdateAccount={handleUpdateOfficialAccount}
          onDeleteAccount={handleDeleteOfficialAccount}
          onOpenCreateAccount={() => setShowCreateAccountModal(true)}
        />
      )}

      {showProgramFlowModal && (
        <ProgramFlowModal
          isOpen={showProgramFlowModal}
          onClose={() => setShowProgramFlowModal(false)}
        />
      )}

      {showLogsModal && (
        <ActivityLogsModal
          currentBarangay={currentBarangay}
          logs={auditLogs.filter((l) => l.barangay === currentBarangay)}
          onClose={() => setShowLogsModal(false)}
          onClearLogs={() =>
            setAuditLogs((prev) => prev.filter((l) => l.barangay !== currentBarangay))
          }
          onMarkAllAsRead={() => {
            setAuditLogs((prev) =>
              prev.map((l) =>
                l.barangay === currentBarangay ? { ...l, read: true } : l
              )
            );
          }}
          onMarkLogAsRead={(id) => {
            setAuditLogs((prev) =>
              prev.map((l) => (l.id === id ? { ...l, read: true } : l))
            );
          }}
        />
      )}

      {selectedDetailsHousehold && (
        <HouseholdDetailsModal
          household={selectedDetailsHousehold}
          centers={centers.filter((c) => c.barangay === selectedDetailsHousehold.barangay)}
          onClose={() => setSelectedDetailsHousehold(null)}
          onUpdateStatus={handleUpdateHouseholdStatus}
          onAssignCenter={handleAssignCenter}
          onToggleVerification={handleToggleVerification}
          onEditHousehold={(hh) => {
            setSelectedDetailsHousehold(null);
            setEditingHousehold(hh);
            navigateTo('household-form');
          }}
          onOpenRelief={(hh) => {
            setSelectedDetailsHousehold(null);
            setReliefPreSelectedHousehold(hh);
            setShowReliefModal(true);
          }}
        />
      )}
    </div>
  );
}
