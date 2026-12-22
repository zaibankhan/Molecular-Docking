from __future__ import annotations

import math
import re

import httpx
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from ..auth import AuthManager, get_auth_manager

router = APIRouter()
_MAX_PDB_BYTES = 100 * 1024 * 1024
_UNIPROT = re.compile(r"^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9][A-Z][A-Z0-9]{2}[0-9]|[A-NR-Z][0-9][A-Z0-9]{8}[0-9])$")


def _pdb_entry_id(text: str) -> str | None:
    """Read the four-character RCSB entry identifier from a legacy PDB HEADER."""
    for line in text.splitlines():
        if line.startswith("HEADER") and len(line) >= 66:
            entry_id = line[62:66].strip().upper()
            if re.fullmatch(r"[A-Z0-9]{4}", entry_id):
                return entry_id
    return None


async def _resolve_uniprot_from_rcsb(
    text: str, affected_chains: set[str]
) -> str | None:
    """Resolve affected author chains through RCSB metadata when DBREF is absent."""
    entry_id = _pdb_entry_id(text)
    if not entry_id or not affected_chains:
        return None

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            entry_response = await client.get(
                f"https://data.rcsb.org/rest/v1/core/entry/{entry_id}"
            )
            entry_response.raise_for_status()
            entity_count = int(
                entry_response.json().get("rcsb_entry_info", {}).get(
                    "polymer_entity_count", 0
                )
            )
            if entity_count < 1 or entity_count > 500:
                return None

            accessions: set[str] = set()
            for entity_id in range(1, entity_count + 1):
                entity_response = await client.get(
                    f"https://data.rcsb.org/rest/v1/core/polymer_entity/{entry_id}/{entity_id}"
                )
                if entity_response.status_code == 404:
                    continue
                entity_response.raise_for_status()
                payload = entity_response.json()
                identifiers = payload.get(
                    "rcsb_polymer_entity_container_identifiers", {}
                )
                author_chains = {
                    str(chain).strip()
                    for chain in identifiers.get("auth_asym_ids", [])
                }
                if not (author_chains & affected_chains):
                    continue

                entity_accessions = identifiers.get("uniprot_ids") or [
                    item.get("database_accession")
                    for item in identifiers.get("reference_sequence_identifiers", [])
                    if item.get("database_name", "").lower() == "uniprot"
                ]
                accessions.update(
                    accession for accession in entity_accessions
                    if isinstance(accession, str) and _UNIPROT.fullmatch(accession)
                )

        return next(iter(accessions)) if len(accessions) == 1 else None
    except (httpx.HTTPError, ValueError, TypeError):
        return None


def _analyze_pdb(text: str) -> dict:
    chains: dict[str, dict[tuple[int, str], tuple[float, float, float]]] = {}
    uniprot: dict[str, str] = {}
    for line in text.splitlines():
        if line.startswith("DBREF2"):
            fields = line.split()
            if len(fields) > 3 and _UNIPROT.fullmatch(fields[3]):
                chain = fields[2] if len(fields) > 2 else "A"
                uniprot[chain] = fields[3]
        elif line.startswith(("DBREF ", "DBREF1")):
            fields = line.split()
            for i, value in enumerate(fields[:-1]):
                if value.upper() in {"UNP", "UNIPROT"} and _UNIPROT.fullmatch(fields[i + 1]):
                    chain = fields[2] if len(fields) > 2 else "A"
                    uniprot[chain] = fields[i + 1]
        if not line.startswith(("ATOM  ", "HETATM")) or len(line) < 54:
            continue
        atom = line[12:16].strip()
        if atom != "CA" or line[16:17] not in {" ", "A"}:
            continue
        chain = line[21:22].strip() or "_"
        try:
            resseq = int(line[22:26])
            icode = line[26:27].strip()
            xyz = (float(line[30:38]), float(line[38:46]), float(line[46:54]))
        except ValueError:
            continue
        chains.setdefault(chain, {})[(resseq, icode)] = xyz

    if not chains:
        raise HTTPException(status_code=422, detail="No protein alpha-carbon atoms were found. Please upload a valid protein PDB file.")

    gaps = []
    for chain, residues in chains.items():
        ordered = sorted(residues.items(), key=lambda item: (item[0][0], item[0][1]))
        for (prev_id, prev_xyz), (curr_id, curr_xyz) in zip(ordered, ordered[1:]):
            number_gap = curr_id[0] - prev_id[0]
            distance = math.dist(prev_xyz, curr_xyz)
            if number_gap > 1:
                gaps.append({"chain": chain, "from_residue": f"{prev_id[0]}{prev_id[1]}", "to_residue": f"{curr_id[0]}{curr_id[1]}", "missing_residue_numbers": number_gap - 1, "ca_distance_angstrom": round(distance, 2), "kind": "residue_number_gap"})
            elif distance > 4.5:
                gaps.append({"chain": chain, "from_residue": f"{prev_id[0]}{prev_id[1]}", "to_residue": f"{curr_id[0]}{curr_id[1]}", "missing_residue_numbers": 0, "ca_distance_angstrom": round(distance, 2), "kind": "coordinate_break"})

    accessions = sorted(set(uniprot.values()))
    return {
        "chain_break_detected": bool(gaps),
        "gap_count": len(gaps),
        "chains_analyzed": [{"chain": chain, "residue_count": len(residues)} for chain, residues in sorted(chains.items())],
        "gaps": gaps,
        "uniprot_id": accessions[0] if gaps and len(accessions) == 1 else None,
        "uniprot_mapping_status": "pdb_dbref" if gaps and len(accessions) == 1 else ("not_applicable_no_chain_break" if not gaps else "not_found_or_ambiguous"),
        "message": "The receptor has a chain break." if gaps else "No chain breaks detected. Receptor chain integrity is intact.",
        "method": "Consecutive C-alpha coordinate distance (>4.5 Å) and residue-number discontinuity. Numbering gaps are reported separately from geometric breaks."
    }


@router.post("/api/receptor/check-chain-integrity")
async def check_uploaded_receptor_integrity(
    request: Request,
    receptor_file: UploadFile | None = File(default=None),
    pdb_id: str | None = Form(default=None),
):
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))
    if receptor_file is not None:
        if not receptor_file.filename or not receptor_file.filename.lower().endswith(".pdb"):
            raise HTTPException(status_code=400, detail="Upload a .pdb receptor file.")
        chunks = []
        total = 0
        while chunk := await receptor_file.read(1024 * 1024):
            total += len(chunk)
            if total > _MAX_PDB_BYTES:
                raise HTTPException(status_code=413, detail="PDB file exceeds the 100 MB upload limit.")
            chunks.append(chunk)
        if not total:
            raise HTTPException(status_code=400, detail="The uploaded PDB file is empty.")
        text = b"".join(chunks).decode("utf-8", errors="replace")
    elif pdb_id and re.fullmatch(r"[A-Za-z0-9]{4}", pdb_id.strip()):
        code = pdb_id.strip().upper()
        try:
            async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
                response = await client.get(f"https://files.rcsb.org/download/{code}.pdb")
                response.raise_for_status()
                text = response.text
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail=f"Could not retrieve PDB {code} from RCSB.") from exc
        if "ATOM  " not in text and "HETATM" not in text:
            raise HTTPException(status_code=404, detail=f"RCSB did not return a valid PDB structure for {code}.")
    else:
        raise HTTPException(status_code=400, detail="Provide either an uploaded PDB file or a valid 4-character PDB ID.")
    result = _analyze_pdb(text)
    if result["chain_break_detected"] and not result["uniprot_id"]:
        affected_chains = {gap["chain"] for gap in result["gaps"]}
        accession = await _resolve_uniprot_from_rcsb(text, affected_chains)
        if accession:
            result["uniprot_id"] = accession
            result["uniprot_mapping_status"] = "rcsb_data_api"
    return result
