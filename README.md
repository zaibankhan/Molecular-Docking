# Molecular Docking Pipeline 🧬

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-blue)](#running-tests)
[![AutoDock Vina](https://img.shields.io/badge/AutoDock%20Vina-1.2.5-brightgreen)](https://github.com/ccsb-scripps/AutoDock-Vina)
[![Tests](https://img.shields.io/badge/tests-9%20passing-success)]()
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

A self-contained, reproducible **receptor + ligand → AutoDock Vina docking →
interaction report** pipeline.Scoped as a small standalone project.

One command in → one interpreted report out — via the **CLI or a local browser
interface** (`python -m pipeline serve`).

---

## What it does

```
receptor (PDB file | PDB ID)
        │                           ligand (SMILES | SDF/MOL file | compound name)
        ▼                                        ▼
 Receptor Chain Integrity Check      prepared ligand.pdbqt (Meeko torsion tree)
        │
        ├── No chain break ───────────────────────────────┐
        │                                                 │
        └── Chain break detected                          │
                 ▼                                        │
       Return UniProt accession                           │
       (only when a chain break is detected)              │
                 │                                        │
                 │                                        │
                 └────────────────────────────────────────┤
                                                          ▼
                                              prepared receptor.pdbqt
                                                          │
                                                          ▼
                                               AutoDock Vina 1.2.5
                                               (search box from ligand
                                                centroid, explicit coords,
                                                or reference pocket file)
                                                          ▼
                                               pose ranking · interaction map
                                               (H-bonds, hydrophobic,
                                                salt bridges)
                                                          ▼
                                               ADMET-lite (Lipinski) ·
                                               results.json + report.md +
                                               per-pose PDBs
```

## Receptor Integrity & Structure Modelling Workflow

MOLDOCK provides a molecular docking pipeline with a dedicated **Receptor Chain Integrity Check** to identify potential structural discontinuities before docking.

### 1. Receptor Chain Integrity Check

The Molecular Docking workspace includes a dedicated integrity-checking function for uploaded receptors and structures retrieved by PDB ID.

- Reports chain-level residue counts.
- Identifies residue-numbering discontinuities.
- Flags potential C-alpha coordinate breaks.
- Returns the UniProt accession only when a chain break is detected and the accession is available in the PDB header.

**Conditional UniProt identification**
- **Chain break detected:** The check reports the UniProt accession when available.
- **No chain break detected:** No UniProt accession is returned.

### 2. SWISS-MODEL Repository

SWISS-MODEL Repository is a separate analysis module with its own dedicated page, alongside BLAST and MSA. It is not a button or embedded workflow on the Molecular Docking page.

When a chain break is detected, users can take the UniProt accession reported by the integrity check and use it to search the SWISS-MODEL Repository.

The module supports:
- Searching available structures using a UniProt accession.
- Exploring available homology models and experimental structures.
- Reviewing model information and selecting a suitable entry.
- Downloading the selected structure in PDB format.
- Using the downloaded PDB as the receptor input for molecular docking.

**Note:** The repository provides access to existing structural models. It does not automatically generate a new model when a suitable entry is unavailable.

---

## Sequence Laboratory

MOLDOCK includes a **Sequence Laboratory** that brings together two complementary sequence-analysis tools: **BLAST** for sequence similarity searching and **Multiple Sequence Alignment (MSA)** for comparing related sequences.

### BLAST — Sequence Similarity Search

Open the dedicated [BLAST page](/blast) to compare a protein or nucleotide query against a sequence database.

- Accepts pasted or uploaded FASTA sequences.
- Searches for similar protein or nucleotide sequences.
- Ranks matching database records.
- Reports sequence identity, query coverage, bit score and E-value.
- Displays detailed pairwise alignments.

### Multiple Sequence Alignment (MSA)

Open the dedicated [MSA page](/msa) to align multiple related protein or nucleotide sequences and examine their conserved regions.

- Accepts pasted or uploaded FASTA sequences.
- Performs progressive multiple sequence alignment.
- Generates a UPGMA guide tree.
- Displays colour-coded aligned sequences.
- Provides a conservation track to highlight conserved positions.

Both tools include demonstration databases and support local sequence analysis without requiring an external network connection.

---

## Quick start

```bash
# 1. Install Python deps
pip install -r requirements.txt

# 2. Check the environment (finds vina, rdkit, meeko)
python -m pipeline doctor

# 3. Run a docking
python -m pipeline run \
    --receptor demo/receptor.pdb \
    --ligand "C1C2C(C(=O)CCSC(=O)NCCC1)SCCC2C(=O)O" \
    --box-from demo/pocket_btn.pdb --box-size 15,15,15
```

Output is written to `runs/<timestamp>/`:

```
results.json      structured machine-readable results (stable schema)
report.md         interpreted, plain-language report
poses.pdbqt       all docking poses
poses/pose_N.pdb  individual poses for PyMOL/Chimera
receptor.pbdqt    prepared receptor
ligand.pdbqt      prepared ligand
config.txt        exact Vina invocation (reproducibility)
```

---

## Input options

**Receptor** — a PDB file path *or* a 4-char PDB ID (downloaded from RCSB):

```bash
--receptor 1STP          # fetch from RCSB
--receptor ./receptor.pdb  # local file
```

**Ligand** — auto-resolved in this order: existing `SDF/MOL/PDB` file → valid SMILES → compound name (PubChem lookup):

```bash
--ligand "OC(=O)c1ccccc1C(=O)O"      # phthalic acid by SMILES
--ligand ./demo/ligand.sdf           # by file
--ligand "aspirin"                   # by name (PubChem)
```

**Search box** — three ways to define where Vina samples poses:

| Option | Usage |
|---|---|
| *(default)* | centered on the prepared ligand's centroid |
| `--box-center X,Y,Z` | explicit center (Å) |
| `--box-from FILE` | center on the centroid of an SDF/PDB/PDBQT file (e.g. a cocrystallized ligand or a pocket-defining reference) |
| `--box-size X,Y,Z` | box dimensions in Å (default `20,20,20`) |

---

## Full CLI

```
python -m pipeline doctor                          # env check
python -m pipeline serve [--port 8000]             # local web UI
python -m pipeline guided                          # interactive guided setup
python -m pipeline run \
    --receptor <path|PDB_ID> \
    --ligand   <smiles|path|name> \
    [--out DIR]            [--exhaustiveness 32]   # search effort
    [--num-modes 9]        [--seed 42]             # poses / reproducibility
    [--ph 7.4]             [-v/--verbose]
    [--box-center X,Y,Z]   [--box-from FILE]       # box placement
    [--box-size 20,20,20]
```

### Interactive guided mode

Run `python -m pipeline guided` to be walked through each input step by step with
validation and sensible defaults — ideal when you don't remember the flags:

```
python -m pipeline guided
Receptor (file path or 4-char PDB ID) [demo/receptor.pdb]:  1STP
Ligand (SMILES, file path, or compound name):  aspirin
Box center X,Y,Z (blank to use box source or ligand centroid):
Box-source file path (blank to skip):
Box size X,Y,Z [20,20,20]:
Exhaustiveness [32]:
...
```

Every answer is validated as you type, with a clear message and a re-prompt when
the input is not usable (e.g. a receptor that is neither a file nor a PDB ID, or
a malformed `X,Y,Z`).

---

## The demo

`demo/` ships a ready-to-run example: the **streptavidin–biotin** complex (PDB `1STP`).

- `demo/receptor.pdb` — streptavidin tetramer receptor
- `demo/pocket_btn.pdb` — the bound biotin coordinates extracted from the crystal, used to center the docking box on the real binding site
- Ligand: biotin by SMILES (or `demo/ligand.sdf`)

```bash
python -m pipeline run \
    --receptor demo/receptor.pdb \
    --ligand "C1C2C(C(=O)CCSC(=O)NCCC1)SCCC2C(=O)O" \
    --box-from demo/pocket_btn.pdb --box-size 15,15,15 \
    --exhaustiveness 24
```

> Note: this is a pedagogical example. Predicted affinities from this simplified rigid-receptor, neutral-pH prep are for ranking and learning, not a substitute for experimental measurements or production-grade protocols.
>
> Do not be surprised that the demo reports a fairly weak absolute score (roughly −3 to −5 kcal/mol) for biotin–streptavidin, whose true affinity approaches picomolar (ΔG ≈ −19 kcal/mol). Energy-only docking under-reproduces ultra-tight binding because it omits the cooperative hydrogen-bond network, conserved crystallographic waters, and solvation effects that dominate this complex. Treat the demo output as a demonstration of the *workflow*, and always judge compounds by their **relative** scores within one run, not by the absolute number.

---

## Web interface (browser-based)

This is a **CLI pipeline** with an optional FastAPI web UI. To run it in your browser on **localhost** — accessible **only on your own device**:

```bash
python -m pipeline serve --port 8000
```

Then open one of these in your browser:

```
http://127.0.0.1:8000        # main form + results
http://localhost:8000        # same
http://127.0.0.1:8000/docs   # interactive OpenAPI/endpoint docs
```

Security & privacy:
- The server binds **only to `127.0.0.1` (localhost)** by default and is **not**
  exposed to your network or the internet. Only programs on this same machine
  can reach it. This matches the "runs only on my device" use case.
- Do **not** change the bind host to `0.0.0.0` unless you specifically intend
  (and secure) remote access — the interface performs local file operations.
- `--reload` auto-restarts on code changes (development).
- **Input** is collected through the form with validation: you can either type a
  file path / PDB ID / SMILES / compound name, **or upload** a receptor PDB,
  an SDF/MOL ligand, and a box-reference file directly from the browser. Invalid
  inputs are rejected with a friendly, helpful message instead of crashing.
- Web submission writes normal pipeline outputs to `runs/<timestamp>/`; `results.json` and per-pose PDBs are on disk for PyMOL/Chimera.
- Requires the web extras: `fastapi`, `uvicorn[standard]`, `python-multipart`, `httpx` (install via `pip install -r requirements.txt`).

> Note: the web app runs the same `pipeline` code — the browser is just a convenience front-end over the CLI engine.


---

## Receptor Chain Integrity Check

MOLDOCK includes a **Receptor Chain Integrity Check** to help inspect a receptor structure before molecular docking. It is available in the docking workspace for both receptor input methods:

- **Upload receptor:** select a receptor structure file and run the integrity check.
- **PDB ID:** enter a four-character PDB identifier and run the check on the retrieved structure.

The check reports chain-level structural information, including:

- Residue counts for each detected chain.
- Residue-numbering discontinuities and their positions.
- Potential coordinate breaks identified from consecutive C-alpha atom distances greater than **4.5 Å**.
- UniProt accession information when it is present in the structure's PDB `DBREF` / `DBREF1` header records.

### API endpoint

```http
POST /api/receptor/check-chain-integrity
```

The endpoint accepts either a receptor file upload (`receptor_file`) or a PDB identifier (`pdb_id`). The request is protected by the application's authentication layer.

**Interpretation note:** this is a structural integrity screening step, not a complete validation of a protein structure. Missing or ambiguous database-reference records may prevent UniProt accession mapping, and flagged coordinate distances should be reviewed in the context of the structure before deciding whether the receptor is suitable for docking.

---

## Running tests

```bash
pip install -r requirements-dev.txt
python -m pytest tests/ -q
```

---

## Reproducibility

Passing `--seed` fixes Vina's random number stream; the same input + seed produces identical poses (verified). `config.txt` records the exact settings for every run.

---

## Project layout

```
├── PRD.md                 # Product requirements document
├── pipeline/              # Python package
│   ├── cli.py             # doctor / run / guided / serve subcommands
│   ├── validate.py        # shared user-input validation (CLI + web)
│   ├── web/               # FastAPI browser interface (app.py + templates/)
│   ├── orchestrator.py    # wires the stages together
│   ├── receptor_prep.py   # PDB → cleaned PDB + PDBQT
│   ├── ligand_prep.py     # SMILES/SDF → 3D + PDBQT (Meeko/RDKit)
│   ├── docking.py         # Vina subprocess + log/pose parsing
│   ├── analysis.py        # interaction map + ADMET-lite
│   ├── report.py          # results.json + report.md + per-pose PDBs
│   ├── box.py             # search-box geometry
│   ├── deps.py            # environment detection
│   └── utils.py           # PDB/PubChem fetch, run dirs, logging
├── bin/vina.exe           # AutoDock Vina 1.2.5 (Windows)
├── demo/                  # streptavidin–biotin example
├── tests/                 # unit tests
└── requirements*.txt
```

---

## Scientific integrity, ethics & responsible use

### Limitations of predictions

- **Affinities are predictions**, not measurements — useful only for *relative* ranking of candidates, never as absolute binding constants or safety data.
- Rigid-receptor docking (no induced fit, no flexible side chains).
- Protonation fixed at the chosen pH; titratable residues may differ in vivo.
- Interaction mapping uses geometric distance thresholds — always confirm visually.
- Blind pockets: for high-quality results, center the box on a known site (use `--box-from` or `--box-center`).
- The bundled AutoDock Vina scoring function is an empirical estimate; it is not a substitute for experimental validation.

### Responsible use

Molecular docking is a standard academic technique. We ask users to apply it
ethically and in line with the law. Predictions here must **not** be used as the
sole basis for decisions affecting human health or the environment (dosing,
toxicity clearance, formulation), and must not be used to facilitate harmful
substances or weapons. For the full policy and how to report concerns, see
[`SECURITY.md`](SECURITY.md).

### How to cite

If you use this tool in research, please cite it and the underlying scorer:

- **This pipeline:** Zaiban Khan, *Molecular Docking Pipeline* (v1.1.0), 2026.
  `https://github.com/zaibankhan/Molecular-Docking` (see `CITATION.cff`).
- **AutoDock Vina:** O. Trott & A. J. Olson, *AutoDock Vina: improving the speed
  and accuracy of docking with a new scoring function, efficient optimization,
  and multithreading*, J. Comput. Chem. 31 (2010) 455–461.
  https://doi.org/10.1002/jcc.21334
- Optional structure toolkit: The RDKit Open-Source Cheminformatics Software,
  https://www.rdkit.org

## Governance & contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md),
and [`CHANGELOG.md`](CHANGELOG.md). This project follows [Keep a Changelog](https://keepachangelog.com/)
and [Semantic Versioning](https://semver.org/).

## License & attribution

This project is released under the **MIT License** — see [`LICENSE`](LICENSE).

It is an independent project inspired by the MIT-licensed
[`bio-nexus`](https://github.com/Samadsaifi14/bio-nexus-) platform. AutoDock Vina
is Apache-2.0 (source: [ccsb-scripps/AutoDock-Vina](https://github.com/ccsb-scripps/AutoDock-Vina))
— see the PRD appendix for the environment as bundled.
