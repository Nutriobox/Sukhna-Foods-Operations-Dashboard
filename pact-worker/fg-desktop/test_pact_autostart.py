import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pact_autostart as A


def el(t, y, name="", pw=False, vis=True):
    return {"type": t, "name": name, "password": pw, "visible": vis, "rect": [100, y, 300, y + 20]}


class Fields(unittest.TestCase):
    def test_pick(self):
        rows = [el("Text", 10, "User Name"), el("Edit", 40), el("Text", 70, "Password"), el("Edit", 100, pw=True),
                el("Edit", 160), el("Button", 200, "Login"), el("Button", 200, "Cancel")]
        self.assertEqual(A.pick_login_fields(rows), {"user": 1, "password": 3, "button": 5})

    def test_box_above_user_is_skipped(self):
        rows = [el("Edit", 10, "server"), el("Edit", 40), el("Edit", 80, pw=True)]
        self.assertEqual(A.pick_login_fields(rows)["user"], 1)

    def test_not_a_login(self):
        self.assertIsNone(A.pick_login_fields([el("Edit", 10), el("Edit", 40)]))
        self.assertIsNone(A.pick_login_fields([el("Edit", 40, pw=True)]))
        self.assertIsNone(A.pick_login_fields([el("Edit", 10), el("Edit", 40, pw=True), el("Edit", 80, pw=True)]))
        self.assertIsNone(A.pick_login_fields([el("Edit", 10, vis=False), el("Edit", 40, pw=True)]))

    def test_pact_ids(self):
        # PACT 29.0.8 Sign In as recorded on the box 2026-12-18 (user 18, password 23)
        rows = [el("Text", 0)] * 18 + [dict(el("Edit", 455, "carahul"), id="txtLoginUsername")] + [el("Text", 470)] * 4 \
            + [dict(el("Edit", 523, pw=True), id="txtLoginPassword"), dict(el("Edit", 670), id="PART_EditableTextBox")]
        self.assertEqual(A.pick_login_fields(rows), {"user": 18, "password": 23, "button": None})

    def test_no_button_means_enter(self):
        self.assertIsNone(A.pick_login_fields([el("Edit", 10), el("Edit", 40, pw=True), el("Button", 80, "Exit")])["button"])


class Keys(unittest.TestCase):
    def test_escape(self):
        self.assertEqual(A.send_keys_escape("ab+c%d"), "ab{+}c{%}d")
        self.assertEqual(A.send_keys_escape("(x){y}~^[z]"), "{(}x{)}{{}y{}}{~}{^}{[}z{]}")
        self.assertEqual(A.send_keys_escape("a b"), "a b")


class Arm(unittest.TestCase):
    def test_plan(self):
        self.assertEqual(A.boot_plan(arm=True, arm_boot=False, arm_off=False, logged_in=False), "pause")
        self.assertEqual(A.boot_plan(arm=False, arm_boot=False, arm_off=True, logged_in=False), "none")   # owner paused
        self.assertEqual(A.boot_plan(arm=True, arm_boot=False, arm_off=True, logged_in=False), "none")
        self.assertEqual(A.boot_plan(arm=False, arm_boot=True, arm_off=False, logged_in=True), "resume")
        self.assertEqual(A.boot_plan(arm=True, arm_boot=False, arm_off=False, logged_in=True), "none")
        self.assertEqual(A.boot_plan(arm=True, arm_boot=True, arm_off=False, logged_in=True), "none")

    def test_main_title(self):
        self.assertTrue(A.MAIN_TITLE.match("PACT RevenU - Allsure Services Pvt. Ltd. [carahul]"))
        self.assertFalse(A.MAIN_TITLE.match("PACT RevenU - Login"))


if __name__ == "__main__":
    unittest.main()
