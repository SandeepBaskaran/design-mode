import Image from "next/image";

import { Check, X } from "lucide-react";

import {
  CHROME_WEB_STORE_URL,
  FIREFOX_AMO_URL,
  SAFARI_RELEASE_URL,
} from "@/lib/install-links";

type CellValue = string | boolean | { label: string; href: string };

export function BrowserParityDiagram() {
  const rows: {
    feature: string;
    chromium: CellValue;
    firefox: CellValue;
    safari: CellValue;
  }[] = [
    {
      feature: "Install source",
      chromium: { label: "Chrome Web Store", href: CHROME_WEB_STORE_URL },
      firefox: { label: "Firefox Add-ons (AMO)", href: FIREFOX_AMO_URL },
      safari: { label: "GitHub Release zip (manual)", href: SAFARI_RELEASE_URL },
    },
    {
      feature: "Editor surface",
      chromium: "Side panel, floating window, PiP",
      firefox: "Native docked sidebar",
      safari: "Web Inspector Design Mode tab",
    },
    {
      feature: "Open shortcut",
      chromium: "Alt+D (customizable)",
      firefox: "Alt+D (customizable)",
      safari: "Option–Command–I (Web Inspector)",
    },
    {
      feature: "Core editing, Changes & MCP",
      chromium: true,
      firefox: true,
      safari: true,
    },
    {
      feature: "Pop-out floating window",
      chromium: true,
      firefox: false,
      safari: false,
    },
    {
      feature: "Picture-in-Picture (Pin on top)",
      chromium: true,
      firefox: false,
      safari: false,
    },
    {
      feature: "Screen eyedropper (Pick button)",
      chromium: true,
      firefox: false,
      safari: false,
    },
  ];

  const renderCell = (value: CellValue) => {
    if (value === true) {
      return (
        <span className="inline-flex items-center gap-1.5">
          <Check aria-hidden="true" className="text-primary size-4 shrink-0" />
          <span>Included</span>
        </span>
      );
    }
    if (value === false) {
      return (
        <span className="text-muted-foreground inline-flex items-center gap-1.5">
          <X aria-hidden="true" className="size-4 shrink-0" />
          <span>Unavailable</span>
        </span>
      );
    }
    if (typeof value === "object") {
      return (
        <a
          href={value.href}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-primary underline underline-offset-4"
        >
          {value.label}
        </a>
      );
    }
    return <span>{value}</span>;
  };

  return (
    <div className="max-w-full overflow-x-auto rounded-xl border">
      <table className="w-full border-collapse text-left text-base">
        <caption className="sr-only">
          Design Mode browser feature parity across Chromium, Firefox, and Safari
        </caption>
        <thead>
          <tr className="bg-muted/50 border-b">
            <th scope="col" className="p-4 font-semibold">
              Capability
            </th>
            <th scope="col" aria-label="Chrome / Edge / Brave / Arc" className="p-4 font-semibold">
              <Image
                src="/chrome.svg"
                alt="Chrome, Edge, Brave, and Arc"
                title="Chrome / Edge / Brave / Arc"
                width={24}
                height={24}
                className="size-6"
              />
            </th>
            <th scope="col" aria-label="Firefox 140+" className="p-4 font-semibold">
              <Image
                src="/firefox.svg"
                alt="Firefox 140+"
                title="Firefox 140+"
                width={24}
                height={24}
                className="size-6"
              />
            </th>
            <th scope="col" aria-label="Safari (Mac)" className="p-4 font-semibold">
              <Image
                src="/safari.svg"
                alt="Safari (Mac)"
                title="Safari (Mac)"
                width={24}
                height={24}
                className="size-6"
              />
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.feature} className="border-b last:border-b-0">
              <th scope="row" className="p-4 font-medium">
                {row.feature}
              </th>
              <td className="p-4">{renderCell(row.chromium)}</td>
              <td className="p-4">{renderCell(row.firefox)}</td>
              <td className="p-4">{renderCell(row.safari)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KeyCap({ children }: { children: string }) {
  return (
    <kbd className="bg-muted text-foreground inline-flex min-w-7 items-center justify-center rounded-md border border-b-2 px-2 py-0.5 font-mono text-base font-semibold">
      {children}
    </kbd>
  );
}

function ShortcutRow({ keys, label }: { keys: string[]; label: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span className="text-foreground text-base">{label}</span>
      <span className="inline-flex flex-wrap items-center gap-1">
        {keys.map((k, index) => (
          <span key={`${k}-${index}`} className="inline-flex items-center gap-1">
            {index > 0 && <span className="text-muted-foreground text-base">+</span>}
            <KeyCap>{k}</KeyCap>
          </span>
        ))}
      </span>
    </li>
  );
}

export function KeyboardShortcutsDiagram() {
  const groups = [
    {
      title: "Activation & tabs",
      note: "Chrome & Firefox let you rebind Activate at chrome://extensions/shortcuts or about:addons. On Safari, open Web Inspector with ⌥⌘I.",
      items: [
        { label: "Activate Design Mode (Chrome & Firefox)", keys: ["Alt", "D"] },
        { label: "Layers / Design / Changes tab", keys: ["Alt", "1 / 2 / 3"] },
        { label: "Parent / Child element", keys: ["Alt", "↑ / ↓"] },
        { label: "Design System drawer", keys: ["Alt", "Shift", "T"] },
      ],
    },
    {
      title: "Inspect, comments & motion",
      note: "Works on both the inspected page and the side panel.",
      items: [
        { label: "Toggle Inspect", keys: ["Alt", "Shift", "I"] },
        { label: "Comment pin / Region annotate", keys: ["Alt", "Shift", "C / R"] },
        { label: "Pause / resume motion", keys: ["Alt", "Shift", "P"] },
      ],
    },
    {
      title: "Editing & history",
      note: "On Mac, Delete uses Backspace and Undo/Redo accept Cmd or Ctrl.",
      items: [
        { label: "Duplicate element", keys: ["Alt", "Shift", "V"] },
        { label: "Hide / show element", keys: ["Alt", "Shift", "H"] },
        { label: "Delete element", keys: ["Delete"] },
        { label: "Undo / Redo", keys: ["Cmd/Ctrl", "Z / Shift+Z"] },
        { label: "Cancel / Deselect", keys: ["Esc"] },
      ],
    },
    {
      title: "Changes & export",
      note: "Hover any icon in the extension toolbar to see its shortcut keycaps.",
      items: [
        { label: "Preview Original toggle", keys: ["Alt", "Shift", "O"] },
        { label: "Take screenshot", keys: ["Alt", "Shift", "S"] },
        { label: "Copy exported CSS", keys: ["Alt", "Shift", "X"] },
      ],
    },
  ];

  return (
    <div className="grid gap-4 md:grid-cols-2" aria-label="Keyboard shortcuts cheat sheet">
      {groups.map((group) => (
        <div key={group.title} className="bg-card rounded-xl border p-5">
          <h3 className="text-foreground text-xl font-semibold">{group.title}</h3>
          <p className="text-muted-foreground mt-1 text-base break-words">{group.note}</p>
          <ul className="mt-4 divide-y">{group.items.map((item) => (
            <ShortcutRow key={item.label} label={item.label} keys={item.keys} />
          ))}</ul>
        </div>
      ))}
    </div>
  );
}
