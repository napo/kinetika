// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * ONNX Runtime Web adapter for automatic detection.
 *
 * CPU-first: the WASM execution provider always works and is the
 * default. When the performance mode is "Auto" and the browser
 * exposes WebGPU, the WebGPU provider is tried first and any failure
 * falls back to WASM — the provider actually in use is reported to
 * the UI, never assumed. The same webview path runs on desktop
 * (Tauri) and web; a native runtime (CoreML/DirectML/OpenVINO NPU)
 * is future work, declared in docs/DETECTION.md.
 *
 * The runtime (~29 MB WASM) and model weights are loaded lazily, only
 * when the user opens detection and explicitly loads/downloads a
 * model. Nothing is bundled silently and nothing is uploaded.
 */

import {
  decodeYoloOutput,
  letterboxParams,
  rgbaToTensor,
  validateModelBytes,
  type Detection,
  type ModelInfo,
} from '../core/detection';
import type { PerformanceMode } from '../core/performance';
import { isTauri } from './openVideo';
// Vite emits these as separate assets, fetched only when detection runs.
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs?url';

export type DetectionProvider = 'wasm' | 'webgpu';

export interface DetectionSession {
  provider: DetectionProvider;
  model: ModelInfo;
  inputSize: number;
  /** Run one RGBA frame; returns detections + inference time. */
  detect(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    confidenceThreshold: number,
    classFilter: readonly number[],
  ): Promise<{ detections: Detection[]; ms: number }>;
  dispose(): Promise<void>;
}

type OrtModule = typeof import('onnxruntime-web');

let ortPromise: Promise<OrtModule> | null = null;

function loadOrt(): Promise<OrtModule> {
  if (!ortPromise) {
    ortPromise = import('onnxruntime-web').then((ort) => {
      ort.env.wasm.wasmPaths = {
        wasm: ortWasmUrl as string,
        mjs: ortMjsUrl as string,
      };
      // Single-threaded WASM avoids COOP/COEP requirements (GitHub
      // Pages cannot set them); CPU inference stays correct, just
      // without cross-origin-isolated threading.
      ort.env.wasm.numThreads = 1;
      return ort;
    });
  }
  return ortPromise;
}

function webgpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/**
 * Create a session from model bytes. Auto mode tries WebGPU first,
 * then WASM; CPU mode goes straight to WASM. Throws a stable error
 * code string on failure for i18n mapping.
 */
export async function createDetectionSession(
  bytes: Uint8Array,
  model: ModelInfo,
  performanceMode: PerformanceMode,
  inputSize = 640,
): Promise<DetectionSession> {
  const validation = validateModelBytes(bytes, model.name);
  if (!validation.ok) throw new Error(`model_${validation.reason}`);
  const ort = await loadOrt();
  const providers: DetectionProvider[] =
    performanceMode === 'auto' && webgpuAvailable()
      ? ['webgpu', 'wasm']
      : ['wasm'];
  let lastError: unknown = null;
  for (const provider of providers) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: [provider],
        graphOptimizationLevel: 'all',
      });
      const inputName = session.inputNames[0] as string;
      return {
        provider,
        model,
        inputSize,
        async detect(rgba, width, height, confidenceThreshold, classFilter) {
          const box = letterboxParams(width, height, inputSize);
          // The platform capture already returns the frame at its
          // natural aspect; resize happens via the letterbox tensor
          // placement when the frame matches the resized size, else
          // the caller passes a pre-letterboxed canvas. Here we
          // nearest-neighbour resample into the letterbox ourselves
          // so any frame size works.
          const tensorData = letterboxTensor(rgba, width, height, box);
          const tensor = new ort.Tensor('float32', tensorData, [
            1, 3, inputSize, inputSize,
          ]);
          const started = performance.now();
          const results = await session.run({ [inputName]: tensor });
          const ms = performance.now() - started;
          const output = results[session.outputNames[0] as string];
          if (!output) return { detections: [], ms };
          const detections = decodeYoloOutput(
            output.data as Float32Array,
            output.dims,
            box,
            width,
            height,
            { confidenceThreshold, classFilter },
          );
          return { detections, ms };
        },
        async dispose() {
          await session.release();
        },
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `session_failed:${lastError instanceof Error ? lastError.message : 'unknown'}`,
  );
}

/** Resample an RGBA frame into the letterboxed square tensor. */
export function letterboxTensor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: ReturnType<typeof letterboxParams>,
): Float32Array {
  const resized = new Uint8ClampedArray(box.resizedWidth * box.resizedHeight * 4);
  for (let y = 0; y < box.resizedHeight; y++) {
    const srcY = Math.min(height - 1, Math.floor(y / box.scale));
    for (let x = 0; x < box.resizedWidth; x++) {
      const srcX = Math.min(width - 1, Math.floor(x / box.scale));
      const src = (srcY * width + srcX) * 4;
      const dst = (y * box.resizedWidth + x) * 4;
      resized[dst] = rgba[src] as number;
      resized[dst + 1] = rgba[src + 1] as number;
      resized[dst + 2] = rgba[src + 2] as number;
      resized[dst + 3] = 255;
    }
  }
  return rgbaToTensor(resized, box.resizedWidth, box.resizedHeight, box);
}

// --- Model manager ---------------------------------------------------------

const MODEL_DB = 'kinetika-models';
const MODEL_STORE = 'models';
const MODEL_KEY = 'current';

function openModelDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(MODEL_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(MODEL_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

interface NativeDownloadedModel {
  name: string;
  sizeBytes: number;
  sha256: string;
  base64: string;
  fromCache: boolean;
}

interface CachedModel {
  name: string;
  bytes: ArrayBuffer;
  /** Metadata added 2026-12-21; legacy entries lack it (migration). */
  savedAt?: number;
  sizeBytes?: number;
}

export interface CachedModelInfo {
  name: string;
  bytes: Uint8Array;
  sizeBytes: number;
  savedAt: number | null;
  source: 'indexeddb' | 'desktop-cache';
}

/** Persist the loaded model locally so it survives reloads (bounded). */
export async function cacheModel(name: string, bytes: Uint8Array): Promise<boolean> {
  // Ask the browser to keep this origin's storage (best effort):
  // without it, IndexedDB may be evicted under storage pressure.
  try {
    await navigator.storage?.persist?.();
  } catch { /* best effort */ }
  const db = await openModelDb();
  if (!db) return false;
  const written = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(MODEL_STORE, 'readwrite');
      tx.objectStore(MODEL_STORE).put(
        {
          name,
          bytes: bytes.slice().buffer,
          savedAt: Date.now(),
          sizeBytes: bytes.length,
        } satisfies CachedModel,
        MODEL_KEY,
      );
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (!written) return false;
  // Verify by reading back: a silently failed write used to make
  // the model "disappear" at every relaunch with no explanation.
  const back = await loadCachedModel();
  return back !== null && back.name === name && back.bytes.length === bytes.length;
}

async function loadIndexedDbModel(): Promise<CachedModelInfo | null> {
  const db = await openModelDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MODEL_STORE, 'readonly');
      const request = tx.objectStore(MODEL_STORE).get(MODEL_KEY);
      request.onsuccess = () => {
        const value = request.result as CachedModel | undefined;
        if (!value?.bytes || value.bytes.byteLength === 0) return resolve(null);
        const bytes = new Uint8Array(value.bytes);
        resolve({
          name: value.name,
          bytes,
          sizeBytes: value.sizeBytes ?? bytes.length,
          savedAt: value.savedAt ?? null,
          source: 'indexeddb',
        });
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Cached model lookup. IndexedDB is origin-scoped: the same app on
 * localhost:5173 and localhost:5174 has two separate caches, which
 * is why changing the dev port made the model vanish. On desktop
 * the app-data cache is origin-independent and is consulted as a
 * fallback, then mirrored into IndexedDB.
 */
export async function loadCachedModel(): Promise<CachedModelInfo | null> {
  const local = await loadIndexedDbModel();
  if (local) return local;
  if (!isTauri()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<NativeDownloadedModel | null>('cached_model');
    if (!result) return null;
    const binary = atob(result.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    void cacheModel(result.name, bytes);
    return {
      name: result.name,
      bytes,
      sizeBytes: result.sizeBytes,
      savedAt: null,
      source: 'desktop-cache',
    };
  } catch {
    return null;
  }
}

export async function clearCachedModel(): Promise<void> {
  const db = await openModelDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MODEL_STORE, 'readwrite');
      tx.objectStore(MODEL_STORE).delete(MODEL_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Download a model from a declared URL with progress. Only ever
 * called from an explicit user action; the UI shows the source and
 * license first. Throws stable codes for i18n mapping.
 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer.slice(0) as ArrayBuffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Desktop path: Rust downloads natively (GitHub release assets have
 * no CORS headers, so the webview fetch is blocked), verifies the
 * checksum and caches in the app data directory.
 */
async function downloadModelNative(
  url: string,
  name: string,
  onProgress: (fraction: number | null) => void,
  expectedSha256: string,
): Promise<Uint8Array> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<{ received: number; total: number | null }>(
    'model-download-progress',
    (event) => {
      const { received, total } = event.payload;
      onProgress(total && total > 0 ? received / total : null);
    },
  ).catch(() => null);
  try {
    const result = await invoke<NativeDownloadedModel>('download_model', {
      url,
      name,
      expectedSha256,
    });
    const binary = atob(result.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const validation = validateModelBytes(bytes, name);
    if (!validation.ok) throw new Error(`model_${validation.reason}`);
    return bytes;
  } catch (error) {
    // Rust errors are stable codes; anything else is unknown.
    const code = typeof error === 'string' ? error : 'download_unknown';
    throw new Error(code);
  } finally {
    unlisten?.();
  }
}

export async function downloadModel(
  url: string,
  name: string,
  onProgress: (fraction: number | null) => void,
  expectedSha256?: string,
): Promise<Uint8Array> {
  if (isTauri() && expectedSha256) {
    return downloadModelNative(url, name, onProgress, expectedSha256);
  }
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    // CORS blocks and network failures reject identically here.
    throw new Error('download_cors_or_network');
  }
  if (!response.ok || !response.body) {
    throw new Error(`download_http:${response.status}`);
  }
  const total = Number(response.headers.get('content-length') ?? 0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      onProgress(total > 0 ? received / total : null);
    }
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const validation = validateModelBytes(bytes, name);
  if (!validation.ok) throw new Error(`model_${validation.reason}`);
  if (expectedSha256) {
    const actual = await sha256Hex(bytes);
    if (actual !== expectedSha256) throw new Error('model_checksum');
  }
  return bytes;
}
