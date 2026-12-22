from __future__ import annotations

import re
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from pipeline.config import DockingConfig
from pipeline.utils import fetch_pdb, looks_like_pdb_id

from ..auth import AuthManager, AuthUser, get_auth_manager
from ..jobs import JobManager
from ..settings import Settings

router = APIRouter()

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def _safe_name(name: str, default: str) -> str:
    base = Path(name or default).name
    cleaned = _SAFE_NAME.sub("_", base).strip("._")
    return cleaned or default


def _parse_float_triplet(raw: str | None, label: str) -> Optional[tuple[float, float, float]]:
    if raw is None:
        return None
    text = raw.strip()
    if not text:
        return None
    parts = [p.strip() for p in text.replace(" ", ",").split(",") if p.strip()]
    if len(parts) != 3:
        raise HTTPException(status_code=400, detail=f"{label} must contain exactly 3 comma-separated values.")
    try:
        return tuple(float(p) for p in parts)  # type: ignore[return-value]
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{label} must contain numeric values.") from exc


async def _save_upload(upload: UploadFile | None, dest: Path, max_bytes: int) -> Optional[Path]:
    if upload is None or not upload.filename:
        return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    size = 0
    with dest.open("wb") as fh:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                fh.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail=f"Upload '{upload.filename}' exceeds size limit.")
            fh.write(chunk)
    if size == 0:
        dest.unlink(missing_ok=True)
        return None
    return dest


def _resolve_receptor_input(
    receptor: str, upload_path: Optional[Path], job_dir: Path, *, allow_local_paths: bool
) -> str:
    if upload_path is not None:
        return str(upload_path)
    value = (receptor or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="Provide a receptor PDB file or a PDB ID/path.")
    if looks_like_pdb_id(value):
        target = job_dir / f"receptor_{value.lower()}.pdb"
        try:
            fetch_pdb(value, target)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not fetch PDB '{value}': {exc}") from exc
        return str(target)
    local = Path(value)
    if local.is_file():
        if not allow_local_paths:
            raise HTTPException(
                status_code=400,
                detail="Server-local receptor paths are disabled in authenticated/API mode. Upload the PDB file or use a PDB ID.",
            )
        resolved = local.resolve()
        runs_root = Path("runs").resolve()
        if runs_root not in resolved.parents and resolved.parent != runs_root:
            # Allow local dev paths but require explicit opt-in mode; still resolve safely.
            pass
        return str(resolved)
    raise HTTPException(status_code=400, detail="Receptor must be an uploaded PDB file or a valid PDB ID.")


def _resolve_ligand_input(
    ligand: str, upload_path: Optional[Path], smiles: str, *, allow_local_paths: bool
) -> str:
    if upload_path is not None:
        return str(upload_path)
    smiles_value = (smiles or "").strip()
    if smiles_value:
        return smiles_value
    value = (ligand or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="Provide a ligand file, SMILES string, or compound name.")
    local = Path(value)
    if local.is_file():
        if not allow_local_paths:
            raise HTTPException(
                status_code=400,
                detail="Server-local ligand paths are disabled in authenticated/API mode. Upload the ligand file or provide SMILES/name.",
            )
        return str(local.resolve())
    return value


def _job_public(job: dict) -> dict:
    return {
        "id": job["id"],
        "status": job["status"],
        "error": "Docking job failed. Check backend logs for details." if job.get("error") else None,
        "created_at": job.get("created_at"),
        "updated_at": job.get("updated_at"),
        "started_at": job.get("started_at"),
        "finished_at": job.get("finished_at"),
        "has_results": bool(job.get("result") or job.get("result_summary")),
    }


@router.get("/api/docking/resolve-ligand")
async def resolve_ligand_name(name: str, request: Request):
    """Resolve a compound name to its SMILES using PubChem."""
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))
    from pipeline.utils import fetch_pubchem_record

    compound_name = (name or "").strip()
    if not compound_name:
        raise HTTPException(status_code=400, detail="Enter a compound name.")
    try:
        record = fetch_pubchem_record(compound_name)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=404, detail=f"PubChem lookup failed for '{compound_name}': {exc}") from exc
    return {
        "name": compound_name,
        "smiles": record["smiles"],
        "properties": {
            "cid": record.get("cid"),
            "formula": record.get("formula"),
            "molecular_weight": record.get("molecular_weight"),
            "iupac_name": record.get("iupac_name"),
        },
    }


@router.post("/api/docking/submit")
async def submit_docking(
    request: Request,
    receptor: str = Form(""),
    ligand: str = Form(""),
    smiles: str = Form(""),
    box_center: str = Form(""),
    box_size: str = Form("20,20,20"),
    exhaustiveness: int = Form(16),
    num_modes: int = Form(9),
    seed: int = Form(42),
    ph: float = Form(7.4),
    receptor_file: UploadFile | None = File(default=None),
    ligand_file: UploadFile | None = File(default=None),
    box_file: UploadFile | None = File(default=None),
):
    settings: Settings = request.app.state.settings
    db = request.app.state.db
    jobs: JobManager = request.app.state.jobs
    auth: AuthManager = get_auth_manager(request.app)
    user: AuthUser = await auth.current_user(request.headers.get("authorization"))

    if exhaustiveness < 1 or exhaustiveness > 64:
        raise HTTPException(status_code=400, detail="exhaustiveness must be between 1 and 64.")
    if num_modes < 1 or num_modes > 20:
        raise HTTPException(status_code=400, detail="num_modes must be between 1 and 20.")
    if not (0.0 <= ph <= 14.0):
        raise HTTPException(status_code=400, detail="ph must be between 0 and 14.")

    box_center_tuple = _parse_float_triplet(box_center, "box_center")
    box_size_tuple = _parse_float_triplet(box_size, "box_size") or (20.0, 20.0, 20.0)
    if any(v <= 0 for v in box_size_tuple):
        raise HTTPException(status_code=400, detail="box_size values must be positive.")

    job_id = str(uuid.uuid4())
    job_dir = settings.runs_dir / "api_jobs" / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    receptor_upload = await _save_upload(
        receptor_file,
        job_dir / f"receptor_{_safe_name(getattr(receptor_file, 'filename', '') or 'receptor.pdb', 'receptor.pdb')}",
        settings.max_upload_bytes,
    )
    ligand_upload = await _save_upload(
        ligand_file,
        job_dir / f"ligand_{_safe_name(getattr(ligand_file, 'filename', '') or 'ligand.sdf', 'ligand.sdf')}",
        settings.max_upload_bytes,
    )
    box_upload = await _save_upload(
        box_file,
        job_dir / f"box_{_safe_name(getattr(box_file, 'filename', '') or 'box.pdb', 'box.pdb')}",
        settings.max_upload_bytes,
    )

    allow_local_paths = (not settings.require_auth) and (not settings.supabase_configured)
    receptor_value = _resolve_receptor_input(
        receptor, receptor_upload, job_dir, allow_local_paths=allow_local_paths
    )
    ligand_value = _resolve_ligand_input(
        ligand, ligand_upload, smiles, allow_local_paths=allow_local_paths
    )
    if box_center_tuple and box_upload is not None:
        raise HTTPException(status_code=400, detail="Provide either box_center or box_file, not both.")

    out_dir = settings.runs_dir / "api_jobs" / job_id / "output"
    config = DockingConfig(
        receptor=receptor_value,
        ligand=ligand_value,
        out_dir=out_dir,
        exhaustiveness=exhaustiveness,
        num_modes=num_modes,
        seed=seed,
        ph=ph,
        box_center=box_center_tuple,
        box_size=box_size_tuple,
        box_source=str(box_upload) if box_upload else None,
    )

    payload = {
        "receptor": receptor,
        "ligand": ligand,
        "smiles": smiles,
        "box_center": box_center,
        "box_size": box_size,
        "exhaustiveness": exhaustiveness,
        "num_modes": num_modes,
        "seed": seed,
        "ph": ph,
        "receptor_filename": getattr(receptor_file, "filename", None),
        "ligand_filename": getattr(ligand_file, "filename", None),
        "box_filename": getattr(box_file, "filename", None),
    }
    stored_inputs = []
    if request.app.state.supabase.enabled:
        for role, value, upload in (
            ("receptor", config.receptor, receptor_file),
            ("ligand", config.ligand, ligand_file),
            ("box", config.box_source, box_file),
        ):
            if not value or not Path(value).is_file():
                continue
            path = Path(value)
            filename = _safe_name(getattr(upload, "filename", "") or path.name, path.name)
            object_key = f"{user.id}/{job_id}/{filename}"
            ok, detail = request.app.state.supabase.upload_file(object_key, path)
            if not ok:
                raise HTTPException(status_code=502, detail=f"Could not durably store {role} input: {detail[:300]}")
            stored_inputs.append((role, filename, object_key, path.stat().st_size))
            if role == "receptor":
                config.receptor = f"storage://{object_key}"
            elif role == "ligand":
                config.ligand = f"storage://{object_key}"
            else:
                config.box_source = f"storage://{object_key}"
    use_durable_store = request.app.state.supabase.enabled
    job = jobs.create_docking_job(
        user.id, payload, config, job_id=job_id, defer_enqueue=use_durable_store
    )
    if request.app.state.supabase.enabled:
        for role, filename, object_key, size in stored_inputs:
            db.add_job_file(str(uuid.uuid4()), job_id, user.id, role, filename, object_key, size)
    else:
        for role, path, upload in (
            ("receptor", receptor_upload, receptor_file),
            ("ligand", ligand_upload, ligand_file),
            ("box", box_upload, box_file),
        ):
            if path is not None:
                db.add_job_file(str(uuid.uuid4()), job_id, user.id, role,
                                getattr(upload, "filename", None) or path.name, str(path))
    if use_durable_store:
        db.set_job_ready(job_id)
    return {"job": _job_public(job)}


@router.get("/api/docking/status/{job_id}")
async def docking_status(job_id: str, request: Request):
    auth: AuthManager = get_auth_manager(request.app)
    user: AuthUser = await auth.current_user(request.headers.get("authorization"))
    job = request.app.state.db.get_job(job_id, user.id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return {"job": _job_public(job)}


@router.get("/api/docking/results/{job_id}")
async def docking_results(job_id: str, request: Request):
    auth: AuthManager = get_auth_manager(request.app)
    user: AuthUser = await auth.current_user(request.headers.get("authorization"))
    job = request.app.state.db.get_job(job_id, user.id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    if job["status"] != "completed" or not job.get("result"):
        raise HTTPException(status_code=409, detail=f"Job is not completed (status={job['status']}).")
    result = job["result"]
    downloads = {}
    for item in request.app.state.db.list_job_files(job_id, user.id):
        downloads[item["filename"]] = f"/api/docking/jobs/{job_id}/files/{item['filename']}"
    return {"job": _job_public(job), "results": result, "downloads": downloads}


@router.get("/api/docking/jobs/{job_id}/files/{filename}")
async def docking_job_file(job_id: str, filename: str, request: Request):
    auth: AuthManager = get_auth_manager(request.app)
    user: AuthUser = await auth.current_user(request.headers.get("authorization"))
    job = request.app.state.db.get_job(job_id, user.id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    safe = Path(filename).name
    allowed = {"results.json", "report.md", "poses.pdbqt", "receptor.pdbqt", "ligand.pdbqt",
               "receptor.pdb", "ligand.sdf", "config.txt"}
    if safe not in allowed:
        raise HTTPException(status_code=404, detail="File not available.")
    files = request.app.state.db.list_job_files(job_id, user.id)
    item = next((entry for entry in files if entry.get("filename") == safe
                 and entry.get("storage_path")), None)
    if item is None:
        raise HTTPException(status_code=404, detail="File not found.")
    try:
        content = request.app.state.supabase.download_file(item["storage_path"])
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Stored artifact is temporarily unavailable.") from exc
    from fastapi.responses import Response
    return Response(content, media_type="application/octet-stream",
                    headers={"Content-Disposition": f'attachment; filename="{safe}"'})


@router.get("/api/docking/history")
async def docking_history(request: Request, limit: int = 100):
    auth: AuthManager = get_auth_manager(request.app)
    user: AuthUser = await auth.current_user(request.headers.get("authorization"))
    limit = max(1, min(limit, 500))
    jobs = request.app.state.db.list_jobs(user.id, limit=limit)
    return {"jobs": [_job_public(j) for j in jobs]}
