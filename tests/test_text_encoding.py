import unittest
from pathlib import Path

from scripts.validation.check_text_encoding import problems


class TextEncodingTests(unittest.TestCase):
    def test_detects_ascii_loss_in_markdown(self):
        result = list(problems(Path("README.md"), b"# ????\nWindows ????? Setup ?????\n"))
        self.assertEqual([number for number, _ in result], [1, 2])

    def test_preserves_legitimate_syntax_and_examples(self):
        raw = b"Why? Why? Why?\n\n```typescript\nconst x = foo ?? bar; // ?????\n```\n"
        self.assertEqual(list(problems(Path("guide.md"), raw)), [])
        self.assertEqual(list(problems(Path("code.ts"), b"const x = foo ?? bar;")), [])

    def test_invalid_utf8_replacement_and_bom_are_distinguished(self):
        self.assertIn("invalid UTF-8", next(problems(Path("a.py"), b"\xff"))[1])
        self.assertIn("replacement", next(problems(Path("a.py"), "\ufffd".encode()))[1])
        self.assertIn("BOM", next(problems(Path("a.md"), "\ufeff标题".encode()))[1])
        self.assertEqual(list(problems(Path("a.ps1"), "\ufeff# 注释".encode())), [])
