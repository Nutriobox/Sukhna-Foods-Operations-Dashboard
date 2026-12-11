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


if __name__ == "__main__":
    unittest.main()
