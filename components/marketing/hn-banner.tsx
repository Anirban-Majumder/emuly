"use client";

import { useEffect, useState } from "react";

// Set these after the Show HN post is live. The bar hides itself after HN_UNTIL.
const HN_URL = "https://news.ycombinator.com/item?id=50876654";
const HN_UNTIL = Date.parse("2026-12-14T19:56:00+05:30");

export function HnBanner() {
  const [show, setShow] = useState(false);
  useEffect(() => setShow(Date.now() < HN_UNTIL), []);
  if (!show) return null;
  return <a href={HN_URL} target="_blank" rel="noopener noreferrer" style={{
    display: "flex", justifyContent: "center", alignItems: "center", gap: 8, padding: "6px 16px",
    fontSize: 13, color: "var(--dim)", borderBottom: "1px solid var(--line)", textDecoration: "none",
  }}>
    <span aria-hidden="true" style={{ background: "#ff6600", color: "#fff", width: 14, height: 14, display: "grid", placeItems: "center", fontSize: 10, fontWeight: 700 }}>Y</span>
    We&apos;re on Hacker News today <span aria-hidden="true">→</span>
  </a>;
}
