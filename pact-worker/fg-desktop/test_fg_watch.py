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


if __name__ == "__main__":
    unittest.main()
