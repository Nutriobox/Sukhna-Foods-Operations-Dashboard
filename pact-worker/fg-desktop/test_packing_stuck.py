import sys, types, unittest, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_fg_desktop  # noqa: F401  (installs the same stubs as the main tests)
import fg_desktop as F
import robot_admin as RA


def W(t, x):
    return {"text": t, "x": x, "y": 10, "w": 20, "h": 10}


class PackingStuck(unittest.TestCase):
    def test_wait_then_cancel(self):
        self.assertEqual(F.packing_wait_step(50), "wait")
        self.assertEqual(F.packing_wait_step(F.PACK_SAVE_WAIT), "wait")
        self.assertEqual(F.packing_wait_step(F.PACK_SAVE_WAIT + 1), "cancel")

    def test_wip_lots_from_rows(self):
        lines = [
            {"words": [W("1", 0), W("RM0424", 20), W("Container", 60), W("3.9500", 300), W("RP0037/15122", 500)]},
            {"words": [W("3", 0), W("WP0198", 20), W("Vada", 60), W("Pao", 90), W("0.189709", 450), W("267", 500)]},
            {"words": [W("Product", 20), W("Code", 60)]},
        ]
        self.assertEqual(F.packing_wip_lots(lines), ["WP0198 lot 267"])
        self.assertEqual(F.packing_wip_lots([]), [])

    def test_note(self):
        n = F.packing_stuck_note(["WP0198 lot 267"])
        self.assertTrue(n.startswith("NOT posted:"))
        self.assertIn("WP0198 lot 267", n)
        self.assertIn("nothing saved", n)
        self.assertNotIn("WIP line", F.packing_stuck_note([]))

    def test_note_state_misread_zero(self):
        b = {"prefix": "26-27/", "no": "9499", "badge": "Draft"}
        self.assertEqual(F.note_state(b, {"prefix": "26-27/", "no": "0", "badge": "Draft"})["no"], "9499")
        self.assertEqual(F.note_state(b, {"prefix": "", "no": "", "badge": "Draft"}),
                         {"prefix": "26-27/", "no": "9499", "badge": "Draft"})
        self.assertEqual(F.note_state(b, {"prefix": "26-27/", "no": "9500", "badge": "Draft"})["no"], "9500")

    def test_self_check_skips_zero(self):
        self.assertIsNone(RA.self_check_span('POSTED? check PACT: x ({"prefix": "26-27/", "no": "0", "badge": "Draft"})'))
        self.assertEqual(RA.self_check_span('POSTED? check PACT: x ({"prefix": "26-27/", "no": "9499", "badge": "Draft"})')[2], 9499 + RA.SELF_EXTRA)


if __name__ == "__main__":
    unittest.main()
