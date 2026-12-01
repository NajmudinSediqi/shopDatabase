import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { offlineDb, ownerId, stableJson, subscribeOwner } from "./database";

function tabKey() {
  try {
    const key = sessionStorage.getItem("noor-draft-tab") ?? crypto.randomUUID();
    sessionStorage.setItem("noor-draft-tab", key); return key;
  } catch { return "private"; }
}
export function useFormDraft<T>(name: string, open: boolean, fields: T, restore: (value: T) => void) {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const [intent, setIntent] = useState<string>(() => crypto.randomUUID());
  const [ready, setReady] = useState(true);
  const [failure, setFailure] = useState("");
  const key = useRef(""); const enabled = useRef(false);
  const active = useRef(open); active.current = open;
  const restoreRef = useRef(restore); restoreRef.current = restore;
  const serialized = stableJson(fields);
  useEffect(() => { if (failure) toast.error(failure); }, [failure]);
  useEffect(() => {
    enabled.current = false;
    if (!owner || !open || typeof indexedDB === "undefined") { setReady(true); return; }
    let cancelled = false;
    key.current = `${owner}:${tabKey()}:${name}`;
    setReady(false);
    void offlineDb.drafts.get(key.current).then(draft => {
      if (cancelled) return;
      if (draft) {
        const stored = draft.value as { fields: T; intent: string };
        restoreRef.current(stored.fields); setIntent(stored.intent);
        toast.info("پیش‌نویس قبلی بازیابی شد");
      } else setIntent(crypto.randomUUID());
      enabled.current = true; setReady(true);
    }).catch(() => { if (!cancelled) { setReady(true); setFailure("ذخیرهٔ پیش‌نویس در دستگاه ممکن نیست"); } });
    return () => { cancelled = true; enabled.current = false; };
  }, [owner, name, open]);
  useEffect(() => {
    if (!enabled.current || !owner || !open || !ready) return;
    void offlineDb.drafts.put({ key: key.current, owner, value: { fields: JSON.parse(serialized), intent }, updatedAt: Date.now() })
      .catch(() => setFailure("ذخیرهٔ پیش‌نویس در دستگاه ممکن نشد؛ صفحه را نبندید"));
  }, [serialized, owner, open, ready, intent]);
  return { intent, ready, failure, clear: async () => {
    enabled.current = false;
    if (key.current) await offlineDb.drafts.delete(key.current).catch(() => setFailure("ثبت محفوظ است، اما پاک‌کردن پیش‌نویس ممکن نشد"));
    setIntent(crypto.randomUUID());
    const clearedKey = key.current;
    // Let the caller reset its fields before autosaving a second entry.
    setTimeout(() => { if (active.current && key.current === clearedKey) enabled.current = true; }, 0);
  } };
}
