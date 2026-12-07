import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App.js";

afterEach(() => {
  cleanup();
});

describe("App", () => {
  it("renders the ADHD-Brainstorm placeholder heading", () => {
    render(<App />);

    const heading = screen.getByRole("heading", { level: 1, name: "ADHD-Brainstorm" });
    expect(heading.textContent).toBe("ADHD-Brainstorm");
  });
});
