export type NativePlatformKind = "web" | "macos" | "windows" | "android";

export interface PlatformStreamHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

export interface PlatformStreamHttpMeta {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

export interface PlatformStreamHttpCallbacks {
  readonly onMeta?: (meta: PlatformStreamHttpMeta) => void;
  readonly onChunk: (chunk: Uint8Array) => void;
  readonly onDone?: () => void;
  readonly onError?: (error: Error) => void;
}

export interface PlatformSafeAreaInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly ime: number;
}

export interface PlatformSecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface PlatformWindowControls {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onCloseRequested(handler: () => Promise<boolean> | boolean): () => void;
  setTheme(theme: "light" | "dark"): Promise<void>;
  startDragging?: () => Promise<void>;
}

export interface PlatformSafeAreaController {
  getInsets(): PlatformSafeAreaInsets;
  subscribe(cb: (insets: PlatformSafeAreaInsets) => void): () => void;
}

export interface PlatformBridge {
  readonly platform: NativePlatformKind;
  readonly isNative: boolean;
  readonly appVersion: string;
  readonly hasLocalCliBridge: boolean;
  readonly secureStorage: PlatformSecureStorage;
  readonly streamHttp: (
    req: PlatformStreamHttpRequest,
    callbacks: PlatformStreamHttpCallbacks,
  ) => Promise<void>;
  readonly windowControls: PlatformWindowControls;
  readonly safeArea: PlatformSafeAreaController;
  readonly onHardwareBack: (handler: () => boolean) => () => void;
  readonly signalFirstFrameReady: () => Promise<void>;
  readonly openExternalUrl: (url: string) => Promise<void>;
}
