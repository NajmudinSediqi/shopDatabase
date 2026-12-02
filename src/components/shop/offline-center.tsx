import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ownerId, subscribeOwner } from "@/lib/offline/database";
import { syncPending } from "@/lib/offline/transport";
import { rawApiRequest } from "@/integrations/api/client";

/** App-wide synchronization stays mounted independently of the Settings history tab. */
export function OfflineCenter() {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const client = useQueryClient();
  useEffect(() => {
    const run = () => {
      void syncPending(rawApiRequest).catch(() =>
        toast.error("بررسی ثبت‌های محفوظ ممکن نشد؛ صفحه را نبندید و دوباره تلاش کنید"),
      );
    };
    const confirmed = (event: Event) => {
      if ((event as CustomEvent<{ owner: string }>).detail.owner === ownerId())
        void client.invalidateQueries();
    };
    const timer = setInterval(run, 15000);
    const workerMessage = (event: MessageEvent) => {
      if (event.data?.type === "sync-pending") run();
    };
    navigator.serviceWorker?.addEventListener("message", workerMessage);
    window.addEventListener("online", run);
    window.addEventListener("offline", run);
    window.addEventListener("focus", run);
    window.addEventListener("noor-submission-confirmed", confirmed);
    run();
    return () => {
      clearInterval(timer);
      navigator.serviceWorker?.removeEventListener("message", workerMessage);
      window.removeEventListener("online", run);
      window.removeEventListener("offline", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("noor-submission-confirmed", confirmed);
    };
  }, [owner, client]);
  useEffect(() => {
    if (import.meta.env.PROD && "serviceWorker" in navigator)
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    if (owner && navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
  }, [owner]);
  return null;
}
