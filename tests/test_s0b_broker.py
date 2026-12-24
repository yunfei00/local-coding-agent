"""Portable synthetic S0-B broker checks; not Windows Job acceptance."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

MODULE = Path(__file__).resolve().parents[1]/"scripts/validation/s0b/broker.py"
spec=importlib.util.spec_from_file_location("s0b_fixture_broker",MODULE)
broker_module=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=broker_module
spec.loader.exec_module(broker_module)


class BrokerTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve()
        self.broker=broker_module.Broker(self.root)
        self.broker.ready=True
        self.broker.admit({"sessionID":"ses_fixture"})

    def body(self,case="success",**extra):
        fixture=self.broker.fixtures[case]
        return dict(command=fixture["command"],cwd=fixture["workdir"],timeout=fixture["timeout"],
                    sessionID="ses_fixture",messageID="msg_fixture",callID="call_fixture",agent="build")|extra

    def test_wrong_identity_and_workspace_are_rejected(self):
        with self.assertRaises(ValueError):self.broker.authorize(self.body(sessionID="ses_other"))
        with self.assertRaises(ValueError):self.broker.authorize(self.body(cwd=str(self.root.parent)))
        with self.assertRaises(ValueError):self.broker.authorize(self.body(timeout=True))
        self.assertFalse(self.broker.records)

    def test_same_frozen_invocation_consumed_once(self):
        body=self.body()
        inv,stop,record=self.broker.authorize(body)
        body["command"]="echo rejected"
        with self.assertRaises(ValueError):self.broker.authorize(self.body())
        events=[]
        self.broker.execute(inv,stop,record,events.append)
        self.assertTrue(record["same_invocation"])
        self.assertEqual(record["exit_code"],7)
        self.assertTrue(record["stdout_seen"] and record["stderr_seen"] and record["cleanup"])
        self.assertTrue((self.root/"approved-marker.txt").is_file())
        self.assertTrue(any(e["type"]=="stdout" for e in events))

    def test_policy_denial_consumes_identity_without_spawn(self):
        with self.assertRaises(ValueError):self.broker.authorize(self.body("denied"))
        with self.assertRaises(ValueError):self.broker.authorize(self.body())
        self.assertEqual(self.broker.records,[{"case":"denied","state":"denied","identity":True,"spawned":False}])
        self.assertFalse((self.root/"denied-marker.txt").exists())

    def test_timeout_and_cancel(self):
        inv,stop,record=self.broker.authorize(self.body("timeout"))
        self.broker.execute(inv,stop,record,lambda _:None)
        self.assertEqual(record["state"],"timeout")
        self.assertTrue(record["cleanup"])
        inv,stop,record=self.broker.authorize(self.body("cancel",callID="call_cancel"))
        def emit(event):
            if event["type"]=="stdout":
                self.broker.cancel(self.body("cancel",callID="call_cancel"))
        self.broker.execute(inv,stop,record,emit)
        self.assertEqual(record["state"],"cancelled")
        self.assertTrue(record["cleanup"])
        self.assertFalse((self.root/"late-marker.txt").exists())

    def test_cancel_before_execute_and_unavailable_never_spawn(self):
        self.broker.cancel(self.body())
        with self.assertRaises(ValueError):self.broker.authorize(self.body())
        self.broker.available=False
        with self.assertRaises(ValueError):self.broker.authorize(self.body(callID="call_other"))
        self.assertFalse(self.broker.records)

if __name__=="__main__":
    unittest.main()
