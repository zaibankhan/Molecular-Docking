from __future__ import annotations

import re
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from ..auth import AuthManager, get_auth_manager
from .receptor_integrity import _analyze_pdb

router = APIRouter()
_ACCESSION = re.compile(r"^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9][A-Z][A-Z0-9]{2}[0-9]|[A-NR-Z][0-9][A-Z0-9]{8}[0-9])$")
_SWISSMODEL_BASE = "https://swissmodel.expasy.org"



def _metric_value(value):
    """Flatten SWISS-MODEL metric values without leaking Python dicts to the UI."""
    if isinstance(value, (int, float, str)):
        return value
    if isinstance(value, dict):
        for key in ("global", "qmeandisco_global", "score", "value", "mean", "qmean"):
            if key in value:
                found = _metric_value(value[key])
                if found is not None:
                    return found
        for nested in value.values():
            found = _metric_value(nested)
            if found is not None:
                return found
    return None


def _normalize_structure(item: dict) -> dict | None:
    coordinates = item.get("coordinates") or item.get("coordinates_url") or item.get("pdb_url")
    if not isinstance(coordinates, str):
        return None
    parsed = urlparse(coordinates)
    if parsed.scheme != "https" or parsed.hostname != "swissmodel.expasy.org":
        return None
    provider = str(item.get("provider") or item.get("source") or "unknown").lower()
    template = item.get("template") or item.get("template_id") or item.get("pdb_id")
    return {
        "id": str(item.get("id") or item.get("model_id") or template or coordinates),
        "provider": provider,
        "template": str(template) if template else None,
        "from": item.get("from") or item.get("start"),
        "to": item.get("to") or item.get("end"),
        "sequence_identity": item.get("identity") or item.get("seqid") or item.get("sequence_identity"),
        "sequence_similarity": item.get("similarity") or item.get("seqsim") or item.get("sequence_similarity"),
        "coverage": item.get("coverage"),
        "qmean": _metric_value(item.get("qmean") or item.get("qmean_dis_co") or item.get("qmeandisco_global") or item.get("qmeandisco")),
        "created_date": item.get("created_date") or item.get("created") or item.get("date"),
        "method": item.get("method") or item.get("experimental_method"),
        "resolution": item.get("resolution"),
        "coordinates_url": coordinates,
    }


@router.get("/api/swissmodel/repository/{accession}")
async def search_swissmodel_repository(accession: str, request: Request):
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))
    accession = accession.strip().upper()
    if not _ACCESSION.fullmatch(accession):
        raise HTTPException(status_code=422, detail="Enter a valid UniProt accession (for example, P07900).")

    url = f"{_SWISSMODEL_BASE}/repository/uniprot/{accession}.json"
    try:
        async with httpx.AsyncClient(timeout=25.0, follow_redirects=True) as client:
            response = await client.get(url, headers={"Accept": "application/json", "User-Agent": "MOLDOCK/1.0"})
            if response.status_code == 404:
                raise HTTPException(status_code=404, detail=f"No SWISS-MODEL Repository entry was found for {accession}.")
            response.raise_for_status()
            payload = response.json()
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="SWISS-MODEL Repository could not be reached or returned invalid JSON.") from exc

    result = payload.get("result", payload) if isinstance(payload, dict) else {}
    raw_structures = result.get("structures", []) if isinstance(result, dict) else []
    if not isinstance(raw_structures, list):
        raw_structures = []
    # Keep the repository view focused on SWISS-MODEL homology models.
    # The API can also return experimental PDB entries; those were not part
    # of the previous MOLDOCK result list.
    structures = []
    async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
        for item in raw_structures:
            if not isinstance(item, dict):
                continue
            normalized = _normalize_structure(item)
            if not normalized:
                continue
            provider = normalized["provider"].replace("-", "").replace("_", "").lower()
            if provider != "swissmodel":
                continue

            # Only list models whose actual coordinate file passes the same
            # integrity check enforced by the download endpoint.
            try:
                pdb_response = await client.get(
                    normalized["coordinates_url"],
                    headers={"Accept": "chemical/x-pdb, text/plain", "User-Agent": "MOLDOCK/1.0"},
                )
                pdb_response.raise_for_status()
                pdb_body = pdb_response.content
                if b"ATOM  " not in pdb_body and b"HETATM" not in pdb_body:
                    continue
                integrity = _analyze_pdb(pdb_body.decode("utf-8", errors="replace"))
                if integrity["chain_break_detected"]:
                    continue
            except (httpx.HTTPError, HTTPException, UnicodeError):
                continue

            structures.append(normalized)
    return {
        "accession": accession,
        "entry_url": f"{_SWISSMODEL_BASE}/repository/uniprot/{accession}",
        "count": len(structures),
        "structures": structures,
        "message": "Available repository structures retrieved." if structures else "No downloadable PDB structures are currently listed for this accession.",
    }


@router.get("/api/swissmodel/download")
async def download_swissmodel_pdb(
    request: Request,
    url: str = Query(..., min_length=1, max_length=2048),
):
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))
    parsed = urlparse(url)
    if (
        parsed.scheme != "https"
        or parsed.hostname != "swissmodel.expasy.org"
        or not parsed.path.startswith("/repository/uniprot/")
        or not parsed.path.endswith(".pdb")
    ):
        raise HTTPException(status_code=400, detail="Only SWISS-MODEL Repository PDB coordinate URLs are allowed.")

    try:
        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            upstream = await client.get(url, headers={"Accept": "chemical/x-pdb, text/plain", "User-Agent": "MOLDOCK/1.0"})
            upstream.raise_for_status()
            final_url = urlparse(str(upstream.url))
            if final_url.scheme != "https" or final_url.hostname != "swissmodel.expasy.org":
                raise HTTPException(status_code=502, detail="SWISS-MODEL returned an unexpected download destination.")
            body = upstream.content
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not download the selected PDB structure from SWISS-MODEL.") from exc

    if b"ATOM  " not in body and b"HETATM" not in body:
        raise HTTPException(status_code=502, detail="The selected repository coordinate file is not a valid PDB structure.")

    try:
        integrity = _analyze_pdb(body.decode("utf-8", errors="replace"))
    except HTTPException as exc:
        raise HTTPException(
            status_code=422,
            detail=f"SWISS-MODEL structure failed receptor integrity validation: {exc.detail}",
        ) from exc
    if integrity["chain_break_detected"]:
        affected = ", ".join(
            f"chain {gap['chain']} ({gap['from_residue']}–{gap['to_residue']})"
            for gap in integrity["gaps"][:8]
        )
        extra = " and additional breaks" if len(integrity["gaps"]) > 8 else ""
        raise HTTPException(
            status_code=422,
            detail=(
                "PDB download blocked: this SWISS-MODEL structure contains "
                f"{integrity['gap_count']} chain break(s): {affected}{extra}. "
                "Choose another repository structure with intact chains."
            ),
        )

    return Response(
        content=body,
        media_type="chemical/x-pdb",
        headers={"Content-Disposition": 'attachment; filename="swissmodel-receptor.pdb"', "X-Content-Type-Options": "nosniff"},
    )
