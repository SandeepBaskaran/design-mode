import Link from "next/link";

import { ArrowUpRight } from "lucide-react";

import { Background } from "@/components/background";
import { JsonLd, articleSchema } from "@/components/site/json-ld";
import { SectionHeader, sectionPadding } from "@/components/site/section-header";
import { releases } from "@/content/changelog";

const REPO_CHANGELOG =
  "https://github.com/SandeepBaskaran/design-mode/blob/main/CHANGELOG.md";

export const metadata = {
  title: "Changelog — Design Mode release highlights",
  description:
    "Dated release highlights for Design Mode: what each shipped version added, in plain language, with a link to the full technical changelog.",
  keywords: [
    "Design Mode changelog",
    "Design Mode release notes",
    "Design Mode features by version",
    "Design Mode version history",
    "when was Design Mode feature added",
  ],
  alternates: { canonical: "https://designmode.app/changelog" },
  openGraph: {
    title: "Changelog — Design Mode",
    description:
      "Release highlights for Design Mode, in plain language, with the date each version shipped.",
    url: "https://designmode.app/changelog",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Design Mode — The visual editor for all your agent’s work",
      },
    ],
  },
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Format an ISO YYYY-MM-DD without going through Date() — avoids any
// server/client timezone drift on a static page.
function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export default function ChangelogPage() {
  const latest = releases[0];
  return (
    <>
      <JsonLd
        data={articleSchema({
          title: "Design Mode Changelog",
          description:
            "Dated release highlights for Design Mode, including v3.4.0 (December 22, 2026).",
          url: "https://designmode.app/changelog",
          datePublished: releases[releases.length - 1]?.date ?? "2026-12-03",
          dateModified: latest?.date ?? "2026-12-22",
          type: "TechArticle",
        })}
      />
      <Background>
        <section className={sectionPadding}>
          <div className="container max-w-5xl">
            <SectionHeader
              as="h1"
              eyebrow="Releases"
              title="Changelog"
              description={
                <>
                  Release highlights in plain language, with the date each
                  version shipped.{" "}
                  <a
                    href={REPO_CHANGELOG}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-foreground/80 inline-flex items-center gap-1 font-medium underline underline-offset-4"
                  >
                    Full CHANGELOG on GitHub
                    <ArrowUpRight className="size-3.5" />
                  </a>
                </>
              }
            />
          </div>
        </section>
      </Background>

      <section className={sectionPadding}>
        <div className="container max-w-3xl">
          <ol className="flex flex-col gap-16">
            {releases.map((r) => (
              <li key={r.version} id={`v${r.version}`} className="scroll-mt-24">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="font-display text-xl font-semibold tracking-tight">
                    <span className="bg-secondary text-secondary-foreground rounded-lg px-2 py-1 text-base font-medium">
                      v{r.version}
                    </span>
                  </h2>
                  <time
                    dateTime={r.date}
                    className="text-muted-foreground text-base"
                  >
                    {formatDate(r.date)}
                  </time>
                </div>
                <p className="text-foreground mt-3 font-medium">{r.headline}</p>
                <ul className="mt-3 flex flex-col gap-2">
                  {r.highlights.map((h) => (
                    <li
                      key={h}
                      className="text-muted-foreground flex gap-2 text-base leading-relaxed"
                    >
                      <span
                        aria-hidden
                        className="bg-primary/60 mt-2 size-1.5 shrink-0 rounded-full"
                      />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          <p className="text-muted-foreground mt-16 border-t pt-8 text-base">
            Design Mode is free and open source.{" "}
            <Link
              href="/demo"
              className="text-foreground/80 font-medium underline underline-offset-4"
            >
              Try it yourself
            </Link>{" "}
            or{" "}
            <Link
              href="/#panel-anatomy"
              className="text-foreground/80 font-medium underline underline-offset-4"
            >
              see the editor
            </Link>
            .
          </p>
        </div>
      </section>
    </>
  );
}
