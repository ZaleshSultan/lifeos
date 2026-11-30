import unittest
from bs4 import BeautifulSoup

from grade_overview import html_overview, ws_overview
from common.lifeos_sync import SyncError


class OverviewTest(unittest.TestCase):
    def test_visible_overview_matches_owner_and_course_and_keeps_zero(self):
        html = """<table><tr><td>72</td></tr></table><table id="overview-grade">
        <tr><th>Предмет</th><th>Оценка</th></tr>
        <tr><th><a href="/grade/report/user/index.php?id=7&amp;userid=9">A</a></th><td>72,00</td></tr>
        <tr><th><a href="/grade/report/user/index.php?id=8&amp;userid=9">B</a></th><td>0,00</td></tr>
        <tr><th><a href="/grade/report/user/index.php?id=9&amp;userid=99">C</a></th><td>68</td></tr>
        <tr><th><a href="/grade/report/user/index.php?id=10&amp;userid=9">D</a></th><td style="display:none">30</td></tr>
        <tr><th><a href="https://elsewhere.example/grade/report/user/index.php?id=11&amp;userid=9">E</a></th><td>80</td></tr>
        <tr><th><a href="/course/user.php?id=12&amp;user=9&amp;mode=grade">F</a></th><td>72,00</td></tr>
        <tr><th><a href="/course/user.php?id=13&amp;user=99&amp;mode=grade">G</a></th><td>90</td></tr>
        <tr><th><a href="/course/user.php?id=14&amp;user=9&amp;mode=outline">H</a></th><td>70</td></tr>
        <tr><th><a href="/course/user.php?id=15&amp;mode=grade">I</a></th><td>82</td></tr>
        </table>"""
        parsed = html_overview(BeautifulSoup(html, "html.parser"), 9, "lms.example")
        self.assertEqual(parsed, {"7": 72, "8": 0, "10": None, "12": 72})

    def test_ws_accepts_only_displayed_grades_and_unambiguous_course_ids(self):
        self.assertEqual(ws_overview({"grades":[{"courseid":7,"grade":"72,00","rawgrade":68},
            {"courseid":8,"grade":"-","rawgrade":70}]}), {"7":72,"8":None})
        with self.assertRaises(SyncError):
            ws_overview({"grades":[{"courseid":7,"grade":"72"},{"courseid":7,"grade":"68"}]})
