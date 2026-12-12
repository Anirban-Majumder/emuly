import type { Metadata } from "next";
import Link from "next/link";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { Brand } from "@/components/shell/topbar";
import { FAQS, FAQ_DESCRIPTION, FAQ_TITLE, faqId, faqJsonLd } from "../../../lib/site-content";
import { FaqList } from "./faq-list";
import s from "./faq.module.css";

export const metadata: Metadata = {
  title: FAQ_TITLE,
  description: FAQ_DESCRIPTION,
  alternates: { canonical: "/faq", types: { "text/markdown": "/faq.md" } },
  openGraph: { type: "article", url: "/faq", title: FAQ_TITLE, description: FAQ_DESCRIPTION, siteName: "Emuly" },
};

export default function FaqPage() {
  return <div className={s.root}>
    <nav className={s.nav} aria-label="Main"><Brand /><div><ThemeToggle /><Link href="/">Home</Link></div></nav>
    <main id="main-content" tabIndex={-1} className={s.main}>
      <h1>FAQ</h1>
      {/* Newest first. The landing page keeps the FAQS order. */}
      <FaqList items={[...FAQS].sort((a, b) => b.date.localeCompare(a.date)).map(f => ({ ...f, id: faqId(f.q) }))} />
      <p className={s.cta}>Still unsure? <Link href="/">Start a free phone</Link> and see for yourself.</p>
    </main>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd()).replace(/</g, "\\u003c") }} />
  </div>;
}
