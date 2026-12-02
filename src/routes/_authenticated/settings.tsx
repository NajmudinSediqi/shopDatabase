import { createFileRoute } from "@tanstack/react-router";
import { ShopSettings } from "@/components/shop/shop-settings";
import { PageHeader } from "@/components/shop";
import { brandedTitle } from "@/lib/branding-shared";
import { useMe } from "@/hooks/use-me";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SyncHistory } from "@/components/shop/sync-history";
import { DemoAdmin } from "@/components/shop/demo-admin";
import { useQuery } from "@tanstack/react-query";
import { rawApiRequest } from "@/integrations/api/client";

function SettingsPage() {
  const { data: me } = useMe();
  const manage = !!me?.can("settings.manage");
  const demoAccess = useQuery({
    queryKey: ["demo-access", me?.user?.id],
    enabled: !!me?.user?.user_metadata.demo_private_shop,
    queryFn: async () => {
      const result = await rawApiRequest<{ superAdmin: boolean }>("/demo/access");
      if (result.error) throw Error(result.error.message);
      return result.data;
    },
  });
  return (
    <>
      <PageHeader title="تنظیمات فروشگاه" />
      <Tabs key={String(manage)} defaultValue={manage ? "shop" : "sync"} dir="rtl">
        <TabsList className="mb-5 flex h-auto w-full justify-start gap-1 overflow-x-auto p-1 sm:w-fit">
          {manage && <TabsTrigger value="shop">تنظیمات فروشگاه</TabsTrigger>}
          <TabsTrigger value="sync">تاریخچهٔ همگام‌سازی</TabsTrigger>
          {demoAccess.data?.superAdmin && (
            <TabsTrigger value="demo-admin">مدیریت کاربران دمو</TabsTrigger>
          )}
        </TabsList>
        {manage && (
          <TabsContent value="shop">
            <ShopSettings />
          </TabsContent>
        )}
        <TabsContent value="sync">
          <SyncHistory />
        </TabsContent>
        {demoAccess.data?.superAdmin && (
          <TabsContent value="demo-admin">
            <DemoAdmin />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

export const Route = createFileRoute("/_authenticated/settings")({
  head: ({ match }) => ({
    meta: [{ title: brandedTitle("تنظیمات فروشگاه", match.context.branding.platform_title) }],
  }),
  component: SettingsPage,
});
