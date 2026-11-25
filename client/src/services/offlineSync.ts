import { api } from './api.ts';

const ATTENDANCE_QUEUE_KEY = 'caci_offline_attendance';
const CONTRIBUTION_QUEUE_KEY = 'caci_offline_contributions';
const SNAPSHOT_KEY = 'caci_offline_snapshot';

const IDB_NAME = 'caci_offline_db';
const IDB_VERSION = 1;
const IDB_STORE = 'kv_store';

export interface QueuedAttendance {
  id: string;
  sessionId: string;
  memberId: string;
  memberName: string;
  churchGroup: string;
  markedBy: string;
  checkInTime: string;
}

export interface QueuedContribution {
  id: string;
  memberId: string | null;
  memberName?: string;
  sessionId: string | null;
  category: string;
  amount: number;
  paymentMethod: string;
  referenceCode?: string;
  notes?: string;
  transactionDate: string;
}

export interface OfflineSnapshot {
  members?: any[];
  activeSession?: any;
  sessions?: any[];
  departments?: any[];
  savedAt: string;
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

class OfflineSyncManager {
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private listeners: ((online: boolean, queueCount: number) => void)[] = [];
  private attendanceCache: QueuedAttendance[] = [];
  private contributionCache: QueuedContribution[] = [];

  constructor() {
    // Hydrate synchronous caches from localStorage immediately, then reconcile with IndexedDB
    this.attendanceCache = this.readLocal<QueuedAttendance[]>(ATTENDANCE_QUEUE_KEY, []);
    this.contributionCache = this.readLocal<QueuedContribution[]>(CONTRIBUTION_QUEUE_KEY, []);

    if (typeof window !== 'undefined') {
      this.hydrateFromIndexedDB().catch(() => {});

      window.addEventListener('online', () => {
        this.isOnline = true;
        this.notifyListeners();
        // Auto-sync when coming back online
        this.syncQueuedData().catch(console.error);
      });

      window.addEventListener('offline', () => {
        this.isOnline = false;
        this.notifyListeners();
      });
    }
  }

  private readLocal<T>(key: string, fallback: T): T {
    try {
      const data = localStorage.getItem(key);
      return data ? (JSON.parse(data) as T) : fallback;
    } catch {
      return fallback;
    }
  }

  private writeLocal(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota errors on localStorage; IndexedDB handles larger payloads
    }
  }

  private async hydrateFromIndexedDB(): Promise<void> {
    const [idbAtt, idbFin] = await Promise.all([
      idbGet<QueuedAttendance[]>(ATTENDANCE_QUEUE_KEY),
      idbGet<QueuedContribution[]>(CONTRIBUTION_QUEUE_KEY)
    ]);

    let changed = false;
    if (Array.isArray(idbAtt) && idbAtt.length > this.attendanceCache.length) {
      this.attendanceCache = idbAtt;
      this.writeLocal(ATTENDANCE_QUEUE_KEY, idbAtt);
      changed = true;
    } else if (this.attendanceCache.length > 0 && (!idbAtt || idbAtt.length === 0)) {
      await idbSet(ATTENDANCE_QUEUE_KEY, this.attendanceCache);
    }

    if (Array.isArray(idbFin) && idbFin.length > this.contributionCache.length) {
      this.contributionCache = idbFin;
      this.writeLocal(CONTRIBUTION_QUEUE_KEY, idbFin);
      changed = true;
    } else if (this.contributionCache.length > 0 && (!idbFin || idbFin.length === 0)) {
      await idbSet(CONTRIBUTION_QUEUE_KEY, this.contributionCache);
    }

    if (changed) {
      this.notifyListeners();
    }
  }

  public getOnlineStatus(): boolean {
    return this.isOnline;
  }

  public subscribe(cb: (online: boolean, queueCount: number) => void) {
    this.listeners.push(cb);
    cb(this.isOnline, this.getTotalQueueCount());
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  private notifyListeners() {
    const count = this.getTotalQueueCount();
    this.listeners.forEach((cb) => cb(this.isOnline, count));
  }

  // Attendance Queue
  public getAttendanceQueue(): QueuedAttendance[] {
    return [...this.attendanceCache];
  }

  public queueAttendance(item: Omit<QueuedAttendance, 'id'>) {
    const newItem: QueuedAttendance = {
      ...item,
      id: `offline-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
    };
    this.attendanceCache = [...this.attendanceCache, newItem];
    this.writeLocal(ATTENDANCE_QUEUE_KEY, this.attendanceCache);
    idbSet(ATTENDANCE_QUEUE_KEY, this.attendanceCache).catch(() => {});
    this.notifyListeners();
    return newItem;
  }

  // Contribution Queue
  public getContributionQueue(): QueuedContribution[] {
    return [...this.contributionCache];
  }

  public queueContribution(item: Omit<QueuedContribution, 'id'>) {
    const newItem: QueuedContribution = {
      ...item,
      id: `offline-fin-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
    };
    this.contributionCache = [...this.contributionCache, newItem];
    this.writeLocal(CONTRIBUTION_QUEUE_KEY, this.contributionCache);
    idbSet(CONTRIBUTION_QUEUE_KEY, this.contributionCache).catch(() => {});
    this.notifyListeners();
    return newItem;
  }

  public getTotalQueueCount(): number {
    return this.attendanceCache.length + this.contributionCache.length;
  }

  // Offline Read Snapshot (for instant recovery if Wi-Fi drops and page reloads)
  public async saveSnapshot(snapshot: Omit<OfflineSnapshot, 'savedAt'>): Promise<void> {
    const payload: OfflineSnapshot = {
      ...snapshot,
      savedAt: new Date().toISOString()
    };
    await idbSet(SNAPSHOT_KEY, payload);
  }

  public async loadSnapshot(): Promise<OfflineSnapshot | null> {
    return idbGet<OfflineSnapshot>(SNAPSHOT_KEY);
  }

  // Batch Sync execution
  public async syncQueuedData(): Promise<{ success: boolean; syncedAttendance: number; syncedContributions: number }> {
    const attendanceQueue = this.getAttendanceQueue();
    const contributionQueue = this.getContributionQueue();

    if (attendanceQueue.length === 0 && contributionQueue.length === 0) {
      return { success: true, syncedAttendance: 0, syncedContributions: 0 };
    }

    try {
      const result = await api.syncOfflineData({
        attendanceQueue,
        contributionQueue
      });

      // Clear queues upon successful sync
      this.attendanceCache = [];
      this.contributionCache = [];
      try {
        localStorage.removeItem(ATTENDANCE_QUEUE_KEY);
        localStorage.removeItem(CONTRIBUTION_QUEUE_KEY);
      } catch {
        // ignore
      }
      await Promise.all([
        idbSet(ATTENDANCE_QUEUE_KEY, []),
        idbSet(CONTRIBUTION_QUEUE_KEY, [])
      ]);
      this.notifyListeners();

      return {
        success: true,
        syncedAttendance: result.syncedAttendanceCount,
        syncedContributions: result.syncedContributionCount
      };
    } catch (err) {
      console.error('Offline sync failed, keeping items in queue:', err);
      throw err;
    }
  }
}

export const offlineSync = new OfflineSyncManager();
