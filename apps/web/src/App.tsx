import { APP_METADATA } from "./health.js";

export function App() {
  return (
    <main
      className="placeholder"
      data-service={APP_METADATA.service}
      data-version={APP_METADATA.version}
    >
      <h1 className="placeholder__title">ADHD-Brainstorm</h1>
    </main>
  );
}
