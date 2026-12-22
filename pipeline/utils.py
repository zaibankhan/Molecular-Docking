"""Shared helpers: run dirs, network I/O, logging."""
from __future__ import annotations

import datetime as _dt
import logging
import sys
from pathlib import Path
from typing import Optional
from urllib.error import HTTPError
from urllib.request import urlopen, Request

LOG = logging.getLogger("pipeline")


def _noop(*_a, **_k):
    pass


def configure_logging(verbose: bool = False) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    pipeline = logging.getLogger("pipeline")
    # Only attach our console handler once; never destroy handlers that other
    # frameworks (e.g. uvicorn) have already installed.
    if not any(getattr(h, "_pipeline_console", False) for h in pipeline.handlers):
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(logging.Formatter("[%(levelname)s] %(message)s"))
        handler._pipeline_console = True  # noqa: SLF001
        pipeline.addHandler(handler)
    pipeline.setLevel(level)
    pipeline.propagate = False
    # Quiet noisy third-party loggers.
    for noisy in ("urllib3", "PIL"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def make_run_dir(base: Optional[Path] = None) -> Path:
    base = base or Path.cwd() / "runs"
    base.mkdir(parents=True, exist_ok=True)
    stamp = _dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    out = base / stamp
    # Ensure uniqueness for concurrent runs.
    i = 1
    while out.exists():
        out = base / f"{stamp}_{i}"
        i += 1
    out.mkdir(parents=True)
    (out / "poses").mkdir(parents=True)
    return out


def fetch_url_text(url: str, timeout: float = 60.0) -> str:
    req = Request(url, headers={"User-Agent": "moleculardocking-pipeline/1.0"})
    with urlopen(req, timeout=timeout) as resp:  # noqa: S310 (allow-listed hosts)
        return resp.read().decode("utf-8", errors="replace")


# PDB identifier regex: 1 alphanumeric + 3 alphanumeric (upper).
PDB_ID_RE = r"^[A-Za-z0-9]{4}$"


def looks_like_pdb_id(s: str) -> bool:
    import re

    return (
        bool(re.fullmatch(PDB_ID_RE, s.strip()))
        and not s.endswith((".pdb", ".PDB"))
        and "/" not in s
        and "\\" not in s
    )


def fetch_pdb(pdb_id: str, out_path: Path) -> Path:
    """Download a PDB file from RCSB into out_path; return path."""
    pdb_id = pdb_id.strip().upper()
    url = f"https://files.rcsb.org/download/{pdb_id}.pdb"
    LOG.info("Fetching PDB %s from RCSB...", pdb_id)
    try:
        text = fetch_url_text(url)
    except HTTPError as exc:
        raise RuntimeError(f"RCSB returned no structure for PDB id '{pdb_id}'") from exc
    if "HEADER" not in text and "ATOM" not in text and "CRYST1" not in text:
        raise RuntimeError(f"RCSB returned no structure for PDB id '{pdb_id}'")
    out_path.write_text(text, encoding="utf-8")
    LOG.info("Saved receptor to %s", out_path)
    return out_path


def fetch_rcsb_entry(pdb_id: str, timeout: float = 60.0) -> dict:
    """Fetch metadata for a RCSB PDB entry via the data API.

    Returns a dict (pdb_id, title, resolution, method, deposit_date) and
    raises RuntimeError if the entry does not exist or the call fails.
    """
    import json

    pdb_id = pdb_id.strip().upper()
    url = f"https://data.rcsb.org/rest/v1/core/entry/{pdb_id}"
    LOG.info("Fetching RCSB entry %s...", pdb_id)
    try:
        text = fetch_url_text(url, timeout=timeout)
    except HTTPError as exc:
        raise RuntimeError(f"RCSB has no entry for PDB id '{pdb_id}'") from exc
    payload = json.loads(text)
    if isinstance(payload, dict) and payload.get("status") == 404:
        raise RuntimeError(f"RCSB has no entry for PDB id '{pdb_id}'")
    methods = sorted({e.get("method", "") for e in payload.get("exptl", []) if e.get("method")})
    resolution = (payload.get("rcsb_entry_info") or {}).get("resolution_combined")
    if isinstance(resolution, list):
        resolution = resolution[0] if resolution else None
    return {
        "pdb_id": pdb_id,
        "title": (payload.get("struct") or {}).get("title"),
        "resolution": resolution,
        "method": "; ".join(methods) or None,
        "deposit_date": (payload.get("rcsb_accession_info") or {}).get("deposit_date"),
    }


def fetch_pubchem_record(name: str, timeout: float = 30.0) -> dict:
    """Resolve a user-entered compound name to PubChem canonical/isomeric SMILES.

    First resolve the name to CID(s), then request properties by CID. This
    avoids relying on PubChem's combined name/property route, which can fail
    for names containing spaces, punctuation, salts, or common synonyms.
    """
    import json
    import time
    from urllib.parse import quote

    query = (name or "").strip()
    if not query:
        raise ValueError("Enter a compound name or SMILES.")
    safe = quote(query, safe="")
    base = "https://pubchem.ncbi.nlm.nih.gov/rest/pug"
    headers = {"User-Agent": "MOLDOCK/1.0 (ligand name resolution)"}

    def get_json(url: str) -> dict:
        req = Request(url, headers=headers)
        try:
            with urlopen(req, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            if exc.code == 404:
                raise LookupError("PubChem did not find this compound name.") from exc
            raise RuntimeError(f"PubChem HTTP error {exc.code}") from exc

    LOG.info("Resolving compound '%s' through PubChem...", query)
    last_error = None
    # Try direct name-to-CID resolution; retry once for transient PubChem errors.
    cids = []
    for attempt in range(2):
        try:
            payload = get_json(f"{base}/compound/name/{safe}/cids/JSON")
            cids = payload.get("IdentifierList", {}).get("CID", [])
            if cids:
                break
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            if attempt == 0:
                time.sleep(0.4)
    if not cids:
        raise RuntimeError(
            f"PubChem could not resolve '{query}'. Check the compound spelling "
            "or try its IUPAC name. "
            + (f"Details: {last_error}" if last_error else "")
        )

    cid = cids[0]
    props = "CanonicalSMILES,IsomericSMILES,MolecularFormula,MolecularWeight,IUPACName"
    payload = get_json(f"{base}/compound/cid/{cid}/property/{props}/JSON")
    rows = payload.get("PropertyTable", {}).get("Properties", [])
    if not rows:
        raise RuntimeError(f"PubChem returned no molecular properties for CID {cid}.")
    row = rows[0]
    smiles = row.get("IsomericSMILES") or row.get("ConnectivitySMILES") or row.get("CanonicalSMILES")
    if not smiles:
        raise RuntimeError(f"PubChem returned no SMILES for '{query}' (CID {cid}).")
    return {
        "cid": row.get("CID", cid),
        "smiles": smiles,
        "formula": row.get("MolecularFormula"),
        "molecular_weight": row.get("MolecularWeight"),
        "iupac_name": row.get("IUPACName"),
    }


def fetch_pubchem_smiles(name: str, timeout: float = 60.0) -> str:
    """Look up a compound name via PubChem PUG and return an isomeric SMILES."""
    return fetch_pubchem_record(name, timeout=timeout)["smiles"]
