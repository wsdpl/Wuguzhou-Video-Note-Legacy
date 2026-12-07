/**
 * Lazy access to Node/Electron modules.
 *
 * Obsidian mobile has no Node runtime. Importing "fs" etc. at module scope
 * would abort the whole plugin before it can show a mobile-friendly UI, so we
 * resolve Node modules only when a desktop-only code path actually touches
 * them. On mobile the proxy throws a readable error instead of crashing load.
 */
import { Platform } from "obsidian";

type NodeRequire = (id: string) => unknown;

function loadModule<T>(name: string): T {
  const globalWindow = window as unknown as { require?: NodeRequire };
  const loader =
    globalWindow.require ||
    (typeof require === "function" ? (require as NodeRequire) : undefined);
  if (!loader) {
    throw new Error(`「${name}」仅在 Obsidian 桌面端可用`);
  }
  return loader(name) as T;
}

function lazyModule<T>(name: string): T {
  let loaded: T | null = null;
  const get = (): T => {
    if (!loaded) loaded = loadModule<T>(name);
    return loaded;
  };
  return new Proxy({} as object, {
    get(_target, property) {
      const mod = get() as unknown as Record<PropertyKey, unknown>;
      return mod[property];
    },
    has(_target, property) {
      return property in (get() as unknown as object);
    },
  }) as T;
}

export const fs = lazyModule<typeof import("fs")>("fs");
export const path = lazyModule<typeof import("path")>("path");
export const os = lazyModule<typeof import("os")>("os");
export const http = lazyModule<typeof import("http")>("http");
export const https = lazyModule<typeof import("https")>("https");
export const crypto = lazyModule<typeof import("crypto")>("crypto");
export const childProcess = lazyModule<typeof import("child_process")>("child_process");

export function isMobileRuntime(): boolean {
  return Platform.isMobile;
}
