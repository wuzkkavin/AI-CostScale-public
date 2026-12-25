import type { Metadata } from "next";
import localFont from "next/font/local";
import "./fonts/fonts.css";
import "./fonts/noto-sans-tc.css";
import "./globals.css";
import "./ui.css";

// 字型檔都在 app/fonts，建置與瀏覽都不向外部網站要。
// 這裡只宣告會預先載入的拉丁切片；中文等其餘切片在 fonts.css，用到才下載，由 fallback 的第一個名稱接上。
// next/font 只收寫死的值，所以同一段 unicode-range 每種字型各寫一次。
const spaceGrotesk = localFont({
  src: [
    { path: "./fonts/space-grotesk/latin.woff2", weight: "500", style: "normal" },
    { path: "./fonts/space-grotesk/latin.woff2", weight: "700", style: "normal" },
  ],
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
  variable: "--font-space-grotesk",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Space Grotesk", "Space Grotesk Fallback"],
});

const ibmPlexSans = localFont({
  src: [
    { path: "./fonts/ibm-plex-sans/latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-sans/latin.woff2", weight: "600", style: "normal" },
  ],
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
  variable: "--font-ibm-plex-sans",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["IBM Plex Sans", "IBM Plex Sans Fallback"],
});

const jetbrainsMono = localFont({
  src: [
    { path: "./fonts/jetbrains-mono/latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/jetbrains-mono/latin.woff2", weight: "600", style: "normal" },
  ],
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
  variable: "--font-jetbrains-mono",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["JetBrains Mono", "JetBrains Mono Fallback"],
});

const notoSansTC = localFont({
  src: [
    { path: "./fonts/noto-sans-tc/latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/noto-sans-tc/latin.woff2", weight: "500", style: "normal" },
    { path: "./fonts/noto-sans-tc/latin.woff2", weight: "700", style: "normal" },
  ],
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
  variable: "--font-noto-sans-tc",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Noto Sans TC", "Noto Sans TC Fallback"],
});

export const metadata: Metadata = {
  title: "AI CostScale",
  description: "AI 用量與成本管理中心",
};

// 在 hydration 前套用 localStorage 存的主題，避免深/亮色切換造成的 FOUC。
const themeInitScript = `
(function () {
  try {
    var saved = localStorage.getItem('costscale-theme');
    var theme = saved === 'light' || saved === 'dark' ? saved : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="zh-Hant"
      data-theme="dark"
      // 上面的指令稿會在 React 接手前改掉 data-theme，這個差異是預期的。
      // 只影響 <html> 本身的屬性，子元素的比對照常進行。
      suppressHydrationWarning
      className={`${spaceGrotesk.variable} ${ibmPlexSans.variable} ${jetbrainsMono.variable} ${notoSansTC.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
