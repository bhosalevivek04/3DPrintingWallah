import { STLLoader } from "three/addons/loaders/STLLoader.js";

import { MAX_STL_PREVIEW_BYTES, MAX_STL_PREVIEW_TRIANGLES } from "./stl-preview-limits";

export interface StlPreviewGeometry {
  positions: Float32Array;
  normals: Float32Array;
  size: [number, number, number];
  triangles: number;
}

export class StlPreviewError extends Error {
  constructor(readonly code: "limit" | "invalid") {
    super(code === "limit" ? "This model exceeds the preview limit." : "This STL could not be read.");
  }
}

const number = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
const triple = "(" + number + ")\\s+(" + number + ")\\s+(" + number + ")";
const normalPattern = new RegExp("^facet\\s+normal\\s+" + triple + "$", "i");
const vertexPattern = new RegExp("^vertex\\s+" + triple + "$", "i");

function asciiTriangleCount(buffer: ArrayBuffer): number {
  let data: string;
  try {
    data = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new StlPreviewError("invalid");
  }
  let state: "solid" | "facet" | "loop" | "vertex" | "endloop" | "endfacet" = "solid";
  let vertices = 0;
  let triangles = 0;
  for (let start = 0; start < data.length; ) {
    const next = data.indexOf("\n", start);
    const end = next === -1 ? data.length : next;
    if (end - start > 4096) throw new StlPreviewError("invalid");
    const line = data.slice(start, end).trim();
    start = end + 1;
    if (!line) continue;

    if (state === "solid" && /^solid(?:\s.*)?$/i.test(line)) {
      state = "facet";
    } else if (state === "facet" && /^endsolid(?:\s.*)?$/i.test(line)) {
      state = "solid";
    } else if (state === "facet" && normalPattern.test(line)) {
      state = "loop";
    } else if (state === "loop" && /^outer\s+loop$/i.test(line)) {
      vertices = 0;
      state = "vertex";
    } else if (state === "vertex" && vertexPattern.test(line)) {
      if (++vertices === 3) state = "endloop";
    } else if (state === "endloop" && /^endloop$/i.test(line)) {
      state = "endfacet";
    } else if (state === "endfacet" && /^endfacet$/i.test(line)) {
      if (++triangles > MAX_STL_PREVIEW_TRIANGLES) throw new StlPreviewError("limit");
      state = "facet";
    } else {
      throw new StlPreviewError("invalid");
    }
  }
  if (state !== "solid" || triangles === 0) throw new StlPreviewError("invalid");
  return triangles;
}

export function parseStlPreview(buffer: ArrayBuffer): StlPreviewGeometry {
  if (buffer.byteLength === 0) throw new StlPreviewError("invalid");
  if (buffer.byteLength > MAX_STL_PREVIEW_BYTES) throw new StlPreviewError("limit");

  const advertised = buffer.byteLength >= 84 ? new DataView(buffer).getUint32(80, true) : 0;
  const binary = buffer.byteLength >= 84 && 84 + advertised * 50 === buffer.byteLength;
  const triangles = binary ? advertised : asciiTriangleCount(buffer);
  if (triangles === 0) throw new StlPreviewError("invalid");
  if (triangles > MAX_STL_PREVIEW_TRIANGLES) throw new StlPreviewError("limit");

  const geometry = new STLLoader().parse(buffer);
  try {
    const positions = geometry.getAttribute("position").array;
    let normals = geometry.getAttribute("normal").array;
    if (!(positions instanceof Float32Array) || !(normals instanceof Float32Array) ||
        positions.length !== triangles * 9 || normals.length !== positions.length) {
      throw new StlPreviewError("invalid");
    }

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let needsNormals = false;
    for (let i = 0; i < positions.length; i++) {
      const xyz = positions[i];
      if (!Number.isFinite(xyz)) throw new StlPreviewError("invalid");
      if (!Number.isFinite(normals[i])) needsNormals = true;
      if (i % 3 === 0 && normals[i] === 0 && normals[i + 1] === 0 && normals[i + 2] === 0) {
        needsNormals = true;
      }
      const axis = i % 3;
      min[axis] = Math.min(min[axis], xyz);
      max[axis] = Math.max(max[axis], xyz);
    }

    const size: [number, number, number] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const longest = Math.max(...size);
    if (!(longest > 0) || !Number.isFinite(longest)) throw new StlPreviewError("invalid");
    const centre = min.map((m, i) => m + size[i] / 2);

    // These arrays belong to the preview parser. The selected File/Blob is never modified.
    for (let i = 0; i < positions.length; i++) positions[i] = (positions[i] - centre[i % 3]) / longest;
    if (needsNormals) {
      geometry.computeVertexNormals();
      normals = geometry.getAttribute("normal").array;
    }
    return { positions, normals: normals as Float32Array, size, triangles };
  } finally {
    geometry.dispose();
  }
}
