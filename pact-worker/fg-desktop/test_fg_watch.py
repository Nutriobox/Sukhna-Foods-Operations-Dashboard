import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fg_watch as W


class Pick(unittest.TestCase):
    def test_pick(self):
        self.assertIsNone(W.pick([]))
        self.assertIsNone(W.pick([{"id": 1, "ref": "A", "status": "failed"}]))
        rows = [{"id": 9, "ref": "B", "status": "pending"}, {"id": 3, "ref": "A", "status": "pending"},
                {"id": 1, "ref": "C", "status": "processing"}]
        self.assertEqual(W.pick(rows)["ref"], "A")


class SessionState(unittest.TestCase):
    def test_state(self):
        q = "\n".join([
            " SESSIONNAME       USERNAME                 ID  STATE   TYPE        DEVICE",
            ">services                                    0  Disc",
            " console                                     1  Conn",
            "                   Administrator             2  Disc",
            " rdp-tcp                                 65537  Listen"])
        self.assertEqual(W.session_state(q, 2), "Disc")
        self.assertEqual(W.session_state(q, 1), "Conn")
        self.assertIsNone(W.session_state(q, 7))
        self.assertEqual(W.session_state(" rdp-tcp#0         Administrator             2  Active", 2), "Active")


class MutexName(unittest.TestCase):
    def test_per_module(self):
        import fg_watch as W
        self.assertEqual(W.mutex_name("fg"), r"Global\PactFgDesktopWatcher")
        self.assertEqual(W.mutex_name("mr"), r"Global\PactDesktopWatcher-mr")
        self.assertNotEqual(W.mutex_name("sp"), W.mutex_name("mr"))


class ConfirmNumbers(unittest.TestCase):
    def test_range_and_pick(self):
        import fg_watch as W
        note = "SAVED in PACT; receipt number to confirm: 26-27/8553-8554 (desktop robot)"
        self.assertEqual(W.confirm_range(note), ("26-27/", 8553, 8554))
        self.assertEqual(W.confirm_range("receipt number to confirm: 26-27/8553 x"), ("26-27/", 8553, 8553))
        self.assertIsNone(W.confirm_range("saved as 26-27/8498"))
        rng = ("26-27/", 8553, 8554)
        e = [{"doc": "FGRN-26-27/8488", "qty": 1}, {"doc": "FGRN-26-27/8554", "qty": 10}]
        self.assertEqual(W.pick_confirmed(rng, 10, e, set()), "FGRN-26-27/8554")
        self.assertIsNone(W.pick_confirmed(rng, 10, e, {8554}))          # another challan has it
        self.assertIsNone(W.pick_confirmed(rng, 12, e, set()))           # qty differs
        two = e + [{"doc": "FGRN-26-27/8553", "qty": 10}]
        self.assertIsNone(W.pick_confirmed(rng, 10, two, set()))         # not exactly one -> left for a person

    def test_hold(self):
        import fg_watch as W
        held = W.held_keys([{"job_name": "PIZZA BASE x ", "batch": 2}])
        pend = [{"id": 5, "ref": "A", "status": "pending", "job_name": "Pizza Base x", "batch": 2},
                {"id": 6, "ref": "B", "status": "pending", "job_name": "Pizza Base x", "batch": 1}]
        self.assertEqual(W.pick_free(pend, held)["ref"], "B")
        self.assertIsNone(W.pick_free(pend[:1], held))


class RobotFor(unittest.TestCase):
    def test_per_module_queue(self):
        self.assertEqual(W.robot_for("fg"), {"queue": "fg_pact_queue", "script": "fg_desktop.py", "arm": "ARM_FG_DESKTOP",
                                              "dry_args": ["--check-save"]})
        self.assertEqual(W.robot_for("sp")["queue"], "sp_pact_queue")
        self.assertEqual(W.robot_for("sp")["script"], "sp_desktop.py")
        self.assertNotEqual(W.robot_for("sp")["arm"], W.robot_for("fg")["arm"])   # own kill switch
        self.assertIsNone(W.robot_for("mr"))                                      # no robot yet: no queue

    def test_wip_module(self):
        w = W.robot_for("wip")
        self.assertEqual((w["queue"], w["script"], w["arm"]), ("wip_pact_queue", "wip_desktop.py", "ARM_WIP_DESKTOP"))
        self.assertNotIn(w["arm"], {W.robot_for(m)["arm"] for m in ("fg", "sp")})


class Handover(unittest.TestCase):
    """2026-12-11: the wip module shares wip_pact_queue with the office robot; only one of them posts."""
    def test_poster_of(self):
        self.assertEqual(W.poster_of([{"id": 1, "show_window": True}]), "office")   # SQL not run yet
        self.assertEqual(W.poster_of([{"poster": "AWS"}]), "aws")
        self.assertIsNone(W.poster_of(None))

    def test_may_post(self):
        wip = W.robot_for("wip")
        self.assertTrue(W.may_post(wip, "aws"))
        self.assertFalse(W.may_post(wip, "office"))
        self.assertFalse(W.may_post(wip, None))                 # switch not readable -> nobody posts
        self.assertTrue(W.may_post(W.robot_for("fg"), None))    # FG has no switch: unchanged


class SharedPact(unittest.TestCase):
    """Owner 2026-12-11: WIP shares the FG Windows user's PACT; the watchers take turns."""
    def test_wip_shares_fg(self):
        self.assertEqual(W.robot_for("wip")["shares"], "fg")
        self.assertNotIn("shares", W.robot_for("fg"))

    def test_turn_got(self):
        self.assertTrue(W.turn_got(0))
        self.assertTrue(W.turn_got(0x80))          # the other watcher died holding it
        self.assertFalse(W.turn_got(0x102))        # timeout
        self.assertFalse(W.turn_got(0xFFFFFFFF))

    def test_partner_ready(self):
        import datetime as dt
        now = dt.datetime(2026, 12, 11, 12, 0, tzinfo=dt.timezone.utc)
        st = {"pact_turn": True, "last_seen": (now - dt.timedelta(seconds=30)).isoformat()}
        self.assertTrue(W.partner_ready(st, now.timestamp()))
        self.assertFalse(W.partner_ready(dict(st, pact_turn=None), now.timestamp()))    # old FG watcher
        self.assertFalse(W.partner_ready(st, now.timestamp() + 300))                    # FG offline
        self.assertFalse(W.partner_ready(None, now.timestamp()))
        self.assertFalse(W.partner_ready({"pact_turn": True, "last_seen": "x"}, now.timestamp()))

    def test_turn_lock_is_exclusive(self):
        if sys.platform != "win32":
            self.skipTest("Windows mutex")
        import threading
        seen = []
        with W.PactTurn(1) as got:
            self.assertTrue(got)
            t = threading.Thread(target=lambda: seen.append(W.PactTurn(0.3).__enter__()))
            t.start(); t.join()
        self.assertEqual(seen, [False])            # a second holder waits while the first has PACT
        with W.PactTurn(1) as again:
            self.assertTrue(again)                 # released after the with block


class StopStart(unittest.TestCase):
    """Owner 2026-12-23: Stop robot (safe pause) / Start from the FG page."""
    def setUp(self):
        import tempfile
        self.d = tempfile.mkdtemp()
        self.old = W.PAUSE_FILE
        W.PAUSE_FILE = os.path.join(self.d, "PAUSED-fg.json")

    def tearDown(self):
        W.PAUSE_FILE = self.old

    def test_cycle(self):
        self.assertIsNone(W.pause_info())
        self.assertIn("stopped", W.set_pause(True, {"by": "fg page"}))
        info = W.pause_info()
        self.assertEqual(info["by"], "fg page")
        at = info["at"]
        self.assertEqual(W.set_pause(True, {"by": "fg page"}), "already stopped")
        self.assertEqual(W.pause_info()["at"], at)          # a second Stop keeps the first time
        self.assertIn("started", W.set_pause(False))
        self.assertIsNone(W.pause_info())
        self.assertEqual(W.set_pause(False), "already running")

    def test_broken_file_still_stops(self):
        open(W.PAUSE_FILE, "w").write("not json")
        self.assertEqual(W.pause_info(), {})                 # stopped (file there), details unknown
        self.assertIsNotNone(W.pause_info())

    def test_per_module_name(self):
        self.assertTrue(self.old.endswith("PAUSED-%s.json" % W.RA.MODULE))


class ServerScope(unittest.TestCase):
    """Owner 2026-12-23: screen-to-server segregation; nothing changes until _robot/servers.json exists."""
    D1, D2 = "sukhna-dev-1-ls", "sukhna-dev-2-ls"

    def setUp(self):
        import tempfile
        self.keep = (dict(W.SCOPE), dict(W.STATE), W.RA.load_scope, W.sb, W.RA.STATUS_PATH, W.RA.COMMAND_PATH, W.log)
        self.second, self.d = W.SECOND_FILE, tempfile.mkdtemp()
        W.SECOND_FILE = os.path.join(self.d, "SECOND-ROBOT.json")   # never the robot's own folder
        W.log = lambda m: None
        for k in ("scope_ok", "scope_at", "scope_said", "screens", "screens_at", "second_lost_said"):
            W.STATE.pop(k, None)
        W.SCOPE.clear(); W.SCOPE.update(W.RA.LEGACY)

    def tearDown(self):
        import shutil
        scope, state, W.RA.load_scope, W.sb, W.RA.STATUS_PATH, W.RA.COMMAND_PATH, W.log = self.keep
        W.SECOND_FILE = self.second
        shutil.rmtree(self.d, ignore_errors=True)
        W.SCOPE.clear(); W.SCOPE.update(scope)
        W.STATE.clear(); W.STATE.update(state)

    def test_second_robot_never_falls_back_to_as_before(self):
        self.assertTrue(W.scope_safe(dict(W.RA.LEGACY), False))        # a home robot: no file = as before
        self.assertFalse(W.scope_safe(dict(W.RA.LEGACY), True))       # was a second robot: waits
        self.assertTrue(W.scope_safe({"server": self.D1, "home": False}, True))
        second = {"server": self.D1, "home": False, "enforce": False, "homes": {"sp": self.D2}}
        W.RA.load_scope = lambda: dict(second)
        self.assertFalse(os.path.exists(W.SECOND_FILE))
        self.assertTrue(W.refresh_scope())
        self.assertTrue(os.path.exists(W.SECOND_FILE))                # remembered on the box
        self.assertIsNone(W.qfilter())                                # switch off: takes nothing
        W.RA.load_scope = lambda: dict(W.RA.LEGACY)                   # the server file is deleted
        self.assertFalse(W.refresh_scope(force=True))
        self.assertFalse(W.STATE.get("scope_ok"))                     # no status, no command, no challan
        self.assertFalse(W.refresh_scope())                           # ... and stays so, also after a restart:
        W.SCOPE.clear(); W.SCOPE.update(W.RA.LEGACY); W.STATE.pop("scope_ok", None)
        self.assertFalse(W.refresh_scope(force=True))
        W.RA.load_scope = lambda: dict(second)                        # the file is back
        self.assertTrue(W.refresh_scope(force=True))
        self.assertIn("@sukhna-dev-1-ls/status.json", W.RA.STATUS_PATH)

    def test_home_robot_writes_no_second_marker(self):
        W.RA.load_scope = lambda: {"server": self.D1, "home": True, "enforce": False, "homes": {"fg": self.D1}}
        self.assertTrue(W.refresh_scope())
        self.assertFalse(os.path.exists(W.SECOND_FILE))
        W.RA.load_scope = lambda: dict(W.RA.LEGACY)                   # file deleted = rollback: as before
        self.assertTrue(W.refresh_scope(force=True))
        self.assertEqual(W.qfilter(), "")

    def test_no_file_is_as_before(self):
        W.RA.load_scope = lambda: dict(W.RA.LEGACY)
        self.assertTrue(W.refresh_scope())
        self.assertEqual(W.qfilter(), "")
        self.assertTrue(W.mine_device("24cbff2b-5270-4c5c-91b2-4738b2671895"))
        self.assertEqual(W.status_doc()["server"], None)
        self.assertFalse(W.status_doc()["segregation"])

    def test_unknown_until_first_read(self):
        def boom():
            raise OSError("network")
        W.RA.load_scope = boom
        self.assertFalse(W.refresh_scope())            # nothing may be reported, read or taken yet
        self.assertFalse(W.STATE.get("scope_ok"))
        W.RA.load_scope = lambda: {"server": self.D2, "home": False, "enforce": True, "homes": {"fg": self.D1}}
        self.assertTrue(W.refresh_scope(force=True))
        self.assertEqual(W.qfilter(), "&server=eq.sukhna-dev-2-ls")
        self.assertIn("@sukhna-dev-2-ls/status.json", W.RA.STATUS_PATH)
        W.RA.load_scope = boom                         # a later blip keeps the known scope
        self.assertTrue(W.refresh_scope(force=True))
        self.assertEqual(W.SCOPE["server"], self.D2)

    def test_reprint_requests_by_screen(self):
        rows = [{"device_id": "24CBFF2B-5270-4c5c-91b2-4738b2671895", "server": self.D1},
                {"device_id": "911d2096-2405-43e9-bc19-c84346ae85c7", "server": self.D2}]
        W.sb = lambda method, path, body=None: rows
        W.SCOPE.update({"server": self.D1, "home": True, "enforce": True, "homes": {"fg": self.D1}})
        self.assertTrue(W.mine_device("24cbff2b-5270-4c5c-91b2-4738b2671895"))     # MIS Screen -> dev-1
        self.assertFalse(W.mine_device("911d2096-2405-43e9-bc19-c84346ae85c7"))    # Cold Section is dev-2's
        self.assertTrue(W.mine_device("36423e37-7c7a-4e36-8df9-f8ceb9a2b34f"))     # not mapped: the home robot, as before
        self.assertTrue(W.mine_device(None))
        W.SCOPE.update({"server": self.D2, "home": False})
        self.assertFalse(W.mine_device("24cbff2b-5270-4c5c-91b2-4738b2671895"))
        self.assertTrue(W.mine_device("911d2096-2405-43e9-bc19-c84346ae85c7"))
        self.assertFalse(W.mine_device("36423e37-7c7a-4e36-8df9-f8ceb9a2b34f"))

    def test_mapping_unreadable_means_not_now(self):
        def boom(method, path, body=None):
            raise OSError("network")
        W.sb = boom
        W.SCOPE.update({"server": self.D1, "home": True, "enforce": True, "homes": {}})
        self.assertFalse(W.mine_device("24cbff2b-5270-4c5c-91b2-4738b2671895"))    # never guessed


if __name__ == "__main__":
    unittest.main()


class FgFirst(__import__("unittest").TestCase):
    """Owner 2026-12-16: the SP watcher waits while an FG challan is waiting or being posted."""

    def test_busy_rows(self):
        import fg_watch as W
        self.assertTrue(W.fg_busy_rows([{"status": "pending"}]))
        self.assertTrue(W.fg_busy_rows([{"status": "processing"}]))
        self.assertFalse(W.fg_busy_rows([{"status": "done"}, {"status": "failed"}]))
        self.assertFalse(W.fg_busy_rows([]))
        self.assertFalse(W.fg_busy_rows(None))

    def test_only_sp_yields(self):
        import fg_watch as W
        self.assertEqual(W.YIELD_TO_FG, ("sp",))


class ReceiptNow(__import__("unittest").TestCase):
    """Owner 2026-12-17: a robot-saved FG receipt shows on the FG card at once."""
    ROWS = [{"job_name": "RAJMA - APNI MANDI (1 KG) 15-12-2026 2-BATCH", "batch_no": 1, "product_code": "FG0150",
             "product_name": "Rajma", "qty": 152, "docs": 2, "last_doc_date": "2026-12-15",
             "entries": [{"doc": "FGRN-26-27/8700", "qty": 152, "date": "2026-12-15"}]},
            {"job_name": "RAJMA - APNI MANDI (1 KG) 15-12-2026 2-BATCH", "batch_no": 2, "product_code": "FG0150",
             "product_name": "Rajma", "qty": 101, "docs": 1, "last_doc_date": "2026-12-15",
             "entries": [{"doc": "FGRN-26-27/8701", "qty": 101, "date": "2026-12-15"}]}]

    def test_adds_to_the_batch_row(self):
        import fg_watch as W
        k, key, f = W.receipt_entry(self.ROWS, "x", 2, 10, "26-27/8864", "2026-12-17", "t")
        self.assertEqual(k, "patch")
        self.assertEqual(key[1:], (2, "FG0150"))
        self.assertEqual((f["qty"], f["docs"], f["last_doc_date"]), (111, 2, "2026-12-17"))
        self.assertEqual(f["entries"][-1]["doc"], "FGRN-26-27/8864")

    def test_never_twice(self):
        import fg_watch as W
        self.assertIsNone(W.receipt_entry(self.ROWS, "x", 2, 10, "FGRN-26-27/8701", "2026-12-17", "t"))

    def test_new_batch_row_uses_the_job_product(self):
        import fg_watch as W
        k, key, row = W.receipt_entry(self.ROWS, "x", 3, 5, "26-27/8870", "2026-12-17", "t")
        self.assertEqual((k, row["batch_no"], row["product_code"], row["qty"]), ("post", 3, "FG0150", 5))

    def test_no_product_known(self):
        import fg_watch as W
        self.assertIsNone(W.receipt_entry([], "x", 1, 5, "26-27/8870", "2026-12-17", "t"))
