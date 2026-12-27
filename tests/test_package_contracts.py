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
        self.assertIn("PKG_VERSION:=1.5.0", mk)
        self.assertIn("PKG_LICENSE:=GPL-3.0-only", mk)
        self.assertIn("PROVIDES:=luci-app-fm350", mk)
        self.assertIn("CONFLICTS:=luci-app-fm350", mk)
        self.assertIn("--locked", mk)
        self.assertIn("$(RSTRIP)", mk)
        self.assertIn("+curl", mk)
        self.assertIn("/etc/config/fm350", mk)
        self.assertIn("fm350-usb-compat", mk)
        self.assertIn("zwrt-usbnic", mk)
        self.assertIn("zwrt-wan-failover", mk)
        self.assertIn("zwrt-multiwan", mk)
        self.assertIn("95-zwrt-usbnic", mk)
        self.assertIn("# zwrt-wan-failover", mk)
        self.assertIn("zwrt-usbnic remove", mk)

        cargo_toml = (ROOT / "rust/Cargo.toml").read_text(encoding="utf-8")
        self.assertIn('version = "1.5.0"', cargo_toml)
        api_js = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/api.js").read_text(encoding="utf-8")
        self.assertIn("ZWRT_FM350_VER = '1.5.0'", api_js)
        keep_d = (ROOT / "root/lib/upgrade/keep.d/luci-app-zwrt-fm350").read_text(encoding="utf-8")
        self.assertIn("/etc/fm350/", keep_d)
        self.assertIn("/usr/share/fm350/sms_archive", keep_d)
        mw_init = (ROOT / "root/etc/init.d/zwrt-multiwan").read_text(encoding="utf-8")
        self.assertIn("stop_service()", mw_init)
        ci_yml = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertIn("aabdeb4f5060c91c5929bf6d7af745c6aabf5ec5", ci_yml)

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
        read_sec = acl["luci-app-zwrt-fm350"]["read"]
        read_ubus = read_sec["ubus"]
        write_ubus = acl["luci-app-zwrt-fm350"]["write"]["ubus"]
        self.assertIn("luci.fm350", read_ubus)
        self.assertIn("luci.fm350", write_ubus)
        self.assertIn("luci.fm350.sms", write_ubus)

        # RF-3: read ACL must be strictly read-only
        self.assertNotIn("task_submit", read_ubus["luci.fm350"])
        self.assertNotIn("task_cancel", read_ubus["luci.fm350"])
        self.assertNotIn("/usr/sbin/fm350d", read_sec.get("file", {}))
        self.assertEqual(sorted(read_ubus["luci.fm350.sms"]), ["list", "sms_read"])
        for m in ["send", "delete", "storage", "sms"]:
            self.assertIn(m, write_ubus["luci.fm350.sms"])

        # Ensure every critical new RPC method is authorized in ACL
        all_allowed = set(read_ubus["luci.fm350"]) | set(write_ubus["luci.fm350"])
        for method in [
            "status", "summary", "rf_history", "timeline", "usb_topo", "usb_reprobe",
            "traffic", "traffic_reset", "lock_safe", "lock_safe_status", "lock_confirm",
            "lock_rollback", "webhook_test", "diag", "imei_read", "imei_write",
            "imei_backup", "sshfwd", "modexec", "sshbootstrap", "set", "at", "dial", "hangup",
            "multiwan_status", "multiwan_set",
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
            ROOT / "root/etc/init.d/zwrt-multiwan",
            ROOT / "root/etc/uci-defaults/99-fm350-network",
            ROOT / "root/etc/hotplug.d/net/95-zwrt-usbnic",
            ROOT / "root/usr/sbin/zwrt-usbnic",
            ROOT / "root/usr/sbin/zwrt-wan-failover",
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
        self.assertIn("'sms_read':", content)
        self.assertNotIn("(?:", content, "ucode uses POSIX ERE; PCRE non-capturing groups fail at runtime")
        self.assertNotIn("\\x00", content, "ucode rejects \\x00 in regex")
        self.assertIsNone(re.search(r"/[^/\n]*\[[^\]]*\\[sdw]", content), "ucode POSIX ERE rejects \\s/\\d/\\w inside [...]")
        for js_meth in [".toUpperCase(", ".toLowerCase(", ".startsWith(", ".endsWith(", ".includes("]:
            self.assertNotIn(js_meth, content, f"ucode does not support JS prototype method {js_meth}")
        ucode_bin = os.environ.get("UCODE_TEST_BIN") or shutil.which("ucode")
        if ucode_bin:
            import tempfile
            lib_dir = os.environ.get("UCODE_LIB_DIR", "")
            with tempfile.TemporaryDirectory() as ucode_tmp:
                stub_dir = Path(ucode_tmp)
                (stub_dir / "uci.uc").write_text(
                    "export function cursor() { return { get: () => null, set: () => true, commit: () => true }; };\n",
                    encoding="utf-8",
                )
                l_flags = ["-L", str(stub_dir)]
                if lib_dir:
                    l_flags += ["-L", lib_dir]
                proc = subprocess.run([ucode_bin, *l_flags, "-c", "-o", "/dev/null", str(uc)], capture_output=True, text=True)
                self.assertEqual(proc.returncode, 0, f"ucode syntax error: {proc.stderr}")
                # Execute behavioral contracts on fm350.uc via real Linux ucode runtime
                probe_script = (
                    "let fn = loadfile('" + str(uc) + "', { raw_mode: true });\n"
                    "let plugin = fn();\n"
                    "let mw = plugin['luci.fm350'].multiwan_set.call({ args: {\n"
                    "  usbnic_enable: '1', failover_enable: '1', primary_order: 'wan,fm350',\n"
                    "  probe_host: '-f1.1.1.1', probe_host2: '119.29.29.29'\n"
                    "} });\n"
                    "if (mw.ok !== false) die('expected leading-dash probe_host rejection');\n"
                    "let badSend = plugin['luci.fm350.sms'].sms_read.call({ args: { action: 'send' } });\n"
                    "if (badSend.ok !== false) die('sms_read must reject send');\n"
                    "let badDel = plugin['luci.fm350.sms'].sms_read.call({ args: { action: 'delete' } });\n"
                    "if (badDel.ok !== false) die('sms_read must reject delete');\n"
                    "let badStore = plugin['luci.fm350.sms'].sms_read.call({ args: { action: 'store_drop' } });\n"
                    "if (badStore.ok !== false) die('sms_read must reject store_drop');\n"
                    "print('UCODE_OK\\n');\n"
                )
                p2 = subprocess.run([ucode_bin, *l_flags, "-e", probe_script], capture_output=True, text=True)
                self.assertEqual(p2.returncode, 0, f"ucode behavioral check failed: {p2.stderr} {p2.stdout}")
                self.assertIn("UCODE_OK", p2.stdout)
                # Direct source execution for toHexUpper/tcpHasListen helper check
                src_lines = content.splitlines()
                fn_lines = []
                capturing = False
                for ln in src_lines:
                    if ln.startswith("function toHexUpper(") or ln.startswith("function tcpHasListen("):
                        capturing = True
                    if capturing:
                        fn_lines.append(ln)
                        if ln == "}":
                            capturing = False
                helper_test = "\n".join(fn_lines) + (
                    "\nif (toHexUpper(80) != '0050') die('toHexUpper(80)=' + toHexUpper(80));\n"
                    "if (toHexUpper(8766) != '223E') die('toHexUpper(8766)=' + toHexUpper(8766));\n"
                    "if (!tcpHasListen('  0: 0100007F:0050 00000000:0000 0A 00', 80)) die('LE port 80 failed');\n"
                    "if (!tcpHasListen('  0: 7F000001:0050 00000000:0000 0A 00', 80)) die('BE port 80 failed');\n"
                    "print('HEX_OK\\n');\n"
                )
                p3 = subprocess.run([ucode_bin, *l_flags, "-e", helper_test], capture_output=True, text=True)
                self.assertEqual(p3.returncode, 0, f"toHexUpper/tcpHasListen check failed: {p3.stderr}")
                self.assertIn("HEX_OK", p3.stdout)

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

    def test_usbnic_excludes_fm350_and_multiwan_failover_selects_healthy_egress(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            sr = Path(tmp)
            (sr / "etc/config").mkdir(parents=True)
            (sr / "etc/config/fm350").write_text(
                "config multiwan 'multiwan'\n"
                "\toption usbnic_enable '1'\n"
                "\toption failover_enable '1'\n"
                "\toption primary_order 'wan,fm350,zwrt_usbwan'\n"
                "\toption probe_host '223.5.5.5'\n"
                "\toption probe_host2 '119.29.29.29'\n",
                encoding="utf-8",
            )
            # 1) FM350-GL RNDIS (VID 0e8d) must be ignored by zwrt-usbnic
            fm_dev = sr / "sys/class/net/eth2/device"
            fm_dev.mkdir(parents=True)
            (fm_dev / "driver_name").write_text("rndis_host\n", encoding="utf-8")
            (fm_dev / "idVendor").write_text("0e8d\n", encoding="utf-8")
            # 2) Android phone USB tethering (VID 18d1) must be attached
            ph_dev = sr / "sys/class/net/usb0/device"
            ph_dev.mkdir(parents=True)
            (ph_dev / "driver_name").write_text("rndis_host\n", encoding="utf-8")
            (ph_dev / "idVendor").write_text("18d1\n", encoding="utf-8")

            env = dict(os.environ, ZWRT_FM350_SYSROOT=str(sr))
            usb_sc = str(ROOT / "root/usr/sbin/zwrt-usbnic")
            subprocess.run(["sh", usb_sc, "add", "eth2"], env=env, check=True)
            self.assertFalse((sr / "tmp/zwrt-usbnic.state").exists(), "FM350 VID 0e8d must not be hijacked")
            subprocess.run(["sh", usb_sc, "add", "usb0"], env=env, check=True)
            self.assertEqual((sr / "tmp/zwrt-usbnic.state").read_text(encoding="utf-8").strip(), "usb0")
            subprocess.run(["sh", usb_sc, "remove", "usb0"], env=env, check=True)
            self.assertFalse((sr / "tmp/zwrt-usbnic.state").exists())

            # 3) Multi-WAN failover: wan unhealthy (0), fm350 healthy (1) -> active_egress == fm350
            (sr / "tmp/zwrt-mw-iface-wan").write_text("eth1\t192.168.1.1\n", encoding="utf-8")
            (sr / "tmp/zwrt-mw-iface-fm350").write_text("eth2\t10.0.0.1\n", encoding="utf-8")
            (sr / "tmp/zwrt-mw-probe-eth1").write_text("0\n", encoding="utf-8")
            (sr / "tmp/zwrt-mw-probe-eth2").write_text("1\n", encoding="utf-8")
            mw_sc = str(ROOT / "root/usr/sbin/zwrt-wan-failover")
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            self.assertEqual(st["active_egress"], "fm350")
            by_if = {e["iface"]: e for e in st["egresses"]}
            self.assertEqual(by_if["fm350"]["metric"], 10)
            self.assertGreater(by_if["wan"]["metric"], 10)

    def test_multiwan_failover_zero_jq_debounce_pppoe_and_flush(self):
        import stat
        import tempfile

        mw_sc = str(ROOT / "root/usr/sbin/zwrt-wan-failover")
        with tempfile.TemporaryDirectory() as tmp:
            sr = Path(tmp) / "sr"
            mockbin = Path(tmp) / "bin"
            (sr / "etc/config").mkdir(parents=True)
            (sr / "tmp").mkdir(parents=True)
            mockbin.mkdir(parents=True)
            log_file = Path(tmp) / "cmd.log"
            routes_file = Path(tmp) / "routes.txt"
            routes_file.write_text("", encoding="utf-8")

            (sr / "etc/config/fm350").write_text(
                "config multiwan 'multiwan'\n"
                "\toption usbnic_enable '1'\n"
                "\toption failover_enable '1'\n"
                "\toption primary_order 'wan,fm350'\n"
                "\toption probe_host '223.5.5.5'\n"
                "\toption probe_host2 '119.29.29.29'\n",
                encoding="utf-8",
            )

            def make_exe(name: str, body: str):
                p = mockbin / name
                p.write_text("#!/bin/sh\n" + body, encoding="utf-8")
                p.chmod(p.stat().st_mode | stat.S_IEXEC)

            # ubus: IPv6 ::/0 route appears BEFORE IPv4 0.0.0.0/0; wan is PPPoE (nexthop 0.0.0.0)
            make_exe("ubus", """
if [ "$1" = "call" ] && [ "$2" = "network.interface.wan" ]; then
cat <<'EOF'
{
  "up": true,
  "l3_device": "pppoe-wan",
  "route": [
    { "target": "::", "mask": 0, "nexthop": "fe80::1" },
    { "target": "10.0.0.0", "mask": 24, "nexthop": "10.0.0.1" },
    { "target": "0.0.0.0", "mask": 0, "nexthop": "0.0.0.0" }
  ]
}
EOF
elif [ "$1" = "call" ] && [ "$2" = "network.interface.fm350" ]; then
cat <<'EOF'
{
  "up": true,
  "l3_device": "eth2",
  "route": [
    { "target": "::", "mask": 0, "nexthop": "fe80::2" },
    { "target": "0.0.0.0", "mask": 0, "nexthop": "10.88.0.1" }
  ]
}
EOF
fi
""")
            make_exe("ping", f"""
printf 'PING:%s\\n' "$*" >> "{log_file}"
dev=""
while [ $# -gt 0 ]; do
  case "$1" in
    -I) dev="$2"; shift 2 ;;
    --) shift; break ;;
    *) shift ;;
  esac
done
[ -r "{sr}/tmp/ping_ok_${{dev}}" ] && [ "$(cat "{sr}/tmp/ping_ok_${{dev}}")" = "1" ] && exit 0
exit 1
""")
            make_exe("ip", f"""
printf 'IP:%s\\n' "$*" >> "{log_file}"
if [ "$1" = "-4" ] && [ "$2" = "route" ] && [ "$3" = "show" ]; then
  # $5=dev $6=<devname>
  grep " dev $6 " "{routes_file}" 2>/dev/null || true
  exit 0
fi
if [ "$1" = "route" ] && [ "$2" = "replace" ]; then
  printf '%s\\n' "$*" >> "{routes_file}"
fi
if [ "$1" = "route" ] && [ "$2" = "del" ]; then
  # Remove matching metric line
  :
fi
exit 0
""")
            make_exe("nft", f'printf "NFT:%s\\n" "$*" >> "{log_file}"\n')
            make_exe("conntrack", f'printf "CT:%s\\n" "$*" >> "{log_file}"\n')

            env = dict(
                os.environ,
                PATH=f"{mockbin}:{os.environ.get('PATH', '')}",
                ZWRT_FM350_SYSROOT=str(sr),
                ZWRT_FM350_EXEC_CMDS="1",
            )
            # Tick 1 (cold start): both healthy -> wan active (metric 10), PPPoE without 'via 0.0.0.0'
            (sr / "tmp/ping_ok_pppoe-wan").write_text("1", encoding="utf-8")
            (sr / "tmp/ping_ok_eth2").write_text("1", encoding="utf-8")
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st1 = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            self.assertEqual(st1["active_egress"], "wan")
            by1 = {e["iface"]: e for e in st1["egresses"]}
            self.assertEqual(by1["wan"]["dev"], "pppoe-wan")
            self.assertEqual(by1["wan"]["metric"], 10)
            self.assertEqual(by1["wan"]["fail_streak"], 0)
            logs1 = log_file.read_text(encoding="utf-8")
            self.assertIn("-- 223.5.5.5", logs1)
            self.assertIn("IP:route replace default dev pppoe-wan metric 10", logs1)
            self.assertNotIn("via 0.0.0.0", logs1)

            # Tick 2: 1st wan failure -> debounce keeps wan active (no flap, no nft flush)
            log_file.write_text("", encoding="utf-8")
            (sr / "tmp/ping_ok_pppoe-wan").write_text("0", encoding="utf-8")
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st2 = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            by2 = {e["iface"]: e for e in st2["egresses"]}
            self.assertEqual(st2["active_egress"], "wan")
            self.assertTrue(by2["wan"]["healthy"])
            self.assertEqual(by2["wan"]["fail_streak"], 1)
            self.assertNotIn("NFT:flush flowtable", log_file.read_text(encoding="utf-8"))

            # Tick 3: 2nd consecutive wan failure -> fails over to fm350, deletes old metric, flushes flowtable & conntrack
            log_file.write_text("", encoding="utf-8")
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st3 = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            by3 = {e["iface"]: e for e in st3["egresses"]}
            self.assertEqual(st3["active_egress"], "fm350")
            self.assertFalse(by3["wan"]["healthy"])
            self.assertEqual(by3["wan"]["fail_streak"], 2)
            self.assertEqual(by3["fm350"]["metric"], 10)
            logs3 = log_file.read_text(encoding="utf-8")
            self.assertIn("IP:route del default dev pppoe-wan metric 10", logs3)
            self.assertIn("NFT:flush flowtable inet fw4 ft", logs3)
            self.assertIn("CT:-F", logs3)

            # Tick 4: 1st wan recovery -> debounce keeps fm350 active
            (sr / "tmp/ping_ok_pppoe-wan").write_text("1", encoding="utf-8")
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st4 = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            by4 = {e["iface"]: e for e in st4["egresses"]}
            self.assertEqual(st4["active_egress"], "fm350")
            self.assertFalse(by4["wan"]["healthy"])
            self.assertEqual(by4["wan"]["ok_streak"], 1)

            # Tick 5: 2nd consecutive wan recovery -> fails back to wan
            subprocess.run(["sh", mw_sc, "tick"], env=env, check=True)
            st5 = json.loads((sr / "tmp/zwrt-multiwan.json").read_text(encoding="utf-8"))
            by5 = {e["iface"]: e for e in st5["egresses"]}
            self.assertEqual(st5["active_egress"], "wan")
            self.assertTrue(by5["wan"]["healthy"])
            self.assertEqual(by5["wan"]["ok_streak"], 2)

            # Final-review Imp #2: json_esc must not use BusyBox-broken RS="\0" and must preserve \n\n
            mw_text = (ROOT / "root/usr/sbin/zwrt-wan-failover").read_text(encoding="utf-8")
            self.assertNotIn('RS = "\\0"', mw_text)
            esc_res = subprocess.run(
                ["sh", "-c", 'eval "$(sed -n "/^json_esc()/,/^}/p" "$1")"; json_esc "a\n\nb\\"c"', "_", mw_sc],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(esc_res.stdout, 'a\\n\\nb\\"c')

    def test_usbnic_idempotent_attach_and_detach(self):
        import stat
        import tempfile

        usb_sc = str(ROOT / "root/usr/sbin/zwrt-usbnic")
        with tempfile.TemporaryDirectory() as tmp:
            sr = Path(tmp) / "sr"
            mockbin = Path(tmp) / "bin"
            (sr / "etc/config").mkdir(parents=True)
            (sr / "tmp").mkdir(parents=True)
            mockbin.mkdir(parents=True)
            uci_state = Path(tmp) / "uci_state.txt"
            uci_state.write_text("fw_nets=wan fm350\n", encoding="utf-8")
            uci_log = Path(tmp) / "uci.log"

            (sr / "etc/config/fm350").write_text(
                "config multiwan 'multiwan'\n"
                "\toption usbnic_enable '1'\n"
                "\toption usbnic_metric '40'\n",
                encoding="utf-8",
            )
            ph_dev = sr / "sys/class/net/usb0/device"
            ph_dev.mkdir(parents=True)
            (ph_dev / "driver_name").write_text("rndis_host\n", encoding="utf-8")
            (ph_dev / "idVendor").write_text("18d1\n", encoding="utf-8")

            def make_exe(name: str, body: str):
                p = mockbin / name
                p.write_text("#!/bin/sh\n" + body, encoding="utf-8")
                p.chmod(p.stat().st_mode | stat.S_IEXEC)

            make_exe("uci", f"""
printf 'UCI:%s\\n' "$*" >> "{uci_log}"
[ "$1" = "-q" ] && shift
case "$1" in
  get)
    case "$2" in
      network.zwrt_usbwan) grep -q '^net_exists=1$' "{uci_state}" && echo interface && exit 0; exit 1 ;;
      network.zwrt_usbwan.device) sed -n 's/^net_dev=//p' "{uci_state}" ;;
      network.zwrt_usbwan.metric) sed -n 's/^net_metric=//p' "{uci_state}" ;;
      firewall.@zone\\[0\\].name) echo wan ;;
      firewall.@zone\\[0\\].network) sed -n 's/^fw_nets=//p' "{uci_state}" ;;
      *) exit 1 ;;
    esac
    ;;
  set)
    case "$2" in
      network.zwrt_usbwan=interface) echo 'net_exists=1' >> "{uci_state}" ;;
      network.zwrt_usbwan.device=*) echo "net_dev=${{2#*=}}" >> "{uci_state}" ;;
      network.zwrt_usbwan.metric=*) echo "net_metric=${{2#*=}}" >> "{uci_state}" ;;
    esac
    ;;
  add_list)
    case "$2" in
      firewall.@zone\\[0\\].network=zwrt_usbwan)
        cur=$(sed -n 's/^fw_nets=//p' "{uci_state}" | tail -n1)
        sed -i.bak '/^fw_nets=/d' "{uci_state}"
        echo "fw_nets=${{cur}} zwrt_usbwan" >> "{uci_state}"
        ;;
    esac
    ;;
  del_list)
    case "$2" in
      firewall.@zone\\[0\\].network=zwrt_usbwan)
        cur=$(sed -n 's/^fw_nets=//p' "{uci_state}" | tail -n1 | sed 's/ zwrt_usbwan//g')
        sed -i.bak '/^fw_nets=/d' "{uci_state}"
        echo "fw_nets=${{cur}}" >> "{uci_state}"
        ;;
    esac
    ;;
  delete)
    if [ "$2" = "network.zwrt_usbwan" ]; then
      sed -i.bak '/^net_/d' "{uci_state}"
    fi
    ;;
esac
exit 0
""")
            make_exe("ubus", f"""
if grep -q '^net_exists=1$' "{uci_state}"; then
  echo '{{"up": true, "l3_device": "usb0"}}'
else
  exit 1
fi
""")
            make_exe("ifup", "exit 0\n")
            make_exe("ifdown", "exit 0\n")

            env = dict(
                os.environ,
                PATH=f"{mockbin}:{os.environ.get('PATH', '')}",
                ZWRT_FM350_SYSROOT=str(sr),
                ZWRT_FM350_EXEC_CMDS="1",
            )
            # First attach commits network + firewall
            subprocess.run(["sh", usb_sc, "add", "usb0"], env=env, check=True)
            self.assertIn("UCI:-q commit network", uci_log.read_text(encoding="utf-8"))

            # Second attach of same UP device must be a no-op (zero uci commit)
            uci_log.write_text("", encoding="utf-8")
            subprocess.run(["sh", usb_sc, "add", "usb0"], env=env, check=True)
            self.assertNotIn("commit", uci_log.read_text(encoding="utf-8"))

            # First detach cleans up
            uci_log.write_text("", encoding="utf-8")
            subprocess.run(["sh", usb_sc, "remove", "usb0"], env=env, check=True)
            self.assertIn("UCI:-q commit firewall", uci_log.read_text(encoding="utf-8"))

            # Second detach when already absent must not commit firewall or network
            uci_log.write_text("", encoding="utf-8")
            subprocess.run(["sh", usb_sc, "remove", "usb0"], env=env, check=True)
            self.assertNotIn("commit", uci_log.read_text(encoding="utf-8"))

    def test_usb2_compat_positive_detect_and_force_mode(self):
        import tempfile

        sc = ROOT / "root/etc/init.d/fm350-usb-compat"

        def run_compat(mode: str, vid: str = "", pid: str = "") -> str:
            with tempfile.TemporaryDirectory() as tmp:
                sr = Path(tmp)
                (sr / "etc/config").mkdir(parents=True)
                (sr / "etc/config/fm350").write_text(
                    f"config main 'main'\n\toption usb2_compat '{mode}'\n",
                    encoding="utf-8",
                )
                port = sr / "sys/bus/usb/devices/usb2/2-0:1.0/usb2-port1"
                port.mkdir(parents=True)
                disable = port / "disable"
                disable.write_text("0\n", encoding="utf-8")
                dev = sr / "sys/bus/usb/devices/2-1"
                dev.mkdir(parents=True)
                if vid:
                    (dev / "idVendor").write_text(vid + "\n", encoding="utf-8")
                if pid:
                    (dev / "idProduct").write_text(pid + "\n", encoding="utf-8")
                env = dict(os.environ, ZWRT_FM350_SYSROOT=str(sr))
                cmd = f"logger() {{ :; }}; . '{sc}'; start"
                subprocess.run(["sh", "-c", cmd], env=env, check=True)
                return disable.read_text(encoding="utf-8").strip()

        self.assertEqual(run_compat("1"), "0", "usb2_compat=1 must NOT disable empty slot")
        self.assertEqual(run_compat("1", "0e8d", "7127"), "1", "usb2_compat=1 must disable verified FM350")
        self.assertEqual(run_compat("force"), "1", "usb2_compat=force allows empty slot override")
        self.assertEqual(run_compat("force", "18d1", "4ee7"), "0", "usb2_compat=force must still protect non-FM350 devices")

    def test_v150_frontend_fixes_and_contracts(self):
        diag_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/diag.js").read_text(encoding="utf-8")
        self.assertIn("sshfwd_fwd_port", diag_js)
        self.assertNotIn("sshfwd_port", diag_js)
        self.assertNotIn("'value': '18'", diag_js)

        sms_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/sms.js").read_text(encoding="utf-8")
        self.assertIn("sum.summary.operator_name", sms_js)
        self.assertIn("sms_auto_prune", sms_js)
        self.assertIn("clear_webhook_secret", sms_js)
        self.assertIn("has_webhook_secret", sms_js)

        api_js = (ROOT / "htdocs/luci-static/resources/zwrt-fm350/api.js").read_text(encoding="utf-8")
        self.assertIn("method: 'sms_read'", api_js)

        ov_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/overview.js").read_text(encoding="utf-8")
        self.assertIn("document.hidden", ov_js)
        self.assertIn("overflow-x:auto", ov_js)
        self.assertIn("isConnected", ov_js)

        dial_js = (ROOT / "htdocs/luci-static/resources/view/zwrt-fm350/dial.js").read_text(encoding="utf-8")
        self.assertNotIn("cfg.cid || 2", dial_js)
        self.assertNotIn("|| '2'", dial_js)
        self.assertIn("v6_lan_relay", dial_js)
        self.assertIn("net_guard_probes", dial_js)
        self.assertIn("clear_password", dial_js)
        self.assertIn("has_password", dial_js)
        self.assertIn("foObj.egresses", dial_js)

        # Verify GSM-7 extension character accounting via Node
        node = shutil.which("node")
        if node:
            m = re.search(r"(var GSM7_BASIC[\s\S]*?function smsCounter[\s\S]*?\n\})", sms_js)
            self.assertIsNotNone(m)
            js_check = (
                m.group(1) + "\n"
                "if (!isGsm7('hello^world')) process.exit(2);\n"
                "if (isGsm7('backtick`here')) process.exit(3);\n"
                "var c = smsCounter('a'.repeat(159) + '^');\n"
                "if (c.len !== 161 || c.parts !== 2) { console.error(c); process.exit(4); }\n"
                "console.log('GSM7_OK');\n"
            )
            p = subprocess.run([node, "-e", js_check], capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, f"GSM-7 counter failed: {p.stderr} {p.stdout}")
            self.assertIn("GSM7_OK", p.stdout)


if __name__ == "__main__":
    unittest.main()
