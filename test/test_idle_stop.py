import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from deploy import acis_idle_stop


class IdleStopTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name)
        self.attempts = self.data / "attempts"
        self.attempts.mkdir()
        self.now = 100_000
        self.boot = self.now - 4 * 3600

    def save(self, status, deadline, last_write):
        state = self.attempts / "interview" / "state.json"
        state.parent.mkdir(exist_ok=True)
        state.write_text(json.dumps({"status": status, "deadline": deadline}), encoding="utf-8")
        os.utime(state, (last_write, last_write))

    def check(self, *args):
        output = io.StringIO()
        with (
            patch.dict(os.environ, {"ACIS_DATA_DIR": str(self.data)}),
            patch.object(sys, "argv", ["acis-idle-stop", *args]),
            patch.object(Path, "read_text", return_value="14400 0"),
            patch("time.time", return_value=self.now),
            redirect_stdout(output),
        ):
            acis_idle_stop.main()
        return output.getvalue().strip()

    def test_live_interview_in_configured_store_keeps_vm_running(self):
        self.save("active", (self.now + 60) * 1000, self.boot)
        self.assertEqual(self.check("--dry-run"), "An ACIS attempt is active.")

    def test_missing_attempt_store_cannot_trigger_shutdown(self):
        self.attempts.rmdir()
        with self.assertRaises(FileNotFoundError):
            self.check("--dry-run")

    def test_two_hour_window_starts_at_boot_last_write_or_deadline(self):
        self.assertEqual(self.check("--dry-run"), "ACIS idle for 14400 seconds (limit 7200 seconds).")
        self.save("ready", None, self.now - 30)
        self.assertEqual(self.check("--dry-run"), "ACIS idle for 30 seconds (limit 7200 seconds).")
        self.save("active", (self.now - 60) * 1000, self.boot)
        self.assertEqual(self.check("--dry-run"), "ACIS idle for 60 seconds (limit 7200 seconds).")

    def test_shutdown_only_after_two_idle_hours(self):
        with patch.object(acis_idle_stop.subprocess, "run") as shutdown:
            self.save("ready", None, self.now - 7199)
            self.check()
            shutdown.assert_not_called()
            self.save("ready", None, self.now - 7200)
            self.check()
            shutdown.assert_called_once_with(["/usr/sbin/shutdown", "-h", "now"], check=True)
