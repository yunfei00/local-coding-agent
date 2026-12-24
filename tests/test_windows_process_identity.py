import unittest
from agent.tools.windows_process_identity import validate_chain


class ProcessIdentityTests(unittest.TestCase):
    def test_direct_and_trampoline(self):
        chain = [{"pid": p, "creation_time": str(t)} for p, t in [(1, 100), (2, 200), (3, 300)]]
        validate_chain(chain, 1, 3)
        validate_chain(chain[:2], 1, 2)
        for bad in [chain[::-1], [chain[0], chain[1], chain[1]], [chain[0], chain[2], chain[1]]]:
            with self.assertRaises(RuntimeError):
                validate_chain(bad, 1, 3)
        with self.assertRaises(RuntimeError):
            validate_chain(chain, 9, 3)
