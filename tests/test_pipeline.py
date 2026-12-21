"""Unit tests for the docking pipeline.

Run with:  python -m pytest tests/ -q
"""
from __future__ import annotations

from pathlib import Path

from pipeline import box, docking, analysis, receptor_prep, report


class TestDockingParse:
    def test_parse_log_poses(self):
        log = (
            "AutoDock Vina v1.2.5\n"
            "    1  -8.50  0.000  0.000\n"
            "    2  -7.10  2.123  1.500\n"
        )
        poses, version = docking.parse_log(log, expected_modes=2)
        assert version == "AutoDock Vina v1.2.5"
        assert len(poses) == 2
        assert poses[0].affinity == -8.50
        assert poses[1].index == 2
        assert poses[1].rmsd_lb == 2.123
        assert poses[1].rmsd_ub == 1.500


class TestPaddedColumns:
    def test_right_aligned_numeric(self):
        rec = receptor_prep._padded(
            [
                ("ATOM", 6, "l"),
                ("1", 5, "r"),
                (" ", 1, "l"),
                ("O", 4, "l"),
                (" ", 1, "l"),
                ("ALA", 4, "l"),
                ("A", 1, "l"),
                ("13", 4, "r"),
                (" ", 1, "l"),
                (" ", 3, "l"),
                ("  22.637", 8, "l"),
                ("   5.768", 8, "l"),
                ("  11.762", 8, "l"),
                ("1.00", 6, "l"),
                ("0.00", 6, "l"),
                (" ", 4, "l"),
                (" -0.32", 6, "l"),
                (" ", 2, "l"),
            ]
        ) + (" " + "N")[-2:]
        # Vina reads serial from columns 7-11, right-aligned.
        assert rec[6:11] == "    1"
        # Atom type at columns 79-80.
        assert rec[78:80] == " N"
        # Coordinates at 31-54.
        assert rec[30:38] == "  22.637"


class TestBox:
    def test_explicit_center_override(self):
        class FakeMol:
            pass

        b = box.default_box(FakeMol(), explicit_center=(1.0, 2.0, 3.0), explicit_size=(10, 20, 30))
        assert b.center == (1.0, 2.0, 3.0)
        assert b.size == (10.0, 20.0, 30.0)


class TestReceptorLenientParse:
    """Older PDB structures have short contacts that make RDKit's strict PDB
    parse fail with explicit-valence errors; the pipeline must still succeed.
    """

    _PACKED = (
        "HEADER    SYNTHETIC REGRESSION TEST                      \n"
        "ATOM      1  N   GLY A   1      -1.700   0.000   0.000  1.00  0.00           N  \n"
        "ATOM      2  CA  GLY A   1       0.000   0.000   0.000  1.00  0.00           C  \n"
        "ATOM      3  C   GLY A   1       1.200   0.000   0.000  1.00  0.00           C  \n"
        "ATOM      4  O   GLY A   1       1.100   0.700   0.000  1.00  0.00           O  \n"
        "ATOM      5  CB  GLY A   1       1.500   1.900   0.300  1.00  0.00           C  \n"
        "ATOM      6  N   GLY A   1       0.000   1.600   0.400  1.00  0.00           N  \n"
        "END                                                                           \n"
    )

    def test_strict_parse_fails(self, tmp_path):
        p = tmp_path / "starburst.pdb"
        p.write_text(self._PACKED)
        from rdkit import Chem

        assert Chem.MolFromPDBFile(str(p), removeHs=False, sanitize=True) is None

    def test_lenient_parse_and_clean_succeed(self, tmp_path):
        p = tmp_path / "starburst.pdb"
        p.write_text(self._PACKED)
        mol = receptor_prep._parse_receptor_pdb(p)
        assert mol is not None
        assert mol.GetNumAtoms() > 0
        _, meta = receptor_prep.clean_pdb_to_file(
            str(p), tmp_path / "rec.pdb", tmp_path / "rec.pdbqt", ph=7.4
        )
        assert (tmp_path / "rec.pdb").stat().st_size > 0
        assert (tmp_path / "rec.pdbqt").stat().st_size > 0
        assert meta["atoms_original"] == 6


class TestAffinityBand:
    def test_bands(self):
        assert "very strong" in report.affinity_band(-9.5)
        assert "strong" in report.affinity_band(-8.0)
        assert "moderate" in report.affinity_band(-6.0)
        assert "weak" in report.affinity_band(-4.0)
        assert "non-specific" in report.affinity_band(-2.0)


class TestAdmetLite:
    def test_lipinski_pass(self):
        # Phthalic acid: small, drug-like.
        res = analysis.admet_lite("O=C(O)c1ccccc1C(=O)O")
        assert res["lipinski_violations"] == 0
        assert res["lipinski_pass"] is True

    def test_invalid_smiles(self):
        res = analysis.admet_lite("not-a-smiles")
        assert "error" in res

class TestPdbqtInteractionAnalysis:
    @staticmethod
    def _atom(serial, name, resname, resnum, xyz, charge, atom_type):
        x, y, z = xyz
        return (
            f"ATOM  {serial:5d} {name:<4s} {resname:>3s} A{resnum:4d}    "
            f"{x:8.3f}{y:8.3f}{z:8.3f}{1.0:6.2f}{0.0:6.2f}"
            f"{charge:6.3f}  {atom_type:>2s}"
        )

    def test_autodock_atom_types_are_normalized(self, tmp_path):
        receptor_path = tmp_path / "receptor.pdbqt"
        receptor_path.write_text(
            self._atom(1, "OD1", "ASP", 10, (0, 0, 0), -0.7, "OA") + "\\n"
            + self._atom(2, "CA", "ALA", 11, (1, 0, 0), 0.1, "C") + "\\n"
        )
        atoms = analysis.parse_receptor_pdbqt(receptor_path)
        assert [atom.element for atom in atoms] == ["O", "C"]
        assert atoms[0].atom_type == "OA"

    def test_interactions_include_exact_atom_coordinates(self):
        receptor = [analysis.ReceptorAtom(1, "O", (0.0, 0.0, 0.0), 10, "ASP", "A", charge=-0.7, atom_type="OA")]
        ligand = [analysis.LigandAtom(1, "N", (2.8, 0.0, 0.0), charge=0.7, atom_type="N")]
        records = analysis.map_interactions(receptor, ligand)
        assert len(records) == 1
        payload = records[0].to_dict()
        assert payload["type"] == "salt bridge"
        assert payload["receptor_atom_idx"] == 1
        assert payload["ligand_atom_idx"] == 1
        assert payload["receptor_coord"] == [0.0, 0.0, 0.0]
        assert payload["ligand_coord"] == [2.8, 0.0, 0.0]
