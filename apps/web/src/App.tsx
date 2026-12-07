import { SpatialApp, type SpatialAppProps } from "./components/SpatialApp.js";

export function App(props: SpatialAppProps = {}) {
  return <SpatialApp {...props} />;
}
