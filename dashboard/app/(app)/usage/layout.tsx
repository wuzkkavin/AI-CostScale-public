import { Tabs } from "@/components/ui";
import UsageHead from "./UsageHead";

export default function UsageLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <UsageHead />
      <Tabs
        label="用量明細"
        keep={["range", "from", "to"]}
        items={[
          { href: "/usage", label: "通道與用量" },
          { href: "/usage/requests", label: "請求紀錄" },
          { href: "/usage/billing", label: "GCP 帳單" },
        ]}
      />
      {children}
    </>
  );
}
