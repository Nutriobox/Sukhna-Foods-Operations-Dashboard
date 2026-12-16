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
