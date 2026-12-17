import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { DEMO_SEED_TIMESTAMP } from "./data/demoDataset.js";
import { migrateLegacyDemoSatellites } from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function parseWorldTransform(worldEl: HTMLElement): { x: number; y: number; zoom: number } {
  const m = worldEl.style.transform.match(
    /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/,
  );
  return {
    x: Number(m?.[1] ?? 0),
    y: Number(m?.[2] ?? 0),
    zoom: Number(m?.[3] ?? 1),
  };
}

function getDocCardScreenRect(el: HTMLElement) {
  const worldEl = document.querySelector(".atlas-world") as HTMLElement;
  const cam = parseWorldTransform(worldEl);
  const wx = Number.parseFloat(el.style.left || "0");
  const wy = Number.parseFloat(el.style.top || "0");
  const ww = 180;
  const wh = 64;
  return {
    left: cam.x + wx * cam.zoom,
    top: cam.y + wy * cam.zoom,
    right: cam.x + (wx + ww) * cam.zoom,
    bottom: cam.y + (wy + wh) * cam.zoom,
    width: ww * cam.zoom,
    height: wh * cam.zoom,
  };
}

function getWorkspaceCardScreenRect(el: HTMLElement) {
  const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
  const cam = parseWorldTransform(worldEl);
  const wx = Number.parseFloat(el.style.left || "0");
  const wy = Number.parseFloat(el.style.top || "0");
  const ww = Number.parseFloat(el.style.width || "360");
  const wh = 210;
  return {
    left: cam.x + wx * cam.zoom,
    top: cam.y + wy * cam.zoom,
    right: cam.x + (wx + ww) * cam.zoom,
    bottom: cam.y + (wy + wh) * cam.zoom,
    width: ww * cam.zoom,
    height: wh * cam.zoom,
  };
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("v0.1.1 Minimalist Interaction Refactor (Spec §7 Acceptance Suite)", () => {
  it("[§7 #1] renders strictly 6 floating document cards on Home Atlas with zero satellites, crisp titles, DEMO_SEED_TIMESTAMP, and legacy satellite migration", async () => {
    const storage = new MemoryStorage({ clientId: "v011-atlas-check" });

    // Pre-seed two legacy satellite workspaces (one unedited at DEMO_SEED_TIMESTAMP, one user-edited) + legacy weak link
    await storage.putEntity(
      "workspaces",
      {
        id: "ws-0-0",
        title: "注意力与 ADHD · 延伸 1",
        summary: "",
        x: -360,
        y: -120,
        theme_token: "paper",
        pinned: 0,
        viewport_json: "{}",
        created_at: DEMO_SEED_TIMESTAMP,
        updated_at: DEMO_SEED_TIMESTAMP,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.putEntity(
      "workspaces",
      {
        id: "ws-0-1",
        title: "用户编辑过的卫星主题",
        summary: "",
        x: -310,
        y: -100,
        theme_token: "paper",
        pinned: 0,
        viewport_json: "{}",
        created_at: DEMO_SEED_TIMESTAMP,
        updated_at: DEMO_SEED_TIMESTAMP + 50_000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.putEntity(
      "workspace_links",
      {
        id: "weak-link-0",
        source_workspace_id: "ws-hub-0",
        target_workspace_id: "ws-hub-1",
        label: "",
        weight: 0.45,
        created_at: DEMO_SEED_TIMESTAMP,
        updated_at: DEMO_SEED_TIMESTAMP,
        deleted_at: null,
      },
      { skipOutbox: true },
    );

    const deletedCount = await migrateLegacyDemoSatellites(storage);
    expect(deletedCount).toBe(2);
    // Unedited pure-local satellite & weak link are physically purged (0 tombstones, 0 outbox); user-edited satellite is preserved!
    expect(await storage.getEntity("workspaces", "ws-0-0")).toBeNull();
    expect((await storage.getEntity("workspaces", "ws-0-1"))?.deleted_at).toBeNull();
    expect(await storage.getEntity("workspace_links", "weak-link-0")).toBeNull();
    expect(await storage.countOutbox()).toBe(0);

    // Fresh clean demo storage renders strictly 6 floating document cards
    const freshStorage = new MemoryStorage({ clientId: "v011-clean-atlas" });
    render(<App storage={freshStorage} fetchImpl={createOfflineFetch()} />);

    await waitFor(async () => {
      const ws = await freshStorage.listEntities("workspaces");
      expect(ws).toHaveLength(6);
    });

    const docCards = Array.from(document.querySelectorAll<HTMLElement>(".doc-card"));
    expect(docCards).toHaveLength(6);
    // All 6 titles remain crisp & readable, plus blank card shows "空白" meta
    expect(screen.getByText("注意力与 ADHD")).toBeTruthy();
    expect(screen.getByText("京都慢旅行")).toBeTruthy();
    expect(screen.getByText("空白")).toBeTruthy();
    // Zero legacy satellites exist
    expect(document.querySelector('[data-workspace-id="ws-0-0"]')).toBeNull();

    // All seeded demo workspaces & links keep exact DEMO_SEED_TIMESTAMP
    const seededWorkspaces = await freshStorage.listEntities("workspaces");
    for (const w of seededWorkspaces) {
      expect(w.created_at).toBe(DEMO_SEED_TIMESTAMP);
      expect(w.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    }
    const seededLinks = await freshStorage.listEntities("workspace_links");
    expect(seededLinks).toHaveLength(2);
    for (const l of seededLinks) {
      expect(l.created_at).toBe(DEMO_SEED_TIMESTAMP);
      expect(l.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    }

    // Switching to Starfield Dark keeps all 6 document cards mounted and crisp
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.click(screen.getByRole("button", { name: "星图" }));
    expect(document.documentElement.dataset.theme).toBe("star");
    expect(document.querySelectorAll(".doc-card")).toHaveLength(6);
  });

  it("[§7 #2 #3 #4] activates edge hotspot strictly on -4..+8px after 60ms dwell, ignores held-button text drag selection, and disables inner 4px while NoteCard textarea is focused", async () => {
    const storage = new MemoryStorage({ clientId: "v011-hotspot-test" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expect(cardA && cardD).toBeTruthy();

    const rectA = getWorkspaceCardScreenRect(cardA);
    const edgeX = rectA.right + 3;
    const edgeY = rectA.top + rectA.height / 2;

    // 1. First move onto border starts dwell timer -> NOT yet active before 60ms
    fireEvent.pointerMove(document, { clientX: edgeX, clientY: edgeY, buttons: 0 });
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);

    // 2. After >60ms dwell, hotspot activates (.is-edge-hot + visible anchor dot)
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: edgeX, clientY: edgeY, buttons: 0 });
    expect(cardA.classList.contains("is-edge-hot")).toBe(true);
    const anchorDot = document.querySelector(".edge-anchor-dot") as HTMLElement;
    expect(anchorDot.style.display).toBe("block");

    // 3. Moving deep inside card body immediately clears hotspot
    fireEvent.pointerMove(document, {
      clientX: rectA.left + rectA.width / 2,
      clientY: edgeY,
      buttons: 0,
    });
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);
    expect(anchorDot.style.display).toBe("none");

    // 4. [§7 #4] Drag-selecting text with primary mouse button held (buttons: 1) across the left border MUST NEVER activate hotspot
    fireEvent.pointerMove(document, { clientX: rectA.left + 2, clientY: edgeY, buttons: 1 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rectA.left - 3, clientY: edgeY, buttons: 1 });
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);

    // 5. [§7 #4] While NoteCard unified editor is active/focused, inner 4px hotspot is disabled; exiting edit restores outer hotspot
    fireEvent.doubleClick(cardD);
    const noteBody = cardD.querySelector("textarea") as HTMLTextAreaElement;
    expect(noteBody).toBeTruthy();
    noteBody.focus();
    const rectD = getWorkspaceCardScreenRect(cardD);
    const midY = rectD.top + rectD.height / 2;

    // 2px INSIDE left border while editing -> MUST NOT activate
    fireEvent.pointerMove(document, { clientX: rectD.left + 2, clientY: midY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rectD.left + 2, clientY: midY, buttons: 0 });
    expect(cardD.classList.contains("is-edge-hot")).toBe(false);

    // Exit edit mode via Escape -> 4px OUTSIDE left border activates cleanly again
    fireEvent.keyDown(noteBody, { key: "Escape" });
    fireEvent.pointerMove(document, { clientX: rectD.left - 4, clientY: midY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rectD.left - 4, clientY: midY, buttons: 0 });
    expect(cardD.classList.contains("is-edge-hot")).toBe(true);
  });

  it("[§7 #5 #6 #7] connects cards on Atlas via click-click & cancel, disconnects via × / Delete, and Undo / ⌘Z restores with a brand-new UUID (Tombstone-safe!)", async () => {
    const storage = new MemoryStorage({ clientId: "v011-atlas-connect-undo" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      const worldEl = document.querySelector(".atlas-world") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const ws0 = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;
    const ws1 = document.querySelector('[data-workspace-id="ws-hub-1"]') as HTMLElement;
    expect(ws0 && ws1).toBeTruthy();

    const r0 = getDocCardScreenRect(ws0);
    const r1 = getDocCardScreenRect(ws1);

    // 1. Start click-click edge link from ws-hub-0 -> cancel via Escape -> zero new links
    const startX = r0.right + 3;
    const startY = r0.top + r0.height / 2;
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: startX, clientY: startY, button: 0, buttons: 1 });
    fireEvent.pointerUp(document, { clientX: startX, clientY: startY, button: 0, buttons: 0 });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);
    expect(await storage.listEntities("workspace_links")).toHaveLength(2);

    // 2. Click-click connect ws-hub-0 -> ws-hub-1 (magnetic snap within 24px!)
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: startX, clientY: startY, button: 0, buttons: 1 });
    fireEvent.pointerUp(document, { clientX: startX, clientY: startY, button: 0, buttons: 0 });

    const targetX = r1.right + 8; // within 24px magnetic radius
    const targetY = r1.top + r1.height / 2;
    fireEvent.pointerMove(document, { clientX: targetX, clientY: targetY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: targetX, clientY: targetY, button: 0, buttons: 1 });

    let createdLinkId = "";
    await waitFor(async () => {
      const links = await storage.listEntities("workspace_links");
      const found = links.find(
        (l) =>
          (l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-1") ||
          (l.source_workspace_id === "ws-hub-1" && l.target_workspace_id === "ws-hub-0"),
      );
      expect(found).toBeDefined();
      createdLinkId = found?.id ?? "";
    });

    // Wait a RAF frame so routedAtlasEdgesRef has the newly connected edge routed!
    await new Promise((r) => setTimeout(r, 40));

    // 3. Hover midpoint between ws-hub-0 and ws-hub-1 -> × disconnect button appears -> click ×
    const midX = (r0.left + r0.width / 2 + r1.left + r1.width / 2) / 2;
    const midY = (r0.bottom + r1.top) / 2;
    fireEvent.pointerMove(document, { clientX: midX, clientY: midY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 40));

    const disconnectBtn = document.querySelector("[data-edge-disconnect-btn]") as HTMLButtonElement;
    expect(disconnectBtn.style.display).toBe("block");
    fireEvent.click(disconnectBtn);

    // Edge is immediately soft-deleted in storage (tombstone created) & 3s Undo pill renders!
    await waitFor(async () => {
      const deletedRec = await storage.getEntity("workspace_links", createdLinkId);
      expect(deletedRec?.deleted_at).not.toBeNull();
    });
    const undoPill = document.querySelector("[data-edge-undo-pill]") as HTMLButtonElement;
    expect(undoPill).toBeTruthy();
    expect(undoPill.textContent).toBe("撤销");

    // 4. Click 「撤销」 -> restores link with a BRAND-NEW UUID (never resurrects tombstoned ID!)
    fireEvent.click(undoPill);

    let restoredLinkId = "";
    await waitFor(async () => {
      const activeLinks = await storage.listEntities("workspace_links");
      const restored = activeLinks.find(
        (l) => l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-1",
      );
      expect(restored).toBeDefined();
      restoredLinkId = restored?.id ?? "";
    });
    expect(restoredLinkId).not.toBe(createdLinkId);
    expect(restoredLinkId.startsWith("wlink_")).toBe(true);
    // Original tombstoned record stays deleted (Tombstone-safe!)
    expect((await storage.getEntity("workspace_links", createdLinkId))?.deleted_at).not.toBeNull();

    // 5. Disconnect again via clicking curve + Delete key, then restore via ⌘Z (Meta+z)
    await new Promise((r) => setTimeout(r, 40));
    fireEvent.pointerDown(document, { clientX: midX, clientY: midY, button: 0, buttons: 1 });
    fireEvent.keyDown(window, { key: "Delete" });

    await waitFor(async () => {
      expect(
        (await storage.getEntity("workspace_links", restoredLinkId))?.deleted_at,
      ).not.toBeNull();
    });

    fireEvent.keyDown(window, { key: "z", metaKey: true });

    await waitFor(async () => {
      const activeLinks = await storage.listEntities("workspace_links");
      const restoredAgain = activeLinks.find(
        (l) => l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-1",
      );
      expect(restoredAgain).toBeDefined();
      expect(restoredAgain?.id).not.toBe(restoredLinkId);
      expect(restoredAgain?.id).not.toBe(createdLinkId);
    });
  });

  it("[§7 #7 workspace Tombstone-safe Undo] restores disconnected workspace edge with a new UUID via ⌘Z and clears Undo pill on view switch", async () => {
    const storage = new MemoryStorage({ clientId: "v011-ws-undo" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardB = document.querySelector('[data-node-id="B"]') as HTMLElement;
    const rA = getWorkspaceCardScreenRect(cardA);
    const rB = getWorkspaceCardScreenRect(cardB);

    // Wait a RAF frame for routedWsEdgesRef to populate
    await new Promise((r) => setTimeout(r, 40));

    // Scan horizontally along the gap between A (right) and B (left) to hit the A->B routed curve
    const gapX = (rA.right + rB.left) / 2;
    const minY = Math.min(rA.top, rB.top);
    const maxY = Math.max(rA.bottom, rB.bottom);
    let hitFound = false;
    for (let y = minY; y <= maxY; y += 6) {
      fireEvent.pointerMove(document, { clientX: gapX, clientY: y, buttons: 0 });
      await new Promise((r) => setTimeout(r, 18));
      const btn = document.querySelector("[data-edge-disconnect-btn]") as HTMLButtonElement;
      if (btn.style.display === "block") {
        hitFound = true;
        fireEvent.click(btn);
        break;
      }
    }
    expect(hitFound).toBe(true);

    let deletedEdgeId = "";
    await waitFor(async () => {
      const allEdges = await storage.listEntities("edges", {
        workspaceId: "ws-hub-0",
        includeDeleted: true,
      });
      const tomb = allEdges.find((e) => e.deleted_at !== null);
      expect(tomb).toBeDefined();
      deletedEdgeId = tomb?.id ?? "";
    });
    expect(document.querySelector("[data-edge-undo-pill]")).toBeTruthy();

    // Restore via Ctrl+Z -> brand-new UUID edge created, tombstoned edge stays deleted
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(async () => {
      const active = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(active.some((e) => e.id.startsWith("edge_") && e.id !== deletedEdgeId)).toBe(true);
    });
    expect((await storage.getEntity("edges", deletedEdgeId))?.deleted_at).not.toBeNull();
    expect(document.querySelector("[data-edge-undo-pill]")).toBeNull();
  });

  it("[§7 #8 #9 #10] Zoom-to-Dive caps empty-space zoom at 1.8, stretches 1.8..2.4 over a card with progress & dimming, auto-dives at 2.4, and caps return zoom <= 1.4", async () => {
    const storage = new MemoryStorage({ clientId: "v011-zoom-dive" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      const worldEl = document.querySelector(".atlas-world") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const atlasLayer = document.querySelector(".atlas-layer") as HTMLElement;
    const atlasWorld = document.querySelector(".atlas-world") as HTMLElement;

    // 1. [§7 #8] Pinch-zooming over EMPTY canvas caps strictly at 1.8 and never enters any workspace
    for (let i = 0; i < 20; i += 1) {
      fireEvent.wheel(atlasLayer, {
        ctrlKey: true,
        deltaY: -40,
        clientX: 10,
        clientY: 10,
      });
    }
    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(atlasWorld).zoom).toBeLessThanOrEqual(1.801);
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // 2. [§7 #9] Pinch-zooming over ws-hub-0 card enters 1.8..2.4 stretch zone -> dims siblings & advances progress bar
    const ws0 = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;
    const ws1 = document.querySelector('[data-workspace-id="ws-hub-1"]') as HTMLElement;
    const r0 = getDocCardScreenRect(ws0);
    const cx = r0.left + r0.width / 2;
    const cy = r0.top + r0.height / 2;

    fireEvent.pointerMove(document, { clientX: cx, clientY: cy, buttons: 0 });
    fireEvent.wheel(atlasLayer, { ctrlKey: true, deltaY: -12, clientX: cx, clientY: cy });
    await new Promise((r) => setTimeout(r, 35));

    const stretchedZoom = parseWorldTransform(atlasWorld).zoom;
    expect(stretchedZoom).toBeGreaterThan(1.8);
    expect(stretchedZoom).toBeLessThan(2.4);
    expect(Number.parseFloat(ws1.style.opacity || "1")).toBeLessThan(0.95);
    const progressEl = ws0.querySelector(".doc-card__progress") as HTMLElement;
    expect(progressEl.style.transform).toContain("scaleX(");

    // 3. Releasing before 2.4 (>160ms idle) rebounds smoothly back toward 1.8 without entering
    await new Promise((r) => setTimeout(r, 320));
    expect(parseWorldTransform(atlasWorld).zoom).toBeLessThanOrEqual(1.92);
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // 4. Continuing pinch over ws-hub-0 to >= 2.4 commits immediate portal dive into workspace!
    const r0After = getDocCardScreenRect(ws0);
    const cx2 = r0After.left + r0After.width / 2;
    const cy2 = r0After.top + r0After.height / 2;
    for (let i = 0; i < 16; i += 1) {
      fireEvent.wheel(atlasLayer, { ctrlKey: true, deltaY: -45, clientX: cx2, clientY: cy2 });
    }

    await waitFor(() => {
      const mode = document.querySelector(".spatial-root")?.getAttribute("data-view-mode");
      expect(mode === "entering" || mode === "workspace").toBe(true);
    });

    // 5. [§7 #10] Returning back to Home Atlas caps Atlas zoom <= 1.4 so user is never re-pulled in
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Atlas" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));

    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(atlasWorld).zoom).toBeLessThanOrEqual(1.401);
  });

  it("[§7 #11 #12] enforces radical UI subtraction on AI/Note/Timeline cards, bottom dock, system ··· menu, and absence of removed HUD chrome", async () => {
    const storage = new MemoryStorage({ clientId: "v011-ui-subtraction" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".doc-card")).toHaveLength(6);
    });

    // [§7 #12] Atlas HUD: bottom-left ONLY '+ 新画布', bottom-right unified Settings gear button (no retired ··· menu)
    const dock = document.querySelector("[data-hud-dock]") as HTMLElement;
    const dockBtns = Array.from(dock.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(dockBtns).toEqual(["+ 新画布"]);

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    expect(document.querySelector(".sys-menu")).toBeNull();
    // Offline Demo is NOT an alert -> no alert dot
    expect(settingsBtn.querySelector(".hud__sys-dot")).toBeNull();

    // Top-right zoom readout, compass N, gesture hint bar, and ?lab=1 panel are strictly ABSENT
    expect(document.querySelector(".hud--top-right")).toBeNull();
    expect(document.querySelector(".hud--lab-zoom")).toBeNull();
    expect(document.querySelector(".hud--hint")).toBeNull();
    expect(screen.queryByRole("button", { name: "旋转回正北" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "手感实验调参面板" })).toBeNull();

    // Enter workspace ws-hub-0
    fireEvent.click(screen.getByRole("treeitem", { name: "注意力与 ADHD" }));
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    // Workspace bottom-left dock has consolidated '+ {默认类型}' + '▾' kind picker
    const wsDockBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-hud-dock] .hud__split-create > button"),
    ).map((b) => b.textContent?.trim());
    expect(wsDockBtns).toEqual(["+ 笔记", "▾"]);

    // [§7 #11] AI Branch Card footer has strictly 2 buttons ('追问' + '···' idle), zero old link/merge/Demo buttons
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const footerBtns = Array.from(
      cardA.querySelectorAll<HTMLButtonElement>(".card__foot > button"),
    );
    expect(footerBtns).toHaveLength(2);
    expect(footerBtns.map((b) => b.textContent?.trim())).toEqual(["追问", "···"]);
    expect(cardA.textContent).not.toContain("Demo");

    // ZERO old connect/merge buttons anywhere in the entire workspace DOM
    for (const forbidden of ["关联", "汇聚", "连接到此", "作为汇聚目标"]) {
      const match = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === forbidden,
      );
      expect(match).toBeUndefined();
    }

    // AI card ··· menu houses 分叉 ×N, 重试, 换模型, 复制全文, 删除
    fireEvent.click(cardA.querySelector('button[aria-label="卡片更多操作"]') as HTMLButtonElement);
    const aiMenuItems = Array.from(cardA.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.querySelector("span")?.textContent?.trim(),
    );
    expect(aiMenuItems).toEqual(["分叉 ×N", "重试", "换模型", "复制全文", "删除"]);

    // NoteCard has no footer and exposes top-right ··· menu with 复制, 删除
    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expect(cardD.querySelector(".card__foot")).toBeNull();
    fireEvent.click(cardD.querySelector('button[aria-label="笔记更多操作"]') as HTMLButtonElement);
    const noteMenuItems = Array.from(cardD.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.querySelector("span")?.textContent?.trim(),
    );
    expect(noteMenuItems).toEqual(["复制", "删除"]);

    // TimelineTaskCard header has '+ 任务' and '···' -> '删除'
    const cardE = document.querySelector('[data-node-id="E"]') as HTMLElement;
    expect(cardE.querySelector(".card__foot")).toBeNull();
    fireEvent.click(
      cardE.querySelector('button[aria-label="时间线更多操作"]') as HTMLButtonElement,
    );
    const tlMenuItems = Array.from(cardE.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.querySelector("span")?.textContent?.trim(),
    );
    expect(tlMenuItems).toEqual(["删除"]);

    // Unified Settings modal exposes all 5 tabs: 模型, 同步与安全, 画布, 外观, 数据
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const settingsTabs = Array.from(
      document.querySelectorAll('[role="dialog"][aria-label="设置"] [role="tab"]'),
    ).map((el) => el.textContent?.trim());
    expect(settingsTabs).toEqual(["模型", "同步与安全", "画布", "外观", "数据"]);
  });
});

describe("PR #10 Round 2 Root-Cause Regression Suite (2 P0 + 10 P1 + P2s)", () => {
  it("[P0-2] <React.StrictMode> + 新画布 creates strictly 1 workspace (never 2) on Enter + blur", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-strict-draft" });
    render(
      <StrictMode>
        <App storage={storage} fetchImpl={createOfflineFetch()} />
      </StrictMode>,
    );

    await waitFor(async () => {
      expect(await storage.listEntities("workspaces")).toHaveLength(6);
    });

    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const input = screen.getByRole("textbox", { name: "新画布名称" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "严格模式唯一画布" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);

    await waitFor(async () => {
      const ws = await storage.listEntities("workspaces");
      expect(ws).toHaveLength(7);
      const created = ws.filter((w) => w.title === "严格模式唯一画布");
      expect(created).toHaveLength(1);
    });

    expect(screen.getAllByText("严格模式唯一画布")).toHaveLength(1);
  });

  it("[P1-1] × disconnect button suppresses nearby card edge hotspot when pointer is inside visible × hit area", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-x-priority" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    // Place card B very close to card A (12px gap) so the edge midpoint × sits RIGHT inside both cards' 8px outer hotspot bands!
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardB = document.querySelector('[data-node-id="B"]') as HTMLElement;
    expect(cardA && cardB).toBeTruthy();

    // First make sure edge-a-b is routed and hovered
    const rA = getWorkspaceCardScreenRect(cardA);
    const rB = getWorkspaceCardScreenRect(cardB);
    await new Promise((r) => setTimeout(r, 40));

    const gapX = (rA.right + rB.left) / 2;
    const minY = Math.min(rA.top, rB.top);
    const maxY = Math.max(rA.bottom, rB.bottom);
    let midX = gapX;
    let midY = (minY + maxY) / 2;
    const disconnectBtn = document.querySelector("[data-edge-disconnect-btn]") as HTMLButtonElement;
    expect(disconnectBtn.querySelector(".edge-disconnect-btn__circle")).toBeTruthy();

    for (let y = minY; y <= maxY; y += 6) {
      fireEvent.pointerMove(document, { clientX: gapX, clientY: y, buttons: 0 });
      await new Promise((r) => setTimeout(r, 18));
      if (disconnectBtn.style.display === "block") {
        midX = Number.parseFloat(disconnectBtn.style.left || String(gapX));
        midY = Number.parseFloat(disconnectBtn.style.top || String(y));
        break;
      }
    }
    expect(disconnectBtn.style.display).toBe("block");

    // Hovering within xKeepPx of visible × (even after > 60ms dwell) MUST keep × visible and NEVER activate .is-edge-hot!
    fireEvent.pointerMove(document, { clientX: midX + 6, clientY: midY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 80));
    fireEvent.pointerMove(document, { clientX: midX + 6, clientY: midY, buttons: 0 });
    expect(disconnectBtn.style.display).toBe("block");
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);
    expect(cardB.classList.contains("is-edge-hot")).toBe(false);

    // PointerDown inside × hit radius (14px) disconnects edge directly instead of starting edge-connect!
    fireEvent.pointerDown(document, { clientX: midX + 6, clientY: midY, button: 0, buttons: 1 });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);
    await waitFor(async () => {
      const deleted = (
        await storage.listEntities("edges", { workspaceId: "ws-hub-0", includeDeleted: true })
      ).find((e) => e.deleted_at !== null);
      expect(deleted).toBeDefined();
    });
  });

  it("[P1-2] blocks workspace wheel & Safari gesture pinch for 300ms after Zoom-to-Dive lands and immediately caps Atlas zoom <= 1.4 when exitWorkspace() starts", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-dive-lock" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      const worldEl = document.querySelector(".atlas-world") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const atlasLayer = document.querySelector(".atlas-layer") as HTMLElement;
    const atlasWorld = document.querySelector(".atlas-world") as HTMLElement;
    const wsLayer = document.querySelector(".workspace-layer") as HTMLElement;
    const wsWorld = document.querySelector(".workspace-layer .world-container") as HTMLElement;
    const ws0 = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;

    // 1. Zoom-to-Dive past 2.4 over ws-hub-0
    const r0 = getDocCardScreenRect(ws0);
    const cx = r0.left + r0.width / 2;
    const cy = r0.top + r0.height / 2;
    for (let i = 0; i < 18; i += 1) {
      fireEvent.wheel(atlasLayer, { ctrlKey: true, deltaY: -45, clientX: cx, clientY: cy });
    }

    // Wait for portal entering to settle into "workspace" (justEnteredNodeId fires and starts 300ms lock)
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      },
      { timeout: 2500 },
    );

    const zoomAtLanding = parseWorldTransform(wsWorld).zoom;

    // 2. Immediately dispatch wheel pinch AND Safari gesturechange inside the 300ms lock window -> MUST BE BLOCKED!
    fireEvent.wheel(wsLayer, { ctrlKey: true, deltaY: -80, clientX: 500, clientY: 400 });
    const gs = new Event("gesturestart", { cancelable: true });
    Object.defineProperty(gs, "scale", { value: 1 });
    wsLayer.dispatchEvent(gs);
    const gc = new Event("gesturechange", { cancelable: true });
    Object.defineProperty(gc, "scale", { value: 1.5 });
    wsLayer.dispatchEvent(gc);
    wsLayer.dispatchEvent(new Event("gestureend"));

    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(wsWorld).zoom).toBeCloseTo(zoomAtLanding, 4);

    // 3. After 320ms (> 300ms lock), workspace pinch zoom works normally again
    await new Promise((r) => setTimeout(r, 320));
    fireEvent.wheel(wsLayer, { ctrlKey: true, deltaY: -60, clientX: 500, clientY: 400 });
    await new Promise((r) => setTimeout(r, 30));
    expect(parseWorldTransform(wsWorld).zoom).toBeGreaterThan(zoomAtLanding + 0.01);

    // 4. Initiating exitWorkspace() IMMEDIATELY caps Atlas zoom <= 1.4 BEFORE the exit transition completes!
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    expect(parseWorldTransform(atlasWorld).zoom).toBeLessThanOrEqual(1.401);
  });

  it("[P1-3 & P1-6] tracks open card menus via Set without underflow, adds .has-menu-open on root .card across all 3 card types, and clears on exitWorkspace()", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-menu-set" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    const cardE = document.querySelector('[data-node-id="E"]') as HTMLElement;

    // 1. Open ··· menu on all 3 card types -> root .card gets .has-menu-open
    const btnA = cardA.querySelector('button[aria-label="卡片更多操作"]') as HTMLButtonElement;
    const btnD = cardD.querySelector('button[aria-label="笔记更多操作"]') as HTMLButtonElement;
    const btnE = cardE.querySelector('button[aria-label="时间线更多操作"]') as HTMLButtonElement;

    fireEvent.click(btnA);
    expect(cardA.classList.contains("has-menu-open")).toBe(true);

    // While card A menu is open, edge hotspots are suppressed
    const rA = getWorkspaceCardScreenRect(cardA);
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);

    // Close card A menu -> .has-menu-open removed
    fireEvent.click(btnA);
    expect(cardA.classList.contains("has-menu-open")).toBe(false);

    // Open NoteCard & TimelineTaskCard menus -> both get .has-menu-open on root .card
    fireEvent.click(btnD);
    expect(cardD.classList.contains("has-menu-open")).toBe(true);
    fireEvent.click(btnD);
    expect(cardD.classList.contains("has-menu-open")).toBe(false);

    fireEvent.click(btnE);
    expect(cardE.classList.contains("has-menu-open")).toBe(true);

    // Exit workspace while cardE menu is open -> openCardMenuIdsRef is cleared!
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });

    // Edge hotspots on Atlas work immediately (not stuck suppressed by stale open menu count!)
    const ws0 = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;
    const r0 = getDocCardScreenRect(ws0);
    fireEvent.pointerMove(document, { clientX: r0.right + 3, clientY: r0.top + 32, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: r0.right + 3, clientY: r0.top + 32, buttons: 0 });
    expect(ws0.classList.contains("is-edge-hot")).toBe(true);
  });

  it("[P1-4 & P2-1] clears stuck hotspot/linking state on workspaceLayer pointerLeave, window blur, and .hud clicks", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-blur-cleanup" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const wsLayer = document.querySelector(".workspace-layer") as HTMLElement;
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const rA = getWorkspaceCardScreenRect(cardA);

    // Activate hotspot -> pointerLeave on workspaceLayer clears .is-edge-hot and body.is-edge-hover
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    expect(cardA.classList.contains("is-edge-hot")).toBe(true);

    fireEvent.pointerLeave(wsLayer);
    expect(cardA.classList.contains("is-edge-hot")).toBe(false);
    expect(document.body.classList.contains("is-edge-hover")).toBe(false);

    // Start edge-connect -> window blur cancels linking & removes crosshair class
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    fireEvent.pointerDown(document, {
      clientX: rA.right + 3,
      clientY: rA.top + 80,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(document, {
      clientX: rA.right + 3,
      clientY: rA.top + 80,
      button: 0,
      buttons: 0,
    });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);

    fireEvent(window, new Event("blur"));
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);

    // Start edge-connect again -> clicking a .hud button cancels edge-connect first
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rA.right + 3, clientY: rA.top + 80, buttons: 0 });
    fireEvent.pointerDown(document, {
      clientX: rA.right + 3,
      clientY: rA.top + 80,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(document, {
      clientX: rA.right + 3,
      clientY: rA.top + 80,
      button: 0,
      buttons: 0,
    });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    fireEvent.pointerDown(settingsBtn, { button: 0, buttons: 1 });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);
  });

  it("[P1-7] supports Backspace/Delete card deletion with Tombstone-safe ⌘Z Undo (new node & edge UUIDs) and blocks AiBranchCard R shortcut while drawer is open", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-card-delete-undo" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.length).toBeGreaterThanOrEqual(6);
    });

    const cardC = document.querySelector('[data-node-id="C"]') as HTMLElement;
    expect(cardC).toBeTruthy();

    // Select card C
    fireEvent.pointerDown(cardC);
    fireEvent.pointerUp(cardC);
    expect(cardC.classList.contains("is-selected")).toBe(true);

    // Open Settings modal -> pressing 'R' MUST NOT trigger retry on background selected card C!
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "r" });
    expect(cardC.getAttribute("data-ai-status")).toBe("completed");

    // Close Settings modal via Escape
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();

    // Press Backspace on selected card C -> soft-deletes C AND its incident edges (edge-a-c, edge-c-f), shows 3s 「撤销」 pill
    fireEvent.keyDown(window, { key: "Backspace" });

    await waitFor(async () => {
      expect((await storage.getEntity("nodes", "C"))?.deleted_at).not.toBeNull();
      expect((await storage.getEntity("edges", "edge-a-c"))?.deleted_at).not.toBeNull();
      expect((await storage.getEntity("edges", "edge-c-f"))?.deleted_at).not.toBeNull();
    });
    expect(document.querySelector('[data-node-id="C"]')).toBeNull();
    const undoPill = document.querySelector('[data-edge-undo-pill][data-undo-type="card"]');
    expect(undoPill).toBeTruthy();

    // Press ⌘Z (Meta+z) -> restores card AND its 2 incident edges with BRAND-NEW UUIDs (remapping endpoints!), keeping original C/edges tombstoned!
    fireEvent.keyDown(window, { key: "z", metaKey: true });

    let restoredNodeId = "";
    await waitFor(async () => {
      const activeNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const restored = activeNodes.find(
        (n) => n.id !== "C" && n.id.startsWith("branch_") && n.prompt.includes("学习策略"),
      );
      expect(restored).toBeDefined();
      restoredNodeId = restored?.id ?? "";

      const activeEdges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      const inEdge = activeEdges.find(
        (e) => e.source_node_id === "A" && e.target_node_id === restoredNodeId,
      );
      const outEdge = activeEdges.find(
        (e) => e.source_node_id === restoredNodeId && e.target_node_id === "F",
      );
      expect(inEdge).toBeDefined();
      expect(outEdge).toBeDefined();
      expect(inEdge?.id).not.toBe("edge-a-c");
      expect(outEdge?.id).not.toBe("edge-c-f");
      expect(inEdge?.id.startsWith("edge_")).toBe(true);
      expect(outEdge?.id.startsWith("edge_")).toBe(true);
    });

    // Original tombstoned node & edges remain deleted (Tombstone-safe!)
    expect((await storage.getEntity("nodes", "C"))?.deleted_at).not.toBeNull();
    expect((await storage.getEntity("edges", "edge-a-c"))?.deleted_at).not.toBeNull();
    expect((await storage.getEntity("edges", "edge-c-f"))?.deleted_at).not.toBeNull();
    expect(document.querySelector(`[data-node-id="${restoredNodeId}"]`)).toBeTruthy();
  });

  it("[P1-8 & P2-2] TimelineTaskCard enters inline edit mode via Enter and F2 with auto-focus on title input", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-timeline-kbd" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="E"]')).toBeTruthy();
    });

    const taskLabel = screen.getByRole("button", { name: "读 Schultz 1997" });

    // Press Enter -> opens inline edit form & auto-focuses title input
    fireEvent.keyDown(taskLabel, { key: "Enter" });
    const editInput = screen.getByRole("textbox", { name: "编辑任务标题" }) as HTMLInputElement;
    expect(editInput.value).toBe("读 Schultz 1997");
    expect(document.activeElement).toBe(editInput);

    // Escape closes inline edit form
    fireEvent.keyDown(editInput, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "编辑任务标题" })).toBeNull();

    // Press F2 -> opens inline edit form again & auto-focuses title input
    fireEvent.keyDown(taskLabel, { key: "F2" });
    const editInput2 = screen.getByRole("textbox", { name: "编辑任务标题" }) as HTMLInputElement;
    expect(editInput2.value).toBe("读 Schultz 1997");
    expect(document.activeElement).toBe(editInput2);
  });

  it("[P1-9] Chinese IME isComposing / keyCode 229 guards prevent premature submit, cancel, or global shortcut triggers", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-ime-guard" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(async () => {
      expect(await storage.listEntities("workspaces")).toHaveLength(6);
    });

    // 1. + 新画布 draft input ignores Enter & Escape during IME composition (both isComposing: true and keyCode: 229)
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const draftInput = screen.getByRole("textbox", { name: "新画布名称" }) as HTMLInputElement;
    fireEvent.change(draftInput, { target: { value: "zhongwen" } });

    fireEvent.keyDown(draftInput, { key: "Enter", isComposing: true });
    expect(screen.getByRole("textbox", { name: "新画布名称" })).toBeTruthy();
    expect(await storage.listEntities("workspaces")).toHaveLength(6);

    fireEvent.keyDown(draftInput, { key: "Enter", keyCode: 229 });
    expect(screen.getByRole("textbox", { name: "新画布名称" })).toBeTruthy();
    expect(await storage.listEntities("workspaces")).toHaveLength(6);

    fireEvent.keyDown(draftInput, { key: "Escape", isComposing: true });
    expect(screen.getByRole("textbox", { name: "新画布名称" })).toBeTruthy();

    fireEvent.keyDown(draftInput, { key: "Escape", keyCode: 229 });
    expect(screen.getByRole("textbox", { name: "新画布名称" })).toBeTruthy();

    // Cleanly cancel after composition finishes
    fireEvent.keyDown(draftInput, { key: "Escape", isComposing: false });
    expect(screen.queryByRole("textbox", { name: "新画布名称" })).toBeNull();

    // 2. Global keydown ignores Backspace/Escape during IME composition inside workspace
    fireEvent.click(screen.getByRole("treeitem", { name: "注意力与 ADHD" }));
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    fireEvent.pointerDown(cardA);
    fireEvent.keyDown(window, { key: "Backspace", isComposing: true });
    fireEvent.keyDown(window, { key: "Backspace", keyCode: 229 });
    expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeNull();
  });

  it("[P2-3, P2-4 & P2-5] preserves main@2114d6a ws-hub-1..4 ID-to-title mapping, hides alert dot on uninitialized backend, and shows zoom readout only in ?lab=1", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-p2-checks" });
    // Backend reachable but uninitialized (fresh deploy before password setup) -> alert dot MUST NOT light up!
    const uninitializedFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ initialized: false, authenticated: false, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={uninitializedFetch} />);

    await waitFor(async () => {
      const ws = await storage.listEntities("workspaces");
      expect(ws).toHaveLength(6);
    });

    // Exact ws-hub-0..5 mapping matching main@2114d6a
    const byId = new Map((await storage.listEntities("workspaces")).map((w) => [w.id, w.title]));
    expect(byId.get("ws-hub-0")).toBe("注意力与 ADHD");
    expect(byId.get("ws-hub-1")).toBe("Rust 所有权");
    expect(byId.get("ws-hub-2")).toBe("量子计算入门");
    expect(byId.get("ws-hub-3")).toBe("2027 Q1 规划");
    expect(byId.get("ws-hub-4")).toBe("长文写作结构");
    expect(byId.get("ws-hub-5")).toBe("京都慢旅行");

    // Same-origin uninitialized cloud shows AuthGate setup card; clicking local trial enters app with zero gear dot
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "暂不同步，仅本地试用" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    expect(settingsBtn.querySelector(".hud__sys-dot")).toBeNull();
    expect(document.querySelector(".hud--lab-zoom")).toBeNull();

    // When backend IS initialized and needs login -> bottom-right gear still has NO dot; top-right SyncStatusIndicator shows clickable login capsule
    cleanup();
    const lockedFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ initialized: true, authenticated: false, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as unknown as typeof fetch;
    render(<App storage={storage} fetchImpl={lockedFetch} />);
    await waitFor(() => {
      const lockedSettingsBtn = screen.getByRole("button", { name: "设置" });
      expect(lockedSettingsBtn.querySelector(".hud__sys-dot")).toBeNull();
      expect(screen.getByRole("button", { name: "未登录 · 点击登录" })).toBeTruthy();
    });

    // Re-render in ?lab=1 mode -> zoom readout IS rendered
    cleanup();
    window.history.replaceState({}, "", "/?lab=1");
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);
    expect(document.querySelector(".hud--lab-zoom")).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "手感实验调参面板" })).toBeTruthy();
  });
});

describe("PR #10 Round 3 Surgical Regression Suite (P1-2, P1-3, P1-4)", () => {
  it("[R3 P1-2] remaps surviving child cards' parentId AND sourceSelection.sourceNodeId to newNodeId in React state & StorageAdapter on parent card ⌘Z Undo", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-r3-p1-2-remap" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.some((n) => n.id === "A")).toBe(true);
      expect(nodes.some((n) => n.id === "B")).toBe(true);
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    expect(cardA).toBeTruthy();
    // Before delete: opening ReadingPanel for card A renders the highlight anchor pointing to child card B
    const expandA = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    expect(expandA).toBeTruthy();
    fireEvent.click(expandA as HTMLButtonElement);
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(panel?.querySelector('[data-anchor-to="B"]')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭阅读侧栏" }));

    // Select parent card A and soft-delete via Backspace
    fireEvent.pointerDown(cardA);
    fireEvent.pointerUp(cardA);
    fireEvent.keyDown(window, { key: "Backspace" });

    await waitFor(async () => {
      expect((await storage.getEntity("nodes", "A"))?.deleted_at).not.toBeNull();
    });
    expect(document.querySelector('[data-node-id="A"]')).toBeNull();

    // Press ⌘Z -> restores parent card under brand-new UUID AND remaps child B & C references!
    fireEvent.keyDown(window, { key: "z", metaKey: true });

    let newParentId = "";
    await waitFor(async () => {
      const activeNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const restoredA = activeNodes.find(
        (n) => n.id !== "A" && n.id.startsWith("branch_") && n.prompt.includes("ADHD"),
      );
      expect(restoredA).toBeDefined();
      newParentId = restoredA?.id ?? "";

      // Verify StorageAdapter persisted remapped parent_id & source_selection_json.sourceNodeId on child B, and parent_id on child C!
      const persistedB = await storage.getEntity("nodes", "B");
      const persistedC = await storage.getEntity("nodes", "C");
      expect(persistedB?.parent_id).toBe(newParentId);
      expect(persistedC?.parent_id).toBe(newParentId);
      const parsedSel = persistedB?.source_selection_json
        ? (JSON.parse(persistedB.source_selection_json) as { sourceNodeId: string })
        : null;
      expect(parsedSel?.sourceNodeId).toBe(newParentId);
    });

    // Verify React state updated too: restored parent card renders the source highlight underline for child B in ReadingPanel!
    const restoredCardEl = document.querySelector(`[data-node-id="${newParentId}"]`) as HTMLElement;
    expect(restoredCardEl).toBeTruthy();
    const expandRestored = Array.from(restoredCardEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    expect(expandRestored).toBeTruthy();
    fireEvent.click(expandRestored as HTMLButtonElement);
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(panel?.querySelector('[data-anchor-to="B"]')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭阅读侧栏" }));

    // Clicking quote jump-back on surviving child card B flashes the newly restored parent card!
    const cardB = document.querySelector('[data-node-id="B"]') as HTMLElement;
    const quoteJumpBtn = cardB.querySelector(".card__source-quote") as HTMLButtonElement;
    expect(quoteJumpBtn).toBeTruthy();
    fireEvent.click(quoteJumpBtn);
    await waitFor(() => {
      expect(restoredCardEl.classList.contains("is-flashing")).toBe(true);
    });
  });

  it("[R3 P1-3] normalizes active streaming/queued AI card status to aborted with HH:MM timestampLabel on Delete + ⌘Z Undo", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-r3-p1-3-stream-undo" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.some((n) => n.id === "C")).toBe(true);
    });

    // 1. Spawn a brand-new streaming AI card via dock dropdown -> immediately in "streaming" status
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /AI 问答/ }));

    let streamingId = "";
    await waitFor(() => {
      const streamingCard = document.querySelector(
        '[data-node-kind="ai_branch"][data-ai-status="streaming"]',
      ) as HTMLElement | null;
      expect(streamingCard).toBeTruthy();
      streamingId = streamingCard?.dataset.nodeId ?? "";
    });

    // Delete the active streaming card via Backspace while still streaming
    const streamingEl = document.querySelector(`[data-node-id="${streamingId}"]`) as HTMLElement;
    fireEvent.pointerDown(streamingEl);
    fireEvent.pointerUp(streamingEl);
    fireEvent.keyDown(window, { key: "Backspace" });

    await waitFor(async () => {
      expect((await storage.getEntity("nodes", streamingId))?.deleted_at).not.toBeNull();
    });

    // Press ⌘Z -> restored card MUST have status "aborted" and formatted HH:MM timestampLabel (never "streaming" / "queued"!)
    fireEvent.keyDown(window, { key: "z", metaKey: true });

    let restoredStreamingId = "";
    await waitFor(async () => {
      const activeNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const restored = activeNodes.find(
        (n) =>
          n.id !== streamingId &&
          n.id.startsWith("branch_") &&
          n.prompt.includes("探索一个新的延伸角度"),
      );
      expect(restored).toBeDefined();
      restoredStreamingId = restored?.id ?? "";
      const meta = restored?.ai_meta_json
        ? (JSON.parse(restored.ai_meta_json) as { status: string; timestampLabel: string })
        : null;
      expect(meta?.status).toBe("aborted");
      expect(meta?.timestampLabel).toMatch(/^\d{2}:\d{2}$/);
    });

    const restoredEl = document.querySelector(
      `[data-node-id="${restoredStreamingId}"]`,
    ) as HTMLElement;
    expect(restoredEl).toBeTruthy();
    expect(restoredEl.getAttribute("data-ai-status")).toBe("aborted");

    // 2. Also verify a "queued" AI card deleted + ⌘Z undone normalizes to "aborted" + HH:MM
    cleanup();
    const queuedStorage = new MemoryStorage({ clientId: "pr10-r3-p1-3-queued-undo" });
    await queuedStorage.putEntity(
      "workspaces",
      {
        id: "ws-queued",
        title: "排队测试",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 1,
        viewport_json: "{}",
      },
      { skipOutbox: true },
    );
    await queuedStorage.putEntity(
      "nodes",
      {
        id: "queued-node-1",
        workspace_id: "ws-queued",
        kind: "ai_branch",
        parent_id: null,
        x: 100,
        y: 100,
        width: 400,
        height: null,
        title: "排队中的问题",
        prompt: "排队中的问题",
        content: "",
        summary: "排队中的问题",
        source_selection_json: null,
        timeline_json: null,
        ai_meta_json: JSON.stringify({
          providerId: "p-1",
          model: "gpt-4o-mini",
          status: "queued",
          timestampLabel: "排队中",
        }),
        collapsed: 0,
      },
      { skipOutbox: true },
    );

    render(
      <App
        initialWorkspaceId="ws-queued"
        storage={queuedStorage}
        fetchImpl={createOfflineFetch()}
      />,
    );

    await waitFor(() => {
      const qEl = document.querySelector('[data-node-id="queued-node-1"]');
      expect(qEl?.getAttribute("data-ai-status")).toBe("queued");
    });

    const queuedEl = document.querySelector('[data-node-id="queued-node-1"]') as HTMLElement;
    fireEvent.pointerDown(queuedEl);
    fireEvent.pointerUp(queuedEl);
    fireEvent.keyDown(window, { key: "Backspace" });

    await waitFor(async () => {
      expect((await queuedStorage.getEntity("nodes", "queued-node-1"))?.deleted_at).not.toBeNull();
    });

    fireEvent.keyDown(window, { key: "z", metaKey: true });

    await waitFor(async () => {
      const activeNodes = await queuedStorage.listEntities("nodes", { workspaceId: "ws-queued" });
      const restored = activeNodes.find((n) => n.id !== "queued-node-1");
      expect(restored).toBeDefined();
      const meta = restored?.ai_meta_json
        ? (JSON.parse(restored.ai_meta_json) as { status: string; timestampLabel: string })
        : null;
      expect(meta?.status).toBe("aborted");
      expect(meta?.timestampLabel).toMatch(/^\d{2}:\d{2}$/);
    });
  });

  it("[R3 P1-4] keeps × disconnect button visible past 200ms when workspaceLayer pointerLeave has relatedTarget inside .edge-disconnect-btn", async () => {
    const storage = new MemoryStorage({ clientId: "pr10-r3-p1-4-sibling-leave" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const wsLayer = document.querySelector(".workspace-layer") as HTMLElement;
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardB = document.querySelector('[data-node-id="B"]') as HTMLElement;
    const disconnectBtn = document.querySelector("[data-edge-disconnect-btn]") as HTMLButtonElement;
    const circleEl = disconnectBtn.querySelector(".edge-disconnect-btn__circle") as HTMLElement;
    expect(wsLayer && cardA && cardB && disconnectBtn && circleEl).toBeTruthy();

    await new Promise((r) => setTimeout(r, 40));
    const rA = getWorkspaceCardScreenRect(cardA);
    const rB = getWorkspaceCardScreenRect(cardB);
    const gapX = (rA.right + rB.left) / 2;
    const minY = Math.min(rA.top, rB.top);
    const maxY = Math.max(rA.bottom, rB.bottom);

    let hitFound = false;
    for (let y = minY; y <= maxY; y += 6) {
      fireEvent.pointerMove(document, { clientX: gapX, clientY: y, buttons: 0 });
      await new Promise((r) => setTimeout(r, 18));
      if (disconnectBtn.style.display === "block") {
        hitFound = true;
        break;
      }
    }
    expect(hitFound).toBe(true);

    // Simulate sibling × button spawning directly under a stationary mouse:
    // workspaceLayer receives pointerleave with relatedTarget pointing inside .edge-disconnect-btn!
    fireEvent.pointerLeave(wsLayer, { relatedTarget: circleEl });
    fireEvent.pointerEnter(disconnectBtn);

    // Wait > 200ms (past EDGE_CONNECT_METRICS.xHideDelayMs) with NO further pointer moves
    await new Promise((r) => setTimeout(r, 260));

    // × button MUST still be visible and clickable!
    expect(disconnectBtn.style.display).toBe("block");

    // Clicking × disconnects the edge cleanly
    fireEvent.click(disconnectBtn);
    await waitFor(async () => {
      const deleted = (
        await storage.listEntities("edges", { workspaceId: "ws-hub-0", includeDeleted: true })
      ).find((e) => e.deleted_at !== null);
      expect(deleted).toBeDefined();
    });
  });
});
