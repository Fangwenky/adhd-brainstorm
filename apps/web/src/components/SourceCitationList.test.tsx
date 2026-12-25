import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NodeSourceCitation } from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourceCitationList } from "./SourceCitationList.js";

afterEach(() => {
  cleanup();
});

const MIXED_SOURCES: readonly NodeSourceCitation[] = [
  {
    url: "https://inkandswitch.com/local-first/",
    title: "Local-First Software",
    siteName: "www.inkandswitch.com",
    snippet: "Seven ideals for local-first software.",
    fetchedAt: Date.UTC(2026, 4, 10),
  },
  {
    url: "javascript:alert(1)",
    title: "XSS Attack",
  },
  {
    url: "data:text/html,<script>alert(1)</script>",
    title: "Data URI",
  },
  {
    url: "https://user:pass@secret.example.com/private",
    title: "Embedded Creds",
  },
  {
    url: "https://docs.tavily.com/guides/search",
    title: "Tavily Search API",
  },
  {
    url: "http://example.org/benchmark",
    title: "Benchmark Notes",
  },
  {
    url: "https://cloudflare.com/workers",
    title: "Cloudflare Workers",
  },
];

describe("SourceCitationList", () => {
  it("sanitizes unsafe URL schemes, returns null when empty, and renders safe rel=noopener noreferrer links", () => {
    const { container } = render(
      <SourceCitationList
        sources={[
          { url: "javascript:alert(1)", title: "XSS" },
          { url: "file:///etc/passwd", title: "Local File" },
        ]}
      />,
    );
    expect(container.firstChild).toBeNull();

    const onOpenUrl = vi.fn();
    render(<SourceCitationList sources={MIXED_SOURCES} onOpenUrl={onOpenUrl} />);

    // 4 valid http/https URLs survived; compact mode shows first 2 + "查看全部 4 篇来源"
    expect(screen.getByText("参考来源 · 4")).toBeTruthy();
    expect(screen.queryByText("XSS Attack")).toBeNull();
    expect(screen.queryByText("Data URI")).toBeNull();
    expect(screen.queryByText("Embedded Creds")).toBeNull();

    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("https://inkandswitch.com/local-first/");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[0]?.textContent).toContain("[1]");
    expect(links[0]?.textContent).toContain("Local-First Software");
    expect(links[0]?.textContent).toContain("inkandswitch.com");
    expect(links[0]?.textContent).toContain("↗");

    // Clicking with onOpenUrl intercepts default navigation and invokes callback
    fireEvent.click(links[0] as HTMLElement);
    expect(onOpenUrl).toHaveBeenCalledTimes(1);
    expect(onOpenUrl.mock.calls[0]?.[0]).toBe("https://inkandswitch.com/local-first/");

    // Clicking overflow button expands remaining sources inline when onViewAll is not provided
    fireEvent.click(screen.getByRole("button", { name: "查看全部 4 篇来源" }));
    expect(screen.getAllByRole("link")).toHaveLength(4);
  });

  it("supports detailed variant with snippets, dates, remove button, and stops card drag gestures", () => {
    const onRemoveSource = vi.fn();
    const parentPointerDown = vi.fn();
    const onViewAll = vi.fn();

    render(
      <div onPointerDown={parentPointerDown}>
        <SourceCitationList
          sources={MIXED_SOURCES}
          variant="detailed"
          onRemoveSource={onRemoveSource}
        />
      </div>,
    );

    expect(screen.getAllByRole("link")).toHaveLength(4);
    expect(screen.getByText("Seven ideals for local-first software.")).toBeTruthy();
    expect(screen.getByText("抓取于 2026-05-10")).toBeTruthy();

    fireEvent.pointerDown(screen.getAllByRole("link")[0] as HTMLElement);
    expect(parentPointerDown).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "移除来源 Local-First Software" }));
    expect(onRemoveSource).toHaveBeenCalledWith("https://inkandswitch.com/local-first/");

    cleanup();
    render(<SourceCitationList sources={MIXED_SOURCES} variant="compact" onViewAll={onViewAll} />);
    fireEvent.click(screen.getByRole("button", { name: "查看全部 4 篇来源" }));
    expect(onViewAll).toHaveBeenCalledTimes(1);
  });

  it("enforces zero hardcoded colors and zero raw HTML injection in source", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "SourceCitationList.tsx"), "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/\brgba?\s*\(/i);
    expect(src).not.toMatch(/\bhsla?\s*\(/i);
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });

  it("[P2-4] supports inline collapse toggle with aria-expanded, resets on sources change, clamps maxVisible >= 1, and formats UTC dates", () => {
    const { rerender } = render(<SourceCitationList sources={MIXED_SOURCES} maxVisible={0.4} />);

    // maxVisible=0.4 must clamp to >= 1 instead of 0
    expect(screen.getAllByRole("link")).toHaveLength(1);
    const expandBtn = screen.getByRole("button", { name: "查看全部 4 篇来源" });
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");

    // Expand inline -> shows all 4 + "收起来源" with aria-expanded="true"
    fireEvent.click(expandBtn);
    expect(screen.getAllByRole("link")).toHaveLength(4);
    const collapseBtn = screen.getByRole("button", { name: "收起来源" });
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");

    // Collapse back to 1
    fireEvent.click(collapseBtn);
    expect(screen.getAllByRole("link")).toHaveLength(1);

    // Expand again, then change sources -> expandedAll resets to false
    fireEvent.click(screen.getByRole("button", { name: "查看全部 4 篇来源" }));
    expect(screen.getAllByRole("link")).toHaveLength(4);
    rerender(
      <SourceCitationList
        sources={[
          { url: "https://a.example.com/1", title: "A1" },
          { url: "https://a.example.com/2", title: "A2" },
          { url: "https://a.example.com/3", title: "A3" },
          { url: "https://a.example.com/4", title: "A4" },
        ]}
        maxVisible={2}
      />,
    );
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "查看全部 4 篇来源" }).getAttribute("aria-expanded"),
    ).toBe("false");
  });
});
