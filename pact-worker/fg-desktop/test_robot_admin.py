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
                         ("26-27/", 8954, 8960))
        # 2026-12-30 DASH-FG-1193: after Post PACT showed its next blank draft 9405; the saved receipt was 9404
        self.assertEqual(RA.self_check_span('POSTED? check PACT: no FG receipt number read after Post ({"prefix": "26-27/", "no": "9405", "badge": "Draft"})'), ("26-27/", 9402, 9408))
        self.assertEqual(RA.self_check_span('POSTED? check PACT: x ({"prefix": "26-27/", "no": "9405", "badge": "Posted"})'), ("26-27/", 9405, 9408))
        self.assertEqual(RA.self_check_span('POSTED? check PACT: x ({"prefix": "26-27/", "no": "9405"})'), ("26-27/", 9405, 9408))   # no badge: as before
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


class ScreenServers(unittest.TestCase):
    """Owner 2026-12-23: MIS Screen -> sukhna-dev-1-ls, Cold Section -> sukhna-dev-2-ls, by the screen, not the module."""
    D1, D2 = "sukhna-dev-1-ls", "sukhna-dev-2-ls"

    def conf(self, enforce=False):
        return {"hosts": {"EC2AMAZ-VCVQVG2": self.D1, "ec2amaz-rp2tkb1": self.D2},
                "home": {"fg": self.D1, "sp": self.D2}, "enforce": enforce}

    def sc(self, host, module, enforce=False):
        return RA.scope_of(self.conf(enforce), host, module)

    def test_no_file_or_unknown_box_is_as_before(self):
        for conf, host in ((None, "EC2AMAZ-VCVQVG2"), ({}, "EC2AMAZ-VCVQVG2"), ("junk", "X"), (self.conf(True), "SOME-OTHER-PC"),
                           (self.conf(True), ""), ({"hosts": "junk", "enforce": True}, "EC2AMAZ-VCVQVG2")):
            s = RA.scope_of(conf, host, "fg")
            self.assertEqual((s["server"], s["home"], s["enforce"]), (None, True, False))
            self.assertEqual(RA.queue_filter(s), "")                 # every row, exactly as today
            self.assertEqual(RA.robot_dir(s, "fg"), "fg")
            self.assertTrue(RA.mine(s, self.D2))
        self.assertEqual(RA.queue_filter(None), "")
        self.assertEqual(RA.robot_dir(None, "sp"), "sp")

    def test_box_names_any_case(self):
        self.assertEqual(self.sc("ec2amaz-vcvqvg2", "fg")["server"], self.D1)
        self.assertEqual(self.sc("EC2AMAZ-RP2TKB1", "sp")["server"], self.D2)

    def test_switch_off_home_robots_work_as_before(self):
        fg1, sp2 = self.sc("EC2AMAZ-VCVQVG2", "fg"), self.sc("EC2AMAZ-RP2TKB1", "sp")
        for s, m in ((fg1, "fg"), (sp2, "sp")):
            self.assertTrue(s["home"])
            self.assertEqual(RA.queue_filter(s), "")
            self.assertEqual(RA.robot_dir(s, m), m)                  # same status / command files as today
            self.assertTrue(RA.mine(s, self.D1) and RA.mine(s, self.D2) and RA.mine(s, None))

    def test_switch_off_second_robot_takes_nothing(self):
        fg2, sp1 = self.sc("EC2AMAZ-RP2TKB1", "fg"), self.sc("EC2AMAZ-VCVQVG2", "sp")
        for s in (fg2, sp1):
            self.assertFalse(s["home"])
            self.assertIsNone(RA.queue_filter(s))                    # else it would post the home box's challans
            self.assertFalse(RA.mine(s, s["server"]) or RA.mine(s, None))
        self.assertEqual(RA.robot_dir(fg2, "fg"), "fg@sukhna-dev-2-ls")   # never the home robot's files
        self.assertEqual(RA.robot_dir(sp1, "sp"), "sp@sukhna-dev-1-ls")

    def test_switch_on_each_robot_only_its_own_server(self):
        fg1, fg2 = self.sc("EC2AMAZ-VCVQVG2", "fg", True), self.sc("EC2AMAZ-RP2TKB1", "fg", True)
        sp1, sp2 = self.sc("EC2AMAZ-VCVQVG2", "sp", True), self.sc("EC2AMAZ-RP2TKB1", "sp", True)
        # home robots: their server + rows with no server (unmapped screen, plain browser: as before)
        self.assertEqual(RA.queue_filter(fg1), "&or=(server.eq.sukhna-dev-1-ls,server.is.null)")
        self.assertEqual(RA.queue_filter(sp2), "&or=(server.eq.sukhna-dev-2-ls,server.is.null)")
        # second robots: their server only
        self.assertEqual(RA.queue_filter(fg2), "&server=eq.sukhna-dev-2-ls")
        self.assertEqual(RA.queue_filter(sp1), "&server=eq.sukhna-dev-1-ls")
        # no challan can match two FG robots, nor two Secondary robots
        for a, b in ((fg1, fg2), (sp1, sp2)):
            for item in (self.D1, self.D2, None):
                self.assertEqual([RA.mine(a, item), RA.mine(b, item)].count(True), 1, item)
        self.assertTrue(RA.mine(fg1, self.D1) and RA.mine(fg2, self.D2) and RA.mine(fg1, None))
        self.assertFalse(RA.mine(fg1, self.D2) or RA.mine(fg2, self.D1) or RA.mine(fg2, None))

    def test_other_modules_queue_seen_from_this_box(self):
        # the Secondary robot waits for FG challans of ITS OWN box only
        sp2, sp1 = self.sc("EC2AMAZ-RP2TKB1", "sp", True), self.sc("EC2AMAZ-VCVQVG2", "sp", True)
        self.assertEqual(RA.queue_filter(sp2, "fg"), "&server=eq.sukhna-dev-2-ls")
        self.assertEqual(RA.queue_filter(sp1, "fg"), "&or=(server.eq.sukhna-dev-1-ls,server.is.null)")
        self.assertEqual(RA.queue_filter(self.sc("EC2AMAZ-RP2TKB1", "sp"), "fg"), None)   # switch off: dev-2 has no FG of its own
        self.assertEqual(RA.queue_filter(RA.scope_of(None, "x", "sp"), "fg"), "")         # no file: as today (all FG)

    def test_switch_per_module(self):
        conf = dict(self.conf(), enforce={"fg": True, "sp": False})
        self.assertTrue(RA.scope_of(conf, "EC2AMAZ-VCVQVG2", "fg")["enforce"])
        self.assertFalse(RA.scope_of(conf, "EC2AMAZ-RP2TKB1", "sp")["enforce"])
        self.assertFalse(RA.scope_of(dict(self.conf(), enforce="yes"), "EC2AMAZ-VCVQVG2", "fg")["enforce"])   # only true switches it on

    def test_wip_and_modules_without_a_home_are_untouched(self):
        s = RA.scope_of(self.conf(True), "EC2AMAZ-VCVQVG2", "wip")
        self.assertTrue(s["home"])
        self.assertEqual(RA.robot_dir(s, "wip"), "wip")

    def test_apply_scope_paths(self):
        old = (RA.STATUS_PATH, RA.COMMAND_PATH)
        try:
            RA.apply_scope({"server": self.D2, "home": False, "enforce": False, "homes": {}})
            self.assertEqual(RA.STATUS_PATH, "_robot/%s@sukhna-dev-2-ls/status.json" % RA.MODULE)
            self.assertEqual(RA.COMMAND_PATH, "_robot/%s@sukhna-dev-2-ls/command.json" % RA.MODULE)
            RA.apply_scope(dict(RA.LEGACY))
            self.assertEqual((RA.STATUS_PATH, RA.COMMAND_PATH), old)
        finally:
            RA.STATUS_PATH, RA.COMMAND_PATH = old


class SampleArgs(unittest.TestCase):
    """Owner 2026-12-28: the draft sample test rides on the "dry" (test run) command of the FG robot."""
    DEV = "911d2096-2405-43e9-bc19-c84346ae85c7"

    def test_plain_test_run_is_unchanged(self):
        self.assertIsNone(RA.sample_args({"id": "1", "cmd": "dry", "ref": "DASH-FG-975"}, "fg"))
        self.assertIsNone(RA.sample_args({"id": "1", "cmd": "dry", "ref": "DASH-SP-9"}, "sp"))

    def test_sample(self):
        self.assertEqual(RA.sample_args({"cmd": "dry", "ref": "DASH-FG-975", "sample": {"device": self.DEV}}, "fg"),
                         ["--sample-draft", "--sample-device", self.DEV, "--sample-layout", "FG Label", "--sample-count", "2"])
        self.assertEqual(RA.sample_args({"sample": {"device": self.DEV.upper(), "layout": "AllSure Label", "count": 1}}, "fg")[-3:],
                         ["AllSure Label", "--sample-count", "1"])

    def test_bad_requests_run_nothing(self):
        for sm in ({}, {"device": "x"}, {"device": self.DEV, "count": 3}, {"device": self.DEV, "count": -1},
                   {"device": self.DEV, "layout": "Small Label; rm"}, {"device": self.DEV, "count": "many"}, "yes", True):
            self.assertIs(RA.sample_args({"sample": sm}, "fg"), False, sm)
        self.assertIs(RA.sample_args({"sample": {"device": self.DEV}}, "sp"), False)    # FG robot only
        self.assertIs(RA.sample_args({"sample": {"device": self.DEV}}, "wip"), False)


if __name__ == "__main__":
    unittest.main()
