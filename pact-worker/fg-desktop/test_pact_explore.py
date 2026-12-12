import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pact_explore as X


class Target(unittest.TestCase):
    def test_pick(self):
        names = ["FG Receipt from Production", "Receipts From Production - WIP", "Material Return to Store",
                 "Material Return to Store Register", "Stock Secondary Packing"]
        self.assertEqual(X.pick_target(names, X.TARGETS["mr"]), "Material Return to Store")
        self.assertEqual(X.pick_target(names, X.TARGETS["sp"]), "Receipts From Production - WIP")
        self.assertEqual(X.pick_target(names, X.TARGETS["fg"]), "FG Receipt from Production")
        self.assertIsNone(X.pick_target(["Sales Order"], X.TARGETS["mr"]))
        self.assertIsNone(X.pick_target([], X.TARGETS["mr"]))


class BarcodeLook(unittest.TestCase):
    def test_close_choice_never_prints(self):
        self.assertEqual(X.close_choice([("Print", ""), ("", "Cancel")]), 1)
        self.assertEqual(X.close_choice([("OK", ""), ("Close", "")]), 1)
        self.assertEqual(X.close_choice([("No", ""), ("Yes", "")]), 0)
        self.assertIsNone(X.close_choice([("Print", ""), ("OK", ""), ("Yes", ""), ("Save", "")]))
        self.assertIsNone(X.close_choice([("Print & Close", ""), ("Cancel Print", "")]))
        self.assertIsNone(X.close_choice([]))

    def test_print_window_and_ok(self):
        self.assertTrue(X.is_print_window("Print | Print Layout | FG Label | 0K Cancel"))
        self.assertFalse(X.is_print_window("Print | Print Layout | Receipt | OK Cancel"))
        self.assertFalse(X.is_print_window("Warning | The Issue voucher posting process"))
        self.assertEqual(X.ok_choice([("", "Cancel"), ("", "OK")]), 1)
        self.assertEqual(X.ok_choice([("0K", "")]), 0)
        self.assertIsNone(X.ok_choice([("OK & Print", ""), ("Cancel", "")]))

    def test_pdf_pages(self):
        self.assertEqual(X.pdf_pages(b"<</Type /Pages /Count 2>> <</Type /Page>> <</Type/Page /X 1>>"), 2)
        self.assertEqual(X.pdf_pages(b""), 0)

    def test_target_step(self):
        self.assertEqual(X.target_step("8586", None, "Posted"), "stop")
        self.assertEqual(X.target_step("8587", None, "Draft"), "on")
        self.assertEqual(X.target_step("8585", "8582", "Posted"), "on")
        self.assertEqual(X.target_step("8582", "8582", "Posted"), "stop")
        self.assertEqual(X.target_step("8582", "8582", "Draft"), "past")
        self.assertEqual(X.target_step("8580", "8582", "Posted"), "past")

    def test_badge(self):
        self.assertEqual(X.badge_of("FG Receipt from Production [Draft]"), "Draft")
        self.assertEqual(X.badge_of("FG Receipt from Production [Posted] | Doc Date"), "Posted")
        self.assertEqual(X.badge_of("FG Receipt from Production"), "")


if __name__ == "__main__":
    unittest.main()
