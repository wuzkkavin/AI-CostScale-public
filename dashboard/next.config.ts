import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // 舊網址轉到「用量明細」底下。查詢參數由 Next 自動帶過去，#錨點由瀏覽器保留。
  // 用暫時轉址（307）：永久轉址會被瀏覽器一直記住，之後網址再調整就改不回來。
  redirects() {
    return [
      { source: "/channels", destination: "/usage", permanent: false },
      { source: "/routing", destination: "/usage?view=status", permanent: false },
      { source: "/telemetry", destination: "/usage", permanent: false },
      { source: "/requests", destination: "/usage/requests", permanent: false },
      { source: "/billing", destination: "/usage/billing", permanent: false },
    ];
  },
};

export default nextConfig;
