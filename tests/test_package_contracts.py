import json
import os
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PackageContractTests(unittest.TestCase):
    def test_makefile_metadata_and_packaging_contracts(self):
        mk = (ROOT / "Makefile").read_text(encoding="utf-8")
        self.assertIn("PKG_NAME:=luci-app-zwrt-fm350", mk)
        self.assertIn("PKG_LICENSE:=GPL-3.0-only", mk)
        self.assertIn("PROVIDES:=luci-app-fm350", mk)
        self.assertIn("CONFLICTS:=luci-app-fm350", mk)
        self.assertIn("--locked", mk)
        self.assertIn("$(RSTRIP)", mk)
        self.assertIn("+curl", mk)
        self.assertIn("/etc/config/fm350", mk)
        self.assertIn("fm350-usb-compat", mk)

    def test_json_manifests_valid_and_complete(self):
        menu = json.loads((ROOT / "root/usr/share/luci/menu.d/luci-app-zwrt-fm350.json").read_text(encoding="utf-8"))
        acl = json.loads((ROOT / "root/usr/share/rpcd/acl.d/luci-app-zwrt-fm350.json").read_text(encoding="utf-8"))

        self.assertIn("admin/modem/fm350", menu)
        expected_tabs = [
            "admin/modem/fm350/overview",
            "admin/modem/fm350/dial",
            "admin/modem/fm350/sms",
            "admin/modem/fm350/diag",
        ]
        for tab in expected_tabs:
            self.assertIn(tab, menu)
            view_path = menu[tab]["action"]["path"]
            js_file = ROOT / "htdocs/luci-static/resources/view" / (view_path + ".js")
            self.assertTrue(js_file.is_file(), f"Missing view JS: {js_file}")

        self.assertIn("luci-app-zwrt-fm350", acl)
        read_ubus = acl["luci-app-zwrt-fm350"]["read"]["ubus"]
        write_ubus = acl["luci-app-zwrt-fm350"]["write"]["ubus"]
        self.assertIn("luci.fm350", read_ubus)
        self.assertIn("luci.fm350", write_ubus)
        self.assertIn("luci.fm350.sms", write_ubus)

        # Ensure every critical new RPC method is authorized in ACL
        all_allowed = set(read_ubus["luci.fm350"]) | set(write_ubus["luci.fm350"])
        for method in [
            "status", "summary", "rf_history", "timeline", "usb_topo", "usb_reprobe",
            "traffic", "traffic_reset", "lock_safe", "lock_safe_status", "lock_confirm",
            "lock_rollback", "webhook_test", "diag", "imei_read", "imei_write",
            "imei_backup", "sshfwd", "modexec", "sshbootstrap", "set", "at", "dial", "hangup",
        ]:
            self.assertIn(method, all_allowed, f"Method {method} missing from ACL")

    def test_all_js_files_pass_node_syntax_and_ui_hygiene(self):
        js_files = sorted((ROOT / "htdocs").rglob("*.js"))
        self.assertEqual(len(js_files), 6)
        node = shutil.which("node")
        for js in js_files:
            text = js.read_text(encoding="utf-8")
            # Never use browser native confirm() or alert()
            self.assertIsNone(re.search(r"\b(?:window\.)?(?:confirm|alert)\s*\(", text), f"Native confirm/alert in {js}")
            # Never leak hardcoded personal data
            self.assertNotIn("8647580", text)
            if node:
                proc = subprocess.run([node, "--check", str(js)], capture_output=True, text=True)
                self.assertEqual(proc.returncode, 0, f"JS syntax error in {js}: {proc.stderr}")

    def test_css_cache_busting_and_zwrt_tokens(self):
        api_js = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/api.js").read_text(encoding="utf-8")
        self.assertIn("zwrt_v=", api_js)
        css = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/fm350.css").read_text(encoding="utf-8")
        self.assertIn("var(--surface", css)
        self.assertIn("var(--text", css)
        self.assertIn("var(--brand", css)
        self.assertIn(".zf-subcard", css)
        self.assertIn(".zf-expert-details", css)

    def test_shell_scripts_pass_sh_n(self):
        scripts = [
            ROOT / "root/etc/init.d/fm350d",
            ROOT / "root/etc/init.d/fm350-usb-compat",
            ROOT / "root/etc/uci-defaults/99-fm350-network",
        ]
        for sc in scripts:
            self.assertTrue(sc.is_file(), f"Missing script: {sc}")
            proc = subprocess.run(["sh", "-n", str(sc)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f"Shell syntax error in {sc}: {proc.stderr}")

    def test_default_uci_config_uses_auto_port_and_safe_defaults(self):
        uci = (ROOT / "root/etc/config/fm350").read_text(encoding="utf-8")
        self.assertIn("option at_port 'auto'", uci)
        self.assertIn("option apn 'auto'", uci)
        self.assertIn("option ttl_fix '0'", uci)
        self.assertIn("option boot_recovery '1'", uci)
        self.assertIn("option safe_lock_secs '60'", uci)
        self.assertIn("option imei_write '0'", uci)
        self.assertIn("option sshfwd_enable '0'", uci)
        self.assertIn("option webhook_enable '0'", uci)

    def test_dial_view_exposes_auto_apn_mode(self):
        dial_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/dial.js").read_text(encoding="utf-8")
        self.assertIn("selApnMode", dial_js)
        self.assertIn("apn_auto_resolved", dial_js)
        ov_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/overview.js").read_text(encoding="utf-8")
        self.assertIn("apn_mode", ov_js)

    def test_ttl_fix_contracts(self):
        mk = (ROOT / "Makefile").read_text(encoding="utf-8")
        self.assertIn("91-zwrt-fm350-ttl.nft", mk)
        self.assertIn("zwrt_fm350_ttl", mk)
        ttl_rs = (ROOT / "rust/src/net/ttl.rs").read_text(encoding="utf-8")
        self.assertIn("zwrt_fm350_ttl", ttl_rs)
        self.assertIn("91-zwrt-fm350-ttl.nft", ttl_rs)
        self.assertIn("ip ttl set", ttl_rs)
        self.assertIn("ip6 hoplimit set", ttl_rs)
        dial_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/dial.js").read_text(encoding="utf-8")
        self.assertIn("selTtlFix", dial_js)
        self.assertIn("'ttl_fix'", dial_js)
        ov_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/overview.js").read_text(encoding="utf-8")
        self.assertIn("ttl_active", ov_js)

    def test_ucode_plugin_if_ucode_available(self):
        uc = ROOT / "root/usr/share/rpcd/ucode/fm350.uc"
        self.assertTrue(uc.is_file())
        content = uc.read_text(encoding="utf-8")
        for key in ["'summary':", "'rf_history':", "'timeline':", "'usb_topo':", "'usb_reprobe':", "'traffic':", "'lock_safe':", "'webhook_test':", "'diag':"]:
            self.assertIn(key, content)
        # Non-blocking SWR cache contracts & ucode POSIX regex hygiene
        self.assertIn("CACHE_TTL = 25", content)
        self.assertIn("CACHE_STALE_MAX", content)
        self.assertIn("function bg_refresh(", content)
        self.assertIn("fs.rename(", content)
        self.assertNotIn("(?:", content, "ucode uses POSIX ERE; PCRE non-capturing groups fail at runtime")
        ucode_bin = shutil.which("ucode")
        if ucode_bin:
            proc = subprocess.run([ucode_bin, "-c", str(uc)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f"ucode syntax error: {proc.stderr}")

    def test_overview_swr_cache_is_safe(self):
        ov = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/overview.js").read_text(encoding="utf-8")
        self.assertIn("zwrt_fm350_overview_v1", ov)
        self.assertIn("typeof sessionStorage", ov)
        self.assertIn("zf-neigh-bar-wrap", ov)

    def test_sms_filter_prune_and_compact_density_contracts(self):
        sms = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/sms.js").read_text(encoding="utf-8")
        self.assertIn("classifyThread", sms)
        self.assertIn("zf-sms-filter", sms)
        self.assertIn("btnPruneOld", sms)
        css = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/fm350.css").read_text(encoding="utf-8")
        self.assertIn('html[data-density="compact"]', css)
        self.assertIn(".zf-neigh-bar-wrap", css)

    def test_v110_band_presets_diagnostics_and_neighbor_lock_contracts(self):
        api_js = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/api.js").read_text(encoding="utf-8")
        self.assertIn("parseGtactLock", api_js)
        self.assertIn("decodeCellId", api_js)
        ov = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/overview.js").read_text(encoding="utf-8")
        self.assertIn("zf-lock-pill", ov)
        self.assertIn("zf-diag-banner", ov)
        self.assertIn("zf-bw-row", ov)
        self.assertIn("一键安全锁小区", ov)
        dial = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/dial.js").read_text(encoding="utf-8")
        self.assertIn("BAND_PRESETS", dial)
        self.assertIn("zf-preset-strip", dial)
        self.assertIn("zf-cmd-preview", dial)
        self.assertIn("zf-toggle-grid", dial)
        self.assertIn("zf-serving-dot", dial)
        css = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/fm350.css").read_text(encoding="utf-8")
        for cls in [".zf-lock-pill", ".zf-diag-banner", ".zf-bw-row", ".zf-toggle-grid", ".zf-preset-strip", ".zf-serving-dot", ".zf-cmd-preview"]:
            self.assertIn(cls, css)

    def test_license_and_cargo_lock_present(self):
        self.assertTrue((ROOT / "LICENSE").is_file())
        self.assertTrue((ROOT / "rust/Cargo.toml").is_file())
        self.assertTrue((ROOT / "rust/Cargo.lock").is_file())


if __name__ == "__main__":
    unittest.main()
