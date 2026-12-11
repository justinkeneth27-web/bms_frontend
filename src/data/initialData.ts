import { AuditLogEntry, BarangayConfig, BarangayName, EvacuationCenter, Household, NotificationItem, OfficialAccount, ReliefDistribution } from '../types';


// Official accounts are loaded exclusively from the backend database via Laravel API.
export const OFFICIAL_ACCOUNTS: Record<string, OfficialAccount> = {};

export const BARANGAY_CONFIG: Record<BarangayName, BarangayConfig> = {
  Buang: {
    name: 'Buang',
    center: { lat: 13.3421, lng: 123.6980 },
    puroks: ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5', 'Purok 6', 'Purok 7'],
    hotline: '(052) 742-1088 / 0917-555-0101',
    evacuationLead: 'Barangay Captain Rolando Santos',
    alternateHotline: '0917-555-0102',
    emergencyRadioChannel: 'CH 144.750 MHz',
    residentCenterChangeUnlocked: false,
  },
  Nagsipit: {
    name: 'Nagsipit',
    center: { lat: 13.3560, lng: 123.7150 },
    puroks: ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5', 'Purok 6'],
    hotline: '(052) 742-2099 / 0918-777-0202',
    evacuationLead: 'DRRM Officer Cynthia Ramos',
    alternateHotline: '0918-777-0203',
    emergencyRadioChannel: 'CH 145.250 MHz',
    residentCenterChangeUnlocked: false,
  },
};

export const INITIAL_CENTERS: EvacuationCenter[] = [];

export const INITIAL_HOUSEHOLDS: Household[] = [];

export const INITIAL_RELIEF: ReliefDistribution[] = [];

// Dynamic Live Incident Stream - populated in real-time from active households and broadcasts
export const INITIAL_NOTIFICATIONS: NotificationItem[] = [];

export const INITIAL_AUDIT_LOGS: AuditLogEntry[] = [];
