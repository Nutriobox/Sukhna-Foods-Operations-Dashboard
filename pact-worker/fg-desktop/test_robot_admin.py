import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import robot_admin as RA


class AutoRetry(unittest.TestCase):
    def test_retry_reading_slips(self):
        for n in [
            "lot window: Batch Number box read as [] (expected one FG lot number; nothing saved)",   # DASH-FG-151
            "lot window: Save & Add / Save buttons not read (nothing saved)",
            "lot window Manufactury Date shows '1012/2026', expected 10/12/2026 (nothing saved)",
            "Search window did not open after clicking Pending List",
            "Link Info did not open after the Search pick",
            "Batch Allocation shows 'Batch 10', expected 'Batch 1'",
            "Narration shows '', expected 'Entered by AI - DASH-FG-9' (nothing saved)",
            "auto-retry 1 of 2 (robot tries again by itself) after: Link Info: Ok not read",
        ]:
            self.assertTrue(RA.auto_retryable(n), n)

    def test_never_retry(self):
        for n in [
            None, "", "retry requested",
            "POSTED? check PACT: PACT asked 'Warning | Stock becomes negative ...' after Post",   # DASH-FG-146
            "NOT posted: line 1 Qty is 22, not the challan qty 2 (nothing saved for the receipt)",   # DASH-FG-147
            "lot FN0024/07122601 created, PACT closed the lot window, but x; receipt NOT posted",
            "lot window already lists 1 lot(s) ['FN0024/07122601']; a person checks this batch (nothing saved)",
            "Post button found 2 times by UIA, 0 by OCR (expected 1; nothing posted)",
            "FG line rate is '0' for FG0069: PACT has no cost yet (material issue posted?); nothing saved",
            "PACT desktop app is not open on the AWS box: open and log in to PACT there, then press Retry (nothing done)",
            "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry",
            "entered by hand in PACT as FGRN-26-27/8463; not posted by the robot",
        ]:
            self.assertFalse(RA.auto_retryable(n), n)

    def test_note(self):
        self.assertTrue(RA.auto_note(1, "Link Info: Ok not read").startswith("auto-retry 1 of 2"))


class Module(unittest.TestCase):
    def test_module(self):
        self.assertEqual(RA.module_name("sp\n"), "sp")
        self.assertEqual(RA.module_name("MR"), "mr")
        self.assertEqual(RA.module_name(""), "fg")
        self.assertEqual(RA.module_name("../x"), "fg")
        self.assertTrue(RA.STATUS_PATH.startswith("_robot/"))


class Commands(unittest.TestCase):
    def test_new_command(self):
        self.assertEqual(RA.new_command({"id": "a1", "cmd": "restart"}, ""), ("a1", "restart"))
        self.assertEqual(RA.new_command({"id": "a2", "cmd": "update"}, "a1"), ("a2", "update"))
        self.assertIsNone(RA.new_command({"id": "a1", "cmd": "restart"}, "a1"))   # already run
        self.assertIsNone(RA.new_command({"id": "a3", "cmd": "format c:"}, ""))
        self.assertIsNone(RA.new_command(None, ""))
        self.assertIsNone(RA.new_command({"cmd": "restart"}, ""))

    def test_files(self):
        self.assertEqual(RA.raw_url("abc", "pact-worker/x.py"),
                         "https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/abc/pact-worker/x.py")
        self.assertNotIn(".env.local", RA.FILES)
        self.assertNotIn("jobs_sync.py", RA.FILES)
        root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
        if not os.path.isdir(os.path.join(root, "pact-worker")):
            return   # on the robot box (no repo checkout): nothing to compare
        for name, rp in RA.FILES.items():   # every file the update downloads exists in this repo
            self.assertTrue(os.path.exists(os.path.join(root, rp)), rp)


class DryCommand(unittest.TestCase):
    def test_ref_only_for_its_module(self):
        self.assertEqual(RA.new_command({"id": "a", "cmd": "dry", "ref": "DASH-WIP-5"}, ""), ("a", "dry"))
        self.assertEqual(RA.command_ref({"cmd": "dry", "ref": " DASH-WIP-5 "}, "wip"), "DASH-WIP-5")
        self.assertIsNone(RA.command_ref({"cmd": "dry", "ref": "DASH-FG-5"}, "wip"))
        self.assertIsNone(RA.command_ref({"cmd": "dry", "ref": "DASH-WIP-5"}, "fg"))
        self.assertEqual(RA.command_ref({"cmd": "dry", "ref": "DASH-FG-7"}, "fg"), "DASH-FG-7")   # 2026-12-15
        self.assertIsNone(RA.command_ref({"cmd": "dry", "ref": "DASH-WIP-5; rm"}, "wip"))
        self.assertIsNone(RA.command_ref(None, "wip"))
        self.assertEqual(RA.command_ref({"cmd": "dry", "ref": "DASH-SP-9"}, "sp"), "DASH-SP-9")   # 2026-12-12
        self.assertIsNone(RA.command_ref({"cmd": "dry", "ref": "DASH-WIP-9"}, "sp"))
        self.assertIsNone(RA.command_ref({"cmd": "dry", "ref": "DASH-SP-9"}, "wip"))
        self.assertIn("sp_desktop.py", RA.FILES)
        self.assertIn("test_sp_desktop", RA.TESTS)


class ModuleFiles(unittest.TestCase):
    def test_wip_gets_wip_agent_fg_does_not(self):
        self.assertEqual(RA.files_for("wip")["wip_agent.py"], "pact-worker/wip_agent.py")
        self.assertNotIn("wip_agent.py", RA.files_for("fg"))       # FG box: its own copy, never replaced
        self.assertIn("wip_desktop.py", RA.files_for("fg"))
        self.assertEqual(RA.module_name("wip"), "wip")
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        if not os.path.isdir(os.path.join(root, "pact-worker")):
            return   # robot box: only the robot files are downloaded, there is no project copy to check against
        for rp in RA.files_for("wip").values():
            self.assertTrue(os.path.exists(os.path.join(root, rp)), rp)
class SelfCheck(unittest.TestCase):
    """Owner 2026-12-18: the robot finds a saved challan's receipt by itself (never posts again)."""
    def test_span(self):
        self.assertEqual(RA.self_check_span("SAVED in PACT; receipt number to confirm: 26-27/8943-8944 (desktop robot)"), ("26-27/", 8943, 8947))
        self.assertEqual(RA.self_check_span("receipt number to confirm: 26-27/8553 x"), ("26-27/", 8553, 8556))
        self.assertEqual(RA.self_check_span('POSTED? check PACT: no FG receipt number read after Post ({"prefix": "26-27/", "no": "8957", "badge": "Draft"})'),
                         ("26-27/", 8957, 8960))
        self.assertIsNone(RA.self_check_span("POSTED? check PACT: refusing to press 'Ok' (already pressed)"))   # no number
        self.assertIsNone(RA.self_check_span("PACT already has 95 of 94 received for this batch"))
        self.assertIsNone(RA.self_check_span(""))

    def test_pick(self):
        now = 1_800_000_000
        iso = lambda s: __import__("datetime").datetime.fromtimestamp(now - s, __import__("datetime").timezone.utc).isoformat()
        rows = [
            {"id": 5, "ref": "A", "note": "receipt number to confirm: 26-27/10-11", "finished_at": iso(30)},      # too fresh
            {"id": 6, "ref": "B", "note": "receipt number to confirm: 26-27/10-11", "finished_at": iso(600)},     # tried twice
            {"id": 7, "ref": "C", "note": 'POSTED? x {"prefix": "26-27/", "no": "12"}', "finished_at": iso(600)},
            {"id": 8, "ref": "D", "note": "receipt number to confirm: 26-27/20", "finished_at": iso(900)},
            {"id": 4, "ref": "E", "note": "receipt number to confirm: 26-27/9", "finished_at": iso(900), "pact_doc": "26-27/9"},
        ]
        self.assertEqual(RA.self_check_pick(rows, {"B": 2}, now)["ref"], "C")     # oldest eligible
        self.assertIsNone(RA.self_check_pick(rows[:2], {"B": 2}, now))
        self.assertIsNone(RA.self_check_pick([], {}, now))


class NetcheckTarget(unittest.TestCase):
    def test_target(self):
        f = RA.netcheck_target
        self.assertEqual(f({"host": "100.101.5.7", "port": 9100}), ("100.101.5.7", 9100))
        self.assertEqual(f({"host": "100.64.0.1", "port": "9110"}), ("100.64.0.1", 9110))
        self.assertIsNone(f({"host": "192.168.1.119", "port": 9100}))
        self.assertIsNone(f({"host": "100.128.0.1", "port": 9100}))
        self.assertIsNone(f({"host": "100.101.5.7", "port": 22}))
        self.assertIsNone(f({"host": "sukhna-landi-1", "port": 9100}))
        self.assertIsNone(f(None))


class StopStartCommands(unittest.TestCase):
    def test_pause_resume_accepted(self):
        # 23 Dec: pause was sent but new_command dropped it (not in COMMANDS), so Stop did nothing
        self.assertEqual(RA.new_command({"id": "a1", "cmd": "pause"}, ""), ("a1", "pause"))
        self.assertEqual(RA.new_command({"id": "a2", "cmd": "resume"}, "a1"), ("a2", "resume"))
        self.assertIsNone(RA.new_command({"id": "a2", "cmd": "resume"}, "a2"))
        self.assertIsNone(RA.new_command({"id": "a3", "cmd": "delete"}, ""))

    def test_every_watcher_command_is_accepted(self):
        import re
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fg_watch.py"), encoding="utf-8").read()
        handled = set(re.findall(r'cmd == "([a-z]+)"', src)) | {"explore", "dry"}
        self.assertEqual(handled - set(RA.COMMANDS), set())


if __name__ == "__main__":
    unittest.main()
