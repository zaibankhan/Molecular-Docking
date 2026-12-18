"""NCBI BLAST client using the Blast.cgi REST API with text output.

Submits queries to NCBI, polls until results are ready, then parses the
NCBI plain-text BLAST output into our internal hit-dict format.
"""
from __future__ import annotations

import logging
import re
import time
import urllib.parse
import urllib.request
from typing import Optional

LOG = logging.getLogger("ncbi_blast")

_BASE = "https://blast.ncbi.nlm.nih.gov/blast/Blast.cgi"
_TIMEOUT = 30
_POLL_INTERVAL = 8  # seconds between polls
_MAX_POLL = 150  # NCBI protein BLAST can be queued for roughly 30–120 seconds
_MAX_HITS = 50
_USER_AGENT = "MolDocker/1.0 (local tool; Python urllib)"

PROGRAMS_PROTEIN = ["blastp", "blastp-short"]
PROGRAMS_NUCLEOTIDE = ["blastn", "blastn-short"]
PROGRAMS = PROGRAMS_PROTEIN + PROGRAMS_NUCLEOTIDE

DATABASES_PROTEIN = {
    "nr": "Non-redundant protein sequences (nr)",
    "refseq_protein": "RefSeq Protein",
    "swissprot": "UniProtKB/Swiss-Prot (reviewed)",
    "pdb": "PDB protein structure",
    "env_nr": "Environmental nr",
}
DATABASES_NUCLEOTIDE = {
    "nt": "Nucleotide Collection (nt)",
    "refseq_rna": "RefSeq RNA",
    "refseq_genomic": "RefSeq Genomic",
    "gss": "GSS (Genome Survey Sequences)",
    "est": "Expressed Sequence Tags (est)",
}


def auto_program(query_seq: str) -> str:
    from .seqlab import is_nucleotide
    return "blastn" if is_nucleotide(query_seq) else "blastp"


def auto_database(query_seq: str) -> str:
    from .seqlab import is_nucleotide
    return "nt" if is_nucleotide(query_seq) else "refseq_protein"


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _http_post(params: dict) -> str:
    data = urllib.parse.urlencode(params).encode("utf-8")
    req = urllib.request.Request(_BASE, data=data, method="POST")
    req.add_header("User-Agent", _USER_AGENT)
    with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _http_get(params: dict) -> str:
    url = _BASE + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url)
    req.add_header("User-Agent", _USER_AGENT)
    with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _extract_rid(text: str) -> Optional[str]:
    m = re.search(r"RID\s*=\s*([A-Z0-9]+)", text)
    if m:
        return m.group(1)
    m = re.search(r'name="RID"\s+value="([A-Z0-9]+)"', text)
    if m:
        return m.group(1)
    return None


# ---------------------------------------------------------------------------
# Main entry point — blocking, call from a background thread
# ---------------------------------------------------------------------------

def run_blast(
    query_seq: str,
    program: str = "",
    database: str = "",
    hitlist_size: int = _MAX_HITS,
) -> dict:
    """Run NCBI BLAST and return parsed results.  Blocking call (~30-120s)."""
    query_seq = query_seq.strip()
    if not query_seq:
        return _err("Empty query sequence")

    program = program or auto_program(query_seq)
    database = database or auto_database(query_seq)

    if program not in PROGRAMS:
        return _err(f"Invalid program '{program}'.")
    if database not in {**DATABASES_PROTEIN, **DATABASES_NUCLEOTIDE}:
        return _err(f"Invalid database '{database}'.")

    LOG.info("Submitting NCBI BLAST: program=%s db=%s seq_len=%d", program, database, len(query_seq))

    # --- Step 1: Submit ---
    submit_params = {
        "CMD": "Put",
        "PROGRAM": program,
        "DATABASE": database,
        "QUERY": query_seq,
        "HITLIST_SIZE": str(hitlist_size),
        "EXPECT_THRESHOLD": "10",
    }
    resp = _http_post(submit_params)
    rid = _extract_rid(resp)
    if not rid:
        return _err("NCBI did not return a request ID. The service may be temporarily unavailable.")

    LOG.info("NCBI RID: %s — polling for results...", rid)

    # --- Step 2: Poll until READY ---
    elapsed = 0
    while elapsed < _MAX_POLL:
        time.sleep(_POLL_INTERVAL)
        elapsed += _POLL_INTERVAL

        poll_resp = _http_get({
            "CMD": "Get",
            "FORMAT_TYPE": "Text",
            "RID": rid,
        })

        status_m = re.search(r"Status=(\w+)", poll_resp)
        status = status_m.group(1) if status_m else "UNKNOWN"

        if status == "READY" or "Sequences producing" in poll_resp:
            LOG.info("NCBI BLAST ready after %ds", elapsed)
            return _parse_text_output(poll_resp, query_seq, program, database)

        if status not in ("WAITING", "UNKNOWN"):
            return _err(f"NCBI reported status: {status}")

        LOG.debug("NCBI status=%s after %ds", status, elapsed)

    return _err(f"NCBI BLAST timed out after {_MAX_POLL}s.")


# ---------------------------------------------------------------------------
# Text output parser
# ---------------------------------------------------------------------------

def _parse_text_output(text: str, query_seq: str, program: str, database: str) -> dict:
    """Parse NCBI's plain-text BLAST output into our hit-dict format."""
    hits = []
    query_len = len(query_seq)

    # Extract query length from output if available
    ql_m = re.search(r"Query=(?:\s+\S+)?\s*\n\s*Length=(\d+)", text)
    if ql_m:
        query_len = int(ql_m.group(1))

    is_nuc = "n" in program
    domain = "nuccore" if is_nuc else "protein"

    # Check for "No significant similarity"
    if "No significant similarity" in text:
        return {"status": "ready", "hits": [], "query_len": query_len,
                "database": database, "program": program, "error": None}

    # Split the output into the "Descriptions" section and the "Alignments" section
    desc_section = ""
    aln_section = ""
    desc_m = re.search(r"(Sequences producing.*?)(?=\n\n|\n>|\Z)", text, re.S)
    aln_m = re.search(r"(Alignments\n.*?)(?=\<|\Z)", text, re.S)
    if not aln_m:
        aln_m = re.search(r"(>.*?)(?=\<|\Z)", text, re.S)

    if desc_m:
        desc_section = desc_m.group(1)
    if aln_m:
        aln_section = aln_m.group(1)

    # Parse the descriptions table
    # Each hit line looks like:
    #  sp|P69905|HBA_HUMAN ...  281.2  281.2  100%  2.1e-80  100.00
    desc_hits = []
    if desc_section:
        for line in desc_section.split("\n"):
            line = line.strip()
            if not line or line.startswith("Sequences") or line.startswith("Description") or line.startswith("-----"):
                continue
            # Try to parse: Description  Max_score  Total_score  Query_cover  E_value  Per. ident
            parts = line.split()
            if len(parts) < 6:
                continue
            # Find numeric columns from the right
            try:
                # Last 5 should be: Max_score Total_score Query_cover E_value Per_ident
                per_ident = parts[-1]
                e_value = parts[-2]
                query_cover = parts[-3]
                total_score = parts[-4]
                max_score = parts[-5]
                # Everything before is the description
                desc_parts = parts[:-5]
                desc_text = " ".join(desc_parts)
                # Extract subject ID (first word, may be sp|accession|name or just name)
                subj_id = desc_parts[0] if desc_parts else ""
                # Clean up subject ID
                if "|" in subj_id:
                    # SwissProt format: sp|P69905|HBA_HUMAN
                    parts_id = subj_id.split("|")
                    acc = parts_id[1] if len(parts_id) > 2 else parts_id[-1]
                    subj_id = parts_id[-1] if len(parts_id) > 2 else subj_id
                else:
                    acc = subj_id

                desc_hits.append({
                    "subject_id": subj_id,
                    "description": desc_text,
                    "accession": acc,
                    "max_score": float(max_score) if max_score else 0.0,
                    "total_score": float(total_score) if total_score else 0.0,
                    "query_cover": query_cover,
                    "e_value": e_value,
                    "per_ident": per_ident,
                })
            except (ValueError, IndexError):
                continue

    # Parse the alignment blocks
    aln_blocks = []
    if aln_section:
        # Split by > headers
        blocks = re.split(r"\n(?=>)", aln_section)
        for block in blocks:
            block = block.strip()
            if not block or block.startswith("Lambda"):
                continue
            parsed = _parse_alignment_block(block, query_len)
            if parsed:
                aln_blocks.append(parsed)

    # Merge descriptions with alignment data
    for i, desc in enumerate(desc_hits[:_MAX_HITS]):
        # Find matching alignment block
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
        else:
            qseq = sseq = midline = ""

        ref_url = f"https://www.ncbi.nlm.nih.gov/{domain}/{desc['accession']}" if desc["accession"] else ""

        # Parse numeric values
        try:
            ident_pct = float(desc["per_ident"].rstrip("%"))
        except (ValueError, AttributeError):
            ident_pct = 0.0
        try:
            cover_str = desc["query_cover"].rstrip("%")
            coverage = float(cover_str)
        except (ValueError, AttributeError):
            coverage = 0.0

        hits.append({
            "rank": i + 1,
            "subject_id": desc["subject_id"],
            "description": desc["description"],
            "accession": desc["accession"],
            "ref_url": ref_url,
            "raw_score": desc.get("total_score", 0.0),
            "bit_score": desc.get("max_score", 0.0),
            "e_value": desc["e_value"],
            "identity_pct": ident_pct,
            "coverage": coverage,
            "query_start": aln.get("q_from", 1) if aln else 1,
            "query_end": aln.get("q_to", query_len) if aln else query_len,
            "subject_start": aln.get("s_from", 1) if aln else 1,
            "subject_end": aln.get("s_to", 1) if aln else 1,
            "query_aln": qseq,
            "subject_aln": sseq,
            "match_mid": midline,
            "subject_seq": "",
        })

    LOG.info("Parsed %d hits from NCBI output", len(hits))
    return {"status": "ready", "hits": hits, "query_len": query_len,
            "database": database, "program": program, "error": None}


def _parse_alignment_block(block: str, query_len: int) -> Optional[dict]:
    """Parse a single alignment block from NCBI text output."""
    lines = block.split("\n")
    if not lines:
        return None

    header = lines[0].strip()

    # Extract Length
    length = query_len
    len_m = re.search(r"Length\s*=\s*(\d+)", block)
    if len_m:
        length = int(len_m.group(1))

    # Extract Score and E-value
    bit_score = 0.0
    e_value = "1.0"
    score_m = re.search(r"Score\s*=\s*([\d.]+)\s*bits", block)
    if score_m:
        bit_score = float(score_m.group(1))
    ev_m = re.search(r"Expect\s*=\s*(\S+)", block)
    if ev_m:
        e_value = ev_m.group(1)

    # Extract Identities
    identities = 0
    align_len = 0
    id_m = re.search(r"Identities\s*=\s*(\d+)/(\d+)", block)
    if id_m:
        identities = int(id_m.group(1))
        align_len = int(id_m.group(2))

    # Parse Query/Sbjct alignment rows
    q_from = q_to = s_from = s_to = 1
    query_aln = ""
    subject_aln = ""
    midline = ""

    # Find Query/Sbjct pairs
    i = 0
    q_parts = []
    s_parts = []
    m_parts = []
    while i < len(lines):
        line = lines[i].strip()
        if line.startswith("Query"):
            # Parse: Query  1  MVLSPADK...  60
            nums = re.findall(r"\d+", line)
            seq_m = re.search(r"Query\s+\d+\s+(\S+)", line)
            if seq_m:
                q_parts.append(seq_m.group(1))
                # Leading number of the row is the start position.
                if not q_parts or len(q_parts) == 1:
                    try:
                        q_from = int(nums[0]) if nums else 1
                    except (IndexError, ValueError):
                        q_from = 1
                # Get end position from same line
                end_m = re.search(r"(\d+)\s*$", line)
                if end_m:
                    try:
                        q_to = int(end_m.group(1))
                    except ValueError:
                        pass
            # Next line should be the midline
            if i + 1 < len(lines):
                mid_line = lines[i + 1].strip()
                if mid_line and not mid_line.startswith("Query") and not mid_line.startswith("Sbjct"):
                    m_parts.append(mid_line)
            # Line after that is Sbjct
            if i + 2 < len(lines):
                s_line = lines[i + 2].strip()
                s_seq_m = re.search(r"Sbjct\s+\d+\s+(\S+)", s_line)
                if s_seq_m:
                    s_parts.append(s_seq_m.group(1))
                    s_nums = re.findall(r"\d+", s_line)
                    if not s_parts or len(s_parts) == 1:
                        try:
                            s_from = int(s_nums[0]) if s_nums else 1
                        except (IndexError, ValueError):
                            s_from = 1
                    end_m = re.search(r"(\d+)\s*$", s_line)
                    if end_m:
                        try:
                            s_to = int(end_m.group(1))
                        except ValueError:
                            pass
                i += 2
        i += 1

    query_aln = "".join(q_parts)
    subject_aln = "".join(s_parts)
    midline = "".join(m_parts)

    # Rebuild midline if missing
    if not midline and query_aln and subject_aln:
        midline = _rebuild_midline(query_aln, subject_aln)

    return {
        "header": header,
        "length": length,
        "bit_score": bit_score,
        "e_value": e_value,
        "identities": identities,
        "align_len": align_len,
        "q_from": q_from,
        "q_to": q_to,
        "s_from": s_from,
        "s_to": s_to,
        "query_aln": query_aln,
        "subject_aln": subject_aln,
        "midline": midline,
    }


def _rebuild_midline(qseq: str, sseq: str) -> str:
    chars = []
    for q, s in zip(qseq, sseq):
        if q == "-" or s == "-":
            chars.append(" ")
        elif q == s:
            chars.append("|")
        else:
            chars.append("+")
    return "".join(chars)


def _err(msg: str) -> dict:
    return {"status": "error", "hits": [], "query_len": 0,
            "database": "", "program": "", "error": msg}
