import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseStlPreview, StlPreviewError } from "./stl-preview";
import { canPreviewStl, getStlPreviewBlob } from "./stl-preview-source";
import { MAX_STL_PREVIEW_BYTES, MAX_STL_PREVIEW_TRIANGLES } from "./stl-preview-limits";

const ascii = [
  "solid triangle", "facet normal 0 0 1", "outer loop",
  "vertex 0 0 0", "vertex 4 0 0", "vertex 0 2 0",
  "endloop", "endfacet", "endsolid triangle",
].join("\n");

function binary(triangles = 1): ArrayBuffer {
  const b = new ArrayBuffer(84 + triangles * 50);
  const d = new DataView(b);
  d.setUint32(80, triangles, true);
  if (triangles === 1) {
    d.setFloat32(84 + 12 + 12, 4, true);
    d.setFloat32(84 + 12 + 24 + 4, 2, true);
  }
  return b;
}

const isFailure = (code: StlPreviewError["code"]) => (error: unknown) =>
  error instanceof StlPreviewError && error.code === code;

test("reads ASCII STL and reports unscaled dimensions while fitting render geometry", () => {
  const source = new TextEncoder().encode(ascii);
  const mesh = parseStlPreview(source.buffer);
  assert.equal(mesh.triangles, 1);
  assert.deepEqual(mesh.size, [4, 2, 0]);
  assert.equal(mesh.positions.length, 9);
  assert.ok(mesh.positions.every(v => Math.abs(v) <= 0.5));
  assert.equal(new TextDecoder().decode(source), ascii);
});

test("reads binary STL even with a solid header, and does not change source bytes", () => {
  const source = binary();
  new Uint8Array(source).set(new TextEncoder().encode("solid binary header"));
  const before = new Uint8Array(source).slice();
  const mesh = parseStlPreview(source);
  assert.deepEqual(mesh.size, [4, 2, 0]);
  assert.equal(mesh.triangles, 1);
  assert.ok(mesh.normals.every(Number.isFinite));
  assert.deepEqual(new Uint8Array(source), before);
});

test("rejects malformed text, truncated binary and non-finite vertices", () => {
  assert.throws(() => parseStlPreview(new TextEncoder().encode("solid nope\nendsolid nope").buffer), isFailure("invalid"));
  assert.throws(() => parseStlPreview(binary().slice(0, 88)), isFailure("invalid"));
  const bad = binary();
  new DataView(bad).setFloat32(96, Infinity, true);
  assert.throws(() => parseStlPreview(bad), isFailure("invalid"));
});

test("applies preview-only size and triangle caps before allocating geometry", () => {
  assert.throws(() => parseStlPreview(new ArrayBuffer(MAX_STL_PREVIEW_BYTES + 1)), isFailure("limit"));
  assert.throws(() => parseStlPreview(binary(MAX_STL_PREVIEW_TRIANGLES + 1)), isFailure("limit"));
  assert.throws(() => parseStlPreview(new ArrayBuffer(0)), isFailure("invalid"));
});

test("only STL uses this preview, without changing other upload formats", () => {
  assert.equal(canPreviewStl(".STL"), true);
  for (const format of [".obj", ".3mf", ".glb", ".gltf", ".step"]) {
    assert.equal(canPreviewStl(format), false);
  }
});

test("uses the original Blob, or resolves only the current model id after reload", async () => {
  const first = new Blob([ascii]);
  const replacement = new Blob([binary()]);
  const models = new Map([["first", first], ["replacement", replacement]]);
  const lookups: string[] = [];
  const read = async (id: string) => {
    lookups.push(id);
    const blob = models.get(id);
    return blob ? { id, blob, name: id + ".stl", size: blob.size, formattedSize: "", extension: ".stl", mimeType: "", createdAt: 0 } : null;
  };
  assert.equal(await getStlPreviewBlob({ id: "first", blob: first }, read), first);
  assert.deepEqual(lookups, []);
  assert.equal(await getStlPreviewBlob({ id: "replacement" }, read), replacement);
  assert.equal(await getStlPreviewBlob({ id: "removed" }, read), null);
  assert.deepEqual(lookups, ["replacement", "removed"]);
  const controller = new AbortController();
  const loading = getStlPreviewBlob({ id: "replacement" }, async (key) => {
    const found = await read(key);
    controller.abort();
    return found;
  }, controller.signal);
  assert.equal(await loading, null);
  assert.equal(await getStlPreviewBlob({ id: "first", blob: first }, read, controller.signal), null);
});
