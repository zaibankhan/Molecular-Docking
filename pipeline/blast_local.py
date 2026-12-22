"""Real NCBI BLAST+ local backend.

Runs blastp/blastn from an installed NCBI BLAST+ package against a real
downloaded database (Swiss-Prot for proteins, or any makeblastdb-built
database the user supplies), parsing the classic BLAST text output into
our internal hit-dict format.  This is what makes Local mode return real,
reproducible results instead of demo-database matches.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
from pathlib import Path
from typing import Optional

LOG = logging.getLogger("blast_local")

_MAX_HITS = 50

_SWISSPROT_URL = "https://ftp.ncbi.nlm.nih.gov/blast/db/swissprot.tar.gz"

_DB_DIR_CANDIDATES = [
    Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Moldocker" / "blastdb",
    Path.home() / ".blast" / "db",
    Path.home() / "blast" / "db",
    Path("C:/blast/db"),   # noqa: S001 - Windows paths are deliberate here
    Path("C:/Program Files/NCBI"),  # searched recursively via glob below
]

_PREFERRED_PROTEIN = ("swissprot", "refseq_protein", "nr")
_PREFERRED_NUCLEOTIDE = ("nt", "refseq_rna", "refseq_genomic", "human_genomic")


def db_path() -> Path:
    """Top-level directory used/created for installed BLAST databases."""
    override = os.environ.get("MOLDOCKER_BLASTDB")
    if override:
        return Path(override)
    return _DB_DIR_CANDIDATES[0]


def db_dirs() -> list[Path]:
    """Searchable directories (env override first, then well-known spots)."""
    override = os.environ.get("MOLDOCKER_BLASTDB")
    head = [Path(override)] if override else _DB_DIR_CANDIDATES
    out: list[Path] = []
    for d in head:
        if d not in out:
            out.append(d)
    return out


def tool_path(name: str) -> Optional[str]:
    """Locate a BLAST+ executable (blastp/blastn/blastdbcmd/makeblastdb)."""
    found = shutil.which(name)
    if found:
        return found
    for base in (Path("C:/Program Files/NCBI"),
                 Path("C:/Program Files (x86)/NCBI"),
                 Path("C:/blast")):
        for exe in base.glob(f"blast-*/bin/{name}.exe"):
            return str(exe)
        for exe in base.glob(f"**/{name}.exe"):
            return str(exe)
    return None


def tools() -> dict[str, Optional[str]]:
    return {t: tool_path(t) for t in ("blastp", "blastn", "blastdbcmd", "makeblastdb")}


def _index_files(kind: str) -> list[Path]:
    """That part of the BLAST index that marks a usable database (protein .phr,
    nucleotide .nsq)."""
    ext = ".phr" if kind == "protein" else ".nsq"
    hits: list[Path] = []
    for d in db_dirs():
        if not d.exists():
            continue
        hits.extend(sorted(d.glob(f"*{ext}")))
        hits.extend(sorted(Path("C:/Program Files/NCBI").glob(f"blast-*/db/*{ext}")))  # noqa: S001
    return hits


def _prefer(picks: list[Path], preferred: tuple[str, ...]) -> Optional[Path]:
    """Return the first candidate whose name is in ``preferred``, else the first."""
    if not picks:
        return None
    by_name = {p.stem.lower(): p for p in picks}
    for name in preferred:
        if name in by_name:
            return by_name[name]
    return picks[0]


def find_db(program: str) -> Optional[dict]:
    """Locate an installed BLAST database matching ``program`` (blastp/blastn).

    Returns ``{"path": ..., "label": ...}`` or None.  ``path`` is the prefix
    (without the .p*/.n* extension) passed to ``blastp -db``.
    """
    kind = "protein" if program == "blastp" else "nucleotide"
    picks = _index_files(kind)
    if not picks:
        return None
    chosen = _prefer(picks, _PREFERRED_PROTEIN if kind == "protein" else _PREFERRED_NUCLEOTIDE)
    label = chosen.stem.upper()
    return {"path": str(chosen.with_suffix("")), "label": label}


def database_label(db_info: dict) -> str:
    return db_info.get("label") or "BLAST database"


def _run_tool(args: list[str], timeout: int = 900) -> subprocess.CompletedProcess:
    LOG.info("Running: %s", " ".join(args))
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)


def run_blast(
    query_seq: str,
    program: str = "blastp",
    database: Optional[dict] = None,
    hitlist_size: int = 50,
    evalue: float = 10.0,
) -> dict:
    """Run real BLAST+ locally and return hits in the same shape as
    ``ncbi_blast.run_blast`` (status/hits/query_len/database/program/error)."""
    query_seq = (query_seq or "").strip()
    if not query_seq:
        return _err("Empty query sequence")

    exe = tool_path(program)
    if not exe:
        return _err(
            f"NCBI BLAST+ tool '{program}' not found. Install BLAST+ "
            "(https://ftp.ncbi.nlm.nih.gov/blast/executables/blast+/LATEST/).")

    if not database:
        database = find_db(program)
        if not database:
            kind = "protein" if program == "blastp" else "nucleotide"
            return _err(
                f"No {kind} database installed. Run `python -m pipeline blastdb "
                "install` (downloads Swiss-Prot, ~225 MB) or set MOLDOCKER_BLASTDB "
                "to a directory containing one.")

    with tempfile.TemporaryDirectory() as tmp:
        query_path = Path(tmp) / "query.fasta"
        query_path.write_text(f">query\n{query_seq}\n", encoding="utf-8")
        out_path = Path(tmp) / "out.txt"
        proc = _run_tool([
            exe, "-query", str(query_path), "-db", database["path"],
            "-out", str(out_path), "-outfmt", "0",
            "-evalue", str(evalue), "-max_target_seqs", str(hitlist_size),
        ])
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip() or "blast exited with an error"
            return _err(f"Local BLAST failed: {err[:300]}")
        if not out_path.exists():
            return _err("Local BLAST produced no output.")
        text = out_path.read_text(encoding="utf-8", errors="replace")

    result = _parse_local_output(text, query_seq, program, database["label"])
    result["database"] = database["label"]
    return result


def _organism_from_header(header: str) -> str:
    """Extract the organism from a BLAST subject definition line."""
    if not header:
        return "Not available"

    # UniProt/Swiss-Prot FASTA titles use OS= followed by taxonomy metadata.
    os_match = re.search(r"\bOS=(.+?)(?=\s+(?:OX|GN|PE|SV)=|$)", header)
    if os_match and os_match.group(1).strip():
        return re.sub(r"\s+", " ", os_match.group(1)).strip().rstrip(" .;")

    # Some FASTA sources append the organism in square brackets.
    bracket_match = re.search(r"\[([^\]]+)\]\s*$", header)
    if bracket_match:
        return bracket_match.group(1).strip()

    return "Not available"


# ---------------------------------------------------------------------------
# BLAST+ legacy text parser (blastp/blastn -outfmt 0)
# ---------------------------------------------------------------------------

def _parse_local_output(text: str, query_seq: str, program: str, database: str) -> dict:
    """Parse BLAST+ command-line text output (-outfmt 0) into hit dicts.

    Uses the same container shape as ``ncbi_blast._parse_text_output``.  The
    descriptions table differs from the NCBI web text format: columns are
    ``sseqid  Description  (Bits)  Value`` instead of the full web summary.
    """
    from .ncbi_blast import _parse_alignment_block

    hits: list[dict] = []
    query_len = len(query_seq)
    m = re.search(r"Query=.{0,200}?Length=\s*(\d+)", text, re.S)
    if m:
        query_len = int(m.group(1))

    if "No significant similarity found" in text:
        return {"status": "ready", "hits": [], "query_len": query_len,
                "database": database, "program": program, "error": None}

    desc_hits: list[dict] = []
    table_lines: list[str] = []
    in_table = False
    for _line in text.splitlines():
        if not in_table:
            if _line.strip().startswith("Sequences producing"):
                in_table = True
            continue
        if not _line.strip():
            if table_lines:
                break
            continue
        if _line.startswith(">"):
            break
        table_lines.append(_line.strip())

    for line in table_lines:
        tokens = line.split()
        if len(tokens) < 3:
            continue
        bits = tokens[-2]
        e_value = tokens[-1]
        subject_id = tokens[0]
        description = " ".join(tokens[1:-2])
        if "|" in subject_id:
            accession = subject_id.split("|")[1]
        else:
            accession = subject_id.split(".")[0]
        try:
            bit_score = float(bits)
        except ValueError:
            bit_score = 0.0
        desc_hits.append({
            "subject_id": subject_id,
            "description": description,
            "accession": accession,
            "bit_score": bit_score,
            "e_value": e_value,
        })

    aln_section = ""
    first_aln = re.search(r"^>.*", text, re.M)
    if first_aln:
        aln_section = text[first_aln.start():]

    aln_blocks = []
    if aln_section:
        for block in re.split(r"\n(?=>)", aln_section):
            block = block.strip()
            if not block or ">" not in block:
                continue
            parsed = _parse_alignment_block(block, query_len)
            if parsed:
                aln_blocks.append(parsed)

    for i, desc in enumerate(desc_hits[:_MAX_HITS]):
        aln = None
        for ab in aln_blocks:
            if desc["subject_id"] in ab.get("header", "") or desc["accession"] in ab.get("header", ""):
                aln = ab
                break
        if not aln and i < len(aln_blocks):
            aln = aln_blocks[i]

        if aln:
            qseq = aln.get("query_aln", "")
            sseq = aln.get("subject_aln", "")
            midline = aln.get("midline", "")
            q_from, q_to = aln.get("q_from", 1), aln.get("q_to", query_len)
            s_from, s_to = aln.get("s_from", 1), aln.get("s_to", 1)
        else:
            qseq = sseq = midline = ""
            q_from, q_to, s_from, s_to = 1, query_len, 1, 1

        identities = aln.get("identities", 0) if aln else 0
        align_len = aln.get("align_len", 0) if aln else 0
        identity_pct = 100.0 * identities / align_len if align_len else 0.0
        coverage = 100.0 * max(q_to - q_from + 1, 0) / max(query_len, 1)

        ref_url = f"https://www.ncbi.nlm.nih.gov/protein/{desc['accession']}" if desc["accession"] else ""

        hits.append({
            "rank": i + 1,
            "subject_id": desc["subject_id"],
            "description": desc["description"],
            "organism": _organism_from_header(aln.get("header", "") if aln else ""),
            "accession": desc["accession"],
            "ref_url": ref_url,
            "raw_score": float(desc["bit_score"]),
            "bit_score": float(desc["bit_score"]),
            "e_value": desc["e_value"],
            "identity_pct": identity_pct,
            "coverage": coverage,
            "query_start": q_from,
            "query_end": q_to,
            "subject_start": s_from,
            "subject_end": s_to,
            "query_aln": qseq,
            "subject_aln": sseq,
            "match_mid": midline,
            "subject_seq": "",
        })

    return {"status": "ready", "hits": hits, "query_len": query_len,
            "database": database, "program": program, "error": None}


def fetch_subjects(db_info: dict, accessions: list[str]) -> dict[str, str]:
    """Return {accession: FASTA} for the given accessions via blastdbcmd."""
    out: dict[str, str] = {}
    cmd = tool_path("blastdbcmd")
    if not cmd or not accessions:
        return out
    try:
        with tempfile.TemporaryDirectory() as tmp:
            batch = Path(tmp) / "acc.txt"
            batch.write_text("\n".join(accessions) + "\n", encoding="utf-8")
            proc = _run_tool([cmd, "-db", db_info["path"], "-entry_batch", str(batch)])
            if proc.returncode != 0:
                return out
            seq = ""
            acc = ""
            header = ""
            for line in proc.stdout.splitlines():
                if line.startswith(">"):
                    header = line[1:]
                    acc = header.split("|")[1] if "|" in header else header.split()[0]
                    seq = ""
                else:
                    seq += line.strip()
                if acc and seq:
                    out[acc] = f">{header}\n{seq}"
        return out
    except Exception as exc:  # noqa: BLE001
        LOG.warning("blastdbcmd subject fetch failed: %s", exc)
        return out


def install_swissprot(dest: Optional[Path] = None, progress: bool = True) -> Path:
    """Download and extract the Swiss-Prot BLAST database into ``db_path()``."""
    dest = dest or db_path()
    dest.mkdir(parents=True, exist_ok=True)
    archive = dest / "swissprot.tar.gz"

    def _hook(block_num: int, block_size: int, total: int) -> None:
        if progress and total > 0:
            done = block_num * block_size / total * 100
            LOG.info("Downloading Swiss-Prot: %6.1f%%", done)

    LOG.info("Downloading %s (~225 MB)...", _SWISSPROT_URL)
    urllib.request.urlretrieve(_SWISSPROT_URL, archive, _hook if progress else None)
    LOG.info("Extracting to %s...", dest)
    with tarfile.open(archive, "r:gz") as tar:
        tar.extractall(dest)
    archive.unlink(missing_ok=True)
    return dest


def _err(msg: str) -> dict:
    return {"status": "error", "hits": [], "query_len": 0,
            "database": "", "program": "", "error": msg}