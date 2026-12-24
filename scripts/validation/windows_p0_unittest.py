"""Emit per-test unittest evidence while retaining the ordinary verbose output."""
import json
from pathlib import Path
import sys
import unittest


class ReportResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.cases = {}

    def startTest(self, test):
        super().startTest(test)
        self.cases[test.id()] = {"name":test.id(), "status":"NOT_RUN"}

    def addSuccess(self, test):
        super().addSuccess(test)
        self.cases[test.id()]["status"]="PASS"

    def addFailure(self, test, err):
        super().addFailure(test, err)
        self.cases[test.id()]["status"]="FAIL"

    def addError(self, test, err):
        super().addError(test, err)
        self.cases[test.id()]={"name":test.id(),"status":"FAIL"}

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.cases[test.id()]={"name":test.id(),"status":"SKIP","reason":reason}

    def addSubTest(self, test, subtest, err):
        super().addSubTest(test, subtest, err)
        if err is not None:
            self.cases[test.id()]["status"]="FAIL"

    def addExpectedFailure(self, test, err):
        super().addExpectedFailure(test, err)
        self.cases[test.id()]["status"]="SKIP"

    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test)
        self.cases[test.id()]["status"]="FAIL"


def main():
    output=Path(sys.argv[1])
    root=Path(__file__).resolve().parents[2]
    sys.path[:0]=[str(root),str(root/"tests")]
    suite=unittest.defaultTestLoader.loadTestsFromNames(sys.argv[2:])
    result=unittest.TextTestRunner(verbosity=2,resultclass=ReportResult).run(suite)
    output.write_text(json.dumps({"cases":list(result.cases.values()),"tests_run":result.testsRun},ensure_ascii=False),encoding="utf-8")
    return 0 if result.wasSuccessful() and result.testsRun else 1


if __name__ == "__main__":
    raise SystemExit(main())
