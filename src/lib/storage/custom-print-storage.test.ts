import { strict as assert } from "node:assert";
import { test } from "node:test";
import { loadDraftFromStorage, saveDraftToStorage, clearDraftFromStorage } from "./custom-print-storage";

test("autosave keeps omitted model metadata but clears an explicitly removed model on reload", () => {
  const stores = new Map<string, string>();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stores.get(key) ?? null,
      setItem: (key: string, value: string) => stores.set(key, value),
      removeItem: (key: string) => stores.delete(key),
    },
  });

  try {
    const model = {
      id: "first", name: "part.stl", size: 1, formattedSize: "1 byte", extension: ".stl" as const,
      mimeType: "model/stl", uploadedAt: 1, blob: new Blob(["x"]),
    };
    saveDraftToStorage({ modelFile: model });
    assert.equal(loadDraftFromStorage()?.modelFile?.id, "first");
    assert.equal(loadDraftFromStorage()?.modelFile?.blob, undefined);
    saveDraftToStorage({ activeStep: 2 });
    assert.equal(loadDraftFromStorage()?.modelFile?.id, "first");
    saveDraftToStorage({ modelFile: { ...model, id: "replacement" } });
    assert.equal(loadDraftFromStorage()?.modelFile?.id, "replacement");
    saveDraftToStorage({ modelFile: null, activeStep: 1 });
    assert.equal(loadDraftFromStorage()?.modelFile, null);
    assert.equal(loadDraftFromStorage()?.activeStep, 1);
    clearDraftFromStorage();
    assert.equal(loadDraftFromStorage(), null);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
