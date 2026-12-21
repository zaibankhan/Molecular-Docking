from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from ..auth import AuthManager, get_auth_manager

router = APIRouter()
_MAX_SEQUENCE_BYTES = 10 * 1024 * 1024


def _check_text_size(value: str) -> str:
    if len(value.encode("utf-8")) > _MAX_SEQUENCE_BYTES:
        raise HTTPException(status_code=413, detail="Sequence input exceeds the 10 MiB limit.")
    return value


async def _read_upload(upload: UploadFile | None) -> str:
    if upload is None or not upload.filename:
        return ""
    chunks = []
    size = 0
    while chunk := await upload.read(1024 * 1024):
        size += len(chunk)
        if size > _MAX_SEQUENCE_BYTES:
            raise HTTPException(status_code=413, detail="Sequence upload exceeds the 10 MiB limit.")
        chunks.append(chunk)
    return b"".join(chunks).decode("utf-8", errors="replace")


@router.post("/api/blast")
async def blast(
    request: Request,
    query: str = Form(""),
    database: str = Form(""),
    db_type: str = Form("protein"),
    query_file: UploadFile | None = File(default=None),
    database_file: UploadFile | None = File(default=None),
):
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))

    try:
        from pipeline import blast_local, seqlab
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Sequence tools unavailable: {exc}") from exc

    query_text = _check_text_size((await _read_upload(query_file)) or query)
    db_text = _check_text_size((await _read_upload(database_file)) or database)
    query_entries = seqlab.parse_fasta(query_text or "")
    if not query_entries:
        raise HTTPException(status_code=400, detail="A query FASTA/sequence is required.")
    query_str = query_entries[0]["seq"]

    if db_text.strip():
        db_entries = seqlab.parse_fasta(db_text)
        if not db_entries:
            raise HTTPException(status_code=400, detail="Database FASTA could not be parsed.")
        hits = seqlab.blast_search(query_str, db_entries)
        rendered = [h.to_dict() for h in hits[:50]]
        return {
            "mode": "local-fasta",
            "query_length": len(query_str),
            "database_size": len(db_entries),
            "hits": rendered,
        }

    program = "blastn" if seqlab.is_nucleotide(query_str) else "blastp"
    if db_type == "nucleotide":
        program = "blastn"
    elif db_type == "protein":
        program = "blastp"
    if not blast_local.tool_path(program):
        raise HTTPException(
            status_code=503,
            detail=f"Real NCBI BLAST+ tool '{program}' is not installed on this backend.",
        )
    db_info = blast_local.find_db(program)
    if not db_info:
        kind = "nucleotide" if program == "blastn" else "protein"
        raise HTTPException(
            status_code=503,
            detail=f"No real local {kind} BLAST database is configured on this backend.",
        )
    result = blast_local.run_blast(query_str, program=program, database=db_info)
    if result.get("status") != "ready":
        raise HTTPException(
            status_code=503,
            detail=f"Real local BLAST failed: {result.get('error') or 'unknown BLAST error'}",
        )
    return {
        "mode": "local-blast+",
        "program": program,
        "database": db_info.get("label"),
        "hits": result.get("hits", []),
    }


@router.post("/api/msa")
async def msa(
    request: Request,
    sequences: str = Form(""),
    sequence_file: UploadFile | None = File(default=None),
    max_sequences: int = Form(50),
):
    auth: AuthManager = get_auth_manager(request.app)
    await auth.current_user(request.headers.get("authorization"))

    try:
        from pipeline import seqlab
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Sequence tools unavailable: {exc}") from exc

    text = _check_text_size((await _read_upload(sequence_file)) or sequences)
    entries = seqlab.parse_fasta(text or "")
    if len(entries) < 2:
        raise HTTPException(status_code=400, detail="Provide at least two sequences in FASTA format.")
    if max_sequences < 2 or max_sequences > 50:
        raise HTTPException(status_code=400, detail="max_sequences must be between 2 and 50.")
    if len(entries) > max_sequences:
        raise HTTPException(status_code=400, detail=f"Too many sequences (max {max_sequences}).")

    result = seqlab.align_multiple(entries)
    return {
        "mode": "local",
        "count": len(entries),
        "alignment": result.to_dict(),
    }
