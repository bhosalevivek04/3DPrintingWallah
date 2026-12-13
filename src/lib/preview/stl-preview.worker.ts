import { parseStlPreview, StlPreviewError, type StlPreviewGeometry } from "./stl-preview";
import { MAX_STL_PREVIEW_BYTES } from "./stl-preview-limits";

export type StlWorkerResponse =
  | { ok: true; geometry: StlPreviewGeometry }
  | { ok: false; code: "limit" | "invalid" };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<Blob>) => void;
  postMessage(message: StlWorkerResponse, transfer?: Transferable[]): void;
};

scope.onmessage = async ({ data }) => {
  try {
    if (data.size > MAX_STL_PREVIEW_BYTES) throw new StlPreviewError("limit");
    const geometry = parseStlPreview(await data.arrayBuffer());
    scope.postMessage({ ok: true, geometry }, [
      geometry.positions.buffer as ArrayBuffer,
      geometry.normals.buffer as ArrayBuffer,
    ]);
  } catch (error) {
    scope.postMessage({ ok: false, code: error instanceof StlPreviewError ? error.code : "invalid" });
  }
};
