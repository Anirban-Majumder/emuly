import type { Metadata, Viewport } from "next";
import { Public_Sans, Sora } from "next/font/google";
import "./globals.css";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { UIProvider } from "@/components/ui/ui-provider";
import { WebMcpLoader } from "@/components/webmcp/webmcp-loader";
import { DevServiceWorker } from "@/components/dev-service-worker";

const body = Public_Sans({ subsets: ["latin"], variable: "--font-body", display: "swap" });
const display = Sora({ subsets: ["latin"], variable: "--font-display", display: "swap" });
const themeScript = `(function(){try{var q=matchMedia("(prefers-color-scheme: dark)");function apply(){var p=localStorage.getItem("emuly-theme");document.documentElement.dataset.theme=p==="dark"?"dark":p==="system"&&q.matches?"dark":"light"}apply();q.addEventListener("change",apply);addEventListener("storage",apply)}catch(e){}})()`;

const TITLE = "Emuly — a free Android emulator in the cloud";
const DESCRIPTION = "Run an Android emulator in the cloud, for free. Use your included GitHub Codespaces hours with one prompt.";

/** Defaults for every page. A page that sets its own openGraph or twitter replaces these whole,
    so pages without them (home, self-host) still get a title, description and URL in link previews. */
export const metadata: Metadata = {
  metadataBase: new URL("https://emuly.xyz"),
  applicationName: "Emuly",
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "Emuly", locale: "en_US", url: "/", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className={`${body.variable} ${display.variable}`}>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body><a className="skip-link" href="#main-content">Skip to content</a><UIProvider>{children}</UIProvider><Analytics /><SpeedInsights /><WebMcpLoader /><DevServiceWorker /></body>
    </html>
  );
}
