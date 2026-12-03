import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: () => () => void, getSnapshot: () => unknown) => getSnapshot(),
}));

async function loadFreshPreferenceModule() {
  vi.resetModules();
  return await import("./quotaAccountPreference");
}

function stubWindowStorage(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  const win = {
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  vi.stubGlobal("window", win);
}

describe("quotaAccountPreference", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists and clears manual account selections in localStorage", async () => {
    const store = new Map<string, string>();
    stubWindowStorage({
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
    });

    const { useQuotaAccountSelection } = await loadFreshPreferenceModule();
    const [initial, setSelected] = useQuotaAccountSelection("env:a:instance:antigravity");
    expect(initial).toBeNull();

    setSelected("magpie-local:antigravity:first@example.com");
    expect(useQuotaAccountSelection("env:a:instance:antigravity")[0]).toBe(
      "magpie-local:antigravity:first@example.com",
    );
    expect(useQuotaAccountSelection("env:b:instance:antigravity")[0]).toBeNull();

    setSelected(null);
    expect(useQuotaAccountSelection("env:a:instance:antigravity")[0]).toBeNull();
  });

  it("retains in-memory manual selections when localStorage.setItem or getItem throws", async () => {
    stubWindowStorage({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("QuotaExceededError");
      },
    });

    const writeFailMod = await loadFreshPreferenceModule();
    const [, setOnWriteFail] = writeFailMod.useQuotaAccountSelection("env:a:instance:antigravity");
    setOnWriteFail("magpie-local:antigravity:second@example.com");
    expect(writeFailMod.useQuotaAccountSelection("env:a:instance:antigravity")[0]).toBe(
      "magpie-local:antigravity:second@example.com",
    );

    stubWindowStorage({
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    });

    const readFailMod = await loadFreshPreferenceModule();
    const [, setOnReadFail] = readFailMod.useQuotaAccountSelection("env:a:instance:antigravity");
    setOnReadFail("magpie-local:antigravity:first@example.com");
    expect(readFailMod.useQuotaAccountSelection("env:a:instance:antigravity")[0]).toBe(
      "magpie-local:antigravity:first@example.com",
    );
  });
});
