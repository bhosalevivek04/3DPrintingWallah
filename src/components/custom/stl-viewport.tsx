"use client";

import { useEffect, useRef, useState } from "react";
import {
  AmbientLight, BufferAttribute, BufferGeometry, DirectionalLight, HemisphereLight, MathUtils,
  Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Spherical, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { StlPreviewGeometry } from "@/lib/preview/stl-preview";

type Action = "rotate-left" | "rotate-right" | "zoom-in" | "zoom-out" | "reset";

export default function StlViewport({ geometry }: { geometry: StlPreviewGeometry }) {
  const mountRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const actionRef = useRef<((action: Action) => void) | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const mount = mountRef.current;
    if (!mount || !canvas) return;

    let live = true;
    let renderer: WebGLRenderer;
    const showUnavailable = () => {
      queueMicrotask(() => {
        if (live) setUnavailable(true);
      });
    };
    try {
      const context = canvas.getContext("webgl2", { antialias: true, alpha: true });
      if (!context) {
        showUnavailable();
        return () => { live = false; };
      }
      renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
    } catch {
      showUnavailable();
      return () => { live = false; };
    }

    const scene = new Scene();
    const camera = new PerspectiveCamera(40, 1, 0.01, 75);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const body = new BufferGeometry();
    body.setAttribute("position", new BufferAttribute(geometry.positions, 3));
    body.setAttribute("normal", new BufferAttribute(geometry.normals, 3));
    const material = new MeshStandardMaterial({ color: "#95aec8", metalness: 0.12, roughness: 0.72, flatShading: true });
    const mesh = new Mesh(body, material);
    mesh.rotation.x = -Math.PI / 2; // Common STL convention: Z is up.
    scene.add(mesh, new AmbientLight(0xffffff, 0.4), new HemisphereLight(0xe6f2ff, 0x41536a, 2.1));
    const light = new DirectionalLight(0xffffff, 2.8);
    light.position.set(3, 4, 5);
    scene.add(light);

    const controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.minDistance = 0.7;
    controls.maxDistance = 30;
    const render = () => renderer.render(scene, camera);
    const reset = () => {
      const halfVertical = MathUtils.degToRad(camera.fov / 2);
      const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
      const fitDistance = Math.min(controls.maxDistance, 1 / Math.sin(Math.min(halfHorizontal, halfVertical)));
      camera.position.set(1, 0.72, 1.25).normalize().multiplyScalar(fitDistance);
      controls.target.set(0, 0, 0);
      controls.update();
      render();
    };
    const resize = () => {
      const width = Math.max(1, mount.clientWidth);
      const height = Math.max(1, mount.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      render();
    };

    resize();
    reset();
    controls.addEventListener("change", render);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(mount);
    if (!observer) window.addEventListener("resize", resize);
    const onContextLost = (event: Event) => {
      event.preventDefault();
      showUnavailable();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    actionRef.current = (action) => {
      if (action === "reset") {
        reset();
        return;
      }
      const spherical = new Spherical().setFromVector3(camera.position);
      if (action === "rotate-left") spherical.theta -= Math.PI / 8;
      if (action === "rotate-right") spherical.theta += Math.PI / 8;
      if (action === "zoom-in" || action === "zoom-out") {
        spherical.radius = MathUtils.clamp(
          spherical.radius * (action === "zoom-in" ? 0.8 : 1.25), controls.minDistance, controls.maxDistance,
        );
      }
      camera.position.copy(new Vector3().setFromSpherical(spherical));
      controls.update();
      render();
    };

    return () => {
      live = false;
      actionRef.current = null;
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", resize);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      controls.removeEventListener("change", render);
      controls.dispose();
      body.dispose();
      material.dispose();
      renderer.dispose();
    };
  }, [geometry]);

  const controls: [Action, string][] = [
    ["rotate-left", "Rotate left"], ["rotate-right", "Rotate right"],
    ["zoom-in", "Zoom in"], ["zoom-out", "Zoom out"], ["reset", "Reset view"],
  ];

  return (
    <div>
      <div ref={mountRef} className="relative h-64 overflow-hidden rounded-lg bg-[var(--color-surface-inverse)] sm:h-72">
        <canvas ref={canvasRef} className="block h-full w-full touch-none" aria-hidden="true" />
        {unavailable && (
          <p role="status" className="absolute inset-0 grid place-items-center bg-[var(--color-surface-inverse)] px-5 text-center text-sm text-white">
            Interactive preview needs WebGL 2. You can still continue with the original file.
          </p>
        )}
      </div>
      {!unavailable && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="3D preview controls">
          {controls.map(([action, label]) => (
            <button key={action} type="button" onClick={() => actionRef.current?.(action)}
              className="min-h-11 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
