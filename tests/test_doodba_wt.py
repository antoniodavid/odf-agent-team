"""Unit tests for extras/doodba-wt (Python 3 stdlib only, zero external deps)."""

from __future__ import annotations

import argparse
import importlib.machinery
import importlib.util
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = REPO_ROOT / "extras" / "doodba-wt"


def _load_doodba_wt():
    loader = importlib.machinery.SourceFileLoader("doodba_wt", str(SCRIPT_PATH))
    spec = importlib.util.spec_from_loader("doodba_wt", loader)
    assert spec is not None
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


dwt = _load_doodba_wt()


def _make_doodba_workspace(tmp: Path, addons_yaml: str = "odoo:\n  - base\n") -> Path:
    (tmp / "common.yaml").write_text('ODOO_VERSION: "17.0"\n')
    src = tmp / "odoo" / "custom" / "src"
    src.mkdir(parents=True)
    (src / "addons.yaml").write_text(addons_yaml)
    (tmp / "odoo" / "auto" / "addons").mkdir(parents=True)
    return tmp


def _create_addon(base_dir: Path, mod: str, depends: list[str] | None = None) -> Path:
    mod_dir = base_dir / mod
    mod_dir.mkdir(parents=True, exist_ok=True)
    deps = depends or ["base"]
    (mod_dir / "__manifest__.py").write_text(
        repr({"name": mod, "version": "17.0.1.0.0", "depends": deps}) + "\n"
    )
    return mod_dir


class TestValidationHelpers(unittest.TestCase):
    def test_validate_test_db_accepts_dedicated_test_names(self):
        for ok in ("test_swarm", "test_pr_36", "test_1"):
            dwt.validate_test_db(ok)

    def test_validate_test_db_rejects_non_test_dbs(self):
        for bad in ("devel", "prod", "postgres", "test", "Test_Swarm", "test-1"):
            with self.assertRaises(SystemExit) as ctx:
                dwt.validate_test_db(bad)
            self.assertEqual(ctx.exception.code, 1)

    def test_is_upstream_oca_url(self):
        self.assertTrue(dwt.is_upstream_oca_url("git@github.com:OCA/barcode-interface.git"))
        self.assertTrue(dwt.is_upstream_oca_url("https://github.com/oca/stock-logistics.git"))
        self.assertFalse(dwt.is_upstream_oca_url("git@github.com:acme-fork/barcode-interface.git"))
        self.assertFalse(dwt.is_upstream_oca_url("https://github.com/acme/barcode-interface.git"))

    def test_validate_fork_remote_blocks_upstream_unless_allowed(self):
        fake = Path("/nonexistent/repo")
        with mock.patch.object(
            dwt, "remote_push_url", return_value="git@github.com:OCA/barcode-interface.git"
        ):
            with self.assertRaises(SystemExit):
                dwt.validate_fork_remote(fake, "origin", allow_upstream=False)
            self.assertEqual(
                dwt.validate_fork_remote(fake, "origin", allow_upstream=True),
                "git@github.com:OCA/barcode-interface.git",
            )

    def test_validate_fork_remote_blocks_no_push_and_accepts_fork(self):
        fake = Path("/nonexistent/repo")
        with mock.patch.object(dwt, "remote_push_url", return_value="no_push"):
            with self.assertRaises(SystemExit):
                dwt.validate_fork_remote(fake, "origin", allow_upstream=False)

        def fake_push_url(_path, remote):
            return "git@github.com:acme/barcode-interface.git" if remote == "origin" else "no_push"

        with mock.patch.object(dwt, "remote_push_url", side_effect=fake_push_url):
            self.assertEqual(
                dwt.validate_fork_remote(fake, "origin", allow_upstream=False),
                "git@github.com:acme/barcode-interface.git",
            )


class TestAddonsYamlSyncAndWildcards(unittest.TestCase):
    def test_sync_shadows_inline_and_list_wildcards_and_restores_on_clean(self):
        original_yaml = (
            "odoo:\n"
            "  - base\n"
            'barcode-interface-oca: "*"\n'
            "barcode-interface:\n"
            '  - "*"\n'
            'unrelated-repo: "*"\n'
        )
        with tempfile.TemporaryDirectory() as td:
            root = _make_doodba_workspace(Path(td), addons_yaml=original_yaml)
            src = root / "odoo" / "custom" / "src"
            _create_addon(src / "barcode-interface-oca", "barcode_scanner")
            _create_addon(src / "barcode-interface", "barcode_stock")
            _create_addon(src / "barcode-interface-wt-barcode_stock", "barcode_stock")
            _create_addon(src / "unrelated-repo", "other_mod")

            data = {
                "base_links": {"barcode_scanner": {"repo_dir": "barcode-interface-oca"}},
                "worktrees": {
                    "barcode_stock": {
                        "repo": "barcode-interface",
                        "wt_dir": "barcode-interface-wt-barcode_stock",
                        "branch": "17.0-mig-barcode_stock",
                        "pr": 36,
                    }
                },
            }

            dwt.sync_addons_and_symlinks(root, data)
            synced = (src / "addons.yaml").read_text()

            self.assertIn('# doodba-wt-shadowed: barcode-interface-oca: "*"', synced)
            self.assertIn("# doodba-wt-shadowed: barcode-interface:\n# doodba-wt-shadowed:   - \"*\"", synced)
            self.assertIn('unrelated-repo: "*"', synced)
            self.assertNotIn('# doodba-wt-shadowed: unrelated-repo: "*"', synced)
            self.assertIn("# BEGIN doodba-wt managed", synced)
            self.assertFalse(dwt.check_addons_yaml_drift(root, data))

            # Symlinks resolve to exact managed paths
            link_scanner = root / "odoo" / "auto" / "addons" / "barcode_scanner"
            link_stock = root / "odoo" / "auto" / "addons" / "barcode_stock"
            self.assertTrue(link_scanner.is_symlink())
            self.assertEqual(os.readlink(link_scanner), "../../custom/src/barcode-interface-oca/barcode_scanner")
            self.assertTrue(link_stock.is_symlink())
            self.assertEqual(
                os.readlink(link_stock), "../../custom/src/barcode-interface-wt-barcode_stock/barcode_stock"
            )

            # Re-running sync is strictly idempotent
            dwt.sync_addons_and_symlinks(root, data)
            self.assertEqual((src / "addons.yaml").read_text(), synced)

            # Empty state (like clean --all) restores original addons.yaml byte-for-byte
            dwt.sync_addons_and_symlinks(root, {"base_links": {}, "worktrees": {}})
            self.assertEqual((src / "addons.yaml").read_text(), original_yaml)

    def test_check_addons_yaml_drift_detects_manual_edit(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_doodba_workspace(Path(td))
            src = root / "odoo" / "custom" / "src"
            _create_addon(src / "repo-wt-mod_a", "mod_a")
            data = {
                "base_links": {},
                "worktrees": {"mod_a": {"wt_dir": "repo-wt-mod_a", "branch": "17.0-mod_a"}},
            }
            dwt.sync_addons_and_symlinks(root, data)
            self.assertFalse(dwt.check_addons_yaml_drift(root, data))

            addons_path = src / "addons.yaml"
            addons_path.write_text(addons_path.read_text().replace("- mod_a", "- mod_tampered"))
            self.assertTrue(dwt.check_addons_yaml_drift(root, data))


class TestWavesAndPreflight(unittest.TestCase):
    def test_cmd_waves_orders_dependencies_and_reports_missing(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_doodba_workspace(Path(td))
            src = root / "odoo" / "custom" / "src"
            _create_addon(src / "odoo" / "addons", "base")
            (root / "odoo" / "auto" / "addons" / "base").symlink_to(src / "odoo" / "addons" / "base")
            _create_addon(src / "wt-a", "mod_a", depends=["base"])
            _create_addon(src / "wt-b", "mod_b", depends=["mod_a", "missing_ext"])

            state = {
                "base_links": {},
                "worktrees": {
                    "mod_a": {"wt_dir": "wt-a", "branch": "17.0-a", "pr": 10},
                    "mod_b": {"wt_dir": "wt-b", "branch": "17.0-b", "pr": 11},
                },
            }
            dwt.save_state(root, state)

            buf = io.StringIO()
            with redirect_stdout(buf):
                dwt.cmd_waves(argparse.Namespace(root=str(root)))
            out = buf.getvalue()
            self.assertLess(out.index("Wave 1:"), out.index("Wave 2:"))
            self.assertIn("- mod_a [PR #10]", out)
            self.assertIn("- mod_b [PR #11] wt=wt-b (after mod_a)", out)
            self.assertIn("mod_b: missing_ext", out)

    def test_preflight_skips_when_odoo_inspect_missing(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_doodba_workspace(Path(td))
            with mock.patch.object(dwt.shutil, "which", return_value=None), mock.patch.object(
                dwt, "run"
            ) as run_mock:
                dwt.run_odoo_inspect_preflight(root, "mod_a", 17.0)
                run_mock.assert_not_called()

    def test_preflight_uses_worktree_root_and_fails_fast_on_error(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_doodba_workspace(Path(td))
            wt_dir = root / "odoo" / "custom" / "src" / "repo-wt-mod_a"
            _create_addon(wt_dir, "mod_a")
            dwt.save_state(
                root,
                {
                    "base_links": {},
                    "worktrees": {"mod_a": {"wt_dir": "repo-wt-mod_a", "branch": "17.0-a"}},
                },
            )

            ok_res = mock.Mock(returncode=0)
            with mock.patch.object(
                dwt.shutil, "which", return_value="/usr/local/bin/odoo-inspect"
            ), mock.patch.object(dwt, "run", return_value=ok_res) as run_mock:
                dwt.run_odoo_inspect_preflight(root, "mod_a", 17.0)
                called_cmd = run_mock.call_args[0][0]
                self.assertEqual(
                    called_cmd,
                    [
                        "/usr/local/bin/odoo-inspect",
                        "--format",
                        "text",
                        "verify",
                        "mod_a",
                        "--target",
                        "17.0",
                        "--root",
                        str(wt_dir),
                    ],
                )

            fail_res = mock.Mock(returncode=1)
            with mock.patch.object(
                dwt.shutil, "which", return_value="/usr/local/bin/odoo-inspect"
            ), mock.patch.object(dwt, "run", return_value=fail_res):
                with self.assertRaises(SystemExit) as ctx:
                    dwt.run_odoo_inspect_preflight(root, "mod_a", 17.0)
                self.assertEqual(ctx.exception.code, 1)

    def test_cli_parser_supports_skip_inspect(self):
        parser = dwt.build_parser()
        args = parser.parse_args(["test", "barcode_stock", "--skip-inspect", "--reset"])
        self.assertEqual(args.module, "barcode_stock")
        self.assertTrue(args.skip_inspect)
        self.assertTrue(args.reset)
        self.assertEqual(args.db, "test_swarm")


if __name__ == "__main__":
    unittest.main()
