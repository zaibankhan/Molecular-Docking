# MOLDOCK — Molecular Docking & Bioinformatics Platform 🧬

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-blue)](#requirements)
[![Next.js](https://img.shields.io/badge/Next.js-15-black)](frontend/package.json)
[![FastAPI](https://img.shields.io/badge/API-FastAPI-009688)](backend/app.py)
[![AutoDock Vina](https://img.shields.io/badge/AutoDock%20Vina-supported-brightgreen)](https://github.com/ccsb-scripps/AutoDock-Vina)

MOLDOCK is a web-based molecular docking and bioinformatics platform. It combines receptor and ligand preparation, AutoDock Vina docking, structural integrity screening, sequence similarity searching, multiple sequence alignment, and docking-result review in one authenticated workspace.

The repository contains a **Next.js frontend**, a **FastAPI backend**, the Python docking pipeline, and Supabase-backed job and file-storage integrations.

---

## Platform workflow

### Molecular docking

The docking workspace accepts a receptor structure and a ligand, prepares the inputs, submits a docking job, and provides access to its status, results, and output files.

```text
Receptor (uploaded PDB file or PDB ID)       Ligand (file, SMILES, or compound name)
                 |                                           |
                 v                                           v
       Receptor Chain Integrity Check              Ligand preparation
                 |                                           |
          Chain break detected?                               |
            /                                               |
          Yes              No                                |
           |                |                                |
           v                |                                |
  UniProt accession         |                                |
  (when mapped in PDB)      |                                |
           |                |                                |
           |       Receptor preparation <--------------------+
           |                |
           |                v
           |        AutoDock Vina docking
           |                |
           |                v
           |      Pose ranking and interaction analysis
           |                |
           |                v
           |       Results and downloadable files
           |
           +--> Use accession on the separate SWISS-MODEL
                Repository analysis page to find an available
                structure; download a selected PDB and submit
                it as the receptor for a docking job.
```

The SWISS-MODEL Repository is a **separate analysis page** at `/swiss-model`, not a button or embedded action inside the Molecular Docking workspace. The chain-integrity check reports a UniProt accession only when a chain break is detected and exactly one unambiguous accession is available in the PDB header. If no chain break is detected, the UniProt accession is returned as `null`. Copy the reported accession and enter it on the separate SWISS-MODEL Repository page. The page retrieves existing repository entries; it does not generate a new homology model.

### Receptor Chain Integrity Check

The check is available in the Molecular Docking workspace for either:
- An uploaded `.pdb` receptor file.
- A four-character PDB ID retrieved from RCSB PDB.

It analyses protein C-alpha atoms and reports:
- Residue counts for each detected chain.
- Residue-numbering discontinuities.
- Potential coordinate breaks where consecutive C-alpha atoms are more than **4.5 Å** apart.
- The locations and types of detected gaps.
- A UniProt accession when a single valid accession is found in the PDB `DBREF` / `DBREF1` header records.

The endpoint is `POST /api/receptor/check-chain-integrity`. It accepts either `receptor_file` or `pdb_id` and requires an authenticated request. When a chain break and an unambiguous UniProt accession are both present, the API returns that accession for the user to copy into the separate SWISS-MODEL Repository page. No SWISS-MODEL navigation control is embedded in the Molecular Docking workspace.

**Interpretation:** residue-numbering gaps and geometric C-alpha breaks are reported as structural discontinuities. This screening check is not a complete protein-structure validation method. UniProt mapping is read from PDB header records; the endpoint does not independently query UniProt to infer a missing accession.

---

## Sequence Laboratory

The Sequence Laboratory is available at `/sequence-lab` and provides three analysis modes: Protein BLAST, Nucleotide BLAST, and Multiple Sequence Alignment (MSA). Choose the tool from the tabs in the Sequence Laboratory workspace.

### BLAST — sequence similarity search

- **Protein BLAST:** search a protein query against a protein sequence database.
- **Nucleotide BLAST:** search a nucleotide query against a nucleotide sequence database.
- Accepts pasted sequence/FASTA text or uploaded query FASTA.
- Can search a user-provided FASTA database or use a configured local NCBI BLAST+ executable and database.
- Displays ranked hits and available alignment metrics, including identity, coverage, bit score, and E-value.

The API endpoint is `POST /api/blast`. A custom FASTA database can be supplied with the query. Otherwise, the backend requires a real local BLAST+ executable and a matching configured database; it returns an unavailable-service response if these are not installed. The backend does not silently substitute demo hits.

### Multiple Sequence Alignment (MSA)

- Accepts multiple sequences in FASTA format.
- Performs progressive multiple sequence alignment using the local MSA engine.
- Produces an alignment, guide-tree information, and a conservation track.
- Displays aligned sequences and conservation information in the Sequence Laboratory.

The API endpoint is `POST /api/msa`. It requires at least two sequences and supports up to 50 sequences per request.

---

## SWISS-MODEL Repository

The dedicated `/swiss-model` page searches the official SWISS-MODEL Repository JSON endpoint using a UniProt accession. The backend routes are `GET /api/swissmodel/repository/{accession}` and `GET /api/swissmodel/download?url=...`. The download proxy only permits HTTPS PDB coordinate URLs on `swissmodel.expasy.org`, validates the returned PDB content, and requires the normal MOLDOCK authenticated session. It does not submit modelling jobs or generate structures. See the [official SWISS-MODEL Repository documentation](https://swissmodel.expasy.org/docs/repository_help) for repository metadata and coordinate availability.

## Docking inputs and outputs

### Receptor

The docking API accepts an uploaded receptor PDB file or a four-character PDB ID. The backend retrieves PDB-ID structures from RCSB PDB. In authenticated API mode, arbitrary server-local file paths are not accepted.

### Ligand

The docking workspace supports ligand input through an uploaded structure file, a SMILES string, or a compound name. Ligand preparation uses the project's RDKit/Meeko-based pipeline.

### Search box and docking parameters

The pipeline supports:
- A box centered on the prepared ligand centroid.
- An explicit box center (`X,Y,Z`).
- A reference structure/file to define the box center.
- Configurable box dimensions, exhaustiveness, number of modes, random seed, and pH.

The API validates the docking parameters, including exhaustiveness, number of modes, pH, and positive box dimensions.

### Results

Completed jobs expose structured results and downloadable artifacts where available, including:
- `results.json` — machine-readable docking and analysis results.
- `report.md` — interpreted report.
- `poses.pdbqt` — docking poses.
- `receptor.pdbqt` and `ligand.pdbqt` — prepared structures.
- Other job files such as the configuration and source inputs, subject to storage availability.

The frontend provides docking status, results, job history, and result-file access.

---

## Application architecture

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | Next.js 15, React 19, TypeScript | Authenticated dashboard, docking workspace, Sequence Laboratory, history, results, profile, and settings |
| Backend API | FastAPI | Authenticated docking, chain-integrity, BLAST, MSA, status, history, and file endpoints |
| Scientific pipeline | Python, RDKit, Meeko, Biopython, Gemmi, AutoDock Vina | Molecular input preparation, docking, sequence processing, and result analysis |
| Authentication | Supabase Auth | User session and bearer-token validation |
| Persistent job state | Supabase PostgreSQL (production configuration) | User-scoped docking jobs, results, and file metadata |
| File storage | Private Supabase Storage bucket | Durable receptor/ligand inputs and selected job artifacts |
| Worker | Separate backend worker process / Cloud Run Job template | Claims and executes queued docking work using database-backed leases |

### Important deployment notes

- Production configuration is designed to use Supabase as the authoritative job store; SQLite is for local development only.
- The API does not execute production docking jobs inside the request process. A separate worker claims queued jobs.
- The worker lease migration must be applied before using the durable worker flow.
- Linux Vina 1.2.7 is pinned in the backend Docker image, but the repository's deployment requirements document says the Docker build/runtime and live service integration still need verification.
- BLAST requires a real BLAST+ executable and configured sequence database on the backend for server-side database searches. The backend Docker image does not currently provision these databases.
- See [BACKEND_DEPLOYMENT_REQUIREMENTS.md](BACKEND_DEPLOYMENT_REQUIREMENTS.md) before treating the backend as production-ready.

---

## Local development

### Requirements

- Python 3.11 or newer.
- Node.js and npm compatible with the frontend package.
- AutoDock Vina available to the Python pipeline.
- Docker is required for the documented backend container verification workflow.
- Supabase credentials are required for Supabase-backed authentication, durable job state, and file storage.

### Python pipeline

From the repository root:

```bash
python -m venv .venv
# Activate the virtual environment, then:
pip install -r requirements.txt
python -m pipeline doctor
```

Run the legacy/local CLI docking workflow:

```bash
python -m pipeline run \
  --receptor demo/receptor.pdb \
  --ligand "C1C2C(C(=O)CCSC(=O)NCCC1)SCCC2C(=O)O" \
  --box-from demo/pocket_btn.pdb \
  --box-size 15,15,15
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Configure the frontend environment using `frontend/.env.example`. Set `NEXT_PUBLIC_API_URL` to the backend base URL when running the separate API.

### Existing CLI and localhost browser interface

The original Python CLI and local FastAPI/Jinja browser interface remain part of this repository; the Next.js application does not replace them.

From the repository root:

```bash
python -m pipeline doctor
python -m pipeline guided
python -m pipeline serve --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000` for the local browser interface or `http://127.0.0.1:8000/docs` for its OpenAPI page. The local server intentionally refuses non-loopback bind addresses.

The original offline command-line sequence tools are also retained:

```bash
python -m pipeline blast --query "MKWVTFISLLFLFSSAYS" --db-type protein
python -m pipeline msa --sequences ">seq1
ACDEFG
>seq2
ACDEFA"
```

The Next.js Sequence Laboratory is a separate authenticated frontend feature that calls the FastAPI `/api/blast` and `/api/msa` endpoints. The backend BLAST endpoint requires real BLAST+ software and a configured database; it returns an unavailable error rather than silently substituting demo hits.

### Backend

From the repository root, install the backend dependencies and configure the backend environment:

```bash
pip install -r backend/requirements-backend.txt
uvicorn backend.app:app --host 127.0.0.1 --port 8080
```

Set backend environment variables using the deployment requirements as the source of truth. Do not expose the Supabase service-role key in frontend environment variables.

---

## API overview

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Backend health and dependency status |
| POST | `/api/receptor/check-chain-integrity` | Analyse receptor chain continuity and available PDB-header UniProt mapping |
| POST | `/api/docking/submit` | Submit a docking job |
| GET | `/api/docking/status/{job_id}` | Retrieve job status |
| GET | `/api/docking/results/{job_id}` | Retrieve completed docking results |
| GET | `/api/docking/history` | List the authenticated user's jobs |
| GET | `/api/docking/jobs/{job_id}/files/{filename}` | Download an available job artifact |
| POST | `/api/blast` | Run protein or nucleotide BLAST |
| POST | `/api/msa` | Run multiple sequence alignment |

All protected endpoints require a valid authenticated user session.

---

## Testing

Install development dependencies and run the test suite from the repository root:

```bash
pip install -r requirements-dev.txt
python -m pytest tests/ -q
```

The README intentionally does not publish a fixed passing-test count; run the suite against the current checkout for the latest result.

---

## Scientific limitations and responsible use

- Docking affinities are computational predictions, not experimental measurements or absolute binding constants.
- Rigid-receptor docking does not fully model induced fit or flexible side-chain rearrangements.
- Protonation states and preparation assumptions can affect predicted poses and scores.
- Geometric interaction annotations should be reviewed in a molecular visualization tool.
- A chain-integrity screen does not establish that a receptor is biologically correct or experimentally validated.
- Homology models and repository structures require appropriate coverage and quality assessment before being used as docking receptors.
- Do not use docking predictions as the sole basis for medical, clinical, toxicity, or environmental decisions.

Molecular docking should be used ethically and in accordance with applicable law. It must not be used to facilitate harmful substances or weapons. See [SECURITY.md](SECURITY.md) for the project's security and reporting policy.

---

## How to cite

If you use MOLDOCK in research, cite the project and the underlying methods:

- **MOLDOCK:** Zaiban Khan, *Molecular Docking Pipeline* (see [CITATION.cff](CITATION.cff)).
- **AutoDock Vina:** O. Trott and A. J. Olson, “AutoDock Vina: improving the speed and accuracy of docking with a new scoring function, efficient optimization, and multithreading,” *Journal of Computational Chemistry* 31 (2010), 455–461. https://doi.org/10.1002/jcc.21334
- **RDKit:** [RDKit documentation](https://www.rdkit.org).

---

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [CHANGELOG.md](CHANGELOG.md).

MOLDOCK is released under the [MIT License](LICENSE).
