import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    // Unedited satellite & weak link are soft-deleted; user-edited satellite is preserved!
    expect((await storage.getEntity("workspaces", "ws-0-0"))?.deleted_at).not.toBeNull();
    expect((await storage.getEntity("workspaces", "ws-0-1"))?.deleted_at).toBeNull();
    expect((await storage.getEntity("workspace_links", "weak-link-0"))?.deleted_at).not.toBeNull();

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
    fireEvent.click(screen.getByRole("button", { name: "系统菜单" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /主题/ }));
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

    // 5. [§7 #4] While NoteCard textarea has active focus, inner 4px hotspot is disabled while outer 8px still works
    const noteBody = cardD.querySelector("textarea") as HTMLTextAreaElement;
    noteBody.focus();
    const rectD = getWorkspaceCardScreenRect(cardD);
    const midY = rectD.top + rectD.height / 2;

    // 2px INSIDE left border while focused -> MUST NOT activate
    fireEvent.pointerMove(document, { clientX: rectD.left + 2, clientY: midY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: rectD.left + 2, clientY: midY, buttons: 0 });
    expect(cardD.classList.contains("is-edge-hot")).toBe(false);

    // 4px OUTSIDE left border while focused -> still activates cleanly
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
    const ws3 = document.querySelector('[data-workspace-id="ws-hub-3"]') as HTMLElement;
    expect(ws0 && ws3).toBeTruthy();

    const r0 = getDocCardScreenRect(ws0);
    const r3 = getDocCardScreenRect(ws3);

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

    // 2. Click-click connect ws-hub-0 -> ws-hub-3 (magnetic snap within 24px!)
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: startX, clientY: startY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: startX, clientY: startY, button: 0, buttons: 1 });
    fireEvent.pointerUp(document, { clientX: startX, clientY: startY, button: 0, buttons: 0 });

    const targetX = r3.right + 8; // within 24px magnetic radius
    const targetY = r3.top + r3.height / 2;
    fireEvent.pointerMove(document, { clientX: targetX, clientY: targetY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: targetX, clientY: targetY, button: 0, buttons: 1 });

    let createdLinkId = "";
    await waitFor(async () => {
      const links = await storage.listEntities("workspace_links");
      const found = links.find(
        (l) =>
          (l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-3") ||
          (l.source_workspace_id === "ws-hub-3" && l.target_workspace_id === "ws-hub-0"),
      );
      expect(found).toBeDefined();
      createdLinkId = found?.id ?? "";
    });

    // Wait a RAF frame so routedAtlasEdgesRef has the newly connected edge routed!
    await new Promise((r) => setTimeout(r, 40));

    // 3. Hover midpoint between ws-hub-0 and ws-hub-3 -> × disconnect button appears -> click ×
    const midX = (r0.left + r0.width / 2 + r3.left + r3.width / 2) / 2;
    const midY = (r0.bottom + r3.top) / 2;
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
        (l) => l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-3",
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
        (l) => l.source_workspace_id === "ws-hub-0" && l.target_workspace_id === "ws-hub-3",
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

    // [§7 #12] Atlas HUD: bottom-left ONLY '+ 新画布', bottom-right ONLY '···' system menu
    const dock = document.querySelector("[data-hud-dock]") as HTMLElement;
    const dockBtns = Array.from(dock.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(dockBtns).toEqual(["+ 新画布"]);

    const sysBtn = screen.getByRole("button", { name: "系统菜单" });
    expect(sysBtn.textContent?.trim()).toBe("···");
    // Offline Demo is NOT an alert -> no alert dot
    expect(sysBtn.querySelector(".hud__sys-dot")).toBeNull();

    // Top-right zoom readout, compass N, gesture hint bar, and ?lab=1 panel are strictly ABSENT
    expect(document.querySelector(".hud--top-right")).toBeNull();
    expect(document.querySelector(".hud--hint")).toBeNull();
    expect(screen.queryByRole("button", { name: "旋转回正北" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "手感调参面板" })).toBeNull();

    // Enter workspace ws-hub-0
    fireEvent.click(screen.getByRole("treeitem", { name: "注意力与 ADHD" }));
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    // Workspace bottom-left dock has ONLY '+ 笔记' and '+ 提问'
    const wsDockBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-hud-dock] button"),
    ).map((b) => b.textContent?.trim());
    expect(wsDockBtns).toEqual(["+ 笔记", "+ 提问"]);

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

    // AI card ··· menu houses 分叉 ×N, 重试, 切换模型, 复制全文, 删除
    fireEvent.click(cardA.querySelector('button[aria-label="卡片更多操作"]') as HTMLButtonElement);
    const aiMenuItems = Array.from(cardA.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.querySelector("span")?.textContent?.trim(),
    );
    expect(aiMenuItems).toEqual(["分叉 ×N", "重试", "切换模型", "复制全文", "删除"]);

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

    // System ··· menu contains 模型, 同步, 导出, 主题
    fireEvent.click(screen.getByRole("button", { name: "系统菜单" }));
    const sysMenuItems = Array.from(document.querySelectorAll(".sys-menu [role='menuitem']")).map(
      (el) => el.querySelector("span")?.textContent?.trim(),
    );
    expect(sysMenuItems).toEqual(["模型", "同步", "导出", "主题"]);
  });
});
