import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from agent.persistence.message_images import valid_image_references
from agent.persistence.store import SCHEMA_VERSION, SQLiteStore


class MessageImagesTests(unittest.TestCase):
    def test_upgrade_existing_history_and_delete_only_owned_attachment(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with closing(SQLiteStore(root)) as store:
                store.connection.executescript("""
                    INSERT INTO projects(id,path,created_at,updated_at) VALUES('p','fixture','old','old');
                    INSERT INTO threads(id,project_id,title,created_at,updated_at) VALUES('t','p','saved','old','old');
                    INSERT INTO messages(thread_id,role,content,created_at) VALUES('t','user','legacy message','old');
                    DROP TABLE message_images;
                    PRAGMA user_version=9;
                """)
                store.set_setting("fixture-setting", "retained")
            original = root / "original.png"
            original.write_bytes(b"original")
            attachments = root / "message-images"
            attachments.mkdir()
            image = {"id": "a"*32, "name": "screenshot.png", "mime": "image/png", "size": 3, "width": 50, "height": 30, "sha256": "f"*64}
            binding = "b"*64
            owned = attachments / image["id"]
            owned.write_bytes(b"img")
            self.assertTrue(valid_image_references([image], binding))
            with closing(SQLiteStore(root)) as store:
                self.assertEqual(store.connection.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
                self.assertEqual(store.get_setting("fixture-setting"), "retained")
                self.assertEqual(store.list_messages("t"), [{"role":"user","content":"legacy message"}])
                store.append_message(thread_id="t", role="user", content="describe", created_at="now",
                                     attachments=[image], vision_binding=binding)
            with closing(SQLiteStore(root)) as store:
                results = store.list_messages("t")
                self.assertEqual(results[-1]["attachments"], [image])
                self.assertEqual(results[-1]["vision_binding"], binding)
                store.delete_thread("other-project", "t", "now")
                self.assertTrue(owned.exists())
                store.delete_thread("p", "t", "now")
                self.assertFalse(owned.exists())
                self.assertEqual(original.read_bytes(), b"original")
            backup = next((root/"backups").glob("*/local-coding-agent.sqlite3"))
            with closing(sqlite3.connect(backup)) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 9)

    def test_payload_rejects_traversal_duplicate_ids_and_large_pixels(self):
        image = {"id": "a"*32, "name": "fixture.jpg", "mime":"image/jpeg", "size": 1, "width":10, "height":10, "sha256":"f"*64}
        errors = [[{**image, "id":"../secrets"}], [image,image], [{**image,"height":8192,"width":8192}], [{**image,"mime":"image/svg+xml"}]]
        for images in errors:
            self.assertFalse(valid_image_references(images, "b"*64))
