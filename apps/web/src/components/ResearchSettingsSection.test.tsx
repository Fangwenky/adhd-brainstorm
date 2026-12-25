import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SYNCED_RESEARCH_SETTINGS,
  SEARCH_PROVIDER_IDS,
  type SyncedResearchSettings,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchSettingsSection } from "./ResearchSettingsSection.js";

afterEach(() => {
  cleanup();
});

describe("ResearchSettingsSection", () => {
  it("renders all 8 search providers with Tavily recommended badge and ZERO hard-cap quota dropdowns", () => {
    const onSave = vi.fn(() => ({ ok: true }));

    const { container } = render(
      <ResearchSettingsSection
        settings={DEFAULT_SYNCED_RESEARCH_SETTINGS}
        masterKeyReady={true}
        onSave={onSave}
      />,
    );

    const providerGroup = screen.getByRole("group", { name: "搜索提供方" });
    const providerButtons = providerGroup.querySelectorAll("[data-search-provider]");
    expect(providerButtons).toHaveLength(SEARCH_PROVIDER_IDS.length);
    for (const providerId of SEARCH_PROVIDER_IDS) {
      expect(container.querySelector(`[data-search-provider="${providerId}"]`)).not.toBeNull();
    }

    const tavilyCard = container.querySelector('[data-search-provider="tavily"]');
    expect(tavilyCard?.textContent).toContain("推荐");

    // Iron law: zero quota/hard-limit dropdowns anywhere in the section
    expect(container.querySelectorAll("select")).toHaveLength(0);
    expect(container.textContent).not.toContain("单轮最多搜索词");
    expect(container.textContent).not.toContain("单轮最多读取页面");

    // Auto provider does not show API key field
    expect(container.querySelector('[data-research-key-field="true"]')).toBeNull();
  });

  it("manages E2EE API key input, reveal toggle, save, and monochrome test search states", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const onTestSearch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, resultCount: 5, latencyMs: 380 })
      .mockResolvedValueOnce({ ok: false, error: "API Key 无效或额度不足" });

    const settings: SyncedResearchSettings = {
      defaultSearchProvider: "tavily",
      defaultAgentMode: "explore",
    };

    render(
      <ResearchSettingsSection
        settings={settings}
        savedKeyProviders={["tavily"]}
        masterKeyReady={true}
        onSave={onSave}
        onTestSearch={onTestSearch}
      />,
    );

    expect(screen.getByText("端到端加密存储 · 同步至云端")).toBeTruthy();

    const keyInput = screen.getByLabelText("Tavily API Key") as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    expect(keyInput.placeholder).toContain("已保存加密密钥");

    // Reveal / hide toggle
    const toggleBtn = screen.getByRole("button", { name: "显示密钥" });
    fireEvent.click(toggleBtn);
    expect(keyInput.type).toBe("text");
    expect(screen.getByRole("button", { name: "隐藏密钥" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    // Enter new API key and test search (success)
    fireEvent.change(keyInput, { target: { value: "tvly-test-key-123" } });
    fireEvent.click(screen.getByRole("button", { name: "测试搜索" }));

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "✓ 连接正常 · 返回 5 条结果 · 380ms",
      );
    });
    expect(onTestSearch).toHaveBeenCalledWith({
      provider: "tavily",
      apiKey: "tvly-test-key-123",
    });

    // Test search (failure)
    fireEvent.click(screen.getByRole("button", { name: "测试搜索" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "× 验证失败：API Key 无效或额度不足",
      );
    });

    // Save configuration
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("✓ 已保存联网研究配置");
    });
    expect(onSave).toHaveBeenCalledWith({
      defaultSearchProvider: "tavily",
      defaultAgentMode: "explore",
      keyProvider: "tavily",
      apiKey: "tvly-test-key-123",
    });
  });

  it("hides API key and test button when switching to off and supports keyboard navigation", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const onTestSearch = vi.fn(async () => ({ ok: true as const, resultCount: 2, latencyMs: 120 }));

    const { container } = render(
      <ResearchSettingsSection
        settings={{ defaultSearchProvider: "jina" }}
        onSave={onSave}
        onTestSearch={onTestSearch}
      />,
    );

    const jinaCard = container.querySelector('[data-search-provider="jina"]') as HTMLButtonElement;
    jinaCard.focus();
    // ArrowRight moves from jina to off
    fireEvent.keyDown(jinaCard, { key: "ArrowRight" });

    const offCard = container.querySelector('[data-search-provider="off"]') as HTMLButtonElement;
    expect(offCard.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(offCard);
    expect(container.querySelector('[data-research-key-field="true"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "测试搜索" })).toBeNull();
    expect(screen.getByText(/已关闭联网搜索/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({ defaultSearchProvider: "off" });
    });
  });

  it("enforces zero hardcoded colors and zero raw HTML injection in source", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "ResearchSettingsSection.tsx"), "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/\brgba?\s*\(/i);
    expect(src).not.toMatch(/\bhsla?\s*\(/i);
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });
});
