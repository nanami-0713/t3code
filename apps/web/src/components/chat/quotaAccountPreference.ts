import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3.telemetry.quotaAccountSelection.v1";

type SelectionMap = Readonly<Record<string, string>>;

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedMap: SelectionMap = {};
let storageUnavailable = false;

function readSelectionMap(): SelectionMap {
  if (typeof window === "undefined" || storageUnavailable) return cachedMap;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedMap;
    cachedRaw = raw;
    if (!raw) {
      cachedMap = {};
      return cachedMap;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedMap = {};
      return cachedMap;
    }
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim().length > 0) {
        next[key] = value;
      }
    }
    cachedMap = next;
    return cachedMap;
  } catch {
    storageUnavailable = true;
    return cachedMap;
  }
}

function writeSelectionMap(next: SelectionMap): void {
  cachedMap = next;
  if (typeof window !== "undefined" && !storageUnavailable) {
    try {
      const serialized = Object.keys(next).length > 0 ? JSON.stringify(next) : null;
      if (serialized === null) {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, serialized);
      }
      cachedRaw = serialized;
    } catch {
      // Fall back to in-memory selection for this session so UI clicks are not lost.
      storageUnavailable = true;
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getSelectedQuotaAccount(scopeKey: string | null | undefined): string | null {
  if (!scopeKey) return null;
  return readSelectionMap()[scopeKey] ?? null;
}

function setSelectedQuotaAccount(scopeKey: string, accountKey: string | null): void {
  const current = readSelectionMap();
  const normalized = accountKey?.trim() || null;
  if (normalized === null) {
    if (!(scopeKey in current)) return;
    const { [scopeKey]: _removed, ...rest } = current;
    writeSelectionMap(rest);
    return;
  }
  if (current[scopeKey] === normalized) return;
  writeSelectionMap({ ...current, [scopeKey]: normalized });
}

export function useQuotaAccountSelection(
  scopeKey: string | null | undefined,
): readonly [string | null, (accountKey: string | null) => void] {
  const selected = useSyncExternalStore(
    subscribe,
    () => getSelectedQuotaAccount(scopeKey),
    () => null,
  );
  const setSelected = (accountKey: string | null) => {
    if (!scopeKey) return;
    setSelectedQuotaAccount(scopeKey, accountKey);
  };
  return [selected, setSelected] as const;
}
