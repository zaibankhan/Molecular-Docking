"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  receptorPdb?: string | null;
  ligandPdb?: string | null;
  ligandFormat?: string;
  receptorFormat?: string;
  representation: "cartoon" | "ball+stick" | "stick" | "surface";
  ligandRepresentation: "ball+stick" | "stick" | "spacefill";
  background: string;
  showSurface: boolean;
  interactionContacts?: Array<{ type?: string; receptor_coord?: number[] | null; ligand_coord?: number[] | null }>;
};

export default function NglViewer({
  receptorPdb,
  ligandPdb,
  ligandFormat = "pdb",
  receptorFormat = "pdb",
  representation,
  ligandRepresentation,
  background,
  showSurface,
  interactionContacts = [],
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [stageReady, setStageReady] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stageRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const receptorRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ligandRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const interactionShapeRef = useRef<any>(null);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      if (!containerRef.current || stageRef.current) return;
      try {
        const NGL = await import("ngl");
        if (cancelled || !containerRef.current) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const stage = new (NGL as any).Stage(containerRef.current, { backgroundColor: background });
        stageRef.current = stage;
        setStageReady(true);
        const handleResize = () => stage.handleResize();
        window.addEventListener("resize", handleResize);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (stage as any).__handleResize = handleResize;
      } catch {
        if (!cancelled) setViewerError("The 3D viewer could not initialize in this browser.");
      }
    }
    void init();
    return () => {
      cancelled = true;
      const stage = stageRef.current;
      if (stage) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const handleResize = (stage as any).__handleResize;
        if (handleResize) window.removeEventListener("resize", handleResize);
        stage.dispose();
      }
      stageRef.current = null;
      setStageReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage) stage.setParameters({ backgroundColor: background });
  }, [background, stageReady]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const stage = stageRef.current;
      if (!stage) return;
      if (receptorRef.current) {
        stage.removeComponent(receptorRef.current);
        receptorRef.current = null;
      }
      if (!receptorPdb) return;
      const blob = new Blob([receptorPdb], { type: "text/plain" });
      let comp;
      try {
        comp = await stage.loadFile(blob, { ext: receptorFormat, name: "receptor" });
      } catch {
        if (!cancelled) setViewerError("The receptor structure file could not be rendered.");
        return;
      }
      if (cancelled) { stage.removeComponent(comp); return; }
      receptorRef.current = comp;
      applyReceptor();
      comp.autoView();
    }
    function applyReceptor() {
      const comp = receptorRef.current;
      if (!comp) return;
      comp.removeAllRepresentations();
      const sele = "polymer";
      if (representation === "cartoon") comp.addRepresentation("cartoon", { sele, color: "chainid" });
      else if (representation === "stick") comp.addRepresentation("licorice", { sele, multipleBond: true });
      else if (representation === "ball+stick") comp.addRepresentation("ball+stick", { sele });
      else if (representation === "surface") comp.addRepresentation("cartoon", { sele, color: "chainid", opacity: 0.7 });
      if (showSurface || representation === "surface") {
        comp.addRepresentation("surface", { sele: "polymer", opacity: 0.2, colorScheme: "electrostatic", wireframe: false });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [receptorPdb, receptorFormat, representation, showSurface, stageReady]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const stage = stageRef.current;
      if (!stage) return;
      if (ligandRef.current) {
        stage.removeComponent(ligandRef.current);
        ligandRef.current = null;
      }
      if (!ligandPdb) return;
      const blob = new Blob([ligandPdb], { type: "text/plain" });
      let comp;
      try {
        comp = await stage.loadFile(blob, { ext: ligandFormat, name: "ligand" });
      } catch {
        if (!cancelled) setViewerError("The selected pose structure could not be rendered.");
        return;
      }
      if (cancelled) { stage.removeComponent(comp); return; }
      ligandRef.current = comp;
      applyLigand();
      comp.autoView(800);
    }
    function applyLigand() {
      const comp = ligandRef.current;
      if (!comp) return;
      comp.removeAllRepresentations();
      const p: Record<string, unknown> = { multipleBond: true, colorValue: "#22c55e" };
      if (ligandRepresentation === "ball+stick") comp.addRepresentation("ball+stick", p);
      else if (ligandRepresentation === "stick") comp.addRepresentation("licorice", p);
      else comp.addRepresentation("spacefill", p);
    }
    void load();
    return () => { cancelled = true; };
  }, [ligandPdb, ligandFormat, ligandRepresentation, stageReady]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !stageReady) return;
    if (interactionShapeRef.current) {
      stage.removeComponent(interactionShapeRef.current);
      interactionShapeRef.current = null;
    }
    const valid = interactionContacts.filter((item) =>
      Array.isArray(item.receptor_coord) && item.receptor_coord.length === 3 &&
      Array.isArray(item.ligand_coord) && item.ligand_coord.length === 3 &&
      [...item.receptor_coord, ...item.ligand_coord].every((v) => typeof v === "number" && Number.isFinite(v))
    );
    if (!valid.length) return;
    void import("ngl").then((NGL) => {
      if (stageRef.current !== stage) return;
      // NGL Shape draws exact backend-reported atom-to-atom contact segments.
      const NGLShape = (NGL as unknown as {
        Shape: new (name: string) => {
          addCylinder: (start: number[], end: number[], color: number, radius: number) => void;
        };
      }).Shape;
      const shape = new NGLShape("backend interaction contacts");
      for (const item of valid) {
        const receptorCoord = item.receptor_coord;
        const ligandCoord = item.ligand_coord;
        if (!receptorCoord || !ligandCoord) continue;
        const color = item.type === "hydrophobic" ? 0xeab308 : item.type === "salt bridge" ? 0xa855f7 : 0x38bdf8;
        shape.addCylinder(receptorCoord, ligandCoord, color, 0.08);
      }
      const component = stage.addComponentFromObject(shape);
      component.addRepresentation("buffer");
      interactionShapeRef.current = component;
    }).catch(() => setViewerError("Interaction overlays could not be rendered."));
    return () => {
      if (interactionShapeRef.current && stageRef.current === stage) {
        stage.removeComponent(interactionShapeRef.current);
        interactionShapeRef.current = null;
      }
    };
  }, [interactionContacts, stageReady, receptorPdb, ligandPdb]);

  return (
    <div className="relative">
      <div ref={containerRef} className="w-full h-[420px] min-h-[420px] rounded-lg overflow-hidden" />
      {viewerError && <div role="status" className="absolute inset-x-3 bottom-3 rounded-md bg-red-950/90 px-3 py-2 text-xs text-red-100">{viewerError}</div>}
      <button
        type="button"
        className="absolute top-3 right-3 rounded-md border bg-white/90 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-white dark:bg-slate-900/90 dark:text-slate-200 dark:border-slate-700"
        onClick={() => stageRef.current?.autoView()}
      >
        Reset camera
      </button>
    </div>
  );
}

